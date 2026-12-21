package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/config"
	"github.com/AutumnsGrove/ink/internal/store"
)

// backupHeartbeatStale is how old the nightly backup heartbeat may be before doctor calls it a failure.
const backupHeartbeatStale = 48 * time.Hour

type doctorCheck struct {
	name   string
	status string // "ok", "warn" or "fail"
	detail string
}

// runDoctor checks the things that make an install work, naming each check and printing an actionable
// sentence when one fails (docs/BUILD.md §8 S3). It never prints a secret value: .env keys are reported
// present, empty or missing by name only.
func runDoctor(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("doctor", flag.ContinueOnError)
	fs.SetOutput(stderr)
	dataDir := fs.String("data", dataDirFromEnv(), "data directory (default from INK_DATA_DIR or ./data)")
	envPath := fs.String("env", defaultEnvPath(), "host .env file (default INK_ENV_FILE, /run/ink/env or ./.env)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	checks := []doctorCheck{
		checkConfig(),
		checkDataDir(*dataDir),
		checkEnvFile(*envPath),
		checkDatabase(ctx, *dataDir),
		checkBackupHeartbeat(*dataDir),
	}
	failed := false
	for _, c := range checks {
		if c.status == "fail" {
			failed = true
		}
		fmt.Fprintf(stdout, "%-4s %-16s %s\n", c.status, c.name, c.detail)
	}
	if failed {
		fmt.Fprintln(stdout, "doctor: one or more checks failed; fix the sentences marked fail above")
		return 1
	}
	fmt.Fprintln(stdout, "doctor: all checks passed")
	return 0
}

// defaultEnvPath is where the host .env lives: INK_ENV_FILE if set, else the container's read-only mount
// /run/ink/env when it exists, else ./.env.
func defaultEnvPath() string {
	if v := strings.TrimSpace(os.Getenv("INK_ENV_FILE")); v != "" {
		return v
	}
	if _, err := os.Stat("/run/ink/env"); err == nil {
		return "/run/ink/env"
	}
	return "./.env"
}

func checkConfig() doctorCheck {
	cfg, err := config.Load(os.Getenv)
	if err != nil {
		return doctorCheck{
			"config", "fail",
			fmt.Sprintf("%v: set the named variable in .env (see .env.example) and restart the container", err),
		}
	}
	return doctorCheck{"config", "ok", "listening on " + cfg.Addr}
}

func checkDataDir(dir string) doctorCheck {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return doctorCheck{
			"data dir", "fail",
			fmt.Sprintf("%s is missing: check the ./data mount and INK_UID/INK_GID in .env", dir),
		}
	}
	probe, err := os.CreateTemp(dir, ".ink-doctor-*")
	if err != nil {
		return doctorCheck{
			"data dir", "fail",
			fmt.Sprintf("%s is not writable: check the ./data mount owner and INK_UID/INK_GID in .env", dir),
		}
	}
	name := probe.Name()
	_ = probe.Close()
	_ = os.Remove(name)
	return doctorCheck{"data dir", "ok", dir + " is writable"}
}

// checkEnvFile checks the .env file's presence, mode, owner and that the required keys are present and
// non-empty — by name only, never by value.
func checkEnvFile(path string) doctorCheck {
	info, err := os.Stat(path)
	if err != nil {
		return doctorCheck{
			".env", "fail",
			fmt.Sprintf("%s is missing: copy .env.example to %s, fill it in and chmod 600 it", path, path),
		}
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		return doctorCheck{
			".env", "fail",
			fmt.Sprintf("%s is mode %04o, want 0600: run chmod 600 %s", path, perm, path),
		}
	}
	if uid, ok := fileOwnerUID(info); ok && uid != os.Getuid() {
		return doctorCheck{
			".env", "fail",
			fmt.Sprintf("%s is owned by uid %d, not %d: run chown %d:%d %s", path, uid, os.Getuid(), os.Getuid(), os.Getgid(), path),
		}
	}
	body, err := os.ReadFile(path)
	if err != nil {
		return doctorCheck{".env", "fail", fmt.Sprintf("%s cannot be read: check the ./env mount", path)}
	}
	values := parseEnvFile(string(body))
	var missing []string
	for _, key := range []string{"INK_IMAGE", "INK_OWNER_LOGIN", "INK_ALLOWED_HOSTS", "INK_ALLOWED_ORIGINS"} {
		if strings.TrimSpace(values[key]) == "" {
			missing = append(missing, key)
		}
	}
	if len(missing) > 0 {
		return doctorCheck{
			".env", "fail",
			fmt.Sprintf("%s has empty or missing %s: fill them in (see .env.example)", path, strings.Join(missing, ", ")),
		}
	}
	return doctorCheck{".env", "ok", path + " is 0600 and the required keys are set"}
}

// parseEnvFile reads KEY=VALUE lines, skipping comments and blank lines. Values are never printed.
func parseEnvFile(body string) map[string]string {
	out := make(map[string]string)
	for _, line := range strings.Split(body, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		out[strings.TrimSpace(key)] = strings.Trim(strings.TrimSpace(value), `"'`)
	}
	return out
}

// checkDatabase checks the database file's mode and that it opens and answers a trivial query. Before the
// first run there is no database and that is not a failure.
func checkDatabase(ctx context.Context, dir string) doctorCheck {
	path := store.DBPath(dir)
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return doctorCheck{"database", "ok", "not created yet (serve creates it on first start)"}
	}
	if err != nil {
		return doctorCheck{"database", "fail", fmt.Sprintf("%s cannot be read: check the ./data mount", path)}
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		return doctorCheck{
			"database", "fail",
			fmt.Sprintf("%s is mode %04o, want 0600: run chmod 600 %s", path, perm, path),
		}
	}
	probeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := store.Readable(probeCtx, path); err != nil {
		return doctorCheck{
			"database", "fail",
			fmt.Sprintf("%s is not readable as a database: restore data/backups/pre-update.db or run ink reindex", path),
		}
	}
	return doctorCheck{"database", "ok", path + " is 0600 and readable"}
}

// checkBackupHeartbeat looks at data/backups/heartbeat, which the S10 nightly backup writes. Until that
// job exists an absent heartbeat is a warning, not a failure; a heartbeat that exists and has gone stale
// is a failure, because it means backups stopped.
func checkBackupHeartbeat(dir string) doctorCheck {
	path := dir + "/backups/heartbeat"
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return doctorCheck{"backup heartbeat", "warn", "none yet (S10 adds the nightly backup job)"}
	}
	if err != nil {
		return doctorCheck{"backup heartbeat", "fail", fmt.Sprintf("%s cannot be read: check the ./data mount", path)}
	}
	age := time.Since(info.ModTime())
	if age > backupHeartbeatStale {
		return doctorCheck{
			"backup heartbeat", "fail",
			fmt.Sprintf("last backup was %s ago: check ink-backup.timer and the backup log", age.Round(time.Hour)),
		}
	}
	return doctorCheck{"backup heartbeat", "ok", "last backup " + age.Round(time.Minute).String() + " ago"}
}

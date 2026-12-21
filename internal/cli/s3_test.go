package cli

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

func seedStore(t *testing.T, dataDir string) {
	t.Helper()
	st, err := store.Open(context.Background(), dataDir)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer func() { _ = st.Close() }()
	eng := sync.New(st)
	_, err = eng.Push(context.Background(), sync.PushRequest{
		Device: sync.Device{ID: "dev1", Name: "dev1"},
		Ops:    []sync.Op{{MutationID: 1, Kind: sync.KindCreate, Path: "ideas.md", Content: "hello\n"}},
	})
	if err != nil {
		t.Fatalf("push: %v", err)
	}
}

func TestSnapshotWritesVacuumInto(t *testing.T) {
	dir := t.TempDir()
	seedStore(t, dir)
	code, out, errOut := run(t, "snapshot", "-data", dir)
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "wrote") {
		t.Errorf("stdout = %q, want a wrote message", out)
	}
	dest := filepath.Join(dir, "backups", "pre-update.db")
	info, err := os.Stat(dest)
	if err != nil || info.Size() == 0 {
		t.Fatalf("snapshot missing at %s: %v", dest, err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("snapshot mode = %o, want 600", info.Mode().Perm())
	}
	// A second snapshot replaces the first.
	if code, _, errOut := run(t, "snapshot", "-data", dir); code != 0 {
		t.Fatalf("second snapshot exit = %d (%q)", code, errOut)
	}
}

func TestReindexHappy(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(store.VaultDir(dir), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := vault.AtomicWrite(store.VaultDir(dir), "Journal/a.md", []byte("A [[link]] #tag\n")); err != nil {
		t.Fatalf("seed: %v", err)
	}
	code, out, errOut := run(t, "reindex", "-data", dir)
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "1 files") || !strings.Contains(out, "1 versions minted") {
		t.Errorf("stdout = %q", out)
	}
	// A second run mints nothing.
	code, out, errOut = run(t, "reindex", "-data", dir)
	if code != 0 {
		t.Fatalf("second exit = %d (%q)", code, errOut)
	}
	if !strings.Contains(out, "0 versions minted") {
		t.Errorf("second reindex stdout = %q, want 0 versions minted", out)
	}
}

func doctorEnv(t *testing.T, dataDir string) string {
	t.Helper()
	envFile := filepath.Join(t.TempDir(), ".env")
	body := "INK_IMAGE=ghcr.io/autumnsgrove/ink@sha256:" + strings.Repeat("a", 64) + "\n" +
		"INK_OWNER_LOGIN=owner@example.test\n" +
		"INK_ALLOWED_HOSTS=localhost:8902\n" +
		"INK_ALLOWED_ORIGINS=http://localhost:8902\n"
	if err := os.WriteFile(envFile, []byte(body), 0o600); err != nil {
		t.Fatalf("write .env: %v", err)
	}
	t.Setenv("INK_ADDR", "127.0.0.1:8902")
	t.Setenv("INK_OWNER_LOGIN", "owner@example.test")
	t.Setenv("INK_ALLOWED_HOSTS", "localhost:8902")
	t.Setenv("INK_ALLOWED_ORIGINS", "http://localhost:8902")
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		t.Fatalf("mkdir data: %v", err)
	}
	return envFile
}

func TestDoctorHappy(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	code, out, errOut := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 0 {
		t.Fatalf("exit = %d, want 0\nstdout:\n%s\nstderr:\n%s", code, out, errOut)
	}
	for _, want := range []string{"ok   config", "ok   data dir", "ok   .env", "ok   database", "all checks passed"} {
		if !strings.Contains(out, want) {
			t.Errorf("stdout missing %q:\n%s", want, out)
		}
	}
	// The .env values never appear in the output.
	if strings.Contains(out, "owner@example.test") || strings.Contains(out, strings.Repeat("a", 64)) {
		t.Errorf("doctor printed an .env value:\n%s", out)
	}
}

func TestDoctorBadEnvMode(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	if err := os.Chmod(envFile, 0o644); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	code, out, _ := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 {
		t.Fatalf("exit = %d, want 1", code)
	}
	if !strings.Contains(out, "chmod 600") {
		t.Errorf("stdout = %q, want an actionable chmod sentence", out)
	}
}

func TestDoctorBadMissingEnv(t *testing.T) {
	dir := t.TempDir()
	doctorEnv(t, dir)
	code, out, _ := run(t, "doctor", "-data", dir, "-env", filepath.Join(dir, "nope.env"))
	if code != 1 {
		t.Fatalf("exit = %d, want 1", code)
	}
	if !strings.Contains(out, "is missing") || !strings.Contains(out, "fail .env") {
		t.Errorf("stdout = %q", out)
	}
}

func TestDoctorBadMissingKey(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	if err := os.WriteFile(envFile, []byte("INK_IMAGE=x\nINK_ALLOWED_HOSTS=h\nINK_ALLOWED_ORIGINS=o\n"), 0o600); err != nil {
		t.Fatalf("rewrite .env: %v", err)
	}
	code, out, _ := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 {
		t.Fatalf("exit = %d, want 1", code)
	}
	if !strings.Contains(out, "INK_OWNER_LOGIN") {
		t.Errorf("stdout = %q, want the missing key named", out)
	}
}

func TestDoctorBackupHeartbeat(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	backups := filepath.Join(dir, "backups")
	if err := os.MkdirAll(backups, 0o755); err != nil {
		t.Fatalf("mkdir backups: %v", err)
	}
	heartbeat := filepath.Join(backups, "heartbeat")
	if err := os.WriteFile(heartbeat, []byte("now"), 0o600); err != nil {
		t.Fatalf("write heartbeat: %v", err)
	}
	// Fresh heartbeat → ok.
	code, out, _ := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 0 || !strings.Contains(out, "ok   backup heartbeat") {
		t.Fatalf("fresh heartbeat: exit %d\n%s", code, out)
	}
	// Stale heartbeat → fail with the age named.
	old := time.Now().Add(-72 * time.Hour)
	if err := os.Chtimes(heartbeat, old, old); err != nil {
		t.Fatalf("chtimes: %v", err)
	}
	code, out, _ = run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 || !strings.Contains(out, "fail backup heartbeat") || !strings.Contains(out, "ink-backup.timer") {
		t.Fatalf("stale heartbeat: exit %d\n%s", code, out)
	}
}

func TestDoctorBadDataDir(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatalf("chmod data dir: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })
	if os.Getuid() == 0 {
		t.Skip("root can write to a read-only directory")
	}
	code, out, _ := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 || !strings.Contains(out, "fail data dir") || !strings.Contains(out, "not writable") {
		t.Fatalf("exit %d\n%s", code, out)
	}
}

func TestDoctorBadConfig(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	t.Setenv("INK_OWNER_LOGIN", "")
	code, out, _ := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 || !strings.Contains(out, "fail config") {
		t.Fatalf("exit %d\n%s", code, out)
	}
}

package cli

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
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

// -out writes the snapshot somewhere else inside the data dir, leaving the watcher's pre-update.db alone.
func TestSnapshotOutHappy(t *testing.T) {
	dir := t.TempDir()
	seedStore(t, dir)
	code, out, errOut := run(t, "snapshot", "-data", dir, "-out", "backups/nightly.db")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, filepath.Join("backups", "nightly.db")) {
		t.Errorf("stdout = %q, want the written path", out)
	}
	dest := filepath.Join(dir, "backups", "nightly.db")
	info, err := os.Stat(dest)
	if err != nil || info.Size() == 0 {
		t.Fatalf("snapshot missing at %s: %v", dest, err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("snapshot mode = %o, want 600", info.Mode().Perm())
	}
	if err := store.Readable(context.Background(), dest); err != nil {
		t.Errorf("snapshot is not readable: %v", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "backups", "pre-update.db")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("pre-update.db exists after -out write (err %v)", err)
	}
}

func TestSnapshotOutBad(t *testing.T) {
	dir := t.TempDir()
	seedStore(t, dir)
	for _, out := range []string{"/tmp/ink-escape.db", "../escape.db", "backups/../../escape.db"} {
		code, _, errOut := run(t, "snapshot", "-data", dir, "-out", out)
		if code != 2 {
			t.Errorf("-out %q exit = %d, want 2", out, code)
		}
		if !strings.Contains(errOut, "inside the data directory") {
			t.Errorf("-out %q stderr = %q, want a path-inside sentence", out, errOut)
		}
	}
}

func TestSnapshotOutSad(t *testing.T) {
	dir := t.TempDir()
	seedStore(t, dir)
	// A directory where the snapshot should go fails loudly and leaves no temp file behind.
	code, _, errOut := run(t, "snapshot", "-data", dir, "-out", "backups")
	if code != 1 {
		t.Fatalf("exit = %d, want 1 (stderr %q)", code, errOut)
	}
	if !strings.Contains(errOut, "snapshot") {
		t.Errorf("stderr = %q, want a snapshot error", errOut)
	}
	if _, err := os.Stat(filepath.Join(dir, "backups.tmp")); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("left a temp snapshot behind (err %v)", err)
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

func freeAddr(t *testing.T) string {
	t.Helper()
	var lc net.ListenConfig
	ln, err := lc.Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	return addr
}

func TestServeOpensTheStoreAndAnswersHealthz(t *testing.T) {
	dir := t.TempDir()
	addr := freeAddr(t)
	t.Setenv("INK_DATA_DIR", dir)
	t.Setenv("INK_ADDR", addr)
	t.Setenv("INK_OWNER_LOGIN", "owner@example.test")
	t.Setenv("INK_ALLOWED_HOSTS", addr)
	t.Setenv("INK_ALLOWED_ORIGINS", "http://"+addr)

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan int, 1)
	var out, errOut bytes.Buffer
	go func() { done <- Run(ctx, []string{"serve"}, &out, &errOut) }()

	// Poll /healthz until the server is up, then check the data layer was created.
	deadline := time.Now().Add(5 * time.Second)
	var body string
	client := &http.Client{Timeout: time.Second}
	for time.Now().Before(deadline) {
		req, reqErr := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+addr+"/healthz", nil) // #nosec G704 -- loopback address from the test
		if reqErr != nil {
			t.Fatalf("build request: %v", reqErr)
		}
		resp, err := client.Do(req) // #nosec G704 -- loopback address from the test
		if err == nil {
			b, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			body = string(b)
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if !strings.Contains(body, `"status":"ok"`) {
		t.Fatalf("healthz never answered: %q (stderr %s)", body, errOut.String())
	}
	if _, err := os.Stat(store.DBPath(dir)); err != nil {
		t.Errorf("serve did not open the database: %v", err)
	}
	if _, err := os.Stat(store.VaultDir(dir)); err != nil {
		t.Errorf("serve did not create the vault directory: %v", err)
	}
	cancel()
	select {
	case code := <-done:
		if code != 0 {
			t.Errorf("serve exit = %d, want 0 (stderr %s)", code, errOut.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("serve did not stop on cancel")
	}
}

func TestServeStoreOpenFailure(t *testing.T) {
	dir := t.TempDir()
	blocker := filepath.Join(dir, "not-a-dir")
	if err := os.WriteFile(blocker, []byte("x"), 0o600); err != nil {
		t.Fatalf("write blocker: %v", err)
	}
	t.Setenv("INK_DATA_DIR", filepath.Join(blocker, "data"))
	t.Setenv("INK_ADDR", "127.0.0.1:0")
	t.Setenv("INK_OWNER_LOGIN", "owner@example.test")
	t.Setenv("INK_ALLOWED_HOSTS", "localhost:8902")
	t.Setenv("INK_ALLOWED_ORIGINS", "http://localhost:8902")
	code, _, errOut := run(t, "serve")
	if code != 1 || !strings.Contains(errOut, "ink: serve:") {
		t.Fatalf("exit %d, stderr %q", code, errOut)
	}
}

func TestErrReason(t *testing.T) {
	if got := errReason(sync.ErrInvalid); got != "invalid path" {
		t.Errorf("errReason(invalid) = %q", got)
	}
	if got := errReason(sync.ErrNotFound); got != "not found" {
		t.Errorf("errReason(not found) = %q", got)
	}
	if got := errReason(errors.New("disk on fire")); got != "io" {
		t.Errorf("errReason(other) = %q", got)
	}
}

func TestDoctorDatabaseBadModeAndCorrupt(t *testing.T) {
	dir := t.TempDir()
	envFile := doctorEnv(t, dir)
	seedStore(t, dir)
	if err := os.Chmod(store.DBPath(dir), 0o644); err != nil {
		t.Fatalf("chmod db: %v", err)
	}
	code, out, _ := run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 || !strings.Contains(out, "fail database") || !strings.Contains(out, "chmod 600") {
		t.Fatalf("bad db mode: exit %d\n%s", code, out)
	}
	// A corrupt database (mode 0600, not SQLite) fails with the recovery sentence.
	if err := os.Chmod(store.DBPath(dir), 0o600); err != nil {
		t.Fatalf("chmod db back: %v", err)
	}
	if err := os.WriteFile(store.DBPath(dir), []byte("not a database at all, just bytes"), 0o600); err != nil {
		t.Fatalf("corrupt db: %v", err)
	}
	code, out, _ = run(t, "doctor", "-data", dir, "-env", envFile)
	if code != 1 || !strings.Contains(out, "not readable as a database") || !strings.Contains(out, "reindex") {
		t.Fatalf("corrupt db: exit %d\n%s", code, out)
	}
}

func TestDoctorDefaultEnvPath(t *testing.T) {
	t.Setenv("INK_ENV_FILE", "/tmp/ink-env-test")
	if got := defaultEnvPath(); got != "/tmp/ink-env-test" {
		t.Errorf("defaultEnvPath = %q, want INK_ENV_FILE", got)
	}
	t.Setenv("INK_ENV_FILE", "")
	if got := defaultEnvPath(); got != "./.env" && got != "/run/ink/env" {
		t.Errorf("defaultEnvPath = %q, want ./.env or /run/ink/env", got)
	}
}

func TestSnapshotAndReindexBadDataDir(t *testing.T) {
	dir := t.TempDir()
	blocker := filepath.Join(dir, "file")
	if err := os.WriteFile(blocker, []byte("x"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	// snapshot: a data dir that is a file fails to open.
	code, _, errOut := run(t, "snapshot", "-data", blocker)
	if code != 1 || !strings.Contains(errOut, "ink: snapshot:") {
		t.Fatalf("snapshot exit %d, stderr %q", code, errOut)
	}
	// snapshot with an existing db: the db path is a directory, so Open fails.
	dbDir := t.TempDir()
	if err := os.MkdirAll(store.DBPath(dbDir), 0o750); err != nil {
		t.Fatalf("mkdir db dir: %v", err)
	}
	code, _, errOut = run(t, "snapshot", "-data", dbDir)
	if code != 1 || !strings.Contains(errOut, "ink: snapshot:") {
		t.Fatalf("snapshot over a directory exit %d, stderr %q", code, errOut)
	}
	// reindex on a data dir that is a file.
	code, _, errOut = run(t, "reindex", "-data", blocker)
	if code != 1 || !strings.Contains(errOut, "ink: reindex:") {
		t.Fatalf("reindex exit %d, stderr %q", code, errOut)
	}
	// reindex when the vault contains a path the rules refuse: a note path over 512 bytes (built from
	// three folders, since one filesystem name is capped at 255 bytes).
	long := strings.Repeat("d", 200) + "/" + strings.Repeat("e", 200) + "/" + strings.Repeat("f", 120) + ".md"
	if err := os.MkdirAll(filepath.Join(store.VaultDir(dbDir), filepath.Dir(long)), 0o750); err != nil {
		t.Fatalf("mkdir vault: %v", err)
	}
	if err := os.WriteFile(filepath.Join(store.VaultDir(dbDir), long), []byte("x"), 0o600); err != nil {
		t.Fatalf("write long path: %v", err)
	}
	code, _, errOut = run(t, "reindex", "-data", dbDir)
	if code != 1 || !strings.Contains(errOut, "ink: reindex:") {
		t.Fatalf("reindex with a bad path exit %d, stderr %q", code, errOut)
	}
}

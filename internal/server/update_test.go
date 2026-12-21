package server

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func newUpdateServer(t *testing.T, dir string) http.Handler {
	t.Helper()
	cfg := testConfig()
	cfg.UpdateDir = dir
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return New("r99.abc1234", log, testStatic(), cfg).Handler()
}

func writeMailbox(t *testing.T, dir, name, content string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", name, err)
	}
}

func decodeUpdate(t *testing.T, body []byte) updateState {
	t.Helper()
	var st updateState
	if err := json.Unmarshal(body, &st); err != nil {
		t.Fatalf("decode update state %q: %v", body, err)
	}
	return st
}

func TestUpdateGetHappy(t *testing.T) {
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "2026-12-21T20:34:19Z\n")
	writeMailbox(t, dir, "available.json", `{"current":"sha256:aa","latest":"sha256:bb","checked_at":"2026-12-21T20:30:00Z","update_available":true}`)
	writeMailbox(t, dir, "result", `{"status":"ok","detail":"updated","target":"sha256:bb","finished_at":"2026-12-21T20:34:28Z"}`)
	h := newUpdateServer(t, dir)

	rec := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	st := decodeUpdate(t, rec.Body.Bytes())
	if st.Build != "r99.abc1234" {
		t.Errorf("build = %q, want the version the server runs", st.Build)
	}
	if st.Updater != updaterInstalled {
		t.Errorf("updater = %q, want installed", st.Updater)
	}
	if st.Heartbeat != "2026-12-21T20:34:19Z" {
		t.Errorf("heartbeat = %q", st.Heartbeat)
	}
	if st.Requested || st.Check {
		t.Errorf("requested=%v check=%v, want both false", st.Requested, st.Check)
	}
	if !strings.Contains(string(st.Available), `"update_available":true`) {
		t.Errorf("available = %s", st.Available)
	}
	if !strings.Contains(string(st.Result), `"status":"ok"`) {
		t.Errorf("result = %s", st.Result)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
}

func TestUpdateGetSadNoUpdater(t *testing.T) {
	h := newUpdateServer(t, t.TempDir())
	rec := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	st := decodeUpdate(t, rec.Body.Bytes())
	if st.Updater != updaterMissing {
		t.Errorf("updater = %q, want not_installed", st.Updater)
	}
	if st.Heartbeat != "" || st.Available != nil || st.Result != nil {
		t.Errorf("absent files should be omitted: %+v", st)
	}
}

func TestUpdateGetSadBadFiles(t *testing.T) {
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "") // an empty heartbeat is not an installation
	writeMailbox(t, dir, "available.json", "{not json")
	writeMailbox(t, dir, "result", strings.Repeat("x", updateFileMaxBytes+10))
	h := newUpdateServer(t, dir)
	rec := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	st := decodeUpdate(t, rec.Body.Bytes())
	if st.Updater != updaterMissing {
		t.Errorf("updater = %q, want not_installed for an empty heartbeat", st.Updater)
	}
	if st.Available != nil || st.Result != nil {
		t.Errorf("malformed or oversized files must be omitted, got available=%s result=%s", st.Available, st.Result)
	}
}

func TestUpdateGetSadMissingDir(t *testing.T) {
	h := newUpdateServer(t, filepath.Join(t.TempDir(), "no-such-dir"))
	rec := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if st := decodeUpdate(t, rec.Body.Bytes()); st.Updater != updaterMissing {
		t.Errorf("updater = %q, want not_installed", st.Updater)
	}
}

func TestUpdatePostHappy(t *testing.T) {
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "2026-12-21T20:34:19Z\n")
	h := newUpdateServer(t, dir)

	rec := requestBody(t, h, http.MethodPost, "/api/update", []byte(`{"action":"update"}`), writeHeaders(nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"requested":"update"`) {
		t.Errorf("body = %s", rec.Body.String())
	}
	b, err := os.ReadFile(filepath.Join(dir, "requested"))
	if err != nil {
		t.Fatalf("requested file: %v", err)
	}
	if string(b) != "latest\n" {
		t.Errorf("requested = %q, want the word latest", b)
	}
	// No temp file is left behind by the atomic write.
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".ink-request-") {
			t.Errorf("leftover temp file %s", e.Name())
		}
	}
	// The GET now reports the pending request.
	get := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if st := decodeUpdate(t, get.Body.Bytes()); !st.Requested {
		t.Error("GET did not report the pending request")
	}

	check := requestBody(t, h, http.MethodPost, "/api/update", []byte(`{"action":"check"}`), writeHeaders(nil))
	if check.Code != http.StatusOK {
		t.Fatalf("check status = %d, want 200", check.Code)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "check")); err != nil || string(b) != "check\n" {
		t.Errorf("check file = %q, %v", b, err)
	}
}

func TestUpdatePostBad(t *testing.T) {
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "2026-12-21T20:34:19Z\n")
	h := newUpdateServer(t, dir)
	tests := []struct {
		name string
		body string
	}{
		{"bad empty body", ``},
		{"bad not json", `action=update`},
		{"bad unknown action", `{"action":"delete"}`},
		{"bad missing action", `{}`},
		{"bad extra field", `{"action":"update","image":"ghcr.io/evil/x@sha256:00"}`},
		{"bad trailing data", `{"action":"update"}{"action":"check"}`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rec := requestBody(t, h, http.MethodPost, "/api/update", []byte(tc.body), writeHeaders(nil))
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("status = %d, want 400 (%s)", rec.Code, rec.Body.String())
			}
			if !strings.Contains(rec.Body.String(), `"invalid"`) {
				t.Errorf("error code missing: %s", rec.Body.String())
			}
		})
	}
	if _, err := os.Stat(filepath.Join(dir, "requested")); !os.IsNotExist(err) {
		t.Error("a refused request must not write a mailbox file")
	}
	// Anything other than GET/POST is refused by the mux.
	rec := request(t, h, http.MethodDelete, "/api/update", "example.test", writeHeaders(nil))
	if rec.Code != http.StatusMethodNotAllowed {
		t.Errorf("DELETE status = %d, want 405", rec.Code)
	}
}

func TestUpdatePostSadNoUpdater(t *testing.T) {
	dir := t.TempDir()
	h := newUpdateServer(t, dir)
	rec := requestBody(t, h, http.MethodPost, "/api/update", []byte(`{"action":"update"}`), writeHeaders(nil))
	if rec.Code != http.StatusConflict {
		t.Fatalf("status = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"conflict"`) {
		t.Errorf("body = %s", rec.Body.String())
	}
	if _, err := os.Stat(filepath.Join(dir, "requested")); !os.IsNotExist(err) {
		t.Error("no request may be written when the updater is not installed")
	}
}

func TestUpdateGuards(t *testing.T) {
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "2026-12-21T20:34:19Z\n")
	h := newUpdateServer(t, dir)

	// No identity header: refused like every other /api route.
	if rec := request(t, h, http.MethodGet, "/api/update", "example.test", nil); rec.Code != http.StatusForbidden {
		t.Errorf("GET without identity = %d, want 403", rec.Code)
	}
	// State-changing request without an Origin, or with a foreign one: refused.
	if rec := requestBody(t, h, http.MethodPost, "/api/update", []byte(`{"action":"update"}`), authed()); rec.Code != http.StatusForbidden {
		t.Errorf("POST without Origin = %d, want 403", rec.Code)
	}
	foreign := map[string]string{"Tailscale-User-Login": testOwner, "Origin": "https://evil.example"}
	if rec := requestBody(t, h, http.MethodPost, "/api/update", []byte(`{"action":"update"}`), foreign); rec.Code != http.StatusForbidden {
		t.Errorf("POST with foreign Origin = %d, want 403", rec.Code)
	}
	// Foreign Host: refused.
	if rec := request(t, h, http.MethodGet, "/api/update", "evil.example", authed()); rec.Code != http.StatusMisdirectedRequest {
		t.Errorf("GET with foreign Host = %d, want 421", rec.Code)
	}
	if _, err := os.Stat(filepath.Join(dir, "requested")); !os.IsNotExist(err) {
		t.Error("a refused request must not write a mailbox file")
	}
}

func TestUpdateRoutesExistWithoutDataLayer(t *testing.T) {
	// The update screen has to work on the S1-shaped server too: the routes never need the database.
	cfg := testConfig()
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := New("r99.abc1234", log, testStatic(), cfg).Handler()
	rec := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

func TestUpdatePostSadWriteFails(t *testing.T) {
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "2026-12-21T20:34:19Z\n")
	h := newUpdateServer(t, dir)
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	rec := requestBody(t, h, http.MethodPost, "/api/update", []byte(`{"action":"update"}`), writeHeaders(nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500 (%s)", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"internal"`) {
		t.Errorf("body = %s", rec.Body.String())
	}
	if _, err := os.Stat(filepath.Join(dir, "requested")); !os.IsNotExist(err) {
		t.Error("a failed write must not leave a requested file")
	}
}

func TestWriteMailboxFileSad(t *testing.T) {
	srv := &Server{updateDir: ""}
	if err := srv.writeMailboxFile("requested", "latest\n"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("empty dir: err = %v, want ErrNotExist", err)
	}
	srv.updateDir = filepath.Join(t.TempDir(), "gone")
	if err := srv.writeMailboxFile("requested", "latest\n"); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("missing dir: err = %v, want ErrNotExist", err)
	}
	// A directory in the way of the rename fails the write and leaves no temp file behind.
	dir := t.TempDir()
	srv.updateDir = dir
	if err := os.Mkdir(filepath.Join(dir, "requested"), 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := srv.writeMailboxFile("requested", "latest\n"); err == nil {
		t.Error("rename onto a directory succeeded, want an error")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".ink-request-") {
			t.Errorf("temp file %s left behind after a failed rename", e.Name())
		}
	}
}

func TestUpdateGetSadUnreadableFile(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root reads a mode-0000 file")
	}
	dir := t.TempDir()
	writeMailbox(t, dir, "heartbeat", "2026-12-21T20:34:19Z\n")
	writeMailbox(t, dir, "result", `{"status":"ok"}`)
	if err := os.Chmod(filepath.Join(dir, "result"), 0o000); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(filepath.Join(dir, "result"), 0o600) })
	h := newUpdateServer(t, dir)
	rec := request(t, h, http.MethodGet, "/api/update", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if st := decodeUpdate(t, rec.Body.Bytes()); st.Result != nil {
		t.Errorf("an unreadable result must be omitted, got %s", st.Result)
	}
}

package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

// testStatic is a tiny stand-in for the built SvelteKit app: a shell and one hashed-looking asset.
func testStatic() fstest.MapFS {
	return fstest.MapFS{
		"index.html":    {Data: []byte("<!doctype html><title>Inky Letters</title><div id=svelte>Inky Letters shell</div>")},
		"_app/app.js":   {Data: []byte("console.log('ink')")},
		"favicon.svg":   {Data: []byte("<svg xmlns='http://www.w3.org/2000/svg'></svg>")},
		".gitkeep-test": {Data: []byte("")},
	}
}

func newTestHandler(version string, static fstest.MapFS) http.Handler {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return New(version, log, static).Handler()
}

func get(t *testing.T, h http.Handler, method, target string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), method, target, nil)
	h.ServeHTTP(rec, req)
	return rec
}

// TestHealthzHappy pins the contract: 200, JSON content type, exactly two fields, the injected version.
func TestHealthzHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := get(t, h, http.MethodGet, "/healthz")

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/json; charset=utf-8" {
		t.Errorf("Content-Type = %q, want application/json; charset=utf-8", ct)
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("body is not JSON: %v (%q)", err, rec.Body.String())
	}
	if len(got) != 2 {
		t.Errorf("healthz has %d fields, want exactly 2: %v", len(got), got)
	}
	if got["status"] != "ok" {
		t.Errorf("status field = %v, want ok", got["status"])
	}
	if got["version"] != "r12.abc1234" {
		t.Errorf("version field = %v, want r12.abc1234", got["version"])
	}
}

// TestHealthzBadMethod: only GET is routed; a POST is refused by the mux before the handler runs.
func TestHealthzBadMethod(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := get(t, h, http.MethodPost, "/healthz")

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
	}
	if strings.Contains(rec.Body.String(), `"status"`) {
		t.Errorf("405 body must not look like a health response: %q", rec.Body.String())
	}
}

// TestHealthzUnknownPathSad: an unknown route is a 404, never the health body.
func TestHealthzUnknownPathSad(t *testing.T) {
	h := newTestHandler("dev", nil)
	rec := get(t, h, http.MethodGet, "/api/nope/healthz")

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

// TestIndexHappy: / serves the built shell.
func TestIndexHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := get(t, h, http.MethodGet, "/")

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if !strings.Contains(rec.Body.String(), "Inky Letters shell") {
		t.Errorf("body = %q, want the shell", rec.Body.String())
	}
}

// TestStaticAssetHappy: a real file in the build is served as itself, not the shell.
func TestStaticAssetHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := get(t, h, http.MethodGet, "/_app/app.js")

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if !strings.Contains(rec.Body.String(), "console.log('ink')") {
		t.Errorf("body = %q, want the asset", rec.Body.String())
	}
}

// TestClientRouteFallbackHappy: a path that is not a file is a client-side route and gets the shell.
func TestClientRouteFallbackHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := get(t, h, http.MethodGet, "/note/a-note-that-does-not-exist-yet")

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if !strings.Contains(rec.Body.String(), "Inky Letters shell") {
		t.Errorf("body = %q, want the shell fallback", rec.Body.String())
	}
}

// TestIndexSadUnbuilt: with no shell in the embed directory (a fresh checkout), / is a 404, not a blank 200.
func TestIndexSadUnbuilt(t *testing.T) {
	h := newTestHandler("dev", fstest.MapFS{".gitkeep": {Data: []byte("")}})
	rec := get(t, h, http.MethodGet, "/")

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

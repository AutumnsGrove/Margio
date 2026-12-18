package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
)

func newTestHandler(version string) http.Handler {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return New(version, log).Handler()
}

// TestHealthzHappy pins the contract: 200, JSON content type, exactly two fields, the injected version.
func TestHealthzHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234")
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/healthz", nil)

	h.ServeHTTP(rec, req)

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
	h := newTestHandler("dev")
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/healthz", nil)

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "text/plain; charset=utf-8" {
		// Not the JSON health body: a refused request must not look like a successful health check.
		t.Errorf("Content-Type = %q, want the mux's text/plain 405", ct)
	}
}

// TestHealthzUnknownPathSad: an unknown route is a 404, never the health body and never a panic.
func TestHealthzUnknownPathSad(t *testing.T) {
	h := newTestHandler("dev")
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/does-not-exist", nil)

	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

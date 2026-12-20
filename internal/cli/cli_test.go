package cli

import (
	"bytes"
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func run(t *testing.T, args ...string) (code int, stdout, stderr string) {
	t.Helper()
	var out, err bytes.Buffer
	code = Run(context.Background(), args, &out, &err)
	return code, out.String(), err.String()
}

func TestVersionHappy(t *testing.T) {
	code, out, errOut := run(t, "version")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if strings.TrimSpace(out) == "" {
		t.Errorf("version printed nothing")
	}
}

func TestUnknownCommandBad(t *testing.T) {
	code, out, errOut := run(t, "sync-now")
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
	if out != "" {
		t.Errorf("stdout = %q, want empty for a bad command", out)
	}
	if !strings.Contains(errOut, "unknown command") {
		t.Errorf("stderr = %q, want an unknown-command message", errOut)
	}
}

func TestNoArgsSad(t *testing.T) {
	code, _, errOut := run(t)
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
	if !strings.Contains(errOut, "Usage:") {
		t.Errorf("stderr = %q, want usage text", errOut)
	}
}

func TestServeBadFlagSad(t *testing.T) {
	code, _, errOut := run(t, "serve", "-nope")
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
	if !strings.Contains(errOut, "flag provided but not defined") {
		t.Errorf("stderr = %q, want flag error", errOut)
	}
}

func TestServeMissingConfigSad(t *testing.T) {
	t.Setenv("INK_OWNER_LOGIN", "")
	code, _, errOut := run(t, "serve")
	if code != 1 {
		t.Fatalf("exit = %d, want 1", code)
	}
	if !strings.Contains(errOut, "INK_OWNER_LOGIN") {
		t.Errorf("stderr = %q, want an actionable config error", errOut)
	}
}

func TestHealthcheckHappy(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/healthz" {
			t.Errorf("path = %q, want /healthz", r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok","version":"r1.abc1234"}`))
	}))
	defer srv.Close()
	addr := strings.TrimPrefix(srv.URL, "http://")

	code, out, errOut := run(t, "healthcheck", "-addr", addr)
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "ok r1.abc1234") {
		t.Errorf("stdout = %q, want ok and version", out)
	}
}

func TestHealthcheckLoopbackRewriteHappy(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":"ok","version":"dev"}`))
	}))
	defer srv.Close()
	_, port, err := net.SplitHostPort(strings.TrimPrefix(srv.URL, "http://"))
	if err != nil {
		t.Fatalf("split server addr: %v", err)
	}
	// A container binds 0.0.0.0:8080; the probe must go to loopback.
	code, _, errOut := run(t, "healthcheck", "-addr", net.JoinHostPort("0.0.0.0", port))
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
}

func TestHealthcheckBad(t *testing.T) {
	tests := []struct {
		name   string
		status int
		body   string
	}{
		{"non-200", http.StatusServiceUnavailable, `{"status":"ok","version":"dev"}`},
		{"not json", http.StatusOK, `not json`},
		{"wrong fields", http.StatusOK, `{"status":"bad","version":"dev"}`},
		{"missing version", http.StatusOK, `{"status":"ok"}`},
		{"extra field", http.StatusOK, `{"status":"ok","version":"dev","extra":true}`},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(tc.status)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer srv.Close()
			addr := strings.TrimPrefix(srv.URL, "http://")
			code, _, errOut := run(t, "healthcheck", "-addr", addr)
			if code != 1 {
				t.Fatalf("exit = %d, want 1", code)
			}
			if errOut == "" {
				t.Error("healthcheck failure printed nothing to stderr")
			}
		})
	}
}

func TestHealthcheckSad(t *testing.T) {
	ln, err := (&net.ListenConfig{}).Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().String()
	_ = ln.Close()
	code, _, errOut := run(t, "healthcheck", "-addr", addr)
	if code != 1 {
		t.Fatalf("exit = %d, want 1", code)
	}
	if !strings.Contains(errOut, "healthcheck") {
		t.Errorf("stderr = %q, want healthcheck error", errOut)
	}
}

func TestHealthcheckBadAddrSad(t *testing.T) {
	code, _, errOut := run(t, "healthcheck", "-addr", "not-an-address")
	if code != 1 {
		t.Fatalf("exit = %d, want 1", code)
	}
	if !strings.Contains(errOut, "healthcheck") {
		t.Errorf("stderr = %q, want healthcheck error", errOut)
	}
}

func TestSnapshotHappy(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("INK_DATA_DIR", dir)
	code, out, errOut := run(t, "snapshot")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "no database") {
		t.Errorf("stdout = %q, want a no-op message", out)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read data dir: %v", err)
	}
	if len(entries) != 0 {
		t.Errorf("snapshot no-op created files: %v", entries)
	}
}

func TestSnapshotBadFlagBad(t *testing.T) {
	code, _, _ := run(t, "snapshot", "-nope")
	if code != 2 {
		t.Fatalf("exit = %d, want 2", code)
	}
}

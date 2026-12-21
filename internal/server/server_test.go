package server

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/AutumnsGrove/ink/internal/config"
)

const testOwner = "owner@example.test"

// testStatic is a tiny stand-in for the built SvelteKit app: a shell with an inline boot script and one
// hashed-looking asset.
func testStatic() fstest.MapFS {
	return fstest.MapFS{
		"index.html":            {Data: []byte("<!doctype html><title>Inky Letters</title><script>boot()</script><div id=svelte>Inky Letters shell</div>")},
		"_app/immutable/app.js": {Data: []byte("console.log('ink')")},
		"favicon.svg":           {Data: []byte("<svg xmlns='http://www.w3.org/2000/svg'></svg>")},
		"manifest.webmanifest":  {Data: []byte(`{"name":"Inky Letters"}`)},
		".gitkeep-test":         {Data: []byte("")},
	}
}

func testConfig() config.Config {
	return config.Config{
		Addr:           "127.0.0.1:8902",
		OwnerLogin:     testOwner,
		AllowedHosts:   []string{"example.test", "localhost:8902"},
		AllowedOrigins: []string{"https://example.test", "http://localhost:8902"},
		DataDir:        "./data",
		UpdateDir:      "./update-signal",
	}
}

func newTestHandler(version string, static fstest.MapFS) http.Handler {
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	return New(version, log, static, testConfig()).Handler()
}

func request(t *testing.T, h http.Handler, method, target, host string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), method, target, nil)
	if host == "" {
		host = "example.test"
	}
	req.Host = host
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	h.ServeHTTP(rec, req)
	return rec
}

func authed() map[string]string {
	return map[string]string{"Tailscale-User-Login": testOwner}
}

// TestHealthzHappy pins the contract: 200, JSON content type, exactly two fields, the injected version.
func TestHealthzHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/healthz", "evil.example", nil)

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

// TestHealthzBadMethod: only GET is routed; a POST is refused by the mux before the handler runs, even with
// a foreign Host and no identity header (health is exempt from every guard).
func TestHealthzBadMethod(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodPost, "/healthz", "evil.example", nil)

	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusMethodNotAllowed)
	}
	if strings.Contains(rec.Body.String(), `"status"`) {
		t.Errorf("405 body must not look like a health response: %q", rec.Body.String())
	}
}

// TestHealthzUnknownPathSad: an unknown route is a 404, never the health body, and still needs auth when it
// is not /healthz.
func TestHealthzUnknownPathSad(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/api/nope/healthz", "example.test", authed())
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
	rec = request(t, h, http.MethodGet, "/api/nope/healthz", "example.test", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status without identity = %d, want 403", rec.Code)
	}
}

// TestIndexHappy: / serves the built shell.
func TestIndexHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/", "example.test", authed())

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
	rec := request(t, h, http.MethodGet, "/_app/immutable/app.js", "example.test", authed())

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if !strings.Contains(rec.Body.String(), "console.log('ink')") {
		t.Errorf("body = %q, want the asset", rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "public, max-age=31536000, immutable" {
		t.Errorf("Cache-Control = %q, want immutable", cc)
	}
}

// TestManifestTypeHappy: Go has no built-in type for .webmanifest, so without a mapping the manifest goes out
// as text/plain and a browser that validates the type refuses to install the app.
func TestManifestTypeHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/manifest.webmanifest", "example.test", authed())

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/manifest+json" {
		t.Errorf("Content-Type = %q, want application/manifest+json", ct)
	}
	if !strings.Contains(rec.Body.String(), "Inky Letters") {
		t.Errorf("body = %q, want the manifest", rec.Body.String())
	}
}

// TestManifestTypeBadScope: the manifest type is for the manifest only; another file keeps its own type.
func TestManifestTypeBadScope(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/favicon.svg", "example.test", authed())

	if ct := rec.Header().Get("Content-Type"); strings.Contains(ct, "manifest") {
		t.Errorf("Content-Type = %q, the manifest type leaked onto another file", ct)
	}
}

// TestManifestTypeSadNeedsIdentity: the manifest is behind the identity lock like every static file.
func TestManifestTypeSadNeedsIdentity(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/manifest.webmanifest", "example.test", nil)

	if rec.Code != http.StatusForbidden {
		t.Errorf("status = %d, want %d", rec.Code, http.StatusForbidden)
	}
}

// TestClientRouteFallbackHappy: a path that is not a file is a client-side route and gets the shell.
func TestClientRouteFallbackHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/note/a-note-that-does-not-exist-yet", "example.test", authed())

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
	rec := request(t, h, http.MethodGet, "/", "example.test", authed())

	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusNotFound)
	}
}

func TestShellSecurityHeadersHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}

	sum := sha256.Sum256([]byte("boot()"))
	wantHash := "'sha256-" + base64.StdEncoding.EncodeToString(sum[:]) + "'"
	csp := rec.Header().Get("Content-Security-Policy")
	for _, want := range []string{
		"default-src 'self'",
		"script-src 'self' " + wantHash,
		"img-src 'self' blob: data: https:",
		"style-src 'self' 'unsafe-inline'",
		"font-src 'self' data:",
		"connect-src 'self'",
		"frame-ancestors 'none'",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
	} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP %q missing %q", csp, want)
		}
	}
	if strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
		t.Errorf("CSP allows inline scripts: %q", csp)
	}
	if strings.Contains(csp, "ws:") || strings.Contains(csp, "wss:") {
		t.Errorf("production CSP allows ws: %q", csp)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := rec.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Errorf("Referrer-Policy = %q, want no-referrer", got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-cache" {
		t.Errorf("shell Cache-Control = %q, want no-cache", got)
	}
	if rec.Header().Get("ETag") == "" {
		t.Error("shell response has no ETag validator")
	}
}

func TestShellETagHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	first := request(t, h, http.MethodGet, "/", "example.test", authed())
	etag := first.Header().Get("ETag")
	if etag == "" {
		t.Fatal("no ETag on first response")
	}
	headers := authed()
	headers["If-None-Match"] = etag
	second := request(t, h, http.MethodGet, "/", "example.test", headers)
	if second.Code != http.StatusNotModified {
		t.Fatalf("status with matching ETag = %d, want 304", second.Code)
	}
	if second.Body.Len() != 0 {
		t.Errorf("304 body = %q, want empty", second.Body.String())
	}
	headers["If-None-Match"] = `W/` + etag
	third := request(t, h, http.MethodGet, "/", "example.test", headers)
	if third.Code != http.StatusNotModified {
		t.Fatalf("status with weak ETag = %d, want 304", third.Code)
	}
}

func TestHealthzExemptHappy(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	rec := request(t, h, http.MethodGet, "/healthz", "evil.example", map[string]string{
		"Origin": "https://evil.example",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("/healthz status = %d, want 200 despite Host/Origin/identity", rec.Code)
	}
}

func TestAPIGuards(t *testing.T) {
	h := newTestHandler("dev", testStatic())

	tests := []struct {
		name    string
		method  string
		target  string
		host    string
		headers map[string]string
		want    int
	}{
		{"bad no identity", http.MethodGet, "/api/ping", "example.test", nil, http.StatusForbidden},
		{"bad wrong identity", http.MethodGet, "/api/ping", "example.test", map[string]string{"Tailscale-User-Login": "other@example.test"}, http.StatusForbidden},
		{"bad host", http.MethodGet, "/api/ping", "evil.example", authed(), http.StatusMisdirectedRequest},
		{"happy identity and host", http.MethodGet, "/api/ping", "example.test", authed(), http.StatusNotFound},
		{"happy api no-store", http.MethodGet, "/api/ping", "example.test", authed(), http.StatusNotFound},
		{"bad post no origin", http.MethodPost, "/api/ping", "example.test", authed(), http.StatusForbidden},
		{"bad post foreign origin", http.MethodPost, "/api/ping", "example.test", merge(authed(), "Origin", "https://evil.example"), http.StatusForbidden},
		{"happy post matching origin", http.MethodPost, "/api/ping", "example.test", merge(authed(), "Origin", "https://example.test"), http.StatusMethodNotAllowed},
		{"bad upgrade no origin", http.MethodGet, "/api/ping", "example.test", mergeHeaders(authed(), map[string]string{"Connection": "Upgrade", "Upgrade": "websocket"}), http.StatusForbidden},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rec := request(t, h, tc.method, tc.target, tc.host, tc.headers)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d (body %q)", rec.Code, tc.want, rec.Body.String())
			}
			if tc.target == "/api/ping" && tc.want == http.StatusNotFound && rec.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("API Cache-Control = %q, want no-store", rec.Header().Get("Cache-Control"))
			}
		})
	}
}

func TestBusyHappy(t *testing.T) {
	s := New("dev", slog.New(slog.NewTextHandler(io.Discard, nil)), testStatic(), testConfig())
	h := s.Handler()
	rec := request(t, h, http.MethodGet, "/api/busy", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := strings.TrimSpace(rec.Body.String()); got != `{"busy":false}` {
		t.Errorf("body = %q, want {\"busy\":false}", got)
	}
	s.inFlight.Add(1)
	rec = request(t, h, http.MethodGet, "/api/busy", "example.test", authed())
	if got := strings.TrimSpace(rec.Body.String()); got != `{"busy":true}` {
		t.Errorf("body while busy = %q, want {\"busy\":true}", got)
	}
	if rec := request(t, h, http.MethodGet, "/api/busy", "example.test", nil); rec.Code != http.StatusForbidden {
		t.Errorf("busy without identity = %d, want 403", rec.Code)
	}
}

func TestIngestGuards(t *testing.T) {
	h := newTestHandler("dev", testStatic())
	tests := []struct {
		name    string
		host    string
		headers map[string]string
		want    int
	}{
		{"happy no identity no origin", "example.test", nil, http.StatusMethodNotAllowed},
		{"happy matching origin", "example.test", map[string]string{"Origin": "https://example.test"}, http.StatusMethodNotAllowed},
		{"bad foreign origin", "example.test", map[string]string{"Origin": "https://evil.example"}, http.StatusForbidden},
		{"bad host", "evil.example", nil, http.StatusMisdirectedRequest},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rec := request(t, h, http.MethodPost, "/api/ingest", tc.host, tc.headers)
			if rec.Code != tc.want {
				t.Fatalf("status = %d, want %d (body %q)", rec.Code, tc.want, rec.Body.String())
			}
		})
	}
}

func merge(base map[string]string, key, value string) map[string]string {
	out := mergeHeaders(base, nil)
	out[key] = value
	return out
}

func mergeHeaders(a, b map[string]string) map[string]string {
	out := make(map[string]string, len(a)+len(b))
	for k, v := range a {
		out[k] = v
	}
	for k, v := range b {
		out[k] = v
	}
	return out
}

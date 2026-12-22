package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func gunzip(t *testing.T, rec *httptest.ResponseRecorder) []byte {
	t.Helper()
	zr, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatalf("not gzip: %v", err)
	}
	defer func() { _ = zr.Close() }()
	out, err := io.ReadAll(zr)
	if err != nil {
		t.Fatalf("gunzip: %v", err)
	}
	return out
}

func withGzip(base map[string]string) map[string]string {
	out := map[string]string{}
	for k, v := range base {
		out[k] = v
	}
	out["Accept-Encoding"] = "gzip, deflate, br"
	return out
}

// TestGzipAPIHappy: an API JSON body goes out gzipped when the client accepts it, still carrying the build
// and cache headers, and decompresses to the plain body.
func TestGzipAPIHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/api/busy", "example.test", withGzip(authed()))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("Content-Encoding = %q, want gzip", got)
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Errorf("Vary = %q, want Accept-Encoding", rec.Header().Get("Vary"))
	}
	if got := rec.Header().Get(BuildHeader); got != "r12.abc1234" {
		t.Errorf("%s = %q, want the build", BuildHeader, got)
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	if body := gunzip(t, rec); string(body) != "{\"busy\":false}\n" {
		t.Errorf("decompressed body = %q", body)
	}
}

// TestGzipAPIWithoutAccept: a client that does not ask gets identity bytes, still with Vary.
func TestGzipAPIWithoutAccept(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/api/busy", "example.test", authed())
	if got := rec.Header().Get("Content-Encoding"); got != "" {
		t.Errorf("Content-Encoding = %q, want none", got)
	}
	if !strings.Contains(rec.Header().Get("Vary"), "Accept-Encoding") {
		t.Errorf("Vary = %q, want Accept-Encoding", rec.Header().Get("Vary"))
	}
	if rec.Body.String() != "{\"busy\":false}\n" {
		t.Errorf("body = %q", rec.Body.String())
	}
}

// TestGzipAPIBadQZero: `gzip;q=0` is a refusal, not an acceptance.
func TestGzipAPIBadQZero(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	headers := authed()
	headers["Accept-Encoding"] = "gzip;q=0, identity"
	rec := request(t, h, http.MethodGet, "/api/busy", "example.test", headers)
	if got := rec.Header().Get("Content-Encoding"); got != "" {
		t.Errorf("Content-Encoding = %q, want none", got)
	}
}

// TestGzipHealthzSad: /healthz never changes shape, encoding or fields, even when gzip is offered.
func TestGzipHealthzSad(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/healthz", "evil.example", withGzip(nil))
	if got := rec.Header().Get("Content-Encoding"); got != "" {
		t.Errorf("/healthz Content-Encoding = %q, want none", got)
	}
	if got := rec.Header().Get("Vary"); got != "" {
		t.Errorf("/healthz Vary = %q, want none", got)
	}
	if rec.Body.String() != "{\"status\":\"ok\",\"version\":\"r12.abc1234\"}\n" {
		t.Errorf("/healthz body = %q", rec.Body.String())
	}
}

// TestGzipBlobNeverCompressed: attachment bytes are raw images and pass through untouched.
func TestGzipBlobNeverCompressed(t *testing.T) {
	h, _, _ := newDataServer(t)
	png := []byte("\x89PNG\r\n\x1a\n" + strings.Repeat("pixel", 500))
	sum := sha256.Sum256(png)
	hash := hex.EncodeToString(sum[:])
	put := requestBody(t, h, http.MethodPut, "/api/blobs/"+hash, png,
		writeHeaders(map[string]string{"Content-Type": "image/png"}))
	if put.Code != http.StatusOK {
		t.Fatalf("PUT blob = %d: %s", put.Code, put.Body.String())
	}
	rec := request(t, h, http.MethodGet, "/api/blobs/"+hash, "example.test", withGzip(authed()))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET blob = %d", rec.Code)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "" {
		t.Errorf("blob Content-Encoding = %q, want none", got)
	}
	if !bytes.Equal(rec.Body.Bytes(), png) {
		t.Errorf("blob bytes changed")
	}
	if ct := rec.Header().Get("Content-Type"); ct != "image/png" {
		t.Errorf("blob Content-Type = %q, want image/png", ct)
	}
}

// TestGzipShellHappy: the stamped shell gzips, keeps its ETag of the identity bytes, and a conditional
// request still answers 304 with no body and no encoding.
func TestGzipShellHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	plain := request(t, h, http.MethodGet, "/", "example.test", authed())
	etag := plain.Header().Get("ETag")
	if etag == "" {
		t.Fatal("shell has no ETag")
	}
	rec := request(t, h, http.MethodGet, "/", "example.test", withGzip(authed()))
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Fatalf("shell Content-Encoding = %q, want gzip", got)
	}
	if rec.Header().Get("ETag") != etag {
		t.Errorf("gzipped shell ETag = %q, want identity ETag %q", rec.Header().Get("ETag"), etag)
	}
	if body := string(gunzip(t, rec)); !strings.Contains(body, `<meta name="ink-shell-build" content="r12.abc1234">`) {
		t.Errorf("gunzipped shell is not stamped: %q", body)
	}

	headers := withGzip(authed())
	headers["If-None-Match"] = etag
	notMod := request(t, h, http.MethodGet, "/", "example.test", headers)
	if notMod.Code != http.StatusNotModified {
		t.Fatalf("conditional shell status = %d, want 304", notMod.Code)
	}
	if got := notMod.Header().Get("Content-Encoding"); got != "" {
		t.Errorf("304 Content-Encoding = %q, want none", got)
	}
	if notMod.Body.Len() != 0 {
		t.Errorf("304 carried %d body bytes", notMod.Body.Len())
	}
}

// TestGzipStaticAsset: a build asset gzips and keeps its immutable cache header.
func TestGzipStaticAsset(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/_app/immutable/app.js", "example.test", withGzip(authed()))
	if rec.Code != http.StatusOK {
		t.Fatalf("asset status = %d", rec.Code)
	}
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Errorf("asset Content-Encoding = %q, want gzip", got)
	}
	if got := rec.Header().Get("Cache-Control"); !strings.Contains(got, "immutable") {
		t.Errorf("asset Cache-Control = %q, want immutable", got)
	}
	if body := string(gunzip(t, rec)); body != "console.log('ink')" {
		t.Errorf("asset body = %q", body)
	}
}

// TestGzipNoteContent: note markdown from /api/contents gzips too, and decodes to the exact note.
func TestGzipNoteContent(t *testing.T) {
	h, _, _ := newDataServer(t)
	content := "# Today\n\n" + strings.Repeat("A line of a long note.\n\n", 40)
	_ = pushNote(t, h, "dev1", 1, "Notes/Long.md", content)
	hash := sha256.Sum256([]byte(content))
	hexHash := hex.EncodeToString(hash[:])
	rec := request(t, h, http.MethodGet, "/api/contents/"+hexHash, "example.test", withGzip(authed()))
	if rec.Code != http.StatusOK {
		t.Fatalf("contents status = %d: %s", rec.Code, rec.Body.String())
	}
	if got := rec.Header().Get("Content-Encoding"); got != "gzip" {
		t.Errorf("contents Content-Encoding = %q, want gzip", got)
	}
	if body := string(gunzip(t, rec)); body != content {
		t.Errorf("contents body mismatch: %d bytes, want %d", len(body), len(content))
	}
}

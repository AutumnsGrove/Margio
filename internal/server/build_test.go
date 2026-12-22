package server

import (
	"net/http"
	"strings"
	"testing"
)

// G10: the client and the server can be different builds. Every /api/* response names the build the server
// is serving, and the shell it serves is stamped with the same build, so an old cached shell can tell it is
// behind and offer a reload. /healthz keeps its exact two-field contract and gains no header.

func TestAPIBuildHeaderHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/api/busy", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get(BuildHeader); got != "r12.abc1234" {
		t.Errorf("%s = %q, want r12.abc1234", BuildHeader, got)
	}
}

func TestAPIBuildHeaderBadGuardsStillNameBuild(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/api/busy", "example.test", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("status without identity = %d, want 403", rec.Code)
	}
	if got := rec.Header().Get(BuildHeader); got != "r12.abc1234" {
		t.Errorf("%s on a refused API request = %q, want r12.abc1234", BuildHeader, got)
	}
}

func TestAPIBuildHeaderSadHealthzStaysClean(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	rec := request(t, h, http.MethodGet, "/healthz", "example.test", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	if got := rec.Header().Get(BuildHeader); got != "" {
		t.Errorf("/healthz %s = %q, want none", BuildHeader, got)
	}
}

func TestShellStampsBuildHappy(t *testing.T) {
	h := newTestHandler("r12.abc1234", testStatic())
	for _, target := range []string{"/", "/a/client/route"} {
		rec := request(t, h, http.MethodGet, target, "example.test", authed())
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", target, rec.Code)
		}
		if !strings.Contains(rec.Body.String(), `<meta name="ink-shell-build" content="r12.abc1234">`) {
			t.Errorf("%s body is not stamped with the build: %q", target, rec.Body.String())
		}
	}
}

func TestShellBuildETagBadVersionChangesShell(t *testing.T) {
	old := newTestHandler("r12.abc1234", testStatic())
	first := request(t, old, http.MethodGet, "/", "example.test", authed())
	oldETag := first.Header().Get("ETag")
	if oldETag == "" {
		t.Fatal("no ETag on the shell")
	}

	fresh := newTestHandler("r13.def5678", testStatic())
	headers := authed()
	headers["If-None-Match"] = oldETag
	rec := request(t, fresh, http.MethodGet, "/", "example.test", headers)
	if rec.Code != http.StatusOK {
		t.Fatalf("status with the old build's ETag = %d, want 200 (the stamped shell changed)", rec.Code)
	}
	if rec.Header().Get("ETag") == oldETag {
		t.Error("ETag did not change with the build, so a cached old shell would stay forever")
	}
	if !strings.Contains(rec.Body.String(), `content="r13.def5678"`) {
		t.Errorf("new shell is not stamped with the new build: %q", rec.Body.String())
	}
}

func TestShellStampBadVersionIsEscaped(t *testing.T) {
	h := newTestHandler(`r1"><script>alert(1)</script>`, testStatic())
	rec := request(t, h, http.MethodGet, "/", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	body := rec.Body.String()
	if strings.Contains(body, `r1"><script>`) {
		t.Errorf("the build string broke out of the meta tag: %q", body)
	}
	if !strings.Contains(body, `content="r1&#34;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"`) {
		t.Errorf("escaped build missing from the shell: %q", body)
	}
}

func TestShellStampSadNoHeadAppendsNotPrepend(t *testing.T) {
	static := testStatic()
	// A shell with no <head> (the minimal test fixture) must not have a meta placed before the doctype: a
	// browser would drop out of standards mode.
	h := newTestHandler("dev", static)
	rec := request(t, h, http.MethodGet, "/", "example.test", authed())
	body := rec.Body.String()
	if strings.HasPrefix(body, `<meta`) {
		t.Errorf("meta was prepended before the doctype: %q", body)
	}
	if !strings.HasSuffix(body, `<meta name="ink-shell-build" content="dev">`) {
		t.Errorf("shell not stamped at the end: %q", body)
	}
}

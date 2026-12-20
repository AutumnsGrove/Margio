package server

import (
	"crypto/subtle"
	"net/url"
	"strings"
)

// hostAllowed reports whether host (the Host header, normally host:port) is in the allowlist.
// The comparison is case-insensitive; surrounding whitespace is ignored.
func hostAllowed(host string, allowed map[string]struct{}) bool {
	host = strings.ToLower(strings.TrimSpace(host))
	if host == "" {
		return false
	}
	_, ok := allowed[host]
	return ok
}

// canonicalOrigin normalises a scheme://host[:port] origin. Anything with a path, query, fragment or
// userinfo is not an origin and is rejected.
func canonicalOrigin(raw string) (string, bool) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return "", false
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", false
	}
	if u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return "", false
	}
	return scheme + "://" + strings.ToLower(u.Host), true
}

// originAllowed compares the request Origin against the allowlist after canonicalising both.
func originAllowed(origin string, allowed map[string]struct{}) bool {
	canonical, ok := canonicalOrigin(origin)
	if !ok {
		return false
	}
	_, ok = allowed[canonical]
	return ok
}

// loginAllowed compares the Tailscale identity header with the configured owner in constant time.
func loginAllowed(got, want string) bool {
	if got == "" || want == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
}

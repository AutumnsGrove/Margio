package server

import (
	"strings"
	"testing"
)

func TestHostAllowed(t *testing.T) {
	allowed := map[string]struct{}{
		"localhost:8902":                  {},
		"127.0.0.1:8902":                  {},
		"lepotato.taild95077.ts.net:8902": {},
	}
	tests := []struct {
		name string
		host string
		want bool
	}{
		{"happy exact", "localhost:8902", true},
		{"happy case fold", "LOCALHOST:8902", true},
		{"happy surrounding spaces", " 127.0.0.1:8902 ", true},
		{"bad unknown", "evil.example", false},
		{"bad empty", "", false},
		{"bad suffix", "localhost:8902.evil", false},
		{"bad prefix", "evil.localhost:8902", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := hostAllowed(tc.host, allowed); got != tc.want {
				t.Errorf("hostAllowed(%q) = %v, want %v", tc.host, got, tc.want)
			}
		})
	}
}

func TestOriginAllowed(t *testing.T) {
	allowed := map[string]struct{}{
		"https://lepotato.taild95077.ts.net:8902": {},
		"http://localhost:8902":                   {},
	}
	tests := []struct {
		name   string
		origin string
		want   bool
	}{
		{"happy tailnet", "https://lepotato.taild95077.ts.net:8902", true},
		{"happy localhost", "http://localhost:8902", true},
		{"happy case fold", "HTTPS://LEPOTATO.TAILD95077.TS.NET:8902", true},
		{"bad foreign", "https://evil.example", false},
		{"bad null", "null", false},
		{"bad empty", "", false},
		{"bad path", "https://lepotato.taild95077.ts.net:8902/x", false},
		{"bad userinfo", "https://user@lepotato.taild95077.ts.net:8902", false},
		{"bad scheme", "ftp://lepotato.taild95077.ts.net:8902", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := originAllowed(tc.origin, allowed); got != tc.want {
				t.Errorf("originAllowed(%q) = %v, want %v", tc.origin, got, tc.want)
			}
		})
	}
}

func TestLoginAllowed(t *testing.T) {
	const owner = "owner@example.test"
	tests := []struct {
		name string
		got  string
		want string
		ok   bool
	}{
		{"happy exact", owner, owner, true},
		{"bad different", "other@example.test", owner, false},
		{"bad prefix", "owner@example.test.evil", owner, false},
		{"bad empty", "", owner, false},
		{"bad empty owner", owner, "", false},
		{"bad case", "Owner@example.test", owner, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := loginAllowed(tc.got, tc.want); got != tc.ok {
				t.Errorf("loginAllowed(%q, %q) = %v, want %v", tc.got, tc.want, got, tc.ok)
			}
		})
	}
}

func FuzzHostAllowed(f *testing.F) {
	for _, seed := range []string{"localhost:8902", "LOCALHOST:8902", "evil.example", "", " localhost:8902 ", "localhost:8902\x00"} {
		f.Add(seed)
	}
	allowed := map[string]struct{}{"localhost:8902": {}, "127.0.0.1:8902": {}}
	f.Fuzz(func(t *testing.T, host string) {
		if hostAllowed("", allowed) {
			t.Fatal("empty host allowed")
		}
		want := false
		if _, ok := allowed[strings.ToLower(strings.TrimSpace(host))]; ok {
			want = true
		}
		if got := hostAllowed(host, allowed); got != want {
			t.Fatalf("hostAllowed(%q) = %v, want %v", host, got, want)
		}
	})
}

func FuzzOriginAllowed(f *testing.F) {
	for _, seed := range []string{
		"https://lepotato.taild95077.ts.net:8902",
		"http://localhost:8902",
		"https://evil.example",
		"null",
		"",
		"https://user@lepotato.taild95077.ts.net:8902",
	} {
		f.Add(seed)
	}
	allowed := map[string]struct{}{"http://localhost:8902": {}}
	f.Fuzz(func(t *testing.T, origin string) {
		if originAllowed("", allowed) {
			t.Fatal("empty origin allowed")
		}
		if originAllowed("null", allowed) {
			t.Fatal("null origin allowed")
		}
		want := false
		if canonical, ok := canonicalOrigin(origin); ok {
			_, want = allowed[canonical]
		}
		if got := originAllowed(origin, allowed); got != want {
			t.Fatalf("originAllowed(%q) = %v, want %v", origin, got, want)
		}
	})
}

func FuzzLoginAllowed(f *testing.F) {
	for _, seed := range []string{"owner@example.test", "", "other", "owner@example.test\x00"} {
		f.Add(seed)
	}
	const owner = "owner@example.test"
	f.Fuzz(func(t *testing.T, got string) {
		if loginAllowed("", owner) {
			t.Fatal("empty login allowed")
		}
		if loginAllowed(owner, "") {
			t.Fatal("empty owner allowed")
		}
		if got != owner && loginAllowed(got, owner) {
			t.Fatalf("got %q accepted as owner", got)
		}
	})
}

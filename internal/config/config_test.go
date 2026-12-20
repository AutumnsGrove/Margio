package config

import (
	"reflect"
	"strings"
	"testing"
)

func lookup(values map[string]string) func(string) string {
	return func(key string) string { return values[key] }
}

func validEnv() map[string]string {
	return map[string]string{
		"INK_ADDR":            "127.0.0.1:8901",
		"INK_OWNER_LOGIN":     "owner@example.test",
		"INK_ALLOWED_HOSTS":   "localhost:8901, 127.0.0.1:8901,lepotato.taild95077.ts.net:8901",
		"INK_ALLOWED_ORIGINS": "https://lepotato.taild95077.ts.net:8901, http://localhost:8901",
		"INK_DATA_DIR":        "/data",
		"INK_UPDATE_DIR":      "/update-signal",
	}
}

func TestLoadHappy(t *testing.T) {
	cfg, err := Load(lookup(validEnv()))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Addr != "127.0.0.1:8901" {
		t.Errorf("Addr = %q", cfg.Addr)
	}
	if cfg.OwnerLogin != "owner@example.test" {
		t.Errorf("OwnerLogin = %q", cfg.OwnerLogin)
	}
	wantHosts := []string{"localhost:8901", "127.0.0.1:8901", "lepotato.taild95077.ts.net:8901"}
	if !reflect.DeepEqual(cfg.AllowedHosts, wantHosts) {
		t.Errorf("AllowedHosts = %v, want %v", cfg.AllowedHosts, wantHosts)
	}
	wantOrigins := []string{"https://lepotato.taild95077.ts.net:8901", "http://localhost:8901"}
	if !reflect.DeepEqual(cfg.AllowedOrigins, wantOrigins) {
		t.Errorf("AllowedOrigins = %v, want %v", cfg.AllowedOrigins, wantOrigins)
	}
	if cfg.DataDir != "/data" || cfg.UpdateDir != "/update-signal" {
		t.Errorf("dirs = %q, %q", cfg.DataDir, cfg.UpdateDir)
	}
}

func TestLoadDefaultsHappy(t *testing.T) {
	cfg, err := Load(lookup(map[string]string{
		"INK_OWNER_LOGIN":     "owner@example.test",
		"INK_ALLOWED_HOSTS":   "localhost:8901",
		"INK_ALLOWED_ORIGINS": "http://localhost:8901",
	}))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.Addr != DefaultAddr {
		t.Errorf("Addr = %q, want %q", cfg.Addr, DefaultAddr)
	}
	if cfg.DataDir != defaultDataDir || cfg.UpdateDir != defaultUpdateDir {
		t.Errorf("dirs = %q, %q", cfg.DataDir, cfg.UpdateDir)
	}
}

func TestLoadBad(t *testing.T) {
	tests := []struct {
		name string
		key  string
		val  string
	}{
		{"missing owner", "INK_OWNER_LOGIN", ""},
		{"placeholder owner", "INK_OWNER_LOGIN", "you@example.com"},
		{"whitespace owner", "INK_OWNER_LOGIN", "owner @example.test"},
		{"empty hosts", "INK_ALLOWED_HOSTS", "  ,  "},
		{"host with scheme", "INK_ALLOWED_HOSTS", "http://localhost:8901"},
		{"host with path", "INK_ALLOWED_HOSTS", "localhost:8901/x"},
		{"empty origins", "INK_ALLOWED_ORIGINS", " , "},
		{"origin without scheme", "INK_ALLOWED_ORIGINS", "localhost:8901"},
		{"origin ftp", "INK_ALLOWED_ORIGINS", "ftp://localhost:8901"},
		{"origin without host", "INK_ALLOWED_ORIGINS", "https://"},
		{"origin with path", "INK_ALLOWED_ORIGINS", "https://example.test/path"},
		{"bad addr", "INK_ADDR", "127.0.0.1"},
		{"bad addr port", "INK_ADDR", "127.0.0.1:notaport"},
		{"bad addr port range", "INK_ADDR", "127.0.0.1:70000"},
		{"bad data dir space", "INK_DATA_DIR", " /data "},
		{"bad update dir newline", "INK_UPDATE_DIR", "/update\n-signal"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			env := validEnv()
			env[tc.key] = tc.val
			if _, err := Load(lookup(env)); err == nil {
				t.Fatalf("Load accepted %s=%q", tc.key, tc.val)
			}
		})
	}
}

func TestLoadSadLookupNil(t *testing.T) {
	if _, err := Load(nil); err == nil {
		t.Fatal("Load(nil) succeeded")
	}
}

func TestLoadAllowsHostWithoutPort(t *testing.T) {
	env := validEnv()
	env["INK_ALLOWED_HOSTS"] = "ink.example.test,localhost"
	cfg, err := Load(lookup(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(cfg.AllowedHosts) != 2 || cfg.AllowedHosts[0] != "ink.example.test" {
		t.Fatalf("AllowedHosts = %v", cfg.AllowedHosts)
	}
}

func TestLoadTrimsEnv(t *testing.T) {
	env := validEnv()
	env["INK_OWNER_LOGIN"] = "  owner@example.test  "
	cfg, err := Load(lookup(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if strings.TrimSpace(cfg.OwnerLogin) != cfg.OwnerLogin {
		t.Errorf("OwnerLogin not trimmed: %q", cfg.OwnerLogin)
	}
}

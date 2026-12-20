// Package config loads and validates Inky Letters' environment configuration.
//
// Configuration is deliberately explicit: every runtime setting has a named INK_ variable, the container
// receives only the runtime subset, and .env carries the host-side values too (docs/BUILD.md S1, D49).
package config

import (
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"unicode"
)

const (
	// DefaultAddr is loopback only; tailscale serve is the only way in.
	DefaultAddr      = "127.0.0.1:8902"
	defaultDataDir   = "./data"
	defaultUpdateDir = "./update-signal"
)

// Config is the validated runtime configuration.
type Config struct {
	Addr           string
	OwnerLogin     string
	AllowedHosts   []string
	AllowedOrigins []string
	DataDir        string
	UpdateDir      string
}

// Load reads and validates configuration from lookup. It returns an error naming the first bad value, never
// echoing a secret value. A nil lookup is treated as an error rather than a silent empty environment.
func Load(lookup func(string) string) (Config, error) {
	if lookup == nil {
		return Config{}, errors.New("config: no environment lookup provided")
	}
	get := func(key, def string) string {
		if v := strings.TrimSpace(lookup(key)); v != "" {
			return v
		}
		return def
	}

	cfg := Config{
		Addr:      get("INK_ADDR", DefaultAddr),
		DataDir:   getRaw(lookup, "INK_DATA_DIR", defaultDataDir),
		UpdateDir: getRaw(lookup, "INK_UPDATE_DIR", defaultUpdateDir),
	}

	if err := validateAddr(cfg.Addr); err != nil {
		return Config{}, err
	}
	if err := validateDir("INK_DATA_DIR", cfg.DataDir); err != nil {
		return Config{}, err
	}
	if err := validateDir("INK_UPDATE_DIR", cfg.UpdateDir); err != nil {
		return Config{}, err
	}

	owner := get("INK_OWNER_LOGIN", "")
	if err := validateOwner(owner); err != nil {
		return Config{}, err
	}
	cfg.OwnerLogin = owner

	hosts, err := parseHosts(lookup("INK_ALLOWED_HOSTS"))
	if err != nil {
		return Config{}, err
	}
	cfg.AllowedHosts = hosts

	origins, err := parseOrigins(lookup("INK_ALLOWED_ORIGINS"))
	if err != nil {
		return Config{}, err
	}
	cfg.AllowedOrigins = origins
	return cfg, nil
}

func validateAddr(addr string) error {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("config: INK_ADDR must be host:port: %w", err)
	}
	if host == "" || strings.ContainsAny(host, " \t\r\n/\\") {
		return errors.New("config: INK_ADDR host is missing or invalid")
	}
	p, err := strconv.Atoi(port)
	if err != nil || p < 1 || p > 65535 {
		return errors.New("config: INK_ADDR port must be 1-65535")
	}
	return nil
}

func getRaw(lookup func(string) string, key, def string) string {
	if v := lookup(key); v != "" {
		return v
	}
	return def
}

func validateDir(name, dir string) error {
	if dir != strings.TrimSpace(dir) {
		return fmt.Errorf("config: %s has leading or trailing whitespace", name)
	}
	if strings.ContainsAny(dir, "\r\n\x00") {
		return fmt.Errorf("config: %s contains control characters", name)
	}
	return nil
}

func validateOwner(owner string) error {
	if owner == "" {
		return errors.New("config: INK_OWNER_LOGIN is required")
	}
	if owner == "you@example.com" {
		return errors.New("config: INK_OWNER_LOGIN is still the placeholder")
	}
	for _, r := range owner {
		if unicode.IsSpace(r) || unicode.IsControl(r) {
			return errors.New("config: INK_OWNER_LOGIN contains whitespace or control characters")
		}
	}
	return nil
}

func splitList(raw string) []string {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

func parseHosts(raw string) ([]string, error) {
	items := splitList(raw)
	if len(items) == 0 {
		return nil, errors.New("config: INK_ALLOWED_HOSTS must list at least one host")
	}
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		host := strings.ToLower(item)
		if strings.ContainsAny(host, " \t\r\n/\\@?#") || strings.Contains(host, "://") {
			return nil, fmt.Errorf("config: INK_ALLOWED_HOSTS has an invalid host %q", item)
		}
		if strings.Contains(host, ":") && !strings.HasPrefix(host, "[") {
			if h, p, err := net.SplitHostPort(host); err != nil || h == "" || p == "" {
				return nil, fmt.Errorf("config: INK_ALLOWED_HOSTS has an invalid host %q", item)
			}
		}
		if _, ok := seen[host]; ok {
			continue
		}
		seen[host] = struct{}{}
		out = append(out, host)
	}
	return out, nil
}

func parseOrigins(raw string) ([]string, error) {
	items := splitList(raw)
	if len(items) == 0 {
		return nil, errors.New("config: INK_ALLOWED_ORIGINS must list at least one origin")
	}
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		u, err := url.Parse(item)
		if err != nil {
			return nil, fmt.Errorf("config: INK_ALLOWED_ORIGINS has an invalid origin %q", item)
		}
		scheme := strings.ToLower(u.Scheme)
		if scheme != "http" && scheme != "https" {
			return nil, fmt.Errorf("config: INK_ALLOWED_ORIGINS origin %q must use http or https", item)
		}
		if u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
			return nil, fmt.Errorf("config: INK_ALLOWED_ORIGINS origin %q must be scheme://host[:port]", item)
		}
		origin := scheme + "://" + strings.ToLower(u.Host)
		if _, ok := seen[origin]; ok {
			continue
		}
		seen[origin] = struct{}{}
		out = append(out, origin)
	}
	return out, nil
}

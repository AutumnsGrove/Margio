// Package cli is the ink command line: argument parsing and exit codes, so cmd/ink/main.go stays a
// thin wrapper and every branch here is testable without a process.
package cli

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/AutumnsGrove/ink/internal/config"
	"github.com/AutumnsGrove/ink/internal/server"
	"github.com/AutumnsGrove/ink/internal/version"
	"github.com/AutumnsGrove/ink/internal/webui"
)

// DefaultAddr is loopback only on purpose: tailscale serve is the only way in (docs/STANDARDS.md).
const DefaultAddr = config.DefaultAddr

// Run executes the command named by args and returns the process exit code.
func Run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}

	switch args[0] {
	case "serve":
		return runServe(ctx, args[1:], stderr)
	case "healthcheck":
		return runHealthcheck(ctx, args[1:], stdout, stderr)
	case "snapshot":
		return runSnapshot(args[1:], stdout, stderr)
	case "version", "--version", "-version":
		fmt.Fprintln(stdout, version.Version)
		return 0
	case "help", "--help", "-help", "-h":
		usage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "ink: unknown command %q\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `ink - a markdown notebook with only the good parts

Usage:
  ink serve [-addr 127.0.0.1:8901]   run the server
  ink healthcheck [-addr host:port]  ask the local /healthz whether it is up
  ink snapshot                       snapshot the database (no-op until the data layer)
  ink version                        print the build string
  ink help                           show this text
`)
}

// runServe runs the HTTP server until ctx is cancelled. It takes no stdout because the server only logs.
func runServe(ctx context.Context, args []string, stderr io.Writer) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	addr := fs.String("addr", "", "loopback address to listen on (default from INK_ADDR)")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		fmt.Fprintf(stderr, "ink: serve: %v\n", err)
		return 1
	}
	if *addr != "" {
		cfg.Addr = *addr
	}

	log := slog.New(slog.NewTextHandler(stderr, nil))
	if err := server.New(version.Version, log, webui.Dist(), cfg).Run(ctx, cfg.Addr); err != nil {
		fmt.Fprintf(stderr, "ink: serve: %v\n", err)
		return 1
	}
	return 0
}

// healthcheck asks the loopback /healthz. It is the binary's own HEALTHCHECK in the distroless image, where
// there is no curl or shell.
func runHealthcheck(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("healthcheck", flag.ContinueOnError)
	fs.SetOutput(stderr)
	defaultAddr := strings.TrimSpace(os.Getenv("INK_ADDR"))
	if defaultAddr == "" {
		defaultAddr = DefaultAddr
	}
	addr := fs.String("addr", defaultAddr, "listen address to probe on loopback")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	ver, err := checkHealth(ctx, *addr)
	if err != nil {
		fmt.Fprintf(stderr, "ink: healthcheck: %v\n", err)
		return 1
	}
	fmt.Fprintf(stdout, "ok %s\n", ver)
	return 0
}

func checkHealth(ctx context.Context, addr string) (string, error) {
	target, err := loopbackHealthURL(addr)
	if err != nil {
		return "", err
	}
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, target, nil) // #nosec G704 -- target is a validated loopback URL
	if err != nil {
		return "", err
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Do(req) // #nosec G704 -- target is a validated loopback URL
	if err != nil {
		return "", err
	}
	defer func() { _ = resp.Body.Close() }()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<10))
	if err != nil {
		return "", err
	}
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("GET %s: status %d", target, resp.StatusCode)
	}
	var got map[string]any
	if err := json.Unmarshal(body, &got); err != nil {
		return "", errors.New("healthz body is not JSON")
	}
	if len(got) != 2 {
		return "", fmt.Errorf("healthz has %d fields, want 2", len(got))
	}
	status, _ := got["status"].(string)
	ver, _ := got["version"].(string)
	if status != "ok" || ver == "" {
		return "", errors.New("healthz did not report status ok with a version")
	}
	return ver, nil
}

// loopbackHealthURL turns a listen address into the local URL to probe. Wildcard binds and an empty host
// become 127.0.0.1; any non-loopback host is refused so the probe cannot be pointed at another machine.
func loopbackHealthURL(addr string) (string, error) {
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return "", fmt.Errorf("bad address %q: %w", addr, err)
	}
	host = strings.TrimSpace(host)
	switch host {
	case "", "0.0.0.0", "::", "localhost", "127.0.0.1", "::1":
		if host == "" || host == "0.0.0.0" || host == "::" {
			host = "127.0.0.1"
		}
	default:
		return "", fmt.Errorf("address %q is not loopback", addr)
	}
	return "http://" + net.JoinHostPort(host, port) + "/healthz", nil
}

// runSnapshot is deliberately a no-op in S1: there is no database to snapshot yet. S3 replaces this with
// VACUUM INTO. The watcher in S9 can already call it and succeed.
func runSnapshot(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("snapshot", flag.ContinueOnError)
	fs.SetOutput(stderr)
	if err := fs.Parse(args); err != nil {
		return 2
	}
	fmt.Fprintln(stdout, "snapshot: no database yet; nothing to snapshot")
	return 0
}

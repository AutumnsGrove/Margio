// Package cli is the margio command line: argument parsing and exit codes, so cmd/margio/main.go stays a
// thin wrapper and every branch here is testable without a process.
package cli

import (
	"context"
	"flag"
	"fmt"
	"io"
	"log/slog"

	"github.com/AutumnsGrove/margio/internal/server"
	"github.com/AutumnsGrove/margio/internal/version"
	"github.com/AutumnsGrove/margio/internal/webui"
)

// DefaultAddr is loopback only on purpose: tailscale serve is the only way in (docs/STANDARDS.md).
const DefaultAddr = "127.0.0.1:8901"

// Run executes the command named by args and returns the process exit code.
func Run(ctx context.Context, args []string, stdout, stderr io.Writer) int {
	if len(args) == 0 {
		usage(stderr)
		return 2
	}

	switch args[0] {
	case "serve":
		return runServe(ctx, args[1:], stderr)
	case "version", "--version", "-version":
		fmt.Fprintln(stdout, version.Version)
		return 0
	case "help", "--help", "-help", "-h":
		usage(stdout)
		return 0
	default:
		fmt.Fprintf(stderr, "margio: unknown command %q\n", args[0])
		usage(stderr)
		return 2
	}
}

func usage(w io.Writer) {
	fmt.Fprint(w, `margio — a markdown notebook with only the good parts

Usage:
  margio serve [-addr 127.0.0.1:8901]   run the server
  margio version                        print the build string
  margio help                           show this text
`)
}

// runServe runs the HTTP server until ctx is cancelled. It takes no stdout because the server only logs.
func runServe(ctx context.Context, args []string, stderr io.Writer) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	fs.SetOutput(stderr)
	addr := fs.String("addr", DefaultAddr, "loopback address to listen on")
	if err := fs.Parse(args); err != nil {
		return 2
	}

	log := slog.New(slog.NewTextHandler(stderr, nil))
	if err := server.New(version.Version, log, webui.Dist()).Run(ctx, *addr); err != nil {
		fmt.Fprintf(stderr, "margio: serve: %v\n", err)
		return 1
	}
	return 0
}

// Command margio is the notebook server and its command line.
package main

import (
	"context"
	"os"
	"os/signal"
	"syscall"

	"github.com/AutumnsGrove/margio/internal/cli"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(cli.Run(ctx, os.Args[1:], os.Stdout, os.Stderr))
}

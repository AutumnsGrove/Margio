// Command inkagent is the Mac mirror's sync agent: a thin main over internal/agent.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"

	"github.com/AutumnsGrove/ink/internal/agent"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "inkagent:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	fs := flag.NewFlagSet("inkagent", flag.ContinueOnError)
	configPath := fs.String("config", "", "path to config.json (default ~/.config/ink-agent/config.json)")
	serverFlag := fs.String("server", "", "ink server URL (overrides config)")
	folderFlag := fs.String("folder", "", "mirror folder (overrides config)")
	onceFlag := fs.Bool("once", false, "run one sync pass and exit")
	if err := fs.Parse(args); err != nil {
		return err
	}

	path := *configPath
	if path == "" {
		p, err := agent.DefaultConfigPath()
		if err != nil {
			return err
		}
		path = p
	}
	cfg, err := agent.LoadConfig(path)
	if err != nil {
		if !os.IsNotExist(err) {
			return err
		}
		cfg = agent.Config{}
	}
	if *serverFlag != "" {
		cfg.Server = *serverFlag
	}
	if *folderFlag != "" {
		cfg.Folder = *folderFlag
	}
	if cfg.DeviceName == "" {
		if host, err := os.Hostname(); err == nil {
			cfg.DeviceName = host
		} else {
			cfg.DeviceName = "Inky Letters Mac"
		}
	}
	if err := cfg.Validate(); err != nil {
		return fmt.Errorf("%w (run the installer or write %s)", err, path)
	}

	dir := filepath.Dir(path)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if *onceFlag {
		return agent.RunOnce(ctx, cfg, dir, os.Stdout)
	}
	return agent.RunDaemon(ctx, cfg, dir, os.Stdout)
}

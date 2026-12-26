package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

// ControlFile is the name of the command file the menu bar writes in the agent's config directory.
const ControlFile = "control"

// StatusFile is the name of the file the agent publishes its status into, read by the menu bar.
const StatusFile = "status.json"

func writeStatusFile(path string, st Status) error {
	data, err := json.Marshal(st)
	if err != nil {
		return fmt.Errorf("encode status: %w", err)
	}
	data = append(data, '\n')
	return writePrivateFile(path, data)
}

func readControl(path string) (string, bool) {
	data, err := os.ReadFile(path)
	if err != nil {
		return "", false
	}
	_ = os.Remove(path)
	return strings.TrimSpace(string(data)), true
}

func lockDir(dir string) (*os.File, error) {
	path := filepath.Join(dir, "agent.lock")
	// #nosec G304 -- path is inside the agent's own config directory created by New.
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open lock file: %w", err)
	}
	// #nosec G115 -- a unix file descriptor always fits in int.
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		_ = f.Close()
		return nil, errors.New("another ink agent is already running")
	}
	return f, nil
}

func unlockDir(f *os.File) {
	// #nosec G115 -- a unix file descriptor always fits in int.
	_ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN)
	_ = f.Close()
}

// RunOnce performs one sync pass (scan, push, pull) and writes the final status file. It takes the same
// single-instance lock as the daemon, so it cannot run beside a live agent.
func RunOnce(ctx context.Context, cfg Config, dir string, out io.Writer) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}
	lock, err := lockDir(dir)
	if err != nil {
		return err
	}
	defer unlockDir(lock)
	a, err := New(cfg, dir)
	if err != nil {
		return err
	}
	defer func() { _ = a.Close() }()
	rep, err := a.Sync(ctx)
	if err != nil {
		_ = writeStatusFile(filepath.Join(dir, StatusFile), a.Status())
		return err
	}
	_, _ = fmt.Fprintf(out, "synced: pushed %d, pulled %d, conflicts %d, failed %d, resynced %t\n",
		rep.Pushed, rep.Pulled, rep.Conflicts, rep.Failed, rep.Resynced)
	return writeStatusFile(filepath.Join(dir, StatusFile), a.Status())
}

// RunDaemon runs the mirror loop until ctx is cancelled or the menu bar writes "quit": it scans the
// folder on ScanInterval, polls the server on PollInterval, backs off 2 s to 60 s on failures, writes
// status.json on every state change and reads control commands (sync, pause, resume, clear-conflicts,
// quit) from the control file.
func RunDaemon(ctx context.Context, cfg Config, dir string, out io.Writer) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create config dir: %w", err)
	}
	lock, err := lockDir(dir)
	if err != nil {
		return err
	}
	defer unlockDir(lock)

	a, err := New(cfg, dir)
	if err != nil {
		return err
	}
	defer func() { _ = a.Close() }()

	statusPath := filepath.Join(dir, StatusFile)
	a.SetStatusHook(func(st Status) {
		if err := writeStatusFile(statusPath, st); err != nil {
			_, _ = fmt.Fprintf(out, "inkagent: status write failed: %v\n", err)
		}
	})
	if err := writeStatusFile(statusPath, a.Status()); err != nil {
		return err
	}

	scanEvery := cfg.ScanInterval()
	pollEvery := cfg.PollInterval()
	tick := 250 * time.Millisecond
	if scanEvery < tick {
		tick = scanEvery
	}
	ticker := time.NewTicker(tick)
	defer ticker.Stop()

	var (
		lastScan   time.Time
		lastPoll   time.Time
		nextRetry  time.Time
		attempt    int
		controlPth = filepath.Join(dir, ControlFile)
	)
	doSync := func() {
		if a.Status().Paused || ctx.Err() != nil {
			return
		}
		if now := time.Now(); now.Before(nextRetry) {
			return
		}
		rep, syncErr := a.Sync(ctx)
		if syncErr != nil {
			if ctx.Err() != nil {
				return
			}
			attempt++
			delay := 2 * time.Second
			for i := 1; i < attempt && delay < 60*time.Second; i++ {
				delay *= 2
			}
			if delay > 60*time.Second {
				delay = 60 * time.Second
			}
			nextRetry = time.Now().Add(delay)
			_, _ = fmt.Fprintf(out, "inkagent: sync failed: %v (retry in %s)\n", syncErr, delay)
			return
		}
		attempt = 0
		nextRetry = time.Time{}
		if rep.Pushed > 0 || rep.Pulled > 0 || rep.Conflicts > 0 || rep.Failed > 0 {
			_, _ = fmt.Fprintf(out, "inkagent: synced: pushed %d, pulled %d, conflicts %d, failed %d\n",
				rep.Pushed, rep.Pulled, rep.Conflicts, rep.Failed)
		}
	}

	_, _ = fmt.Fprintf(out, "inkagent: mirroring %s with %s\n", cfg.Folder, cfg.Server)
	for {
		select {
		case <-ctx.Done():
			if err := a.flush(); err != nil {
				return err
			}
			return nil
		case <-ticker.C:
		}
		if cmd, ok := readControl(controlPth); ok {
			switch cmd {
			case "quit":
				if err := a.flush(); err != nil {
					return err
				}
				return nil
			case "pause":
				a.SetPaused(true)
			case "resume":
				a.SetPaused(false)
			case "clear-conflicts":
				a.ClearConflicts()
			case "sync":
				attempt = 0
				nextRetry = time.Time{}
				doSync()
				lastScan = time.Now()
				lastPoll = time.Now()
			}
		}
		if a.Status().Paused {
			continue
		}
		if time.Since(lastScan) >= scanEvery {
			lastScan = time.Now()
			before := len(a.state.Outbox)
			if scanErr := a.scanLocal(); scanErr != nil {
				a.updateStatus(func(s *Status) {
					s.State = StatusError
					s.LastError = truncateError(scanErr)
				})
				_, _ = fmt.Fprintf(out, "inkagent: scan failed: %v\n", scanErr)
			} else if len(a.state.Outbox) != before {
				if n := len(a.state.Outbox); n > 0 {
					a.updateStatus(func(s *Status) {
						s.State = StatusUploading
						s.Uploading = n
						s.Message = fmt.Sprintf("Uploading %d %s", n, plural(n, "file"))
					})
				}
				doSync()
				lastPoll = time.Now()
			}
		}
		if time.Since(lastPoll) >= pollEvery {
			lastPoll = time.Now()
			doSync()
		}
	}
}

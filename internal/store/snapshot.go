package store

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Snapshot writes a consistent copy of the database to dest with VACUUM INTO (never by copying the live
// file, docs/STANDARDS.md): into a temp file beside dest, then renamed over it, so an existing snapshot is
// replaced atomically. The host watcher calls this through `ink snapshot` before every update.
func (s *Store) Snapshot(ctx context.Context, dest string) error {
	if dest == "" {
		return fmt.Errorf("store: snapshot destination is required")
	}
	if err := os.MkdirAll(filepath.Dir(dest), dirMode); err != nil {
		return fmt.Errorf("store: snapshot dir: %w", err)
	}
	tmp := dest + ".tmp"
	_ = os.Remove(tmp)
	// VACUUM INTO takes a filename expression; the path is ours (never user input), quoted for SQL.
	quoted := "'" + strings.ReplaceAll(tmp, "'", "''") + "'"
	// #nosec G202 -- VACUUM INTO takes a filename expression, not a bound parameter; the path is the
	// store's own data-dir path (never user input) and is SQL-quoted above.
	if _, err := s.writer.ExecContext(ctx, `VACUUM INTO `+quoted); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("store: vacuum into: %w", err)
	}
	if err := os.Chmod(tmp, envFileMode); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("store: chmod snapshot: %w", err)
	}
	if err := os.Rename(tmp, dest); err != nil {
		_ = os.Remove(tmp)
		return fmt.Errorf("store: move snapshot into place: %w", err)
	}
	return nil
}

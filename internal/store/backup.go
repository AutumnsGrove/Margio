package store

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"
)

// BackupHeartbeatName is the file the nightly backup writes under data/backups when a run succeeds.
const BackupHeartbeatName = "heartbeat"

// BackupHeartbeatStale is how old the nightly backup heartbeat may be before backups count as stopped.
const BackupHeartbeatStale = 48 * time.Hour

// BackupHeartbeatPath is the heartbeat file inside a data directory.
func BackupHeartbeatPath(dataDir string) string {
	return filepath.Join(BackupDir(dataDir), BackupHeartbeatName)
}

// BackupHeartbeat reports when the nightly backup last succeeded; ok is false when no heartbeat exists.
func BackupHeartbeat(dataDir string) (at time.Time, ok bool, err error) {
	info, err := os.Stat(BackupHeartbeatPath(dataDir))
	if errors.Is(err, os.ErrNotExist) {
		return time.Time{}, false, nil
	}
	if err != nil {
		return time.Time{}, false, fmt.Errorf("store: backup heartbeat: %w", err)
	}
	return info.ModTime(), true, nil
}

// BackupHeartbeat reports when this store's data directory last had a successful nightly backup.
func (s *Store) BackupHeartbeat() (time.Time, bool, error) {
	return BackupHeartbeat(s.dataDir)
}

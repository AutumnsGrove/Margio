package vault

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// tempPrefix marks in-progress atomic writes. The watcher ignores it and so does reindex.
const tempPrefix = ".ink-tmp-"

// Resolve turns a vault-relative path into an absolute one under dir, refusing anything that fails the
// path rules. It is the one place a path is joined to the vault directory, so the containment check
// cannot be forgotten at a call site.
func Resolve(dir, relPath string) (string, error) {
	if problem := PathProblem(relPath, false); problem != "" {
		return "", fmt.Errorf("vault: path %q is not allowed (%s)", relPath, problem)
	}
	abs := filepath.Join(dir, filepath.FromSlash(relPath))
	rel, err := filepath.Rel(dir, abs)
	if err != nil || rel == ".." || len(rel) >= 3 && rel[:3] == ".."+string(filepath.Separator) {
		return "", fmt.Errorf("vault: path %q escapes the vault", relPath)
	}
	return abs, nil
}

// AtomicWrite writes data to the vault-relative path: a temp file in the destination folder, fsynced,
// renamed over the target, then the folder fsynced. A reader sees the old bytes or the new bytes, never
// half of either; a failure leaves no temp file behind.
func AtomicWrite(dir, relPath string, data []byte) error {
	abs, err := Resolve(dir, relPath)
	if err != nil {
		return err
	}
	parent := filepath.Dir(abs)
	if mkErr := os.MkdirAll(parent, 0o750); mkErr != nil {
		return fmt.Errorf("vault: create folder: %w", mkErr)
	}
	tmp, err := os.CreateTemp(parent, tempPrefix+"*")
	if err != nil {
		return fmt.Errorf("vault: create temp file: %w", err)
	}
	tmpName := tmp.Name()
	cleanup := func() { _ = os.Remove(tmpName) }
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("vault: write: %w", err)
	}
	if err := tmp.Chmod(0o644); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("vault: chmod: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		cleanup()
		return fmt.Errorf("vault: sync: %w", err)
	}
	if err := tmp.Close(); err != nil {
		cleanup()
		return fmt.Errorf("vault: close: %w", err)
	}
	if err := os.Rename(tmpName, abs); err != nil {
		cleanup()
		return fmt.Errorf("vault: rename into place: %w", err)
	}
	if d, err := os.Open(parent); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

// Read returns the bytes at the vault-relative path.
func Read(dir, relPath string) ([]byte, error) {
	abs, err := Resolve(dir, relPath)
	if err != nil {
		return nil, err
	}
	return os.ReadFile(abs)
}

// Remove deletes the file at the vault-relative path. A file that is already gone is not an error:
// deletes are idempotent. Empty folders are left in place (folders are implicit in paths).
func Remove(dir, relPath string) error {
	abs, err := Resolve(dir, relPath)
	if err != nil {
		return err
	}
	if err := os.Remove(abs); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("vault: remove: %w", err)
	}
	return nil
}

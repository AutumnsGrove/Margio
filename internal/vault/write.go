package vault

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// tempPrefix marks in-progress atomic writes. The watcher ignores it and so does reindex.
const tempPrefix = ".ink-tmp-"

// openRoot opens the vault directory as an os.Root: every filesystem call made through it is confined to
// the vault at the OS level — no "..", no absolute path, no symlink escape — on top of the PathProblem
// rules checked first. That is the containment guarantee, not a string check a caller could forget.
func openRoot(dir string) (*os.Root, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("vault: open vault root: %w", err)
	}
	return root, nil
}

// tempName picks a fresh temp file name beside the target: a random suffix, so two writers never collide
// and O_EXCL can be trusted to catch the impossible case.
func tempName(parent string) (string, error) {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("vault: temp name: %w", err)
	}
	return filepath.Join(parent, tempPrefix+hex.EncodeToString(buf)), nil
}

// AtomicWrite writes data to the vault-relative path: a temp file in the destination folder, fsynced,
// renamed over the target, then the folder fsynced. A reader sees the old bytes or the new bytes, never
// half of either; a failure leaves no temp file behind.
func AtomicWrite(dir, relPath string, data []byte) error {
	if problem := PathProblem(relPath, false); problem != "" {
		return fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	root, err := openRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	name := filepath.FromSlash(relPath)
	parent := filepath.Dir(name)
	if mkErr := root.MkdirAll(parent, 0o750); mkErr != nil {
		return fmt.Errorf("vault: create folder: %w", mkErr)
	}
	tmpName, err := tempName(parent)
	if err != nil {
		return err
	}
	tmp, err := root.OpenFile(tmpName, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return fmt.Errorf("vault: create temp file: %w", err)
	}
	cleanup := func() { _ = root.Remove(tmpName) }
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
	if err := root.Rename(tmpName, name); err != nil {
		cleanup()
		return fmt.Errorf("vault: rename into place: %w", err)
	}
	if d, err := root.Open(parent); err == nil {
		_ = d.Sync()
		_ = d.Close()
	}
	return nil
}

// Read returns the bytes at the vault-relative path. A missing file returns an error matching
// os.ErrNotExist.
func Read(dir, relPath string) ([]byte, error) {
	if problem := PathProblem(relPath, false); problem != "" {
		return nil, fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	root, err := openRoot(dir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	return root.ReadFile(filepath.FromSlash(relPath))
}

// Remove deletes the file at the vault-relative path. A file that is already gone is not an error:
// deletes are idempotent. Empty folders are left in place (folders are implicit in paths).
func Remove(dir, relPath string) error {
	if problem := PathProblem(relPath, false); problem != "" {
		return fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	root, err := openRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	if err := root.Remove(filepath.FromSlash(relPath)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("vault: remove: %w", err)
	}
	return nil
}

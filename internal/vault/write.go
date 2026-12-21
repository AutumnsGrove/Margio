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

// ReadName reads a file by the name the filesystem reported it under, accepting a non-NFC name (the fs
// watcher and reindex normalise it themselves, D62). The name must still pass the structural rules.
func ReadName(dir, relPath string) ([]byte, error) {
	if problem := NameProblem(relPath, false); problem != "" {
		return nil, fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	root, err := openRoot(dir)
	if err != nil {
		return nil, err
	}
	defer func() { _ = root.Close() }()
	return root.ReadFile(filepath.FromSlash(relPath))
}

// Exists reports whether a name exists inside the vault, by the name as given (no normalisation).
func Exists(dir, relPath string) (bool, error) {
	if problem := NameProblem(relPath, false); problem != "" {
		return false, fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	root, err := openRoot(dir)
	if err != nil {
		return false, err
	}
	defer func() { _ = root.Close() }()
	if _, err := root.Lstat(filepath.FromSlash(relPath)); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("vault: stat: %w", err)
	}
	return true, nil
}

// SameFile reports whether two vault names refer to the same file. On a normalisation-insensitive
// filesystem (macOS) an NFD name and its NFC form are one file, not a collision; on Linux they are two.
func SameFile(dir, a, b string) (bool, error) {
	for _, name := range []string{a, b} {
		if problem := NameProblem(name, false); problem != "" {
			return false, fmt.Errorf("vault: path not allowed (%s)", problem)
		}
	}
	root, err := openRoot(dir)
	if err != nil {
		return false, err
	}
	defer func() { _ = root.Close() }()
	ai, errA := root.Lstat(filepath.FromSlash(a))
	bi, errB := root.Lstat(filepath.FromSlash(b))
	if errA != nil || errB != nil {
		if (errA != nil && !errors.Is(errA, os.ErrNotExist)) || (errB != nil && !errors.Is(errB, os.ErrNotExist)) {
			return false, fmt.Errorf("vault: stat: %w", errors.Join(errA, errB))
		}
		return false, nil
	}
	return os.SameFile(ai, bi), nil
}

// Rename renames a file inside the vault (used to bring an NFD name to its NFC form, D62). Both names must
// pass the structural rules; neither may leave the vault.
func Rename(dir, oldName, newName string) error {
	if problem := NameProblem(oldName, false); problem != "" {
		return fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	if problem := NameProblem(newName, false); problem != "" {
		return fmt.Errorf("vault: path not allowed (%s)", problem)
	}
	root, err := openRoot(dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	oldPath := filepath.FromSlash(oldName)
	newPath := filepath.FromSlash(newName)
	// A non-NFC folder component becomes a different folder in NFC (Café/ -> Café/ on Linux), so the
	// destination's parent may not exist yet: create it before renaming into it.
	newParent := filepath.Dir(newPath)
	if mkErr := root.MkdirAll(newParent, 0o750); mkErr != nil {
		return fmt.Errorf("vault: create folder: %w", mkErr)
	}
	if err := root.Rename(oldPath, newPath); err != nil {
		return fmt.Errorf("vault: rename: %w", err)
	}
	// Tidy up a now-empty source folder (folders are implicit in paths; Remove only removes an empty one).
	if oldParent := filepath.Dir(oldPath); oldParent != "." && oldParent != newParent {
		_ = root.Remove(oldParent)
	}
	return nil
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

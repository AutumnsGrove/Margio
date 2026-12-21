package store

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// ErrCollision refuses a vault change that would put two files on the same path: two names that normalise
// (NFC) or case-fold to one path (D62). The message names no path — a path is a title.
var ErrCollision = errors.New("store: two files normalise to the same path")

// ReindexResult summarises one rebuild from the vault directory.
type ReindexResult struct {
	Files      int   // markdown files found in the vault
	Tombstoned int   // live notes in the database that were no longer on disk
	Versions   int64 // version rows minted by this run
}

// Reindex rebuilds the database from the vault directory, which is the truth (docs/BUILD.md §8 S3):
// every .md file is applied with device "reindex" (content identical to the recorded head is a no-op, so
// a second run mints no versions and deleting ink.db then reindexing restores the same heads), live notes
// missing from the disk are tombstoned, and every link is re-resolved against the final set.
//
// It works in two passes so a non-NFC name (D62) can be brought to its NFC form without ever overwriting a
// note: the first pass collects every name and refuses any two that normalise or case-fold together, and
// only then does the second pass rename and apply.
func (s *Store) Reindex(ctx context.Context, eng *sync.Engine) (ReindexResult, error) {
	var res ReindexResult
	before, err := s.versionCount(ctx)
	if err != nil {
		return res, err
	}

	var names []string
	folds := make(map[string]string)
	// #nosec G122 -- the vault directory is operator-owned and every name is checked by NameProblem
	// before it is read or renamed; there is no untrusted symlink in the tree.
	err = filepath.WalkDir(s.vaultDir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			if path != s.vaultDir && strings.HasPrefix(d.Name(), ".") {
				return filepath.SkipDir
			}
			return nil
		}
		rel, relErr := filepath.Rel(s.vaultDir, path)
		if relErr != nil {
			return relErr
		}
		rel = filepath.ToSlash(rel)
		base := filepath.Base(rel)
		if strings.HasPrefix(base, ".") || !strings.HasSuffix(rel, ".md") {
			return nil
		}
		if problem := vault.NameProblem(rel, true); problem != "" {
			return fmt.Errorf("store: reindex: path refused (%s)", problem)
		}
		fold := vault.Fold(vault.Normalize(rel))
		if other, ok := folds[fold]; ok && other != rel {
			return ErrCollision
		}
		folds[fold] = rel
		names = append(names, rel)
		return nil
	})
	if err != nil {
		return res, fmt.Errorf("store: reindex: %w", err)
	}

	onDisk := make(map[string]struct{}, len(names))
	for _, rel := range names {
		norm := vault.Normalize(rel)
		if norm != rel {
			// Pass one proved nothing else normalises or folds to this path, so the rename cannot overwrite.
			if renErr := vault.Rename(s.vaultDir, rel, norm); renErr != nil {
				return res, fmt.Errorf("store: reindex: %w", renErr)
			}
			rel = norm
		}
		content, readErr := vault.Read(s.vaultDir, rel)
		if readErr != nil {
			return res, fmt.Errorf("store: reindex: %w", readErr)
		}
		if applyErr := eng.ApplyLocal(ctx, sync.DeviceReindex, rel, content, true); applyErr != nil {
			return res, applyErr
		}
		onDisk[rel] = struct{}{}
		res.Files++
	}

	live, err := s.liveNotePaths(ctx)
	if err != nil {
		return res, err
	}
	for _, path := range live {
		if _, ok := onDisk[path]; ok {
			continue
		}
		if applyErr := eng.ApplyLocal(ctx, sync.DeviceReindex, path, nil, false); applyErr != nil {
			return res, applyErr
		}
		res.Tombstoned++
	}
	if linkErr := s.ResolveAllLinks(ctx); linkErr != nil {
		return res, linkErr
	}
	after, err := s.versionCount(ctx)
	if err != nil {
		return res, err
	}
	res.Versions = after - before
	return res, nil
}

func (s *Store) versionCount(ctx context.Context) (int64, error) {
	var n int64
	if err := s.readers.QueryRowContext(ctx, `SELECT COUNT(*) FROM versions`).Scan(&n); err != nil {
		return 0, fmt.Errorf("store: version count: %w", err)
	}
	return n, nil
}

func (s *Store) liveNotePaths(ctx context.Context) ([]string, error) {
	rows, err := s.readers.QueryContext(ctx,
		`SELECT path FROM files WHERE deleted = 0 AND kind = 'note' ORDER BY path`)
	if err != nil {
		return nil, fmt.Errorf("store: live notes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// ReconcilePath applies one vault path's on-disk state as an fs change (D8): the file's bytes become a new
// fs version, or a missing file tombstones a live note. Content identical to the recorded head is a no-op,
// which is what keeps the app's own writes from echoing back as fs versions.
//
// raw is the name exactly as the filesystem reported it, so an NFD name (macOS writes those; Linux keeps
// them) is found, then brought to its NFC form (D62). A name that would collide with an existing note is
// refused and the file is left where it is — never renamed over another note and never silently ignored.
func (s *Store) ReconcilePath(ctx context.Context, eng *sync.Engine, raw string) error {
	if problem := vault.NameProblem(raw, true); problem != "" {
		return fmt.Errorf("%w: %s", sync.ErrInvalid, problem)
	}
	norm := vault.Normalize(raw)
	// The disk read is taken inside the writer transaction (D75): reading before the lock let a queued
	// watcher event for an update-then-move in one push resurrect the note at its old path.
	return eng.ApplyLocalSource(ctx, sync.DeviceFS, norm, func() ([]byte, bool, bool, error) {
		content, err := vault.ReadName(s.vaultDir, raw)
		if errors.Is(err, os.ErrNotExist) {
			// The file is gone under the name reported. It was indexed under its NFC name, so tombstone
			// that, unless the NFC name exists on disk too: then it is a different file and nothing is
			// deleted.
			if norm != raw {
				if exists, statErr := vault.Exists(s.vaultDir, norm); statErr == nil && exists {
					return nil, false, false, nil
				}
			}
			return nil, false, true, nil
		}
		if err != nil {
			return nil, false, false, err
		}
		if norm != raw {
			if colErr := s.ensureNoCollision(ctx, raw, norm); colErr != nil {
				return nil, false, false, colErr
			}
			if renErr := vault.Rename(s.vaultDir, raw, norm); renErr != nil {
				return nil, false, false, renErr
			}
		}
		return []byte(content), true, true, nil
	})
}

// ensureNoCollision refuses to bring raw to norm when norm already exists on disk as a different file, or a
// live note holds its case-folded path (D62). On a normalisation-insensitive filesystem raw and norm are
// the same file, which is not a collision.
func (s *Store) ensureNoCollision(ctx context.Context, raw, norm string) error {
	same, err := vault.SameFile(s.vaultDir, raw, norm)
	if err != nil {
		return err
	}
	if !same {
		exists, statErr := vault.Exists(s.vaultDir, norm)
		if statErr != nil {
			return statErr
		}
		if exists {
			return ErrCollision
		}
	}
	var other string
	if err := s.View(ctx, func(tx sync.Tx) error {
		f, foldErr := tx.FileFold(ctx, vault.Fold(norm))
		if foldErr != nil {
			return foldErr
		}
		if f != nil {
			other = f.Path
		}
		return nil
	}); err != nil {
		return err
	}
	if other != "" && other != norm {
		return ErrCollision
	}
	return nil
}

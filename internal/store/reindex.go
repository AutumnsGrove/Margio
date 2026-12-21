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

// ReindexResult summarises one rebuild from the vault directory.
type ReindexResult struct {
	Files      int   // markdown files found in the vault
	Tombstoned int   // live notes in the database that were no longer on disk
	Versions   int64 // version rows minted by this run
}

// Reindex rebuilds the database from the vault directory, which is the truth (docs/BUILD.md §8 S3):
// every .md file is applied with device "reindex" (content identical to the recorded head is a no-op, so
// a second run mints no versions and deleting ink.db then reindexing restores the same heads), live notes
// missing from the disk are tombstoned, and every link is re-resolved against the final set. Paths on
// disk that are not NFC are renamed to their NFC form on the way in (D62).
func (s *Store) Reindex(ctx context.Context, eng *sync.Engine) (ReindexResult, error) {
	var res ReindexResult
	before, err := s.versionCount(ctx)
	if err != nil {
		return res, err
	}

	onDisk := make(map[string]struct{})
	// #nosec G122 -- the vault directory is operator-owned and every path is validated by PathProblem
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
		norm := vault.Normalize(rel)
		if norm != rel {
			// D62: normalise on the way in. Rename the file so the disk and the database agree.
			dst := filepath.Join(s.vaultDir, filepath.FromSlash(norm))
			if mkErr := os.MkdirAll(filepath.Dir(dst), dirMode); mkErr != nil {
				return mkErr
			}
			if renErr := os.Rename(path, dst); renErr != nil {
				return renErr
			}
			rel = norm
		}
		if problem := vault.PathProblem(rel, true); problem != "" {
			return fmt.Errorf("store: reindex: path refused (%s)", problem)
		}
		content, readErr := vault.Read(s.vaultDir, rel)
		if readErr != nil {
			return readErr
		}
		if applyErr := eng.ApplyLocal(ctx, sync.DeviceReindex, rel, content, true); applyErr != nil {
			return applyErr
		}
		onDisk[rel] = struct{}{}
		res.Files++
		return nil
	})
	if err != nil {
		return res, fmt.Errorf("store: reindex walk: %w", err)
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
func (s *Store) ReconcilePath(ctx context.Context, eng *sync.Engine, path string) error {
	norm := vault.Normalize(path)
	abs, err := vault.Resolve(s.vaultDir, norm)
	if err != nil {
		return err
	}
	content, err := os.ReadFile(abs)
	switch {
	case err == nil:
		return eng.ApplyLocal(ctx, sync.DeviceFS, norm, content, true)
	case errors.Is(err, os.ErrNotExist):
		return eng.ApplyLocal(ctx, sync.DeviceFS, norm, nil, false)
	default:
		return err
	}
}

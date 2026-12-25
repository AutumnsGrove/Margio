package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// FileRef is one live vault file as the read-only lookup sees it: its path, kind and head hash.
type FileRef struct {
	Path string
	Kind string
	Hash string
}

// LiveFilesReadOnly lists every live file straight from the database. It opens one read-only
// connection (?mode=ro) and never creates, migrates or writes the database, so an attachments dry run
// still touches nothing on disk (D97, D101). A missing database is an empty vault.
func LiveFilesReadOnly(ctx context.Context, dataDir string) ([]FileRef, error) {
	dbPath := filepath.Join(dataDir, "ink.db")
	if _, err := os.Stat(dbPath); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, nil
		}
		return nil, fmt.Errorf("store: read-only files: %w", err)
	}
	db, err := sql.Open("sqlite", "file:"+dbPath+"?mode=ro")
	if err != nil {
		return nil, fmt.Errorf("store: read-only files: %w", err)
	}
	defer func() { _ = db.Close() }()
	rows, err := db.QueryContext(ctx, `SELECT path, kind, head_hash FROM files WHERE deleted = 0 ORDER BY path`)
	if err != nil {
		return nil, fmt.Errorf("store: read-only files: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []FileRef
	for rows.Next() {
		var f FileRef
		if scanErr := rows.Scan(&f.Path, &f.Kind, &f.Hash); scanErr != nil {
			return nil, fmt.Errorf("store: read-only files: %w", scanErr)
		}
		out = append(out, f)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("store: read-only files: %w", err)
	}
	return out, nil
}

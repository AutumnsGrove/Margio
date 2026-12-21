package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// PutBlob stores attachment bytes by their content hash: validated for type and size, written atomically
// under <data>/blobs/<hash>, and registered in the blobs table. It is idempotent by hash, so a retried
// upload of the same bytes is a no-op (docs/BUILD.md §4, PUT /api/blobs/{hash}).
func (s *Store) PutBlob(ctx context.Context, mediaType string, data []byte) (sync.Blob, error) {
	if !sync.ValidMediaType(mediaType) {
		return sync.Blob{}, fmt.Errorf("%w: media_type", sync.ErrInvalid)
	}
	if len(data) == 0 {
		return sync.Blob{}, fmt.Errorf("%w: empty blob", sync.ErrInvalid)
	}
	if len(data) > sync.MaxBlobBytes {
		return sync.Blob{}, fmt.Errorf("%w: blob", sync.ErrTooLarge)
	}
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	rel := BlobName + "/" + hash
	if err := vault.AtomicWrite(s.dataDir, rel, data); err != nil {
		return sync.Blob{}, fmt.Errorf("store: write blob: %w", err)
	}
	if _, err := s.writer.ExecContext(ctx, `
		INSERT INTO blobs(hash, size, media_type, path) VALUES (?, ?, ?, ?)
		ON CONFLICT(hash) DO NOTHING`,
		hash, len(data), mediaType, rel); err != nil {
		return sync.Blob{}, fmt.Errorf("store: register blob: %w", err)
	}
	return sync.Blob{Hash: hash, Size: int64(len(data)), MediaType: mediaType, Data: data}, nil
}

// BlobByHash returns a stored attachment's metadata and bytes, or sync.ErrNotFound.
func (s *Store) BlobByHash(ctx context.Context, hash string) (sync.Blob, error) {
	var (
		size      int64
		mediaType string
		rel       string
	)
	err := s.readers.QueryRowContext(ctx, `SELECT size, media_type, path FROM blobs WHERE hash = ?`, hash).
		Scan(&size, &mediaType, &rel)
	if errors.Is(err, sql.ErrNoRows) {
		return sync.Blob{}, fmt.Errorf("%w: blob", sync.ErrNotFound)
	}
	if err != nil {
		return sync.Blob{}, fmt.Errorf("store: blob: %w", err)
	}
	data, err := os.ReadFile(filepath.Join(s.dataDir, filepath.FromSlash(rel)))
	if err != nil {
		return sync.Blob{}, fmt.Errorf("store: read blob: %w", err)
	}
	return sync.Blob{Hash: hash, Size: size, MediaType: mediaType, Data: data}, nil
}

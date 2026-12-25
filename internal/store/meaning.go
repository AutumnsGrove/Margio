package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"sort"
	"strings"

	"github.com/AutumnsGrove/ink/internal/meaning"
	"github.com/AutumnsGrove/ink/internal/sync"
)

// EmbedNote is one live note the meaning job may chunk: its path, head hash and head content.
type EmbedNote struct {
	Path    string
	Hash    string
	Content string
}

// EmbeddingRow is one stored chunk vector. HeadHash is the note's head hash when the chunk was embedded;
// it is empty for the rows of a note that is only partly embedded (a backfill that stopped part-way), so
// those rows are kept for reuse but never match a live head in Related.
type EmbeddingRow struct {
	Path      string
	Chunk     int
	ChunkHash string
	HeadHash  string
	Model     string
	Dims      int
	Vector    []float32
}

// RelatedNote is one neighbour by meaning: a live note's path and its closest chunk's cosine to the
// anchor note.
type RelatedNote struct {
	Path  string  `json:"path"`
	Score float64 `json:"score"`
}

// relatedDefaultLimit and relatedMaxLimit bound GET /api/related.
const (
	relatedDefaultLimit = 3
	relatedMaxLimit     = 10
)

// LiveNotes returns every live note's path, head hash and head content, ordered by path: the input of
// the meaning job.
func (s *Store) LiveNotes(ctx context.Context) ([]EmbedNote, error) {
	rows, err := s.readers.QueryContext(ctx, `
		SELECT f.path, f.head_hash, c.bytes
		FROM files f JOIN note_contents c ON c.hash = f.head_hash
		WHERE f.deleted = 0 AND f.kind = 'note'
		ORDER BY f.path`)
	if err != nil {
		return nil, fmt.Errorf("store: live notes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []EmbedNote{}
	for rows.Next() {
		var n EmbedNote
		var content []byte
		if err := rows.Scan(&n.Path, &n.Hash, &content); err != nil {
			return nil, fmt.Errorf("store: live notes: %w", err)
		}
		n.Content = string(content)
		out = append(out, n)
	}
	return out, rows.Err()
}

// StoredVector is one chunk's stored vector, by chunk hash.
type StoredVector struct {
	Dims   int
	Vector []float32
}

// ChunkVectors returns every stored vector for model, by chunk hash: the job reuses them for chunks
// whose text did not change, so a rerun embeds (and pays for) only what is new.
func (s *Store) ChunkVectors(ctx context.Context, model string) (map[string]StoredVector, error) {
	rows, err := s.readers.QueryContext(ctx, `SELECT chunk_hash, dims, vector FROM embeddings WHERE model = ?`, model)
	if err != nil {
		return nil, fmt.Errorf("store: chunk vectors: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]StoredVector{}
	for rows.Next() {
		var (
			hash string
			dims int
			blob []byte
		)
		if err := rows.Scan(&hash, &dims, &blob); err != nil {
			return nil, fmt.Errorf("store: chunk vectors: %w", err)
		}
		v := meaning.Decode(blob)
		if len(v) != dims || dims <= 0 {
			continue
		}
		if _, seen := out[hash]; seen {
			continue
		}
		out[hash] = StoredVector{Dims: dims, Vector: v}
	}
	return out, rows.Err()
}

// EmbeddingHeads returns, for each path that has rows with model, the head hash those rows were
// embedded from. A note whose live head still equals this needs no write at all on a rerun.
func (s *Store) EmbeddingHeads(ctx context.Context, model string) (map[string]string, error) {
	rows, err := s.readers.QueryContext(ctx, `SELECT DISTINCT path, head_hash FROM embeddings WHERE model = ?`, model)
	if err != nil {
		return nil, fmt.Errorf("store: embedding heads: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var path, head string
		if err := rows.Scan(&path, &head); err != nil {
			return nil, fmt.Errorf("store: embedding heads: %w", err)
		}
		out[path] = head
	}
	return out, rows.Err()
}

// ModelDims reports the vector size stored for model, so a job refuses to mix dimensions in one index.
func (s *Store) ModelDims(ctx context.Context, model string) (int, bool, error) {
	var dims int
	err := s.readers.QueryRowContext(ctx, `SELECT dims FROM embeddings WHERE model = ? LIMIT 1`, model).Scan(&dims)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	if err != nil {
		return 0, false, fmt.Errorf("store: model dims: %w", err)
	}
	return dims, true, nil
}

// validateEmbeddingRow refuses a row that is not a whole vector, naming the field and never the note.
func validateEmbeddingRow(r EmbeddingRow) error {
	switch {
	case strings.TrimSpace(r.Path) == "":
		return fmt.Errorf("%w: embedding path", sync.ErrInvalid)
	case strings.TrimSpace(r.ChunkHash) == "":
		return fmt.Errorf("%w: embedding chunk hash", sync.ErrInvalid)
	case strings.TrimSpace(r.Model) == "":
		return fmt.Errorf("%w: embedding model", sync.ErrInvalid)
	case r.Chunk < 0:
		return fmt.Errorf("%w: embedding chunk index", sync.ErrInvalid)
	case r.Dims <= 0 || len(r.Vector) != r.Dims:
		return fmt.Errorf("%w: embedding dims (%d) do not match the vector (%d)", sync.ErrInvalid, r.Dims, len(r.Vector))
	}
	return nil
}

// ReplaceNoteEmbeddings writes the chunk rows of one or more notes in one serialized writer transaction,
// replacing whatever rows those paths held before: a note that shrank loses its old chunks. A refused
// row writes nothing at all. An empty HeadHash marks rows of an incomplete note: they are never treated
// as the note's current embedding.
func (s *Store) ReplaceNoteEmbeddings(ctx context.Context, rows []EmbeddingRow) error {
	if len(rows) == 0 {
		return nil
	}
	for _, r := range rows {
		if err := validateEmbeddingRow(r); err != nil {
			return fmt.Errorf("store: %w", err)
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	tx, err := s.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin embeddings: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	seen := map[string]bool{}
	for _, r := range rows {
		if !seen[r.Path] {
			seen[r.Path] = true
			if _, err := tx.ExecContext(ctx, `DELETE FROM embeddings WHERE path = ?`, r.Path); err != nil {
				return fmt.Errorf("store: clear embeddings: %w", err)
			}
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO embeddings(path, chunk, chunk_hash, head_hash, model, dims, vector)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			r.Path, r.Chunk, r.ChunkHash, r.HeadHash, r.Model, r.Dims, meaning.Encode(r.Vector)); err != nil {
			return fmt.Errorf("store: write embedding: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit embeddings: %w", err)
	}
	return nil
}

// DeletePathEmbeddings drops every stored chunk of one path (a note that was deleted or is no longer
// embeddable). Deleting a path that has none is not an error.
func (s *Store) DeletePathEmbeddings(ctx context.Context, path string) error {
	if _, err := s.writer.ExecContext(ctx, `DELETE FROM embeddings WHERE path = ?`, path); err != nil {
		return fmt.Errorf("store: delete embeddings: %w", err)
	}
	return nil
}

// Related returns the live notes closest in meaning to the note at path: for every other live note whose
// chunks were embedded from its current head hash with the anchor's model, the highest cosine between any
// of its chunks and any of the anchor's. Only positive similarity counts, so an empty index, an anchor
// with no vectors, or a note that changed since it was embedded all give an empty list rather than a
// wrong one. Rows are sorted by score (best first), then path, and capped at limit.
func (s *Store) Related(ctx context.Context, path string, limit int) ([]RelatedNote, error) {
	if limit <= 0 {
		limit = relatedDefaultLimit
	}
	if limit > relatedMaxLimit {
		limit = relatedMaxLimit
	}
	if strings.TrimSpace(path) == "" {
		return []RelatedNote{}, nil
	}
	anchorRows, err := s.readers.QueryContext(ctx, `
		SELECT e.model, e.vector
		FROM embeddings e JOIN files f ON f.path = e.path
		WHERE e.path = ? AND f.deleted = 0 AND f.head_hash = e.head_hash`, path)
	if err != nil {
		return nil, fmt.Errorf("store: related anchor: %w", err)
	}
	defer func() { _ = anchorRows.Close() }()
	anchors := map[string][][]float32{}
	for anchorRows.Next() {
		var model string
		var blob []byte
		if err := anchorRows.Scan(&model, &blob); err != nil {
			return nil, fmt.Errorf("store: related anchor: %w", err)
		}
		v := meaning.Decode(blob)
		if len(v) == 0 {
			continue
		}
		anchors[model] = append(anchors[model], v)
	}
	if err := anchorRows.Err(); err != nil {
		return nil, fmt.Errorf("store: related anchor: %w", err)
	}
	if len(anchors) == 0 {
		return []RelatedNote{}, nil
	}

	out := []RelatedNote{}
	for model, vecs := range anchors {
		rows, err := s.readers.QueryContext(ctx, `
			SELECT e.path, e.vector
			FROM embeddings e JOIN files f ON f.path = e.path
			WHERE e.model = ? AND e.path <> ? AND f.deleted = 0 AND f.head_hash = e.head_hash`, model, path)
		if err != nil {
			return nil, fmt.Errorf("store: related notes: %w", err)
		}
		best := map[string]float64{}
		for rows.Next() {
			var otherPath string
			var blob []byte
			if err := rows.Scan(&otherPath, &blob); err != nil {
				_ = rows.Close()
				return nil, fmt.Errorf("store: related notes: %w", err)
			}
			v := meaning.Decode(blob)
			if len(v) == 0 {
				continue
			}
			for _, a := range vecs {
				if score := meaning.Cosine(a, v); score > best[otherPath] {
					best[otherPath] = score
				}
			}
		}
		if err := rows.Err(); err != nil {
			_ = rows.Close()
			return nil, fmt.Errorf("store: related notes: %w", err)
		}
		_ = rows.Close()
		for otherPath, score := range best {
			if score > 0 {
				out = append(out, RelatedNote{Path: otherPath, Score: score})
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].Path < out[j].Path
	})
	if len(out) > limit {
		out = out[:limit]
	}
	return out, nil
}

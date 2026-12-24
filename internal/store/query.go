package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// NoteSummary is one row of GET /api/notes.
type NoteSummary struct {
	Path      string   `json:"path"`
	Hash      string   `json:"hash"`
	Size      int64    `json:"size"`
	UpdatedAt int64    `json:"updated_at"`
	Title     string   `json:"title"`
	Tags      []string `json:"tags"`
}

// Note is GET /api/notes/{path}: the live head and its content.
type Note struct {
	Path      string `json:"path"`
	Hash      string `json:"hash"`
	Size      int64  `json:"size"`
	UpdatedAt int64  `json:"updated_at"`
	Content   string `json:"content"`
}

// VersionRow is one row of GET /api/versions/{path}.
type VersionRow struct {
	ID         int64  `json:"id"`
	Hash       string `json:"hash"`
	Size       int64  `json:"size"`
	TS         int64  `json:"ts"`
	Device     string `json:"device"`
	Kind       string `json:"kind"`
	ParentHash string `json:"parent_hash"`
}

// StatusCounts is the data half of GET /api/status (the server adds its build version).
type StatusCounts struct {
	Notes         int
	Attachments   int
	HeadSeq       int64
	SchemaVersion int
}

// SearchResult is one row of GET /api/search.
type SearchResult struct {
	Path    string  `json:"path"`
	Title   string  `json:"title"`
	Snippet string  `json:"snippet"`
	Score   float64 `json:"score"`
}

// TagCount is one row of GET /api/tags.
type TagCount struct {
	Tag   string `json:"tag"`
	Count int    `json:"count"`
}

// LinkRow is one outgoing link of GET /api/links/{path}.
type LinkRow struct {
	DstRaw  string `json:"dst_raw"`
	DstPath string `json:"dst_path,omitempty"`
	Kind    string `json:"kind"`
}

// Backlink is one incoming link of GET /api/links/{path}.
type Backlink struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

// IndexLink is one raw outgoing link of GET /api/index/links.
type IndexLink struct {
	DstRaw string `json:"dst_raw"`
	Kind   string `json:"kind"`
}

// LinkIndexNote is one note row of GET /api/index/links: its aliases and raw links for the device-side
// link index (D89).
type LinkIndexNote struct {
	Path    string      `json:"path"`
	Aliases []string    `json:"aliases"`
	Links   []IndexLink `json:"links"`
}

// GraphNode and GraphEdge are the rows of GET /api/graph.
type GraphNode struct {
	Path   string   `json:"path"`
	Title  string   `json:"title"`
	Folder string   `json:"folder"`
	Tags   []string `json:"tags"`
}

// GraphEdge is one resolved link between two live notes.
type GraphEdge struct {
	Source string `json:"source"`
	Target string `json:"target"`
	Kind   string `json:"kind"`
}

const (
	defaultListLimit = 200
	maxListLimit     = 1000
)

func clampLimit(limit int) int {
	switch {
	case limit <= 0:
		return defaultListLimit
	case limit > maxListLimit:
		return maxListLimit
	default:
		return limit
	}
}

// ListNotes lists live notes ordered by path, optionally under a folder or carrying a tag, with keyset
// pagination on the path. nextCursor is "" when there are no more rows.
func (s *Store) ListNotes(ctx context.Context, folder, tag, cursor string, limit int) ([]NoteSummary, string, error) {
	limit = clampLimit(limit)
	var (
		where []string
		args  []any
	)
	where = append(where, `f.deleted = 0`, `f.kind = 'note'`)
	// _ink/ is the vault's app folder (D47, D75): its files sync, version and read by path, but they are
	// never listed as notes (the settings file and future app data).
	where = append(where, `substr(f.path, 1, 5) <> '_ink/'`)
	if folder != "" {
		where = append(where, `f.path LIKE ? ESCAPE '\'`)
		args = append(args, likeEscape(folder)+"/%")
	}
	if tag != "" {
		where = append(where, `EXISTS (SELECT 1 FROM tags t WHERE t.path = f.path AND t.tag = ?)`)
		args = append(args, strings.ToLower(tag))
	}
	if cursor != "" {
		where = append(where, `f.path > ?`)
		args = append(args, cursor)
	}
	args = append(args, limit+1)
	// The WHERE clauses are constant fragments chosen above; every value is a bound parameter.
	query := `SELECT f.path, f.head_hash, f.size, f.updated_at FROM files f WHERE ` + // #nosec G202 -- fragments are constants, values are bound
		strings.Join(where, " AND ") + ` ORDER BY f.path LIMIT ?`
	rows, err := s.readers.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, "", fmt.Errorf("store: list notes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	var out []NoteSummary
	for rows.Next() {
		var n NoteSummary
		if scanErr := rows.Scan(&n.Path, &n.Hash, &n.Size, &n.UpdatedAt); scanErr != nil {
			return nil, "", scanErr
		}
		n.Title = vault.Title(n.Path)
		out = append(out, n)
	}
	if err := rows.Err(); err != nil {
		return nil, "", err
	}
	next := ""
	if len(out) > limit {
		out = out[:limit]
		next = out[len(out)-1].Path
	}
	for i := range out {
		tags, tagErr := s.noteTags(ctx, out[i].Path)
		if tagErr != nil {
			return nil, "", tagErr
		}
		out[i].Tags = tags
	}
	if out == nil {
		out = []NoteSummary{}
	}
	return out, next, nil
}

func (s *Store) noteTags(ctx context.Context, path string) ([]string, error) {
	rows, err := s.readers.QueryContext(ctx, `SELECT tag FROM tags WHERE path = ? ORDER BY tag`, path)
	if err != nil {
		return nil, fmt.Errorf("store: note tags: %w", err)
	}
	defer func() { _ = rows.Close() }()
	tags := []string{}
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		tags = append(tags, t)
	}
	return tags, rows.Err()
}

// NoteByPath returns a live note's head and content, or sync.ErrNotFound for a missing or deleted note.
func (s *Store) NoteByPath(ctx context.Context, path string) (Note, error) {
	var n Note
	err := s.readers.QueryRowContext(ctx, `
		SELECT f.path, f.head_hash, f.size, f.updated_at, c.bytes
		FROM files f JOIN note_contents c ON c.hash = f.head_hash
		WHERE f.path = ? AND f.deleted = 0 AND f.kind = 'note'`, path).
		Scan(&n.Path, &n.Hash, &n.Size, &n.UpdatedAt, &n.Content)
	if errors.Is(err, sql.ErrNoRows) {
		return Note{}, fmt.Errorf("%w: note", sync.ErrNotFound)
	}
	if err != nil {
		return Note{}, fmt.Errorf("store: note by path: %w", err)
	}
	return n, nil
}

// Versions returns a path's history, newest first (D61's coalesced windows included).
func (s *Store) Versions(ctx context.Context, path string) ([]VersionRow, error) {
	var fileID int64
	err := s.readers.QueryRowContext(ctx, `SELECT id FROM files WHERE path = ?`, path).Scan(&fileID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("%w: path", sync.ErrNotFound)
	}
	if err != nil {
		return nil, fmt.Errorf("store: versions: %w", err)
	}
	rows, err := s.readers.QueryContext(ctx, `
		SELECT id, hash, size, ts, device, kind, COALESCE(parent_hash, '')
		FROM versions WHERE file_id = ? ORDER BY id DESC`, fileID)
	if err != nil {
		return nil, fmt.Errorf("store: versions: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []VersionRow{}
	for rows.Next() {
		var v VersionRow
		if scanErr := rows.Scan(&v.ID, &v.Hash, &v.Size, &v.TS, &v.Device, &v.Kind, &v.ParentHash); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, v)
	}
	return out, rows.Err()
}

// ftsQuery turns user input into an FTS5 query: each whitespace-separated term becomes a quoted phrase,
// so punctuation in the input can never be read as FTS5 syntax (implicit AND between terms).
func ftsQuery(q string) string {
	fields := strings.Fields(q)
	parts := make([]string, 0, len(fields))
	for _, f := range fields {
		f = strings.ReplaceAll(f, `"`, `""`)
		parts = append(parts, `"`+f+`"`)
	}
	return strings.Join(parts, " ")
}

// Search runs an FTS5 bm25 query over live notes, with snippet markers [..] around matches. score is
// SQLite's bm25 (more negative is a better match), in the order returned.
func (s *Store) Search(ctx context.Context, q, folder, tag string, limit int) ([]SearchResult, error) {
	limit = clampLimit(limit)
	match := ftsQuery(q)
	out := []SearchResult{}
	if match == "" {
		return out, nil
	}
	var (
		where = []string{`notes_fts MATCH ?`, `f.deleted = 0`, `f.kind = 'note'`}
		args  = []any{match}
	)
	if folder != "" {
		where = append(where, `f.path LIKE ? ESCAPE '\'`)
		args = append(args, likeEscape(folder)+"/%")
	}
	if tag != "" {
		where = append(where, `EXISTS (SELECT 1 FROM tags t WHERE t.path = f.path AND t.tag = ?)`)
		args = append(args, strings.ToLower(tag))
	}
	args = append(args, limit)
	// The WHERE clauses are constant fragments chosen above; every value is a bound parameter.
	query := `SELECT f.path, nf.title, snippet(notes_fts, 2, '[', ']', '...', 12), bm25(notes_fts) ` + // #nosec G202 -- fragments are constants, values are bound
		`FROM notes_fts nf JOIN files f ON f.id = nf.rowid WHERE ` + strings.Join(where, " AND ") +
		` ORDER BY bm25(notes_fts) LIMIT ?`
	rows, err := s.readers.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("store: search: %w", err)
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var r SearchResult
		if scanErr := rows.Scan(&r.Path, &r.Title, &r.Snippet, &r.Score); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// Tags returns every tag on a live note with its note count, most used first.
func (s *Store) Tags(ctx context.Context) ([]TagCount, error) {
	rows, err := s.readers.QueryContext(ctx, `
		SELECT t.tag, COUNT(*) FROM tags t
		JOIN files f ON f.path = t.path AND f.deleted = 0
		GROUP BY t.tag ORDER BY COUNT(*) DESC, t.tag`)
	if err != nil {
		return nil, fmt.Errorf("store: tags: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []TagCount{}
	for rows.Next() {
		var t TagCount
		if scanErr := rows.Scan(&t.Tag, &t.Count); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// Links returns a note's outgoing links and its backlinks from other live notes.
func (s *Store) Links(ctx context.Context, path string) ([]LinkRow, []Backlink, error) {
	outRows, err := s.readers.QueryContext(ctx, `
		SELECT dst_raw, COALESCE(dst_path, ''), kind FROM links
		WHERE src_path = ? ORDER BY dst_raw, kind`, path)
	if err != nil {
		return nil, nil, fmt.Errorf("store: links: %w", err)
	}
	defer func() { _ = outRows.Close() }()
	outgoing := []LinkRow{}
	for outRows.Next() {
		var l LinkRow
		if scanErr := outRows.Scan(&l.DstRaw, &l.DstPath, &l.Kind); scanErr != nil {
			return nil, nil, scanErr
		}
		outgoing = append(outgoing, l)
	}
	if err = outRows.Err(); err != nil {
		return nil, nil, err
	}
	inRows, err := s.readers.QueryContext(ctx, `
		SELECT DISTINCT l.src_path, l.kind FROM links l
		JOIN files f ON f.path = l.src_path AND f.deleted = 0
		WHERE l.dst_path = ? ORDER BY l.src_path, l.kind`, path)
	if err != nil {
		return nil, nil, fmt.Errorf("store: backlinks: %w", err)
	}
	defer func() { _ = inRows.Close() }()
	backlinks := []Backlink{}
	for inRows.Next() {
		var b Backlink
		if scanErr := inRows.Scan(&b.Path, &b.Kind); scanErr != nil {
			return nil, nil, scanErr
		}
		backlinks = append(backlinks, b)
	}
	return outgoing, backlinks, inRows.Err()
}

// Graph returns every live note as a node (with its tags) and every resolved link between live notes as
// an edge, sorted by path for deterministic output.
func (s *Store) Graph(ctx context.Context) ([]GraphNode, []GraphEdge, error) {
	rows, err := s.readers.QueryContext(ctx, `
		SELECT path FROM files WHERE deleted = 0 AND kind = 'note' ORDER BY path`)
	if err != nil {
		return nil, nil, fmt.Errorf("store: graph nodes: %w", err)
	}
	defer func() { _ = rows.Close() }()
	nodes := []GraphNode{}
	for rows.Next() {
		var p string
		if scanErr := rows.Scan(&p); scanErr != nil {
			return nil, nil, scanErr
		}
		nodes = append(nodes, GraphNode{Path: p, Title: vault.Title(p), Folder: vault.Folder(p)})
	}
	if err = rows.Err(); err != nil {
		return nil, nil, err
	}
	for i := range nodes {
		tags, tagErr := s.noteTags(ctx, nodes[i].Path)
		if tagErr != nil {
			return nil, nil, tagErr
		}
		nodes[i].Tags = tags
	}
	edgeRows, err := s.readers.QueryContext(ctx, `
		SELECT l.src_path, l.dst_path, l.kind FROM links l
		JOIN files sf ON sf.path = l.src_path AND sf.deleted = 0 AND sf.kind = 'note'
		JOIN files df ON df.path = l.dst_path AND df.deleted = 0 AND df.kind = 'note'
		ORDER BY l.src_path, l.dst_path, l.kind`)
	if err != nil {
		return nil, nil, fmt.Errorf("store: graph edges: %w", err)
	}
	defer func() { _ = edgeRows.Close() }()
	edges := []GraphEdge{}
	for edgeRows.Next() {
		var e GraphEdge
		if scanErr := edgeRows.Scan(&e.Source, &e.Target, &e.Kind); scanErr != nil {
			return nil, nil, scanErr
		}
		edges = append(edges, e)
	}
	return nodes, edges, edgeRows.Err()
}

// Status returns the counts and stamps GET /api/status reports.
func (s *Store) Status(ctx context.Context) (StatusCounts, error) {
	var st StatusCounts
	if err := s.readers.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE WHEN kind = 'note' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN kind = 'attachment' THEN 1 ELSE 0 END), 0)
		FROM files WHERE deleted = 0`).Scan(&st.Notes, &st.Attachments); err != nil {
		return StatusCounts{}, fmt.Errorf("store: status counts: %w", err)
	}
	if err := s.readers.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_log`).Scan(&st.HeadSeq); err != nil {
		return StatusCounts{}, fmt.Errorf("store: status head: %w", err)
	}
	version, err := s.SchemaVersion(ctx)
	if err != nil {
		return StatusCounts{}, err
	}
	st.SchemaVersion = version
	return st, nil
}

// LinkIndex returns every live note's aliases and raw links for the device-side link index (D89). Arrays
// are always [] (never null).
func (s *Store) LinkIndex(ctx context.Context) ([]LinkIndexNote, error) {
	rows, err := s.readers.QueryContext(ctx,
		`SELECT path FROM files WHERE deleted = 0 AND kind = 'note' ORDER BY path`)
	if err != nil {
		return nil, fmt.Errorf("store: link index notes: %w", err)
	}
	notes := []LinkIndexNote{}
	index := map[string]int{}
	for rows.Next() {
		var p string
		if scanErr := rows.Scan(&p); scanErr != nil {
			_ = rows.Close()
			return nil, scanErr
		}
		index[p] = len(notes)
		notes = append(notes, LinkIndexNote{Path: p, Aliases: []string{}, Links: []IndexLink{}})
	}
	if err = rows.Err(); err != nil {
		_ = rows.Close()
		return nil, err
	}
	_ = rows.Close()

	aliasRows, err := s.readers.QueryContext(ctx,
		`SELECT path, alias FROM note_aliases ORDER BY path, alias`)
	if err != nil {
		return nil, fmt.Errorf("store: link index aliases: %w", err)
	}
	for aliasRows.Next() {
		var p, alias string
		if scanErr := aliasRows.Scan(&p, &alias); scanErr != nil {
			_ = aliasRows.Close()
			return nil, scanErr
		}
		if i, ok := index[p]; ok {
			notes[i].Aliases = append(notes[i].Aliases, alias)
		}
	}
	if err = aliasRows.Err(); err != nil {
		_ = aliasRows.Close()
		return nil, err
	}
	_ = aliasRows.Close()

	linkRows, err := s.readers.QueryContext(ctx,
		`SELECT src_path, dst_raw, kind FROM links ORDER BY src_path, dst_raw, kind`)
	if err != nil {
		return nil, fmt.Errorf("store: link index links: %w", err)
	}
	for linkRows.Next() {
		var p, raw, kind string
		if scanErr := linkRows.Scan(&p, &raw, &kind); scanErr != nil {
			_ = linkRows.Close()
			return nil, scanErr
		}
		if i, ok := index[p]; ok {
			notes[i].Links = append(notes[i].Links, IndexLink{DstRaw: raw, Kind: kind})
		}
	}
	if err = linkRows.Err(); err != nil {
		_ = linkRows.Close()
		return nil, err
	}
	_ = linkRows.Close()
	return notes, nil
}

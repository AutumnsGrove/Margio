package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// clearIndex removes a path's derived rows: its FTS row (keyed by files.id), its outgoing links and its
// tags. A tombstoned or deleted note keeps its history but nothing in the index.
func (t *txn) clearIndex(ctx context.Context, fileID int64, path string) error {
	if _, err := t.tx.ExecContext(ctx, `DELETE FROM notes_fts WHERE rowid = ?`, fileID); err != nil {
		return err
	}
	if _, err := t.tx.ExecContext(ctx, `DELETE FROM links WHERE src_path = ?`, path); err != nil {
		return err
	}
	if _, err := t.tx.ExecContext(ctx, `DELETE FROM tags WHERE path = ?`, path); err != nil {
		return err
	}
	return nil
}

// reindexNote rebuilds one note's derived rows from its content: FTS (title and body without
// frontmatter), outgoing links with their resolved targets, and tags. It is deterministic, so a reindex
// reproduces the same rows.
func (t *txn) reindexNote(ctx context.Context, fileID int64, path, content string) error {
	if err := t.clearIndex(ctx, fileID, path); err != nil {
		return err
	}
	parsed := vault.Parse(content)
	if _, err := t.tx.ExecContext(ctx,
		`INSERT INTO notes_fts(rowid, path, title, body) VALUES (?, ?, ?, ?)`,
		fileID, path, vault.Title(path), parsed.Body); err != nil {
		return err
	}
	for _, l := range parsed.Links {
		dst, err := t.resolveLink(ctx, path, l)
		if err != nil {
			return err
		}
		if _, err := t.tx.ExecContext(ctx,
			`INSERT INTO links(src_path, dst_raw, dst_path, kind) VALUES (?, ?, ?, ?)`,
			path, l.DstRaw, nullablePtr(dst), l.Kind); err != nil {
			return err
		}
	}
	for _, tag := range parsed.Tags {
		if _, err := t.tx.ExecContext(ctx,
			`INSERT INTO tags(path, tag) VALUES (?, ?) ON CONFLICT(path, tag) DO NOTHING`, path, tag); err != nil {
			return err
		}
	}
	return nil
}

// resolveLink resolves one link from srcPath against the live files, following D10's rule in its S3 form:
// a path (with or without .md) resolves exactly; a bare name resolves by basename, case-insensitively,
// preferring the same folder, then the shortest path, then lexicographic order. Nil means dangling.
func (t *txn) resolveLink(ctx context.Context, srcPath string, l vault.Link) (*string, error) {
	target1 := vault.Fold(vault.Normalize(l.DstRaw))
	if target1 == "" {
		return nil, nil
	}
	target2 := target1 + ".md"
	rows, err := t.tx.QueryContext(ctx, `
		SELECT path FROM files
		WHERE deleted = 0 AND (
			path_fold = ?1 OR path_fold = ?2 OR
			path_fold LIKE ?3 ESCAPE '\' OR path_fold LIKE ?4 ESCAPE '\'
		)`,
		target1, target2,
		"%/"+likeEscape(target1), "%/"+likeEscape(target2))
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var candidates []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			return nil, err
		}
		fold := vault.Fold(p)
		base := fold
		if i := strings.LastIndex(fold, "/"); i >= 0 {
			base = fold[i+1:]
		}
		if fold == target1 || fold == target2 || base == target1 || base == target2 {
			candidates = append(candidates, p)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(candidates) == 0 {
		return nil, nil
	}
	best := candidates[0]
	for _, c := range candidates[1:] {
		if betterLink(srcPath, target1, target2, c, best) {
			best = c
		}
	}
	return &best, nil
}

// betterLink ranks two link candidates: exact path first, then the same folder as the source, then the
// shortest path, then lexicographic order (deterministic, D10).
func betterLink(srcPath, target1, target2, a, b string) bool {
	exact := func(p string) bool {
		fold := vault.Fold(p)
		return fold == target1 || fold == target2
	}
	switch {
	case exact(a) != exact(b):
		return exact(a)
	case vault.Folder(a) != vault.Folder(b):
		return vault.Folder(a) == vault.Folder(srcPath)
	case len(a) != len(b):
		return len(a) < len(b)
	default:
		return a < b
	}
}

// resolveAllLinks re-resolves every stored link against the current live files. It runs after a note is
// created, deleted or re-created and at the end of reindex, because those are the moments a link target
// can appear or vanish. (S5 owns incremental resolution and the full link syntax.)
func (t *txn) resolveAllLinks(ctx context.Context) error {
	rows, err := t.tx.QueryContext(ctx, `SELECT rowid, src_path, dst_raw, kind FROM links`)
	if err != nil {
		return err
	}
	type row struct {
		id     int64
		src    string
		dstRaw string
		kind   string
	}
	var all []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.id, &r.src, &r.dstRaw, &r.kind); err != nil {
			_ = rows.Close()
			return err
		}
		all = append(all, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	for i := range all {
		dst, err := t.resolveLink(ctx, all[i].src, vault.Link{DstRaw: all[i].dstRaw, Kind: all[i].kind})
		if err != nil {
			return err
		}
		if _, err := t.tx.ExecContext(ctx, `UPDATE links SET dst_path = ? WHERE rowid = ?`,
			nullablePtr(dst), all[i].id); err != nil {
			return err
		}
	}
	return nil
}

// ResolveAllLinks re-resolves every stored link against the current live files, on the writer.
func (s *Store) ResolveAllLinks(ctx context.Context) error {
	return s.Update(ctx, func(tx sync.Tx) error {
		t, ok := tx.(*txn)
		if !ok {
			return errors.New("store: unexpected transaction type")
		}
		return t.resolveAllLinks(ctx)
	})
}

func nullablePtr(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}

func likeEscape(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

// oldDeleted reports whether a file row is currently a tombstone, for callers that need to know whether a
// write is a create, a delete or an update.
func (t *txn) oldDeleted(ctx context.Context, fileID int64) (bool, error) {
	var deleted int
	err := t.tx.QueryRowContext(ctx, `SELECT deleted FROM files WHERE id = ?`, fileID).Scan(&deleted)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return deleted != 0, nil
}

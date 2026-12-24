package store

import (
	"context"
	"errors"
	"strings"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// clearIndex removes a path's derived rows: its FTS row (keyed by files.id), its outgoing links, its
// tags and its aliases. A tombstoned or deleted note keeps its history but nothing in the index.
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
	_, err := t.tx.ExecContext(ctx, `DELETE FROM note_aliases WHERE path = ?`, path)
	return err
}

// reindexNote rebuilds one note's derived rows from its content: FTS (title and body without
// frontmatter), outgoing links with their resolved targets, tags and aliases. It is deterministic, so a
// reindex reproduces the same rows.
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
	for _, tag := range parsed.Tags {
		if _, err := t.tx.ExecContext(ctx,
			`INSERT INTO tags(path, tag) VALUES (?, ?) ON CONFLICT(path, tag) DO NOTHING`, path, tag); err != nil {
			return err
		}
	}
	for _, alias := range parsed.Aliases {
		fold := vault.Fold(vault.Normalize(alias))
		if fold == "" {
			continue
		}
		if _, err := t.tx.ExecContext(ctx,
			`INSERT INTO note_aliases(path, alias, alias_fold) VALUES (?, ?, ?) ON CONFLICT(path, alias_fold) DO NOTHING`,
			path, alias, fold); err != nil {
			return err
		}
	}
	resolver, err := t.linkResolver(ctx)
	if err != nil {
		return err
	}
	for _, l := range parsed.Links {
		dst := resolver.Resolve(path, l.DstRaw)
		if _, err := t.tx.ExecContext(ctx,
			`INSERT INTO links(src_path, dst_raw, dst_path, kind) VALUES (?, ?, ?, ?)`,
			path, l.DstRaw, nullIfEmpty(dst), l.Kind); err != nil {
			return err
		}
	}
	return nil
}

// linkResolver loads the live files and their indexed aliases once and indexes them for link resolution
// (D89). Batches resolve in memory instead of running a LIKE scan per link (the D80 slowness).
func (t *txn) linkResolver(ctx context.Context) (*vault.LinkResolver, error) {
	rows, err := t.tx.QueryContext(ctx, `SELECT path, kind FROM files WHERE deleted = 0 ORDER BY path`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	targets := []vault.FileTarget{}
	index := make(map[string]int)
	for rows.Next() {
		var f vault.FileTarget
		if scanErr := rows.Scan(&f.Path, &f.Kind); scanErr != nil {
			return nil, scanErr
		}
		index[f.Path] = len(targets)
		targets = append(targets, f)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	aliasRows, err := t.tx.QueryContext(ctx, `SELECT path, alias_fold FROM note_aliases`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = aliasRows.Close() }()
	for aliasRows.Next() {
		var path, alias string
		if scanErr := aliasRows.Scan(&path, &alias); scanErr != nil {
			return nil, scanErr
		}
		if i, ok := index[path]; ok {
			targets[i].Aliases = append(targets[i].Aliases, alias)
		}
	}
	if err = aliasRows.Err(); err != nil {
		return nil, err
	}
	return vault.NewLinkResolver(targets), nil
}

// resolveAllLinks re-resolves every stored link against the current live files and aliases. It runs
// after a note is created, deleted, re-created, moved or changes its aliases. It loads the live snapshot
// once and updates only rows whose resolved target changed.
func (t *txn) resolveAllLinks(ctx context.Context) error {
	resolver, err := t.linkResolver(ctx)
	if err != nil {
		return err
	}
	rows, err := t.tx.QueryContext(ctx,
		`SELECT rowid, src_path, dst_raw, COALESCE(dst_path, '') FROM links`)
	if err != nil {
		return err
	}
	type row struct {
		id     int64
		src    string
		dstRaw string
		dst    string
	}
	var all []row
	for rows.Next() {
		var r row
		if scanErr := rows.Scan(&r.id, &r.src, &r.dstRaw, &r.dst); scanErr != nil {
			_ = rows.Close()
			return scanErr
		}
		all = append(all, r)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()
	for _, r := range all {
		resolved := resolver.Resolve(r.src, r.dstRaw)
		if resolved == r.dst {
			continue
		}
		if _, err := t.tx.ExecContext(ctx, `UPDATE links SET dst_path = ? WHERE rowid = ?`,
			nullIfEmpty(resolved), r.id); err != nil {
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

func nullIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func likeEscape(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

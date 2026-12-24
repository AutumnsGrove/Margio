package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// coalesceWindowMS is D61's window: consecutive updates by one device to one path inside five minutes
// replace the previous version row's head in place.
const coalesceWindowMS = 5 * 60 * 1000

// txn is the sync.Tx implementation over one database transaction. It also keeps the vault directory and
// the derived index in step with the files table: a note write lands on disk and in FTS5/links/tags inside
// the same transaction that records the version and the log row.
type txn struct {
	tx    *sql.Tx
	s     *Store
	write bool
	// undos holds the vault file changes made during this transaction so a rollback can put the
	// directory back exactly as it was (the database and the directory must not disagree).
	undos []func() error
}

// rollbackFiles reverses every vault file change this transaction made. It runs when the transaction
// function returns an error or the commit fails.
func (t *txn) rollbackFiles() {
	for i := len(t.undos) - 1; i >= 0; i-- {
		_ = t.undos[i]()
	}
	t.undos = nil
}

// rememberFile records how to restore the vault file at path before this transaction changes it.
func (t *txn) rememberFile(path string) error {
	prev, err := vault.Read(t.s.vaultDir, path)
	switch {
	case err == nil:
		cp := append([]byte(nil), prev...)
		t.undos = append(t.undos, func() error { return vault.AtomicWrite(t.s.vaultDir, path, cp) })
	case errors.Is(err, os.ErrNotExist):
		t.undos = append(t.undos, func() error { return vault.Remove(t.s.vaultDir, path) })
	default:
		return err
	}
	return nil
}

func (t *txn) Epoch(context.Context) (string, error) { return t.s.epoch, nil }

func (t *txn) HeadSeq(ctx context.Context) (int64, error) {
	var seq int64
	err := t.tx.QueryRowContext(ctx, `SELECT COALESCE(MAX(seq), 0) FROM sync_log`).Scan(&seq)
	return seq, err
}

const fileColumns = `id, path, kind, head_hash, size, created_at, updated_at, deleted`

func scanFile(sc interface{ Scan(...any) error }) (*sync.File, error) {
	var (
		f       sync.File
		deleted int
	)
	if err := sc.Scan(&f.ID, &f.Path, &f.Kind, &f.HeadHash, &f.Size, &f.CreatedAt, &f.UpdatedAt, &deleted); err != nil {
		return nil, err
	}
	f.Deleted = deleted != 0
	return &f, nil
}

func (t *txn) File(ctx context.Context, path string) (*sync.File, error) {
	row := t.tx.QueryRowContext(ctx, `SELECT `+fileColumns+` FROM files WHERE path = ?`, path)
	f, err := scanFile(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: file: %w", err)
	}
	return f, nil
}

// FileFold returns the live file whose case-folded path equals fold, or nil (D62).
func (t *txn) FileFold(ctx context.Context, fold string) (*sync.File, error) {
	row := t.tx.QueryRowContext(ctx,
		`SELECT `+fileColumns+` FROM files WHERE path_fold = ? AND deleted = 0`, fold)
	f, err := scanFile(row)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: file fold: %w", err)
	}
	return f, nil
}

func (t *txn) NoteContent(ctx context.Context, hash string) (string, error) {
	var bytes []byte
	err := t.tx.QueryRowContext(ctx, `SELECT bytes FROM note_contents WHERE hash = ?`, hash).Scan(&bytes)
	if errors.Is(err, sql.ErrNoRows) {
		return "", fmt.Errorf("%w: note content", sync.ErrNotFound)
	}
	if err != nil {
		return "", fmt.Errorf("store: note content: %w", err)
	}
	return string(bytes), nil
}

func (t *txn) Blob(ctx context.Context, hash string) (sync.Blob, error) {
	var (
		size      int64
		mediaType string
		rel       string
	)
	err := t.tx.QueryRowContext(ctx, `SELECT size, media_type, path FROM blobs WHERE hash = ?`, hash).
		Scan(&size, &mediaType, &rel)
	if errors.Is(err, sql.ErrNoRows) {
		return sync.Blob{}, fmt.Errorf("%w: blob", sync.ErrNotFound)
	}
	if err != nil {
		return sync.Blob{}, fmt.Errorf("store: blob: %w", err)
	}
	data, err := os.ReadFile(filepath.Join(t.s.dataDir, filepath.FromSlash(rel)))
	if err != nil {
		return sync.Blob{}, fmt.Errorf("store: read blob %s: %w", hash, err)
	}
	return sync.Blob{Hash: hash, Size: size, MediaType: mediaType, Data: data}, nil
}

func (t *txn) Mutation(ctx context.Context, device string, id int64) (*sync.Result, error) {
	var raw string
	err := t.tx.QueryRowContext(ctx,
		`SELECT result_json FROM mutations WHERE device = ? AND mutation_id = ?`, device, id).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("store: mutation: %w", err)
	}
	var res sync.Result
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		return nil, fmt.Errorf("store: mutation result: %w", err)
	}
	return &res, nil
}

func (t *txn) LastMutationID(ctx context.Context, device string) (int64, error) {
	var last int64
	err := t.tx.QueryRowContext(ctx, `SELECT last_mutation_id FROM devices WHERE id = ?`, device).Scan(&last)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, fmt.Errorf("store: last mutation id: %w", err)
	}
	return last, nil
}

func (t *txn) TouchDevice(ctx context.Context, device sync.Device, ts int64) error {
	_, err := t.tx.ExecContext(ctx, `
		INSERT INTO devices(id, name, last_seen_at, last_mutation_id) VALUES (?, ?, ?, 0)
		ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen_at = excluded.last_seen_at`,
		device.ID, device.Name, ts)
	return err
}

func (t *txn) RecordMutation(ctx context.Context, device string, res sync.Result, ts int64) error {
	raw, err := json.Marshal(res)
	if err != nil {
		return fmt.Errorf("store: mutation result: %w", err)
	}
	if _, err := t.tx.ExecContext(ctx, `
		INSERT INTO mutations(device, mutation_id, result_json, ts) VALUES (?, ?, ?, ?)
		ON CONFLICT(device, mutation_id) DO UPDATE SET result_json = excluded.result_json, ts = excluded.ts`,
		device, res.MutationID, string(raw), ts); err != nil {
		return err
	}
	// Every recorded result advances the counter, blocked included: D57 records a blocked id precisely so
	// the device's ids stay contiguous, and a batch ending in a blocked op must not leave the counter
	// behind (the next push would be refused as a gap).
	if _, err := t.tx.ExecContext(ctx,
		`UPDATE devices SET last_mutation_id = MAX(last_mutation_id, ?) WHERE id = ?`,
		res.MutationID, device); err != nil {
		return err
	}
	return nil
}

func (t *txn) PutNoteContent(ctx context.Context, hash, content string) error {
	_, err := t.tx.ExecContext(ctx,
		`INSERT INTO note_contents(hash, size, bytes) VALUES (?, ?, ?) ON CONFLICT(hash) DO NOTHING`,
		hash, len(content), []byte(content))
	return err
}

func (t *txn) CreateFile(ctx context.Context, f sync.File) (*sync.File, error) {
	fold := vault.Fold(vault.Normalize(f.Path))
	deleted := 0
	if f.Deleted {
		deleted = 1
	}
	res, err := t.tx.ExecContext(ctx, `
		INSERT INTO files(path, path_fold, kind, head_hash, size, created_at, updated_at, deleted)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		f.Path, fold, f.Kind, f.HeadHash, f.Size, f.CreatedAt, f.UpdatedAt, deleted)
	if err != nil {
		return nil, fmt.Errorf("store: create file: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}
	f.ID = id
	f.Deleted = deleted != 0
	if err := t.afterFileWrite(ctx, f); err != nil {
		return nil, err
	}
	// A new note can resolve a link that was dangling before it existed.
	if err := t.resolveAllLinks(ctx); err != nil {
		return nil, err
	}
	return &f, nil
}

func (t *txn) SaveFile(ctx context.Context, f sync.File) error {
	var (
		oldPath string
		oldDel  int
	)
	if err := t.tx.QueryRowContext(ctx, `SELECT path, deleted FROM files WHERE id = ?`, f.ID).
		Scan(&oldPath, &oldDel); err != nil {
		return fmt.Errorf("store: save file: %w", err)
	}
	wasDeleted := oldDel != 0
	pathChanged := oldPath != f.Path
	if pathChanged {
		// A row renamed in place (case-only rename, D70): the old vault file and its index rows go,
		// and the new path's file and rows are written by afterFileWrite below.
		if err := t.rememberFile(oldPath); err != nil {
			return err
		}
		if err := vault.Remove(t.s.vaultDir, oldPath); err != nil {
			return err
		}
		if err := t.clearIndex(ctx, f.ID, oldPath); err != nil {
			return err
		}
	}
	fold := vault.Fold(vault.Normalize(f.Path))
	deleted := 0
	if f.Deleted {
		deleted = 1
	}
	if _, err := t.tx.ExecContext(ctx, `
		UPDATE files SET path = ?, path_fold = ?, kind = ?, head_hash = ?, size = ?, updated_at = ?, deleted = ?
		WHERE id = ?`,
		f.Path, fold, f.Kind, f.HeadHash, f.Size, f.UpdatedAt, deleted, f.ID); err != nil {
		return fmt.Errorf("store: save file: %w", err)
	}
	if err := t.afterFileWrite(ctx, f); err != nil {
		return err
	}
	// Any note write can change what links resolve to: a tombstone or new path, an alias edit, a
	// case-only rename (D72), or a new attachment target. Re-resolve against the new live snapshot.
	_ = wasDeleted
	if f.Kind == sync.FileNote || f.Deleted != wasDeleted || pathChanged {
		return t.resolveAllLinks(ctx)
	}
	return nil
}

// afterFileWrite keeps the vault directory and the derived index in step with a files row change: the
// note's bytes are written (or removed) atomically inside the transaction, and FTS5/links/tags are rebuilt
// for the path. A failure rolls the whole transaction back.
func (t *txn) afterFileWrite(ctx context.Context, f sync.File) error {
	if f.Kind != sync.FileNote {
		return nil
	}
	if err := t.rememberFile(f.Path); err != nil {
		return err
	}
	if f.Deleted {
		if err := vault.Remove(t.s.vaultDir, f.Path); err != nil {
			return err
		}
		return t.clearIndex(ctx, f.ID, f.Path)
	}
	content, err := t.NoteContent(ctx, f.HeadHash)
	if err != nil {
		return err
	}
	if err := vault.AtomicWrite(t.s.vaultDir, f.Path, []byte(content)); err != nil {
		return err
	}
	return t.reindexNote(ctx, f.ID, f.Path, content)
}

func (t *txn) AddVersion(ctx context.Context, v sync.Version) error {
	coalesce := 0
	if v.Coalesce {
		coalesce = 1
		var (
			id           int64
			device, kind string
			ts           int64
			prevCoalesce int
		)
		err := t.tx.QueryRowContext(ctx,
			`SELECT id, device, kind, ts, coalesce FROM versions WHERE file_id = ? ORDER BY id DESC LIMIT 1`,
			v.FileID).Scan(&id, &device, &kind, &ts, &prevCoalesce)
		switch {
		case errors.Is(err, sql.ErrNoRows):
		case err != nil:
			return fmt.Errorf("store: version head: %w", err)
		case prevCoalesce == 1 && device == v.Device && kind == sync.LogUpdate && v.TS >= ts && v.TS-ts < coalesceWindowMS:
			// D61: replace the window's last row in place; the window's first version stays. Only a row
			// that is itself a coalescable update may be replaced — an append or a create closes the window.
			_, err = t.tx.ExecContext(ctx, `UPDATE versions SET hash = ?, size = ?, ts = ? WHERE id = ?`,
				v.Hash, v.Size, v.TS, id)
			return err
		}
	}
	if _, err := t.tx.ExecContext(ctx, `
		INSERT INTO versions(file_id, hash, size, ts, device, parent_hash, kind, coalesce) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		v.FileID, v.Hash, v.Size, v.TS, v.Device, nullable(v.ParentHash), v.Kind, coalesce); err != nil {
		return fmt.Errorf("store: add version: %w", err)
	}
	return nil
}

func (t *txn) AppendLog(ctx context.Context, e sync.LogEntry) (int64, error) {
	deleted := 0
	if e.Deleted {
		deleted = 1
	}
	res, err := t.tx.ExecContext(ctx, `
		INSERT INTO sync_log(ts, device, path, from_path, kind, head_hash, deleted) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		e.TS, e.Device, e.Path, nullable(e.FromPath), e.Kind, nullable(e.HeadHash), deleted)
	if err != nil {
		return 0, fmt.Errorf("store: append log: %w", err)
	}
	return res.LastInsertId()
}

func (t *txn) LogSince(ctx context.Context, after int64, limit int) ([]sync.LogEntry, bool, error) {
	rows, err := t.tx.QueryContext(ctx, `
		SELECT seq, ts, device, path, COALESCE(from_path, ''), kind, COALESCE(head_hash, ''), deleted
		FROM sync_log WHERE seq > ? ORDER BY seq LIMIT ?`, after, limit+1)
	if err != nil {
		return nil, false, fmt.Errorf("store: log since: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []sync.LogEntry{}
	for rows.Next() {
		var (
			e       sync.LogEntry
			deleted int
		)
		if err := rows.Scan(&e.Seq, &e.TS, &e.Device, &e.Path, &e.FromPath, &e.Kind, &e.HeadHash, &deleted); err != nil {
			return nil, false, err
		}
		e.Deleted = deleted != 0
		out = append(out, e)
	}
	if err := rows.Err(); err != nil {
		return nil, false, err
	}
	more := len(out) > limit
	if more {
		out = out[:limit]
	}
	return out, more, nil
}

func (t *txn) LiveFiles(ctx context.Context) ([]sync.File, error) {
	rows, err := t.tx.QueryContext(ctx, `SELECT `+fileColumns+` FROM files WHERE deleted = 0 ORDER BY path`)
	if err != nil {
		return nil, fmt.Errorf("store: live files: %w", err)
	}
	defer func() { _ = rows.Close() }()
	out := []sync.File{}
	for rows.Next() {
		f, err := scanFile(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *f)
	}
	return out, rows.Err()
}

func nullable(s string) any {
	if s == "" {
		return nil
	}
	return s
}

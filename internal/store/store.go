// Package store is Inky Letters' SQLite layer (docs/BUILD.md §3): the schema and its embedded migrations,
// one writer connection and a reader pool, the sync core's Store/Tx implementation over the real tables,
// the derived markdown index (FTS5, links, tags), the blob store, snapshots and reindex.
//
// SQL lives only in this package (internal/archtest enforces it). The vault directory is the truth: every
// accepted note change writes the file atomically inside the same transaction that records it, so the
// directory and the database cannot disagree.
package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"embed"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	_ "modernc.org/sqlite" // the pure-Go SQLite driver (STACK.md)

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// The data directory layout: <data>/ink.db, <data>/vault/, <data>/blobs/, <data>/backups/.
const (
	DBName      = "ink.db"
	VaultName   = "vault"
	BlobName    = "blobs"
	BackupName  = "backups"
	envFileMode = 0o600
	dirMode     = 0o750
	readerPool  = 4
)

// DBPath is the SQLite database file inside a data directory.
func DBPath(dataDir string) string { return filepath.Join(dataDir, DBName) }

// VaultDir is the vault directory (the .md files and their folders) inside a data directory.
func VaultDir(dataDir string) string { return filepath.Join(dataDir, VaultName) }

// BlobDir is the attachment blob store inside a data directory.
func BlobDir(dataDir string) string { return filepath.Join(dataDir, BlobName) }

// BackupDir holds snapshots and the backup heartbeat inside a data directory.
func BackupDir(dataDir string) string { return filepath.Join(dataDir, BackupName) }

//go:embed migrations/*.sql
var migrationFS embed.FS

// Store is the open database: one writer connection (serialized IMMEDIATE transactions), a small reader
// pool for View, the instance epoch, and the paths of the vault and blob directories.
type Store struct {
	dataDir  string
	vaultDir string
	blobDir  string
	writer   *sql.DB
	readers  *sql.DB
	epoch    string
	now      func() time.Time
}

// Option adjusts Open's behaviour (tests use WithClock).
type Option func(*Store)

// WithClock replaces the store's clock; the engine has its own clock for op stamps.
func WithClock(now func() time.Time) Option {
	return func(s *Store) {
		if now != nil {
			s.now = now
		}
	}
}

// Open opens (creating if needed) <dataDir>/ink.db and the directories around it, applies pending
// migrations, and mints the instance epoch on first creation (D58). It is safe to call twice in tests;
// the caller owns Close.
func Open(ctx context.Context, dataDir string, opts ...Option) (*Store, error) {
	if dataDir == "" {
		return nil, errors.New("store: data dir is required")
	}
	for _, dir := range []string{dataDir, VaultDir(dataDir), BlobDir(dataDir), BackupDir(dataDir)} {
		if mkErr := os.MkdirAll(dir, dirMode); mkErr != nil {
			return nil, fmt.Errorf("store: create %s: %w", dir, mkErr)
		}
	}
	s := &Store{
		dataDir:  dataDir,
		vaultDir: VaultDir(dataDir),
		blobDir:  BlobDir(dataDir),
		now:      time.Now,
	}
	for _, opt := range opts {
		opt(s)
	}

	dbPath := DBPath(dataDir)
	writerDSN := "file:" + dbPath + "?_txlock=immediate" +
		"&_pragma=busy_timeout(5000)" +
		"&_pragma=journal_mode(WAL)" +
		"&_pragma=foreign_keys(1)" +
		"&_pragma=synchronous(NORMAL)"
	writer, err := sql.Open("sqlite", writerDSN)
	if err != nil {
		return nil, fmt.Errorf("store: open: %w", err)
	}
	writer.SetMaxOpenConns(1)
	if pingErr := writer.PingContext(ctx); pingErr != nil {
		_ = writer.Close()
		return nil, fmt.Errorf("store: open %s: %w", dbPath, pingErr)
	}
	s.writer = writer

	if migErr := s.migrate(ctx); migErr != nil {
		_ = writer.Close()
		return nil, migErr
	}
	if metaErr := s.ensureMeta(ctx); metaErr != nil {
		_ = writer.Close()
		return nil, metaErr
	}
	if chmodErr := os.Chmod(dbPath, envFileMode); chmodErr != nil {
		_ = writer.Close()
		return nil, fmt.Errorf("store: chmod %s: %w", dbPath, chmodErr)
	}
	for _, suffix := range []string{"-wal", "-shm"} {
		if _, statErr := os.Stat(dbPath + suffix); statErr == nil {
			_ = os.Chmod(dbPath+suffix, envFileMode)
		}
	}

	readerDSN := "file:" + dbPath + "?_pragma=busy_timeout(5000)&_pragma=query_only(1)"
	readers, err := sql.Open("sqlite", readerDSN)
	if err != nil {
		_ = writer.Close()
		return nil, fmt.Errorf("store: open readers: %w", err)
	}
	readers.SetMaxOpenConns(readerPool)
	readers.SetMaxIdleConns(readerPool)
	if pingErr := readers.PingContext(ctx); pingErr != nil {
		_ = readers.Close()
		_ = writer.Close()
		return nil, fmt.Errorf("store: open readers: %w", pingErr)
	}
	s.readers = readers
	return s, nil
}

// Close closes both pools.
func (s *Store) Close() error {
	var errs []error
	if s.readers != nil {
		if err := s.readers.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	if s.writer != nil {
		if err := s.writer.Close(); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// DataDir is the data directory this store was opened on.
func (s *Store) DataDir() string { return s.dataDir }

// VaultDir is the vault directory this store writes notes to.
func (s *Store) VaultDir() string { return s.vaultDir }

// BlobDir is the attachment blob store this store writes blobs to.
func (s *Store) BlobDir() string { return s.blobDir }

// Epoch is the instance epoch: a random 128-bit hex id minted with the database and never changed while it
// lives (D58). Every /api/* response carries it.
func (s *Store) Epoch() string { return s.epoch }

// migrations returns the embedded migration files in positional order: 0001 before 0002, and so on.
func migrations() ([]migration, error) {
	entries, err := fs.ReadDir(migrationFS, "migrations")
	if err != nil {
		return nil, fmt.Errorf("store: read migrations: %w", err)
	}
	out := make([]migration, 0, len(entries))
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".sql") {
			continue
		}
		prefix, _, ok := strings.Cut(e.Name(), "_")
		if !ok {
			return nil, fmt.Errorf("store: migration %s has no number prefix", e.Name())
		}
		n, err := strconv.Atoi(prefix)
		if err != nil || n <= 0 {
			return nil, fmt.Errorf("store: migration %s has a bad number prefix", e.Name())
		}
		body, err := migrationFS.ReadFile("migrations/" + e.Name())
		if err != nil {
			return nil, fmt.Errorf("store: read migration %s: %w", e.Name(), err)
		}
		out = append(out, migration{number: n, name: e.Name(), sql: string(body)})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].number < out[j].number })
	for i, m := range out {
		if m.number != i+1 {
			return nil, fmt.Errorf("store: migrations are not contiguous: %s", m.name)
		}
	}
	return out, nil
}

type migration struct {
	number int
	name   string
	sql    string
}

// SchemaVersion is the number of the newest applied migration.
func (s *Store) SchemaVersion(ctx context.Context) (int, error) {
	var v int
	if err := s.writer.QueryRowContext(ctx, `PRAGMA user_version`).Scan(&v); err != nil {
		return 0, fmt.Errorf("store: schema version: %w", err)
	}
	return v, nil
}

// migrate applies every migration newer than PRAGMA user_version, one transaction each, then records the
// new version. Migrations are append-only and positional (docs/BUILD.md §3).
func (s *Store) migrate(ctx context.Context) error {
	all, err := migrations()
	if err != nil {
		return err
	}
	current, err := s.SchemaVersion(ctx)
	if err != nil {
		return err
	}
	for _, m := range all {
		if m.number <= current {
			continue
		}
		tx, err := s.writer.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("store: begin migration %s: %w", m.name, err)
		}
		if _, execErr := tx.ExecContext(ctx, m.sql); execErr != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: migration %s: %w", m.name, execErr)
		}
		if _, execErr := tx.ExecContext(ctx, fmt.Sprintf(`PRAGMA user_version = %d`, m.number)); execErr != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: migration %s version: %w", m.name, execErr)
		}
		if commitErr := tx.Commit(); commitErr != nil {
			return fmt.Errorf("store: commit migration %s: %w", m.name, commitErr)
		}
		if m.number == 2 && current > 0 {
			if backfillErr := s.backfillAliases(ctx); backfillErr != nil {
				return backfillErr
			}
		}
	}
	return nil
}

// backfillAliases fills note_aliases for an existing vault after migration 0002 (D89) and re-resolves
// stored links so links that target an alias stop being dangling.
func (s *Store) backfillAliases(ctx context.Context) error {
	tx, err := s.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: backfill aliases begin: %w", err)
	}
	t := &txn{tx: tx, s: s}
	rows, err := tx.QueryContext(ctx, `
		SELECT f.path, c.bytes FROM files f
		JOIN note_contents c ON c.hash = f.head_hash
		WHERE f.deleted = 0 AND f.kind = 'note'`)
	if err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("store: backfill aliases read: %w", err)
	}
	type note struct {
		path    string
		content string
	}
	var notes []note
	for rows.Next() {
		var p string
		var b []byte
		if scanErr := rows.Scan(&p, &b); scanErr != nil {
			_ = rows.Close()
			_ = tx.Rollback()
			return fmt.Errorf("store: backfill aliases scan: %w", scanErr)
		}
		notes = append(notes, note{path: p, content: string(b)})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		_ = tx.Rollback()
		return fmt.Errorf("store: backfill aliases rows: %w", err)
	}
	_ = rows.Close()
	for _, n := range notes {
		if _, err := tx.ExecContext(ctx, `DELETE FROM note_aliases WHERE path = ?`, n.path); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("store: backfill aliases clear: %w", err)
		}
		for _, alias := range vault.Parse(n.content).Aliases {
			if _, err := tx.ExecContext(ctx,
				`INSERT INTO note_aliases(path, alias, alias_fold) VALUES (?, ?, ?) ON CONFLICT(path, alias_fold) DO NOTHING`,
				n.path, alias, vault.Fold(vault.Normalize(alias))); err != nil {
				_ = tx.Rollback()
				return fmt.Errorf("store: backfill aliases write: %w", err)
			}
		}
	}
	if err := t.resolveAllLinks(ctx); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: backfill aliases commit: %w", err)
	}
	return nil
}

// ensureMeta mints the instance epoch on a new database and keeps schema_version in meta for /api/status.
func (s *Store) ensureMeta(ctx context.Context) error {
	var epoch string
	err := s.writer.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = 'instance'`).Scan(&epoch)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		buf := make([]byte, 16)
		if _, readErr := rand.Read(buf); readErr != nil {
			return fmt.Errorf("store: mint instance epoch: %w", readErr)
		}
		epoch = hex.EncodeToString(buf)
		if _, writeErr := s.writer.ExecContext(ctx,
			`INSERT INTO meta(key, value) VALUES ('instance', ?), ('created_at', ?)`,
			epoch, strconv.FormatInt(s.now().UnixMilli(), 10)); writeErr != nil {
			return fmt.Errorf("store: write meta: %w", writeErr)
		}
	case err != nil:
		return fmt.Errorf("store: read meta: %w", err)
	}
	s.epoch = epoch
	version, err := s.SchemaVersion(ctx)
	if err != nil {
		return err
	}
	if _, err := s.writer.ExecContext(ctx,
		`INSERT INTO meta(key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		strconv.Itoa(version)); err != nil {
		return fmt.Errorf("store: write schema_version: %w", err)
	}
	return nil
}

// View runs fn against a consistent read snapshot from the reader pool.
func (s *Store) View(ctx context.Context, fn func(sync.Tx) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	tx, err := s.readers.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return fmt.Errorf("store: begin read: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if err := fn(&txn{tx: tx, s: s}); err != nil {
		return err
	}
	return nil
}

// Update runs fn in one serialized write transaction: every change commits or none does. The writer has
// a single connection, so two Updates never interleave (docs/STANDARDS.md: one writer).
func (s *Store) Update(ctx context.Context, fn func(sync.Tx) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	tx, err := s.writer.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("store: begin write: %w", err)
	}
	t := &txn{tx: tx, s: s, write: true}
	if err := fn(t); err != nil {
		_ = tx.Rollback()
		t.rollbackFiles()
		return err
	}
	if err := tx.Commit(); err != nil {
		t.rollbackFiles()
		return fmt.Errorf("store: commit: %w", err)
	}
	t.undos = nil
	return nil
}

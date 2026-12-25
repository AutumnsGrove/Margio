package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

// clock is a settable clock for the engine, so coalescing windows are exact.
type clock struct{ t time.Time }

func (c *clock) now() time.Time          { return c.t }
func (c *clock) advance(d time.Duration) { c.t = c.t.Add(d) }

func newTestEngine(s *Store) (*sync.Engine, *clock) {
	c := &clock{t: time.UnixMilli(1_800_000_000_000)}
	return sync.New(s).WithClock(c.now), c
}

func pushOne(t *testing.T, eng *sync.Engine, device string, id int64, op sync.Op) sync.Result {
	t.Helper()
	op.MutationID = id
	resp, err := eng.Push(context.Background(), sync.PushRequest{
		Device: sync.Device{ID: device, Name: device},
		Ops:    []sync.Op{op},
	})
	if err != nil {
		t.Fatalf("Push(%s %d): %v", op.Kind, id, err)
	}
	if len(resp.Results) != 1 {
		t.Fatalf("Push returned %d results, want 1", len(resp.Results))
	}
	return resp.Results[0]
}

func TestOpenMintsEpochAndReopens(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	epoch := s.Epoch()
	if len(epoch) != 32 {
		t.Fatalf("epoch = %q, want 32 hex chars", epoch)
	}
	version, err := s.SchemaVersion(context.Background())
	if err != nil || version != 3 {
		t.Fatalf("schema version = %d, %v; want 3", version, err)
	}
	info, err := os.Stat(DBPath(dir))
	if err != nil {
		t.Fatalf("stat db: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("db mode = %o, want 600", info.Mode().Perm())
	}
	if closeErr := s.Close(); closeErr != nil {
		t.Fatalf("Close: %v", closeErr)
	}
	s2, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() { _ = s2.Close() }()
	if s2.Epoch() != epoch {
		t.Errorf("epoch changed on reopen: %q -> %q", epoch, s2.Epoch())
	}
	version, err = s2.SchemaVersion(context.Background())
	if err != nil || version != 3 {
		t.Errorf("schema version after reopen = %d, %v; want 3", version, err)
	}
}

func TestMigrationsAreContiguous(t *testing.T) {
	all, err := migrations()
	if err != nil {
		t.Fatalf("migrations: %v", err)
	}
	if len(all) == 0 {
		t.Fatal("no embedded migrations")
	}
	for i, m := range all {
		if m.number != i+1 {
			t.Fatalf("migration %d has number %d", i, m.number)
		}
		if strings.TrimSpace(m.sql) == "" {
			t.Fatalf("migration %s is empty", m.name)
		}
	}
}

func TestFTS5IsAvailableAndIndexesNotes(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	res := pushOne(t, eng, "dev1", 1, sync.Op{
		Kind: sync.KindCreate, Path: "Journal/2026-12-21.md",
		Content: "# Morning\n\nThe lamplit page glows by the window.\n",
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("create: %+v", res)
	}
	got, err := s.Search(context.Background(), "lamplit", "", "", 10)
	if err != nil {
		t.Fatalf("Search: %v", err)
	}
	if len(got) != 1 || got[0].Path != "Journal/2026-12-21.md" {
		t.Fatalf("Search = %+v", got)
	}
	if !strings.Contains(got[0].Snippet, "[lamplit]") {
		t.Errorf("snippet = %q, want the [lamplit] marker", got[0].Snippet)
	}
	// A search with FTS5 syntax characters in it must not error.
	for _, q := range []string{`"unbalanced`, "OR AND NOT", "foo*bar", "a:b"} {
		if _, err := s.Search(context.Background(), q, "", "", 10); err != nil {
			t.Errorf("Search(%q): %v", q, err)
		}
	}
}

func TestPushPersistsVersionLogAndVaultFileInOneTransaction(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "ideas.md", Content: "hello\n"})
	if res.Result != sync.ResultOK || res.Seq != 1 {
		t.Fatalf("create: %+v", res)
	}
	// The vault file exists with the exact bytes.
	got, err := vault.Read(s.VaultDir(), "ideas.md")
	if err != nil || string(got) != "hello\n" {
		t.Fatalf("vault file = %q, %v", got, err)
	}
	// One version and one log row.
	var versions, logs int
	if countErr := s.readers.QueryRowContext(ctx, `SELECT COUNT(*) FROM versions`).Scan(&versions); countErr != nil {
		t.Fatalf("count versions: %v", countErr)
	}
	if countErr := s.readers.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_log`).Scan(&logs); countErr != nil {
		t.Fatalf("count log: %v", countErr)
	}
	if versions != 1 || logs != 1 {
		t.Fatalf("versions=%d log=%d, want 1 and 1", versions, logs)
	}
	// A failed transaction leaves nothing: the Update rolls back the row, the version, the log and the
	// file write together.
	err = s.Update(ctx, func(tx sync.Tx) error {
		if putErr := tx.PutNoteContent(ctx, sync.Hash("rolled back"), "rolled back"); putErr != nil {
			return putErr
		}
		if _, createErr := tx.CreateFile(ctx, sync.File{
			Path: "rolled-back.md", Kind: sync.FileNote, HeadHash: sync.Hash("rolled back"),
			Size: 11, CreatedAt: 1, UpdatedAt: 1,
		}); createErr != nil {
			return createErr
		}
		return errors.New("boom")
	})
	if err == nil {
		t.Fatal("Update returned nil for a failing transaction")
	}
	if _, err := s.NoteByPath(ctx, "rolled-back.md"); !errors.Is(err, sync.ErrNotFound) {
		t.Fatalf("rolled-back note exists: %v", err)
	}
	if _, err := os.Stat(filepath.Join(s.VaultDir(), "rolled-back.md")); !os.IsNotExist(err) {
		t.Fatalf("rolled-back vault file exists: %v", err)
	}
}

func TestUpdateAppendDeleteMoveAndHistory(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	create := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "ideas.md", Content: "one\n"})
	if create.Result != sync.ResultOK {
		t.Fatalf("create: %+v", create)
	}
	upd := pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindUpdate, Path: "ideas.md", BaseHash: create.HeadHash, Content: "two\n",
	})
	if upd.Result != sync.ResultOK {
		t.Fatalf("update: %+v", upd)
	}
	app := pushOne(t, eng, "dev2", 1, sync.Op{
		Kind: sync.KindAppend, Path: "ideas.md", Content: "- 09:00 captured\n",
	})
	if app.Result != sync.ResultOK {
		t.Fatalf("append: %+v", app)
	}
	note, err := s.NoteByPath(ctx, "ideas.md")
	if err != nil {
		t.Fatalf("NoteByPath: %v", err)
	}
	if note.Content != "two\n- 09:00 captured\n" {
		t.Fatalf("content after append = %q", note.Content)
	}
	moved := pushOne(t, eng, "dev1", 3, sync.Op{
		Kind: sync.KindMove, Path: "ideas.md", ToPath: "projects/ideas.md", BaseHash: app.HeadHash,
	})
	if moved.Result != sync.ResultOK {
		t.Fatalf("move: %+v", moved)
	}
	if _, statErr := os.Stat(filepath.Join(s.VaultDir(), "ideas.md")); !os.IsNotExist(statErr) {
		t.Errorf("source file still on disk after move: %v", statErr)
	}
	if got, readErr := vault.Read(s.VaultDir(), "projects/ideas.md"); readErr != nil || string(got) != "two\n- 09:00 captured\n" {
		t.Errorf("moved vault file = %q, %v", got, readErr)
	}
	del := pushOne(t, eng, "dev1", 4, sync.Op{
		Kind: sync.KindDelete, Path: "projects/ideas.md", BaseHash: moved.HeadHash,
	})
	if del.Result != sync.ResultOK {
		t.Fatalf("delete: %+v", del)
	}
	if _, statErr := os.Stat(filepath.Join(s.VaultDir(), "projects/ideas.md")); !os.IsNotExist(statErr) {
		t.Errorf("deleted file still on disk: %v", statErr)
	}
	versions, err := s.Versions(ctx, "projects/ideas.md")
	if err != nil {
		t.Fatalf("Versions: %v", err)
	}
	if len(versions) < 2 {
		t.Fatalf("versions = %+v, want the move and the delete at least", versions)
	}
	// The old path keeps its history too.
	old, err := s.Versions(ctx, "ideas.md")
	if err != nil || len(old) < 2 {
		t.Fatalf("old path versions = %+v, %v", old, err)
	}
}

func TestAppOwnWritesDoNotEchoAsFSVersions(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	if res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "a.md", Content: "hi\n"}); res.Result != sync.ResultOK {
		t.Fatalf("create: %+v", res)
	}
	before := len(mustVersions(t, s, "a.md"))
	// The watcher reconciles the file the app just wrote: same hash, no new version.
	if err := eng.ApplyLocal(ctx, sync.DeviceFS, "a.md", []byte("hi\n"), true); err != nil {
		t.Fatalf("ApplyLocal no-op: %v", err)
	}
	if after := len(mustVersions(t, s, "a.md")); after != before {
		t.Fatalf("app's own write echoed as an fs version: %d -> %d", before, after)
	}
	// An outside edit does become an fs version.
	if err := eng.ApplyLocal(ctx, sync.DeviceFS, "a.md", []byte("edited outside\n"), true); err != nil {
		t.Fatalf("ApplyLocal edit: %v", err)
	}
	versions := mustVersions(t, s, "a.md")
	if len(versions) != before+1 || versions[0].Device != sync.DeviceFS {
		t.Fatalf("versions = %+v, want one new fs version", versions)
	}
	// And the file on disk holds the outside bytes.
	if got, err := vault.Read(s.VaultDir(), "a.md"); err != nil || string(got) != "edited outside\n" {
		t.Fatalf("vault file = %q, %v", got, err)
	}
}

func mustVersions(t *testing.T, s *Store, path string) []VersionRow {
	t.Helper()
	v, err := s.Versions(context.Background(), path)
	if err != nil {
		t.Fatalf("Versions(%s): %v", path, err)
	}
	return v
}

func TestCoalescingCoalescesSameDeviceUpdatesInsideFiveMinutes(t *testing.T) {
	s := newTestStore(t)
	eng, clk := newTestEngine(s)
	ctx := context.Background()

	create := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "journal.md", Content: "0\n"})
	if create.Result != sync.ResultOK {
		t.Fatalf("create: %+v", create)
	}
	head := create.HeadHash
	// Three updates inside the window: one versions row for the window, plus the create.
	for i, body := range []string{"1\n", "2\n", "3\n"} {
		clk.advance(time.Minute)
		res := pushOne(t, eng, "dev1", int64(i+2), sync.Op{
			Kind: sync.KindUpdate, Path: "journal.md", BaseHash: head, Content: body,
		})
		if res.Result != sync.ResultOK {
			t.Fatalf("update %d: %+v", i, res)
		}
		head = res.HeadHash
	}
	versions := mustVersions(t, s, "journal.md")
	if len(versions) != 2 {
		t.Fatalf("versions = %d (%+v), want 2: the create and the coalesced window", len(versions), versions)
	}
	if versions[0].Hash != head {
		t.Errorf("window head hash = %s, want the latest %s", versions[0].Hash, head)
	}
	if versions[1].Kind != sync.LogCreate {
		t.Errorf("first version kind = %q, want create", versions[1].Kind)
	}
	// Every accepted op still has its own log row.
	var logs int
	if err := s.readers.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_log`).Scan(&logs); err != nil {
		t.Fatalf("count log: %v", err)
	}
	if logs != 4 {
		t.Fatalf("sync_log rows = %d, want 4 (create + three updates)", logs)
	}
	// Every intermediate content is still fetchable (pull needs each log entry's head_hash).
	for _, body := range []string{"1\n", "2\n", "3\n"} {
		if _, err := eng.Content(ctx, sync.Hash(body)); err != nil {
			t.Errorf("content %q gone: %v", body, err)
		}
	}

	// A gap over five minutes closes the window.
	clk.advance(6 * time.Minute)
	res := pushOne(t, eng, "dev1", 5, sync.Op{Kind: sync.KindUpdate, Path: "journal.md", BaseHash: head, Content: "4\n"})
	if res.Result != sync.ResultOK {
		t.Fatalf("update after gap: %+v", res)
	}
	if got := len(mustVersions(t, s, "journal.md")); got != 3 {
		t.Fatalf("versions after a >5min gap = %d, want 3", got)
	}

	// Another device's write closes the window too.
	clk.advance(time.Second)
	other := pushOne(t, eng, "dev2", 1, sync.Op{Kind: sync.KindUpdate, Path: "journal.md", BaseHash: res.HeadHash, Content: "dev2\n"})
	if other.Result != sync.ResultOK {
		t.Fatalf("dev2 update: %+v", other)
	}
	if got := len(mustVersions(t, s, "journal.md")); got != 4 {
		t.Fatalf("versions after another device's write = %d, want 4", got)
	}

	// An append never coalesces: it keeps its own version even inside the window.
	clk.advance(time.Second)
	app := pushOne(t, eng, "dev2", 2, sync.Op{Kind: sync.KindAppend, Path: "journal.md", Content: "- capture\n"})
	if app.Result != sync.ResultOK {
		t.Fatalf("append: %+v", app)
	}
	clk.advance(time.Second)
	app2 := pushOne(t, eng, "dev2", 3, sync.Op{Kind: sync.KindAppend, Path: "journal.md", Content: "- capture two\n"})
	if app2.Result != sync.ResultOK {
		t.Fatalf("append two: %+v", app2)
	}
	if got := len(mustVersions(t, s, "journal.md")); got != 6 {
		t.Fatalf("versions after two appends = %d, want 6 (appends do not coalesce)", got)
	}
}

func TestPathsAreNormalisedToNFCAndFoldCollisionsRefused(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	// An NFD path from macOS is stored and written as NFC, and the result carries the NFC spelling.
	nfd := "Cafe\u0301.md"
	res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: nfd, Content: "x\n"})
	if res.Result != sync.ResultOK {
		t.Fatalf("NFD create: %+v", res)
	}
	if res.Path != "Caf\u00e9.md" {
		t.Errorf("result path = %q, want the NFC form", res.Path)
	}
	if _, err := os.Stat(filepath.Join(s.VaultDir(), "Caf\u00e9.md")); err != nil {
		t.Errorf("NFC file not on disk: %v", err)
	}

	// A case-fold collision with a live file is a conflict naming the existing file's head.
	live := pushOne(t, eng, "dev1", 2, sync.Op{Kind: sync.KindCreate, Path: "Note.md", Content: "note\n"})
	if live.Result != sync.ResultOK {
		t.Fatalf("create Note.md: %+v", live)
	}
	collide := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "other\n"})
	if collide.Result != sync.ResultConflict || collide.Reason != "exists" {
		t.Fatalf("case-fold create = %+v, want conflict exists", collide)
	}
	if collide.HeadHash != live.HeadHash {
		t.Errorf("conflict head = %q, want the live file's head %q", collide.HeadHash, live.HeadHash)
	}
	// A case-variant move is refused the same way.
	mv := pushOne(t, eng, "dev1", 4, sync.Op{
		Kind: sync.KindMove, Path: "Caf\u00e9.md", ToPath: "NOTE.md", BaseHash: res.HeadHash,
	})
	if mv.Result != sync.ResultConflict || mv.Reason != "exists" {
		t.Fatalf("case-fold move = %+v, want conflict exists", mv)
	}
	// Deleting a case variant of a live note is refused rather than silently missing.
	del := pushOne(t, eng, "dev1", 5, sync.Op{Kind: sync.KindDelete, Path: "note.md", BaseHash: live.HeadHash})
	if del.Result != sync.ResultConflict || del.Reason != "exists" {
		t.Fatalf("case-fold delete = %+v, want conflict exists", del)
	}

	// A tombstoned path does not collide: Note.md deleted, then note.md created.
	dead := pushOne(t, eng, "dev1", 6, sync.Op{Kind: sync.KindDelete, Path: "Note.md", BaseHash: live.HeadHash})
	if dead.Result != sync.ResultOK {
		t.Fatalf("delete Note.md: %+v", dead)
	}
	reborn := pushOne(t, eng, "dev1", 7, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "reborn\n"})
	if reborn.Result != sync.ResultOK {
		t.Fatalf("create note.md after tombstone = %+v", reborn)
	}
	if note, err := s.NoteByPath(ctx, "note.md"); err != nil || note.Content != "reborn\n" {
		t.Fatalf("note.md = %+v, %v", note, err)
	}
}

func TestIndexUpdatesOnWriteDeleteAndLinksResolve(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	target := pushOne(t, eng, "dev1", 1, sync.Op{
		Kind: sync.KindCreate, Path: "projects/ink/sync.md", Content: "# Sync\n",
	})
	if target.Result != sync.ResultOK {
		t.Fatalf("create target: %+v", target)
	}
	linker := pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindCreate, Path: "ideas.md",
		Content: "See [[sync]] and [[projects/ink/sync]] and #writing #nested/tag.\n",
	})
	if linker.Result != sync.ResultOK {
		t.Fatalf("create linker: %+v", linker)
	}
	out, back, err := s.Links(ctx, "ideas.md")
	if err != nil {
		t.Fatalf("Links: %v", err)
	}
	if len(out) != 2 {
		t.Fatalf("outgoing = %+v, want 2", out)
	}
	for _, l := range out {
		if l.DstPath != "projects/ink/sync.md" {
			t.Errorf("link %q resolved to %q, want projects/ink/sync.md", l.DstRaw, l.DstPath)
		}
	}
	if len(back) != 0 {
		t.Fatalf("ideas.md backlinks = %+v, want none", back)
	}
	_, targetBack, err := s.Links(ctx, "projects/ink/sync.md")
	if err != nil {
		t.Fatalf("target Links: %v", err)
	}
	if len(targetBack) != 1 || targetBack[0].Path != "ideas.md" {
		t.Fatalf("target backlinks = %+v, want ideas.md", targetBack)
	}
	tags, err := s.Tags(ctx)
	if err != nil {
		t.Fatalf("Tags: %v", err)
	}
	if len(tags) != 2 {
		t.Fatalf("tags = %+v, want writing and nested/tag", tags)
	}
	// Deleting the target makes the links dangling (dst_path NULL) rather than gone.
	del := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindDelete, Path: "projects/ink/sync.md", BaseHash: target.HeadHash})
	if del.Result != sync.ResultOK {
		t.Fatalf("delete target: %+v", del)
	}
	out, _, err = s.Links(ctx, "ideas.md")
	if err != nil {
		t.Fatalf("Links after delete: %v", err)
	}
	for _, l := range out {
		if l.DstPath != "" {
			t.Errorf("link %q still resolved to %q after delete", l.DstRaw, l.DstPath)
		}
	}
}

func TestReindexRebuildsIdenticalIndexAndHeads(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	// Seed the vault directory directly, as if notes had been dropped in.
	seed := map[string]string{
		"ideas.md":                   "See [[sync]] and #writing.\n",
		"projects/ink/sync.md":       "# Sync\n\nBack to [[ideas]].\n",
		"Journal/2026/2026-12-21.md": "# Today\n\n#journal #writing\n",
	}
	for p, body := range seed {
		if writeErr := vault.AtomicWrite(s.VaultDir(), p, []byte(body)); writeErr != nil {
			t.Fatalf("seed %s: %v", p, writeErr)
		}
	}
	first, err := s.Reindex(ctx, eng)
	if err != nil {
		t.Fatalf("Reindex: %v", err)
	}
	if first.Files != 3 || first.Versions != 3 {
		t.Fatalf("first reindex = %+v, want 3 files and 3 versions", first)
	}
	snapshot := func(st *Store) string {
		t.Helper()
		heads, headsErr := st.liveHeads(ctx)
		if headsErr != nil {
			t.Fatalf("heads: %v", headsErr)
		}
		links, linksErr := st.allLinks(ctx)
		if linksErr != nil {
			t.Fatalf("links: %v", linksErr)
		}
		tags, tagsErr := st.allTags(ctx)
		if tagsErr != nil {
			t.Fatalf("tags: %v", tagsErr)
		}
		fts, ftsErr := st.ftsRows(ctx)
		if ftsErr != nil {
			t.Fatalf("fts: %v", ftsErr)
		}
		raw, _ := json.Marshal(map[string]any{"heads": heads, "links": links, "tags": tags, "fts": fts})
		return string(raw)
	}
	before := snapshot(s)

	// A second reindex mints nothing.
	again, err := s.Reindex(ctx, eng)
	if err != nil {
		t.Fatalf("second Reindex: %v", err)
	}
	if again.Versions != 0 {
		t.Fatalf("second reindex minted %d versions, want 0", again.Versions)
	}
	if closeErr := s.Close(); closeErr != nil {
		t.Fatalf("Close: %v", closeErr)
	}

	// Delete ink.db, reopen, reindex: identical notes, links, tags, FTS and heads.
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if rmErr := os.Remove(DBPath(dir) + suffix); rmErr != nil && !os.IsNotExist(rmErr) {
			t.Fatalf("remove db: %v", rmErr)
		}
	}
	s2, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() { _ = s2.Close() }()
	eng2, _ := newTestEngine(s2)
	if _, err := s2.Reindex(ctx, eng2); err != nil {
		t.Fatalf("Reindex after delete: %v", err)
	}
	after := snapshot(s2)
	if before != after {
		t.Fatalf("reindex is not deterministic:\nbefore %s\nafter  %s", before, after)
	}
}

func (s *Store) liveHeads(ctx context.Context) (map[string]string, error) {
	rows, err := s.readers.QueryContext(ctx, `SELECT path, head_hash FROM files WHERE deleted = 0 ORDER BY path`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	out := map[string]string{}
	for rows.Next() {
		var p, h string
		if err := rows.Scan(&p, &h); err != nil {
			return nil, err
		}
		out[p] = h
	}
	return out, rows.Err()
}

func (s *Store) allLinks(ctx context.Context) ([]string, error) {
	rows, err := s.readers.QueryContext(ctx,
		`SELECT src_path, dst_raw, COALESCE(dst_path, ''), kind FROM links ORDER BY src_path, dst_raw, kind`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var a, b, c, d string
		if err := rows.Scan(&a, &b, &c, &d); err != nil {
			return nil, err
		}
		out = append(out, strings.Join([]string{a, b, c, d}, "|"))
	}
	return out, rows.Err()
}

func (s *Store) allTags(ctx context.Context) ([]string, error) {
	rows, err := s.readers.QueryContext(ctx, `SELECT path, tag FROM tags ORDER BY path, tag`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var a, b string
		if err := rows.Scan(&a, &b); err != nil {
			return nil, err
		}
		out = append(out, a+"|"+b)
	}
	return out, rows.Err()
}

func (s *Store) ftsRows(ctx context.Context) ([]string, error) {
	rows, err := s.readers.QueryContext(ctx, `SELECT rowid, path, title, body FROM notes_fts ORDER BY rowid`)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var id int64
		var p, title, body string
		if err := rows.Scan(&id, &p, &title, &body); err != nil {
			return nil, err
		}
		out = append(out, strings.Join([]string{p, title, body}, "|"))
	}
	return out, rows.Err()
}

func TestSnapshotVacuumInto(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	if res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "a.md", Content: "x\n"}); res.Result != sync.ResultOK {
		t.Fatalf("create: %+v", res)
	}
	dest := filepath.Join(BackupDir(s.DataDir()), "pre-update.db")
	if err := s.Snapshot(ctx, dest); err != nil {
		t.Fatalf("Snapshot: %v", err)
	}
	info, err := os.Stat(dest)
	if err != nil || info.Size() == 0 {
		t.Fatalf("snapshot missing or empty: %v", err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("snapshot mode = %o, want 600", info.Mode().Perm())
	}
	// The snapshot is a real database with the note in it.
	db, err := sql.Open("sqlite", "file:"+dest+"?mode=ro")
	if err != nil {
		t.Fatalf("open snapshot: %v", err)
	}
	defer func() { _ = db.Close() }()
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM files WHERE deleted = 0`).Scan(&n); err != nil {
		t.Fatalf("query snapshot: %v", err)
	}
	if n != 1 {
		t.Fatalf("snapshot has %d files, want 1", n)
	}
	// A second snapshot replaces the first atomically.
	if err := s.Snapshot(ctx, dest); err != nil {
		t.Fatalf("second Snapshot: %v", err)
	}
	if _, err := os.Stat(dest + ".tmp"); !os.IsNotExist(err) {
		t.Errorf("temp snapshot file left behind: %v", err)
	}
}

func TestBlobPutAndEngineBlobOp(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	png := []byte("\x89PNG\r\n\x1a\nfake-image-bytes")
	blob, err := s.PutBlob(ctx, "image/png", png)
	if err != nil {
		t.Fatalf("PutBlob: %v", err)
	}
	// Idempotent by hash.
	again, err := s.PutBlob(ctx, "image/png", png)
	if err != nil || again.Hash != blob.Hash {
		t.Fatalf("second PutBlob: %+v, %v", again, err)
	}
	// Bad type and too-large are refused.
	if _, putErr := s.PutBlob(ctx, "application/pdf", png); !errors.Is(putErr, sync.ErrInvalid) {
		t.Errorf("pdf blob err = %v, want invalid", putErr)
	}
	if _, putErr := s.PutBlob(ctx, "image/png", make([]byte, sync.MaxBlobBytes+1)); !errors.Is(putErr, sync.ErrTooLarge) {
		t.Errorf("huge blob err = %v, want too_large", putErr)
	}
	// The engine's blob.put registers it as a file.
	res := pushOne(t, eng, "dev1", 1, sync.Op{
		Kind: sync.KindBlobPut, Path: "attachments/2026/12/shot.png",
		Hash: blob.Hash, Size: blob.Size, MediaType: "image/png",
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("blob.put: %+v", res)
	}
	// S3c (D101): audio/mp4 is an accepted attachment type (m4a voice memos).
	m4a := []byte("\x00\x00\x00\x18ftypM4A synthetic-voice-memo")
	audio, err := s.PutBlob(ctx, "audio/mp4", m4a)
	if err != nil || audio.MediaType != "audio/mp4" {
		t.Fatalf("PutBlob(audio/mp4) = %+v, %v", audio, err)
	}
	res = pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindBlobPut, Path: "Journal/2024/attachments/Recording 1.m4a",
		Hash: audio.Hash, Size: audio.Size, MediaType: "audio/mp4",
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("audio blob.put: %+v", res)
	}
	got, err := s.BlobByHash(ctx, blob.Hash)
	if err != nil || string(got.Data) != string(png) || got.MediaType != "image/png" {
		t.Fatalf("BlobByHash = %+v, %v", got, err)
	}
	// blob.put with bytes that were never uploaded is refused.
	missing := pushOne(t, eng, "dev1", 3, sync.Op{
		Kind: sync.KindBlobPut, Path: "attachments/other.png",
		Hash: strings.Repeat("ab", 32), Size: 10, MediaType: "image/png",
	})
	if missing.Result != sync.ResultInvalid || missing.Reason != "blob_missing" {
		t.Fatalf("missing blob.put = %+v", missing)
	}
}

func TestQueriesListNotesSearchTagsLinksGraphStatus(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	seed := []struct {
		id            int64
		path, content string
	}{
		{1, "Journal/2026/2026-12-21.md", "# Today\n\nA lamplit page. #journal\n"},
		{2, "ideas.md", "Idea about [[2026-12-21]] and #writing.\n"},
		{3, "projects/ink/sync.md", "# Sync\n\n[[ideas]] #writing\n"},
	}
	for _, n := range seed {
		if res := pushOne(t, eng, "dev1", n.id, sync.Op{Kind: sync.KindCreate, Path: n.path, Content: n.content}); res.Result != sync.ResultOK {
			t.Fatalf("seed %s: %+v", n.path, res)
		}
	}
	notes, next, err := s.ListNotes(ctx, "", "", "", 2)
	if err != nil {
		t.Fatalf("ListNotes: %v", err)
	}
	if len(notes) != 2 || next == "" {
		t.Fatalf("ListNotes page 1 = %d notes, next %q", len(notes), next)
	}
	page2, next2, err := s.ListNotes(ctx, "", "", next, 2)
	if err != nil {
		t.Fatalf("ListNotes page 2: %v", err)
	}
	if len(page2) != 1 || next2 != "" {
		t.Fatalf("ListNotes page 2 = %d notes, next %q", len(page2), next2)
	}
	if notes[0].Path != "Journal/2026/2026-12-21.md" || notes[0].Title != "2026-12-21" {
		t.Fatalf("first note = %+v", notes[0])
	}
	if !slices.Contains(notes[0].Tags, "journal") {
		t.Errorf("note tags = %v, want journal", notes[0].Tags)
	}
	folder, _, err := s.ListNotes(ctx, "Journal", "", "", 10)
	if err != nil || len(folder) != 1 {
		t.Fatalf("folder filter = %+v, %v", folder, err)
	}
	tagged, _, err := s.ListNotes(ctx, "", "writing", "", 10)
	if err != nil || len(tagged) != 2 {
		t.Fatalf("tag filter = %+v, %v", tagged, err)
	}

	note, err := s.NoteByPath(ctx, "ideas.md")
	if err != nil || !strings.Contains(note.Content, "Idea about") {
		t.Fatalf("NoteByPath = %+v, %v", note, err)
	}
	if _, missingErr := s.NoteByPath(ctx, "missing.md"); !errors.Is(missingErr, sync.ErrNotFound) {
		t.Errorf("missing note err = %v, want not found", missingErr)
	}

	found, err := s.Search(ctx, "lamplit", "", "", 10)
	if err != nil || len(found) != 1 {
		t.Fatalf("Search = %+v, %v", found, err)
	}
	scoped, err := s.Search(ctx, "writing", "", "writing", 10)
	if err != nil || len(scoped) != 2 {
		t.Fatalf("tag-scoped Search = %+v, %v", scoped, err)
	}

	nodes, edges, err := s.Graph(ctx)
	if err != nil {
		t.Fatalf("Graph: %v", err)
	}
	if len(nodes) != 3 {
		t.Fatalf("graph nodes = %+v", nodes)
	}
	if len(edges) != 2 {
		t.Fatalf("graph edges = %+v, want 2 resolved links", edges)
	}

	st, err := s.Status(ctx)
	if err != nil {
		t.Fatalf("Status: %v", err)
	}
	if st.Notes != 3 || st.Attachments != 0 || st.HeadSeq != 3 || st.SchemaVersion != 3 {
		t.Fatalf("Status = %+v", st)
	}
}

// Regression: pi-review found that a batch ending in a blocked op left devices.last_mutation_id behind, so
// the next push was refused as a gap. Every recorded result — blocked included — must advance the counter.
func TestBlockedMutationAdvancesDeviceCounter(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	// One batch on one path: create (ok), create again (conflict exists), update (blocked behind the conflict).
	resp, err := eng.Push(ctx, sync.PushRequest{
		Device: sync.Device{ID: "dev1", Name: "dev1"},
		Ops: []sync.Op{
			{MutationID: 1, Kind: sync.KindCreate, Path: "a.md", Content: "one\n"},
			{MutationID: 2, Kind: sync.KindCreate, Path: "a.md", Content: "two\n"},
			{MutationID: 3, Kind: sync.KindUpdate, Path: "a.md", BaseHash: "stale", Content: "three\n"},
		},
	})
	if err != nil {
		t.Fatalf("Push: %v", err)
	}
	if len(resp.Results) != 3 || resp.Results[0].Result != sync.ResultOK ||
		resp.Results[1].Result != sync.ResultConflict || resp.Results[2].Result != sync.ResultBlocked {
		t.Fatalf("results = %+v, want ok, conflict, blocked", resp.Results)
	}
	// The next push carries the next id and another path: it must be accepted, not refused as a gap.
	next := pushOne(t, eng, "dev1", 4, sync.Op{Kind: sync.KindCreate, Path: "b.md", Content: "four\n"})
	if next.Result != sync.ResultOK {
		t.Fatalf("push after a blocked op = %+v, want ok (not a gap)", next)
	}
	// The blocked id can still be re-sent and evaluated afresh.
	retry := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindCreate, Path: "c.md", Content: "three\n"})
	if retry.Result != sync.ResultOK {
		t.Fatalf("re-sent blocked op = %+v, want ok", retry)
	}
}

// Regression: pi-review found that an append's version row was indistinguishable from a coalescable update,
// so a same-device update within five minutes replaced it. D61 says an append closes the window.
func TestAppendClosesTheCoalescingWindow(t *testing.T) {
	s := newTestStore(t)
	eng, clk := newTestEngine(s)

	create := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "journal.md", Content: "0\n"})
	if upd := pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindUpdate, Path: "journal.md", BaseHash: create.HeadHash, Content: "1\n",
	}); upd.Result != sync.ResultOK {
		t.Fatalf("update: %+v", upd)
	}
	app := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindAppend, Path: "journal.md", Content: "- capture\n"})
	head := app.HeadHash
	clk.advance(time.Minute)
	upd2 := pushOne(t, eng, "dev1", 4, sync.Op{Kind: sync.KindUpdate, Path: "journal.md", BaseHash: head, Content: "2\n"})
	if upd2.Result != sync.ResultOK {
		t.Fatalf("update after append: %+v", upd2)
	}
	versions := mustVersions(t, s, "journal.md")
	if len(versions) != 4 {
		t.Fatalf("versions = %d (%+v), want 4: create, update window, append, new update window", len(versions), versions)
	}
	// The append's content is still in that version row (it was not overwritten).
	appendRow := versions[1]
	if appendRow.Hash != sync.Hash("1\n- capture\n") {
		t.Errorf("append version hash = %s, want the appended content", appendRow.Hash)
	}
	// And a further update inside the new window coalesces into it (still 4 rows).
	clk.advance(time.Minute)
	upd3 := pushOne(t, eng, "dev1", 5, sync.Op{Kind: sync.KindUpdate, Path: "journal.md", BaseHash: upd2.HeadHash, Content: "3\n"})
	if upd3.Result != sync.ResultOK {
		t.Fatalf("second update in the new window: %+v", upd3)
	}
	if got := len(mustVersions(t, s, "journal.md")); got != 4 {
		t.Fatalf("versions after another update in the window = %d, want 4", got)
	}
}

// Regression: pi-review found that reindex's NFD-to-NFC rename could overwrite an existing NFC note. D62
// refuses a collision instead of overwriting, and nothing on disk may change when it does.
func TestReindexRefusesNFDNFCCollision(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = s.Close() }()
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	nfd := "Cafe\u0301.md"
	nfc := "Caf\u00e9.md"
	if writeErr := os.WriteFile(filepath.Join(s.VaultDir(), nfd), []byte("nfd bytes\n"), 0o600); writeErr != nil {
		t.Fatalf("write nfd: %v", writeErr)
	}
	if writeErr := os.WriteFile(filepath.Join(s.VaultDir(), nfc), []byte("nfc bytes\n"), 0o600); writeErr != nil {
		t.Fatalf("write nfc: %v", writeErr)
	}
	// A filesystem that merges NFD and NFC names (macOS) cannot hold both; skip there.
	entries, err := os.ReadDir(s.VaultDir())
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	if len(entries) != 2 {
		t.Skip("filesystem normalises NFD and NFC names to one file")
	}
	if _, err := s.Reindex(ctx, eng); !errors.Is(err, ErrCollision) {
		t.Fatalf("Reindex err = %v, want ErrCollision", err)
	}
	// Neither note was overwritten: both still hold their own bytes.
	if got, readErr := os.ReadFile(filepath.Join(s.VaultDir(), nfd)); readErr != nil || string(got) != "nfd bytes\n" {
		t.Errorf("NFD file after refused reindex = %q, %v", got, readErr)
	}
	if got, readErr := os.ReadFile(filepath.Join(s.VaultDir(), nfc)); readErr != nil || string(got) != "nfc bytes\n" {
		t.Errorf("NFC file after refused reindex = %q, %v", got, readErr)
	}
}

// Regression: pi-review found the fs watcher ignored NFD-named drops on Linux because ReconcilePath read
// the normalised name. An NFD name is read as reported, brought to NFC and indexed.
func TestReconcileIndexesNFDNameUnderNFC(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	nfd := "Cafe\u0301.md"
	if err := os.WriteFile(filepath.Join(s.VaultDir(), nfd), []byte("nfd note\n"), 0o600); err != nil {
		t.Fatalf("write nfd: %v", err)
	}
	if err := s.ReconcilePath(ctx, eng, nfd); err != nil {
		t.Fatalf("ReconcilePath: %v", err)
	}
	note, err := s.NoteByPath(ctx, "Caf\u00e9.md")
	if err != nil || note.Content != "nfd note\n" {
		t.Fatalf("note at NFC path = %+v, %v", note, err)
	}
	versions := mustVersions(t, s, "Caf\u00e9.md")
	if len(versions) != 1 || versions[0].Device != sync.DeviceFS {
		t.Fatalf("versions = %+v, want one fs version", versions)
	}
	// On a filesystem that keeps NFD and NFC apart (Linux), the file was renamed to its NFC name. On macOS
	// the two names are one file already, so there is nothing to rename.
	if same, err := vault.SameFile(s.VaultDir(), nfd, "Caf\u00e9.md"); err == nil && !same {
		if exists, existsErr := vault.Exists(s.VaultDir(), nfd); existsErr != nil || exists {
			t.Errorf("NFD name still on disk: exists=%v err=%v", exists, existsErr)
		}
		if exists, existsErr := vault.Exists(s.VaultDir(), "Caf\u00e9.md"); existsErr != nil || !exists {
			t.Errorf("NFC name not on disk: exists=%v err=%v", exists, existsErr)
		}
	}
}

// A second NFD name that would collide with an existing note is refused: the existing note is untouched and
// the dropped file is left where it is (nothing is lost or overwritten).
func TestReconcileRefusesNFDCollision(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	if res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "Caf\u00e9.md", Content: "original\n"}); res.Result != sync.ResultOK {
		t.Fatalf("seed: %+v", res)
	}
	nfd := "Cafe\u0301.md"
	if err := os.WriteFile(filepath.Join(s.VaultDir(), nfd), []byte("intruder\n"), 0o600); err != nil {
		t.Fatalf("write nfd: %v", err)
	}
	// On a filesystem that merges the names this write replaced the note itself; skip there.
	if same, err := vault.SameFile(s.VaultDir(), nfd, "Caf\u00e9.md"); err != nil || same {
		t.Skip("filesystem normalises NFD and NFC names to one file")
	}
	if err := s.ReconcilePath(ctx, eng, nfd); !errors.Is(err, ErrCollision) {
		t.Fatalf("ReconcilePath err = %v, want ErrCollision", err)
	}
	note, err := s.NoteByPath(ctx, "Caf\u00e9.md")
	if err != nil || note.Content != "original\n" {
		t.Fatalf("existing note changed: %+v, %v", note, err)
	}
	if got, readErr := os.ReadFile(filepath.Join(s.VaultDir(), nfd)); readErr != nil || string(got) != "intruder\n" {
		t.Errorf("dropped file changed: %q, %v", got, readErr)
	}
}

// A note inside an NFD-named folder is found, brought to the NFC folder and indexed (D62). Regression: the
// NFC parent folder does not exist yet, so the rename must create it.
func TestReconcileIndexesNoteInNFDFolder(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	oldPath := "Cafe\u0301/note.md"
	newPath := "Caf\u00e9/note.md"
	if mkErr := os.MkdirAll(filepath.Join(s.VaultDir(), "Cafe\u0301"), 0o750); mkErr != nil {
		t.Fatalf("mkdir: %v", mkErr)
	}
	if writeErr := os.WriteFile(filepath.Join(s.VaultDir(), filepath.FromSlash(oldPath)), []byte("in a folder\n"), 0o600); writeErr != nil {
		t.Fatalf("write: %v", writeErr)
	}
	if same, sameErr := vault.SameFile(s.VaultDir(), oldPath, newPath); sameErr == nil && same {
		t.Skip("filesystem normalises NFD and NFC folder names to one")
	}
	if recErr := s.ReconcilePath(ctx, eng, oldPath); recErr != nil {
		t.Fatalf("ReconcilePath: %v", recErr)
	}
	note, err := s.NoteByPath(ctx, newPath)
	if err != nil || note.Content != "in a folder\n" {
		t.Fatalf("note at NFC path = %+v, %v", note, err)
	}
	if exists, err := vault.Exists(s.VaultDir(), oldPath); err != nil || exists {
		t.Errorf("NFD path still on disk: exists=%v err=%v", exists, err)
	}
}

func TestReindexRenamesNoteInNFDFolder(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	defer func() { _ = s.Close() }()
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	oldPath := "Cafe\u0301/note.md"
	newPath := "Caf\u00e9/note.md"
	if mkErr := os.MkdirAll(filepath.Join(s.VaultDir(), "Cafe\u0301"), 0o750); mkErr != nil {
		t.Fatalf("mkdir: %v", mkErr)
	}
	if writeErr := os.WriteFile(filepath.Join(s.VaultDir(), filepath.FromSlash(oldPath)), []byte("in a folder\n"), 0o600); writeErr != nil {
		t.Fatalf("write: %v", writeErr)
	}
	if same, sameErr := vault.SameFile(s.VaultDir(), oldPath, newPath); sameErr == nil && same {
		t.Skip("filesystem normalises NFD and NFC folder names to one")
	}
	res, err := s.Reindex(ctx, eng)
	if err != nil {
		t.Fatalf("Reindex: %v", err)
	}
	if res.Files != 1 {
		t.Fatalf("Reindex files = %d, want 1", res.Files)
	}
	note, err := s.NoteByPath(ctx, newPath)
	if err != nil || note.Content != "in a folder\n" {
		t.Fatalf("note at NFC path = %+v, %v", note, err)
	}
	if exists, existsErr := vault.Exists(s.VaultDir(), oldPath); existsErr != nil || exists {
		t.Errorf("NFD path still on disk: exists=%v err=%v", exists, existsErr)
	}
}

func TestListNotesHidesTheAppFolder(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	seed := []struct {
		id            int64
		path, content string
	}{
		{1, "_ink/settings.md", "---\ntimezone: America/New_York\nday_start: 0\n---\n"},
		{2, "Inbox/thought.md", "A fleeting thought. #fleeting\n"},
		{3, "xink/kept.md", "A folder whose name merely ends in ink.\n"},
	}
	for _, n := range seed {
		if res := pushOne(t, eng, "dev1", n.id, sync.Op{Kind: sync.KindCreate, Path: n.path, Content: n.content}); res.Result != sync.ResultOK {
			t.Fatalf("seed %s: %+v", n.path, res)
		}
	}
	notes, _, err := s.ListNotes(ctx, "", "", "", 10)
	if err != nil {
		t.Fatalf("ListNotes: %v", err)
	}
	var paths []string
	for _, n := range notes {
		paths = append(paths, n.Path)
	}
	if !slices.Contains(paths, "Inbox/thought.md") || !slices.Contains(paths, "xink/kept.md") {
		t.Fatalf("ListNotes paths = %v, want the inbox and xink notes", paths)
	}
	if slices.Contains(paths, "_ink/settings.md") {
		t.Fatalf("ListNotes leaked the app folder: %v", paths)
	}
	// The folder and tag filters must not expose it either.
	for _, folder := range []string{"_ink", ""} {
		if got, _, ferr := s.ListNotes(ctx, folder, "", "", 10); ferr != nil || slices.ContainsFunc(got, func(n NoteSummary) bool { return n.Path == "_ink/settings.md" }) {
			t.Fatalf("ListNotes(folder=%q) = %+v, %v", folder, got, ferr)
		}
	}
	// A direct read still works: sync, versions and the settings page need it.
	if note, err := s.NoteByPath(ctx, "_ink/settings.md"); err != nil || !strings.Contains(note.Content, "timezone:") {
		t.Fatalf("NoteByPath(_ink/settings.md) = %+v, %v", note, err)
	}
}

func TestAliasTargetsIndexAndBacklinks(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	res := pushOne(t, eng, "dev1", 1, sync.Op{
		Kind: sync.KindCreate, Path: "Projects/Slow.md",
		Content: "---\naliases: [Calm software]\n---\nBody\n",
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("create target: %+v", res)
	}
	targetHash := res.HeadHash
	res = pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindCreate, Path: "Notes/Link.md",
		Content: "See [[Calm software]].\n",
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("create link: %+v", res)
	}
	out, back, err := s.Links(context.Background(), "Projects/Slow.md")
	if err != nil {
		t.Fatalf("Links: %v", err)
	}
	if len(back) != 1 || back[0].Path != "Notes/Link.md" {
		t.Fatalf("alias backlinks = %+v, want Notes/Link.md", back)
	}
	if len(out) != 0 {
		t.Errorf("target outgoing = %+v", out)
	}
	// Changing the alias drops the dangling link back out of backlinks, and adding it again resolves it.
	res = pushOne(t, eng, "dev1", 3, sync.Op{
		Kind: sync.KindUpdate, Path: "Projects/Slow.md", BaseHash: targetHash,
		Content: "---\naliases: [Other]\n---\nBody\n",
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("update target: %+v", res)
	}
	if _, back, _ = s.Links(context.Background(), "Projects/Slow.md"); len(back) != 0 {
		t.Errorf("backlinks after alias removal = %+v", back)
	}
}

func TestLinkIndexReturnsAliasesAndLinksWithEmptyArrays(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	pushOne(t, eng, "dev1", 1, sync.Op{
		Kind: sync.KindCreate, Path: "Projects/Slow.md",
		Content: "---\naliases: [Calm software, Slow tools]\n---\nBody\n",
	})
	pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindCreate, Path: "Notes/Link.md",
		Content: "See [[Calm software]] and [[Missing]].\n",
	})
	pushOne(t, eng, "dev1", 3, sync.Op{
		Kind: sync.KindCreate, Path: "Plain.md", Content: "Nothing here\n",
	})
	notes, err := s.LinkIndex(context.Background())
	if err != nil {
		t.Fatalf("LinkIndex: %v", err)
	}
	if len(notes) != 3 {
		t.Fatalf("LinkIndex notes = %+v, want 3", notes)
	}
	if notes[0].Path != "Notes/Link.md" || len(notes[0].Aliases) != 0 || len(notes[0].Links) != 2 {
		t.Errorf("Notes/Link.md row = %+v", notes[0])
	}
	if notes[1].Path != "Plain.md" || notes[1].Aliases == nil || notes[1].Links == nil {
		t.Errorf("Plain.md row should have non-nil empty arrays: %+v", notes[1])
	}
	if notes[2].Path != "Projects/Slow.md" || len(notes[2].Aliases) != 2 ||
		notes[2].Aliases[0] != "Calm software" || len(notes[2].Links) != 0 {
		t.Errorf("Projects/Slow.md row = %+v", notes[2])
	}
}

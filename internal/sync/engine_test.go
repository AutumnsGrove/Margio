package sync

import (
	"context"
	"errors"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// fixture wires an Engine to a MemStore with a deterministic clock, and hands out replica handles that
// assign each device's contiguous mutation ids the way the real outbox does.
type fixture struct {
	t     *testing.T
	store *MemStore
	eng   *Engine
	tick  atomic.Int64
}

func newFixture(t *testing.T, epoch string) *fixture {
	t.Helper()
	f := &fixture{t: t, store: NewMemStore(epoch)}
	base := time.UnixMilli(1_766_000_000_000)
	f.eng = New(f.store).WithClock(func() time.Time {
		return base.Add(time.Duration(f.tick.Add(1)) * time.Millisecond)
	})
	return f
}

type replica struct {
	f    *fixture
	id   string
	name string
	next int64
	// cursor is the highest seq this device has pulled.
	cursor int64
}

func (f *fixture) device(id, name string) *replica {
	return &replica{f: f, id: id, name: name}
}

// op stamps the next contiguous mutation id on an op, as the outbox transaction would.
func (r *replica) op(o Op) Op {
	r.next++
	o.MutationID = r.next
	return o
}

// push sends the ops and fails the test if the request itself is refused.
func (r *replica) push(ops ...Op) []Result {
	r.f.t.Helper()
	resp, err := r.f.eng.Push(context.Background(), PushRequest{
		Device: Device{ID: r.id, Name: r.name}, Ops: ops,
	})
	if err != nil {
		r.f.t.Fatalf("push: %v", err)
	}
	return resp.Results
}

func (r *replica) pushErr(ops ...Op) error {
	r.f.t.Helper()
	_, err := r.f.eng.Push(context.Background(), PushRequest{
		Device: Device{ID: r.id, Name: r.name}, Ops: ops,
	})
	return err
}

// create pushes a note.create and returns the new head hash.
func (r *replica) create(path, content string) string {
	r.f.t.Helper()
	res := r.push(r.op(Op{Kind: KindCreate, Path: path, Content: content}))
	return headOf(r.f.t, res[0], ResultOK)
}

func (r *replica) update(path, base, content string) Result {
	r.f.t.Helper()
	return r.push(r.op(Op{Kind: KindUpdate, Path: path, BaseHash: base, Content: content}))[0]
}

func (r *replica) del(path, base string) Result {
	r.f.t.Helper()
	return r.push(r.op(Op{Kind: KindDelete, Path: path, BaseHash: base}))[0]
}

func (r *replica) appendTo(path, content string, create bool) Result {
	r.f.t.Helper()
	return r.push(r.op(Op{Kind: KindAppend, Path: path, Content: content, CreateIfAbsent: create}))[0]
}

// since pulls the log after the replica's cursor and advances it.
func (r *replica) since() SinceResponse {
	r.f.t.Helper()
	resp, err := r.f.eng.Since(context.Background(), r.cursor, 0)
	if err != nil {
		r.f.t.Fatalf("since: %v", err)
	}
	if len(resp.Ops) > 0 {
		r.cursor = resp.Ops[len(resp.Ops)-1].Seq
	}
	return resp
}

func headOf(t *testing.T, res Result, want string) string {
	t.Helper()
	if res.Result != want {
		t.Fatalf("result = %q (%s), want %q", res.Result, res.Reason, want)
	}
	return res.HeadHash
}

func (f *fixture) content(hash string) string {
	f.t.Helper()
	c, err := f.eng.Content(context.Background(), hash)
	if err != nil {
		f.t.Fatalf("content %s: %v", hash, err)
	}
	return c
}

func (f *fixture) snapshot() Snapshot {
	f.t.Helper()
	return f.snapshotFor("")
}

func (f *fixture) snapshotFor(device string) Snapshot {
	f.t.Helper()
	s, err := f.eng.Snapshot(context.Background(), device)
	if err != nil {
		f.t.Fatalf("snapshot: %v", err)
	}
	return s
}

func (f *fixture) versions(path string) []Version {
	f.t.Helper()
	var out []Version
	err := f.store.View(context.Background(), func(tx Tx) error {
		file, err := tx.File(context.Background(), path)
		if err != nil || file == nil {
			return err
		}
		mtx, ok := tx.(*memTx)
		if !ok {
			f.t.Fatal("fixture store is not a MemStore")
		}
		for _, v := range mtx.data.versions {
			if v.FileID == file.ID {
				out = append(out, v)
			}
		}
		return nil
	})
	if err != nil {
		f.t.Fatalf("versions: %v", err)
	}
	return out
}

func (f *fixture) headSeq() int64 {
	f.t.Helper()
	return f.snapshot().HeadSeq
}

// clone simulates a backup: the same database (epoch included) as it stands right now.
func (m *MemStore) clone() *MemStore {
	m.mu.Lock()
	defer m.mu.Unlock()
	return &MemStore{data: cloneData(m.data)}
}

// --- X1 acceptance scenarios (docs/TESTING.md) ------------------------------------------------------

// Scenario 1: two devices start from the same version, both edit offline, both reconnect. The first push
// is accepted, the second conflicts with base, head and incoming intact; keeping mine makes a new version
// and the history keeps both.
func TestScenario1ConflictKeepsBothEdits(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a, b := f.device("dev-a", "Mac"), f.device("dev-b", "Phone")

	base := a.create("ideas.md", "the first line\n")
	_ = f.content(base)
	b.since() // b has the note at base

	// Both edit offline and reconnect. a gets there first.
	ra := a.update("ideas.md", base, "A's edit\n")
	headA := headOf(t, ra, ResultOK)
	rb := b.update("ideas.md", base, "B's edit\n")
	if rb.Result != ResultConflict {
		t.Fatalf("second push = %q, want conflict", rb.Result)
	}
	if rb.Path != "ideas.md" || rb.BaseHash != base || rb.HeadHash != headA || rb.HeadDeleted {
		t.Fatalf("conflict detail = %+v, want path ideas.md base %s head %s", rb, base, headA)
	}

	// The client fetches base and head to show the conflict, then keeps mine: a new version on the head.
	if got := f.content(base); got != "the first line\n" {
		t.Fatalf("base content = %q", got)
	}
	if got := f.content(headA); got != "A's edit\n" {
		t.Fatalf("head content = %q", got)
	}
	headB := headOf(t, b.update("ideas.md", headA, "B's edit\n"), ResultOK)

	v := f.versions("ideas.md")
	if len(v) != 3 {
		t.Fatalf("versions = %d, want 3 (create, A, B)", len(v))
	}
	want := []string{LogCreate, LogUpdate, LogUpdate}
	for i, w := range want {
		if v[i].Kind != w {
			t.Errorf("version %d kind = %q, want %q", i, v[i].Kind, w)
		}
	}
	if v[2].Hash != headB || v[2].ParentHash != headA || v[2].Device != "dev-b" {
		t.Errorf("resolution version = %+v", v[2])
	}
	// Both edits survive in the history.
	if got := f.content(headA); got != "A's edit\n" {
		t.Errorf("A's version lost: %q", got)
	}
	if got := f.content(headB); got != "B's edit\n" {
		t.Errorf("B's version lost: %q", got)
	}
}

// Scenario 2: the push is applied but its response is lost; the client retries the same mutation id and
// gets the same answer, with one new version rather than two.
func TestScenario2ReplayIsIdempotent(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h1 := a.create("ideas.md", "one\n")
	op := a.op(Op{Kind: KindUpdate, Path: "ideas.md", BaseHash: h1, Content: "two\n"})

	first := a.push(op)[0]
	headOf(t, first, ResultOK)
	seqAfterFirst := f.headSeq()
	logAfterFirst := len(f.sinceAll())

	// The retry, even if the device re-sent different bytes under the same id, returns the stored result.
	again := a.push(op)[0]
	againDifferently := a.push(Op{MutationID: op.MutationID, Kind: KindUpdate, Path: "ideas.md", BaseHash: h1, Content: "tampered\n"})[0]

	if again != first || againDifferently != first {
		t.Fatalf("replay results differ:\n first  %+v\n again  %+v\n other  %+v", first, again, againDifferently)
	}
	if got := f.headSeq(); got != seqAfterFirst {
		t.Errorf("head_seq moved on replay: %d -> %d", seqAfterFirst, got)
	}
	if got := len(f.sinceAll()); got != logAfterFirst {
		t.Errorf("sync log grew on replay: %d -> %d", logAfterFirst, got)
	}
	if v := f.versions("ideas.md"); len(v) != 2 {
		t.Errorf("versions = %d, want 2 (create + one update)", len(v))
	}
}

func (f *fixture) sinceAll() []LogEntry {
	f.t.Helper()
	resp, err := f.eng.Since(context.Background(), 0, MaxPullLimit)
	if err != nil {
		f.t.Fatalf("since: %v", err)
	}
	return resp.Ops
}

// Scenario 3 (Go side): an op is one commit. A failure in the middle of writing a version and its log row
// leaves nothing behind, and the retry with the same mutation ids is accepted cleanly.
func TestScenario3BatchIsAtomic(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")

	// Fail the log append of the second op, after its note, file row and version have been written.
	fs := &failingStore{Store: f.store, failLogAt: 2}
	eng := New(fs).WithClock(f.eng.now)
	req := PushRequest{Device: Device{ID: a.id, Name: a.name}, Ops: []Op{
		{MutationID: 1, Kind: KindCreate, Path: "one.md", Content: "first\n"},
		{MutationID: 2, Kind: KindCreate, Path: "two.md", Content: "second\n"},
	}}
	if _, err := eng.Push(context.Background(), req); err == nil {
		t.Fatal("push succeeded past a failing log append")
	}

	if snap := f.snapshot(); len(snap.Files) != 0 || snap.HeadSeq != 0 {
		t.Fatalf("partial commit left behind: %+v", snap)
	}
	if v := f.versions("one.md"); len(v) != 0 {
		t.Fatalf("one.md has %d versions after a refused batch", len(v))
	}
	if got, _ := f.store.data.devices[a.id]; got.lastMutationID != 0 {
		t.Fatalf("device counter advanced to %d after a refused batch", got.lastMutationID)
	}

	// The same batch, retried after the failure clears, is accepted with the same ids.
	out := a.push(req.Ops...)
	if out[0].Result != ResultOK || out[1].Result != ResultOK {
		t.Fatalf("retry = %+v", out)
	}
	if snap := f.snapshot(); len(snap.Files) != 2 || snap.HeadSeq != 2 {
		t.Fatalf("state after retry = %+v, want 2 files and head_seq 2", snap)
	}
}

type failingStore struct {
	Store
	failLogAt int
}

func (s *failingStore) Update(ctx context.Context, fn func(Tx) error) error {
	return s.Store.Update(ctx, func(tx Tx) error {
		return fn(&failingTx{Tx: tx, failLogAt: s.failLogAt})
	})
}

type failingTx struct {
	Tx
	failLogAt int
	appends   int
}

func (t *failingTx) AppendLog(ctx context.Context, e LogEntry) (int64, error) {
	t.appends++
	if t.appends == t.failLogAt {
		return 0, errors.New("simulated crash mid-transaction")
	}
	return t.Tx.AppendLog(ctx, e)
}

// Scenario 4: a delete on one device and an edit on another. The edit's push is refused with a deleted
// conflict (never a silent resurrection, never a silent loss); keeping it as a new note works, and the
// path can be re-created after the tombstone.
func TestScenario4DeleteVsEdit(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a, b := f.device("dev-a", "Mac"), f.device("dev-b", "Phone")
	base := a.create("note.md", "original\n")
	b.since()

	headOf(t, a.del("note.md", base), ResultOK)

	// b's offline edit, started from base, meets the tombstone.
	rb := b.update("note.md", base, "b's unsaved words\n")
	if rb.Result != ResultConflict || !rb.HeadDeleted || rb.HeadHash != base {
		t.Fatalf("edit vs delete = %+v, want conflict with head_deleted", rb)
	}
	// Nothing resurrected: the note is still a tombstone and no new version exists.
	if files := f.snapshot().Files; len(files) != 0 {
		t.Fatalf("tombstoned note is live: %+v", files)
	}
	if v := f.versions("note.md"); len(v) != 2 {
		t.Fatalf("versions = %d, want 2 (create, delete)", len(v))
	}

	// Never a silent loss: keeping the edit as a new note is an ordinary create on the tombstoned path.
	revived := headOf(t, b.push(b.op(Op{Kind: KindCreate, Path: "note.md", Content: "b's unsaved words\n"}))[0], ResultOK)
	if got := f.content(revived); got != "b's unsaved words\n" {
		t.Fatalf("revived note = %q", got)
	}
	v := f.versions("note.md")
	if len(v) != 3 || v[2].Kind != LogCreate || v[2].Hash != revived {
		t.Fatalf("revived history = %+v, want a third create version", v)
	}
}

// Scenario 5: a device bootstraps from a snapshot and matches the server's live heads exactly, and a
// device that missed a stretch of the log catches up through Since.
func TestScenario5SnapshotAndCatchUpMatchHeads(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	_ = a.create("keep.md", "kept\n")
	edited := a.create("edit.md", "v1\n")
	edited2 := headOf(t, a.update("edit.md", edited, "v2\n"), ResultOK)
	gone := a.create("gone.md", "soon gone\n")
	headOf(t, a.del("gone.md", gone), ResultOK)
	appended := a.appendTo("keep.md", "more\n", false)
	headOf(t, appended, ResultOK)

	snap := f.snapshot()
	if snap.HeadSeq != 6 {
		t.Fatalf("head_seq = %d, want 6", snap.HeadSeq)
	}
	if len(snap.Files) != 2 {
		t.Fatalf("snapshot files = %v, want keep.md and edit.md", snap.Files)
	}
	heads := map[string]string{}
	for _, file := range snap.Files {
		heads[file.Path] = file.HeadHash
		body := f.content(file.HeadHash)
		if Hash(body) != file.HeadHash {
			t.Errorf("%s: body hash does not match its head", file.Path)
		}
		if Hash(body) != Hash(f.content(file.HeadHash)) {
			t.Errorf("%s: content is not addressable by hash", file.Path)
		}
	}
	if heads["edit.md"] != edited2 {
		t.Errorf("edit.md head = %s, want %s", heads["edit.md"], edited2)
	}
	if _, has := heads["gone.md"]; has {
		t.Error("snapshot carries a tombstoned note")
	}

	// A device that saw only the first two ops catches up through Since and lands on the same heads.
	page, err := f.eng.Since(context.Background(), 2, MaxPullLimit)
	if err != nil {
		t.Fatal(err)
	}
	if page.More || page.HeadSeq != snap.HeadSeq || len(page.Ops) != 4 {
		t.Fatalf("since 2 = head %d, %d ops, more=%v; want head %d, 4 ops", page.HeadSeq, len(page.Ops), page.More, snap.HeadSeq)
	}
	last := page.Ops[len(page.Ops)-1]
	if last.Seq != snap.HeadSeq {
		t.Errorf("last pulled seq = %d, want %d", last.Seq, snap.HeadSeq)
	}
}

// Empty answers from either store are non-nil slices, so JSON encodes [] rather than null (issue #35).
func TestSinceAndSnapshotEmptyAreNonNil(t *testing.T) {
	f := newFixture(t, "epoch-1")
	since, err := f.eng.Since(context.Background(), 0, 0)
	if err != nil {
		t.Fatalf("since: %v", err)
	}
	if since.Ops == nil {
		t.Error("since ops = nil, want an empty slice")
	}
	snap, err := f.eng.Snapshot(context.Background(), "")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if snap.Files == nil {
		t.Error("snapshot files = nil, want an empty slice")
	}
}

// G12: the server is restored from an older backup. The epoch is the same (it is the same database) but the
// server's head_seq is below the device's cursor; the device diffs and re-pushes, and nothing is lost.
func TestG12RestoreFromBackupDiffsInsteadOfWiping(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a, b := f.device("dev-a", "Mac"), f.device("dev-b", "Phone")

	aNote := a.create("a.md", "v1\n")
	bNote := b.create("b.md", "b1\n")
	backup := f.store.clone() // the backup is taken at seq 2
	if got := b.since(); len(got.Ops) != 2 {
		t.Fatalf("b pulled %d ops at the backup point, want 2", len(got.Ops))
	}

	// After the backup: a edits, creates c and deletes b; b has pulled nothing past seq 2.
	aV2 := headOf(t, a.update("a.md", aNote, "v2\n"), ResultOK)
	cNote := a.create("c.md", "c1\n")
	headOf(t, a.del("b.md", bNote), ResultOK)
	a.cursor = f.headSeq()

	// The server is restored from the backup: same epoch, head_seq 2, a.md at v1, b.md alive, no c.md.
	restored := backup.clone()
	reng := New(restored).WithClock(f.eng.now)

	since, err := reng.Since(context.Background(), a.cursor, 0)
	if err != nil {
		t.Fatal(err)
	}
	if since.Epoch != "epoch-1" {
		t.Fatalf("restored epoch = %q, want the same epoch (it is the backed-up database)", since.Epoch)
	}
	if since.HeadSeq >= a.cursor {
		t.Fatalf("restored head_seq %d is not below a's cursor %d; the fixture does not exercise the rule", since.HeadSeq, a.cursor)
	}

	// The device detects it (epoch differs OR head_seq below cursor → here the cursor rule) and diffs
	// against the snapshot: a.md is newer locally, c.md exists only locally, b.md is tombstoned locally.
	snap, err := reng.Snapshot(context.Background(), a.id)
	if err != nil {
		t.Fatal(err)
	}
	if snap.NextMutationID != 2 {
		t.Fatalf("next_mutation_id = %d, want 2 (the restored ledger remembers a's first create only)", snap.NextMutationID)
	}
	heads := map[string]string{}
	for _, file := range snap.Files {
		heads[file.Path] = file.HeadHash
	}
	if heads["a.md"] != aNote || heads["b.md"] != bNote {
		t.Fatalf("restored snapshot = %v, want a.md at v1 and b.md live", heads)
	}
	if _, has := heads["c.md"]; has {
		t.Fatal("restored snapshot has c.md, which lived only after the backup")
	}

	local := map[string]*string{
		"a.md": &aV2, "b.md": nil, "c.md": &cNote,
	}
	// The client renumbers its pending outbox from the server's counter (D59): a's earlier ids are gone
	// from the restored ledger, and continuing at 6 would be a gap.
	a.next = snap.NextMutationID - 1
	order := []string{"a.md", "b.md", "c.md"}
	var ops []Op
	for _, path := range order {
		head := local[path]
		next := a.next + 1
		a.next = next
		switch {
		case head == nil:
			ops = append(ops, Op{MutationID: next, Kind: KindDelete, Path: path, BaseHash: heads[path]})
		case heads[path] == "":
			ops = append(ops, Op{MutationID: next, Kind: KindCreate, Path: path, Content: f.content(*head)})
		case heads[path] != *head:
			ops = append(ops, Op{MutationID: next, Kind: KindUpdate, Path: path, BaseHash: heads[path], Content: f.content(*head)})
		}
	}
	resp, err := reng.Push(context.Background(), PushRequest{Device: Device{ID: a.id, Name: a.name}, Ops: ops})
	if err != nil {
		t.Fatalf("re-push: %v", err)
	}
	for _, res := range resp.Results {
		if res.Result != ResultOK {
			t.Fatalf("re-push result %+v", res)
		}
	}

	// The restored server now holds a's state exactly.
	after, err := reng.Snapshot(context.Background(), "")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, file := range after.Files {
		got[file.Path] = file.HeadHash
	}
	if len(got) != 2 || got["a.md"] != aV2 || got["c.md"] != cNote {
		t.Fatalf("heads after re-push = %v, want a.md v2 and c.md", got)
	}

	// b, whose cursor was at the restored head (2), sees no mismatch and pulls a's re-pushed ops: those
	// reused seq numbers 3.. are safe for it because it never saw the lost ones.
	bsince, err := reng.Since(context.Background(), b.cursor, 0)
	if err != nil {
		t.Fatal(err)
	}
	if bsince.HeadSeq < b.cursor {
		t.Fatalf("b's cursor %d is ahead of the restored head %d; fixture wrong", b.cursor, bsince.HeadSeq)
	}
	paths := map[string]string{}
	for _, e := range bsince.Ops {
		paths[e.Path] = e.Kind
	}
	if paths["a.md"] != LogUpdate || paths["c.md"] != LogCreate || paths["b.md"] != LogDelete {
		t.Fatalf("b pulled %v, want a.md update, c.md create, b.md delete", paths)
	}
}

// G12, the other half: deleting ink.db and reindexing mints a new epoch, so every device sees the change.
func TestG12NewDatabaseGetsNewEpoch(t *testing.T) {
	old := newFixture(t, "")
	fresh := newFixture(t, "")
	if old.store.Epoch() == fresh.store.Epoch() {
		t.Fatal("two databases minted the same epoch")
	}
	if len(old.store.Epoch()) != 32 {
		t.Fatalf("epoch = %q, want 32 hex chars", old.store.Epoch())
	}
	if got := old.store.clone().Epoch(); got != old.store.Epoch() {
		t.Fatal("a backup copy changed the epoch")
	}
}

// G5: note.append appends verbatim to the current head, with no base_hash; create-if-absent creates today's
// note so two devices capturing the same day both succeed.
func TestG5AppendAndCreateIfAbsent(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a, b := f.device("dev-a", "Mac"), f.device("dev-b", "Phone")
	path := "Journal/2026/2026-12-20.md"

	// Two devices, two captures, one day: both succeed, in the order the server saw them.
	r1 := a.appendTo(path, "- 08:01 coffee\n", true)
	h1 := headOf(t, r1, ResultOK)
	r2 := b.appendTo(path, "- 09:14 a thought\n", true)
	h2 := headOf(t, r2, ResultOK)
	if r2.Seq <= r1.Seq {
		t.Fatalf("seq did not advance: %d then %d", r1.Seq, r2.Seq)
	}
	if got := f.content(h2); got != "- 08:01 coffee\n- 09:14 a thought\n" {
		t.Fatalf("journal = %q", got)
	}
	if got := f.content(h1); got != "- 08:01 coffee\n" {
		t.Fatalf("first append version = %q", got)
	}
	v := f.versions(path)
	if len(v) != 2 || v[0].Kind != LogCreate || v[1].Kind != LogUpdate || v[1].ParentHash != h1 {
		t.Fatalf("append history = %+v, want create then update with parent = head appended to", v)
	}

	// Verbatim: no newline is inserted between the head and the appended bytes.
	plain := a.appendTo("plain.md", "a", true)
	headOf(t, plain, ResultOK)
	if got := f.content(a.appendTo("plain.md", "b", false).HeadHash); got != "ab" {
		t.Fatalf("append was not byte-verbatim: %q", got)
	}

	// Without create_if_absent a missing path is not_found and nothing is created.
	missing := a.appendTo("nope.md", "x", false)
	if missing.Result != ResultNotFound {
		t.Fatalf("append to a missing note = %+v, want not_found", missing)
	}
	if _, err := f.eng.Content(context.Background(), Hash("x")); !errors.Is(err, ErrNotFound) {
		t.Fatalf("not_found append stored content: %v", err)
	}

	// On a tombstoned path, create_if_absent makes a fresh note with the body as written, not an append
	// to the deleted text.
	gone := a.create("gone.md", "old words\n")
	headOf(t, a.del("gone.md", gone), ResultOK)
	revived := headOf(t, a.appendTo("gone.md", "new day\n", true), ResultOK)
	if got := f.content(revived); got != "new day\n" {
		t.Fatalf("create-if-absent on a tombstone = %q, want the body alone", got)
	}
	if v := f.versions("gone.md"); len(v) != 3 || v[2].Kind != LogCreate {
		t.Fatalf("tombstone revive history = %+v", v)
	}
}

// G5 limits: an append that would take the note past 1 MiB is refused and the head stays put.
func TestG5AppendTooLarge(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	big := strings.Repeat("x", MaxNoteBytes-1)
	head := a.create("big.md", big)
	res := a.appendTo("big.md", "yy", false)
	if res.Result != ResultTooLarge {
		t.Fatalf("append past the limit = %+v, want too_large", res)
	}
	if got := len(f.content(head)); got != MaxNoteBytes-1 {
		t.Fatalf("head changed: %d bytes", got)
	}
}

// G11: a conflict blocks only its own path. Ops on other paths keep applying; ops on the conflicted path
// come back blocked; a blocked op is re-evaluated when its path clears, under the same id.
func TestG11ConflictBlocksOnlyItsPath(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a, b := f.device("dev-a", "Mac"), f.device("dev-b", "Phone")
	base := a.create("ideas.md", "v1\n")
	b.since()

	// b's batch: a stale update on ideas.md, then a spread of other ops and a second op on ideas.md.
	stale := b.op(Op{Kind: KindUpdate, Path: "ideas.md", BaseHash: Hash("never the head"), Content: "mine\n"})
	createB := b.op(Op{Kind: KindCreate, Path: "b.md", Content: "b\n"})
	appendBehind := b.op(Op{Kind: KindAppend, Path: "ideas.md", Content: "appended behind the conflict\n"})
	appendC := b.op(Op{Kind: KindAppend, Path: "c.md", Content: "c\n", CreateIfAbsent: true})
	updateBehind := b.op(Op{Kind: KindUpdate, Path: "ideas.md", BaseHash: base, Content: "also behind\n"})

	out := b.push(stale, createB, appendBehind, appendC, updateBehind)
	wantResults := []string{ResultConflict, ResultOK, ResultBlocked, ResultOK, ResultBlocked}
	if len(out) != len(wantResults) {
		t.Fatalf("results = %d, want %d", len(out), len(wantResults))
	}
	for i, want := range wantResults {
		if out[i].Result != want {
			t.Errorf("op %d (%s) = %q, want %q", i+1, out[i].Path, out[i].Result, want)
		}
		if out[i].MutationID != int64(i+1) {
			t.Errorf("op %d result mutation_id = %d", i+1, out[i].MutationID)
		}
	}
	// The other paths really applied.
	if got := f.content(Hash("b\n")); got != "b\n" {
		t.Errorf("b.md = %q", got)
	}
	if got := f.content(Hash("c\n")); got != "c\n" {
		t.Errorf("c.md = %q", got)
	}
	if head := f.content(base); head != "v1\n" {
		t.Errorf("ideas.md changed behind the conflict: %q", head)
	}

	// Every id was recorded, so the device's contiguous counter is at 5 and the conflict replays as-is.
	if got, _ := f.store.data.devices["dev-b"]; got.lastMutationID != 5 {
		t.Fatalf("last_mutation_id = %d, want 5 (blocked ops keep the counter contiguous)", got.lastMutationID)
	}
	replay := b.push(stale)[0]
	if replay != out[0] {
		t.Errorf("replayed conflict = %+v, want %+v", replay, out[0])
	}

	// Resolving with keep-mine is a new op at the tail with a new id; then the blocked ops are re-sent
	// under their original ids and evaluated afresh.
	resolved := b.push(b.op(Op{Kind: KindUpdate, Path: "ideas.md", BaseHash: base, Content: "v2\n"}))
	headV2 := headOf(t, resolved[0], ResultOK)

	reblocked := b.push(appendBehind, updateBehind)
	if reblocked[0].Result != ResultOK {
		t.Fatalf("blocked append after resolution = %+v, want ok", reblocked[0])
	}
	if reblocked[0].MutationID != appendBehind.MutationID {
		t.Errorf("re-sent op changed id: %d", reblocked[0].MutationID)
	}
	if got := f.content(reblocked[0].HeadHash); got != "v2\nappended behind the conflict\n" {
		t.Errorf("append after resolution = %q", got)
	}
	// The stale update still conflicts against the new head, and nothing is lost.
	if reblocked[1].Result != ResultConflict {
		t.Fatalf("stale op after resolution = %+v, want conflict against the new head", reblocked[1])
	}
	if got := f.content(headV2); got != "v2\n" {
		t.Errorf("head v2 = %q", got)
	}
}

// A gap in a device's mutation ids refuses the whole batch: nothing applies, nothing is recorded.
func TestGapRefusesWholeBatch(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	headOf(t, a.push(a.op(Op{Kind: KindCreate, Path: "one.md", Content: "1\n"}))[0], ResultOK)

	err := a.pushErr(
		Op{MutationID: 3, Kind: KindCreate, Path: "two.md", Content: "2\n"},
		Op{MutationID: 4, Kind: KindCreate, Path: "three.md", Content: "3\n"},
	)
	if !errors.Is(err, ErrGap) {
		t.Fatalf("push with a gap = %v, want ErrGap", err)
	}
	snap := f.snapshot()
	if snap.HeadSeq != 1 || len(snap.Files) != 1 {
		t.Fatalf("a refused batch changed the store: %+v", snap)
	}
	// The device can still send the missing id next.
	headOf(t, a.push(Op{MutationID: 2, Kind: KindCreate, Path: "two.md", Content: "2\n"})[0], ResultOK)
}

// --- The rest of the contract surface -----------------------------------------------------------------

func TestCreateUpdateDeleteRules(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")

	// create on a live path conflicts with exists.
	h1 := a.create("note.md", "v1\n")
	dup := a.push(a.op(Op{Kind: KindCreate, Path: "note.md", Content: "again\n"}))[0]
	if dup.Result != ResultConflict || dup.Reason != "exists" || dup.HeadHash != h1 || dup.HeadDeleted {
		t.Fatalf("create on live path = %+v", dup)
	}

	// update with a stale base conflicts; update on a missing note conflicts as deleted.
	stale := a.update("note.md", Hash("other\n"), "v2\n")
	if stale.Result != ResultConflict || stale.Reason != "stale" || stale.HeadHash != h1 {
		t.Fatalf("stale update = %+v", stale)
	}
	missing := a.update("absent.md", h1, "v2\n")
	if missing.Result != ResultConflict || !missing.HeadDeleted {
		t.Fatalf("update on a missing note = %+v, want a deleted conflict", missing)
	}
	if noBase := a.push(a.op(Op{Kind: KindUpdate, Path: "note.md", Content: "v2\n"}))[0]; noBase.Result != ResultConflict {
		t.Fatalf("update without base_hash = %+v, want conflict", noBase)
	}

	// the happy update.
	h2 := headOf(t, a.update("note.md", h1, "v2\n"), ResultOK)

	// delete: stale base conflicts; the right base tombstones and keeps the head hash.
	if res := a.del("note.md", h1); res.Result != ResultConflict || res.Reason != "stale" {
		t.Fatalf("stale delete = %+v", res)
	}
	del := a.del("note.md", h2)
	if del.Result != ResultOK || del.HeadHash != h2 {
		t.Fatalf("delete = %+v", del)
	}
	if res := a.del("note.md", h2); res.Result != ResultConflict || !res.HeadDeleted {
		t.Fatalf("delete on a tombstone = %+v, want a deleted conflict", res)
	}
	// The tombstoned head's bytes are still stored for history and restore.
	if got := f.content(h2); got != "v2\n" {
		t.Fatalf("history lost the deleted head: %q", got)
	}
	// A note that never existed cannot be deleted either.
	if res := a.del("never.md", h1); res.Result != ResultConflict || !res.HeadDeleted {
		t.Fatalf("delete on a missing note = %+v", res)
	}
}

func TestMoveRules(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h1 := a.create("ideas.md", "v1\n")
	a.create("taken.md", "taken\n")

	// moving onto a live path conflicts with exists and names the destination.
	onto := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "taken.md", BaseHash: h1}))[0]
	if onto.Result != ResultConflict || onto.Reason != "exists" || onto.ToPath != "taken.md" {
		t.Fatalf("move onto a live note = %+v", onto)
	}
	// stale base, same path, bad destination.
	if res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "x.md", BaseHash: Hash("nope\n")}))[0]; res.Result != ResultConflict {
		t.Fatalf("stale move = %+v", res)
	}
	if res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "ideas.md", BaseHash: h1}))[0]; res.Result != ResultInvalid {
		t.Fatalf("move onto itself = %+v", res)
	}
	if res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "noext", BaseHash: h1}))[0]; res.Result != ResultInvalid {
		t.Fatalf("move to a non-markdown path = %+v", res)
	}

	// the real move: one log entry, destination gets the head, source becomes a tombstone.
	res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "projects/ideas.md", BaseHash: h1}))[0]
	if res.Result != ResultOK || res.HeadHash != h1 || res.Path != "ideas.md" || res.ToPath != "projects/ideas.md" {
		t.Fatalf("move = %+v", res)
	}
	last := f.sinceAll()
	entry := last[len(last)-1]
	if entry.Kind != LogMove || entry.Path != "projects/ideas.md" || entry.FromPath != "ideas.md" || entry.HeadHash != h1 {
		t.Fatalf("move log entry = %+v", entry)
	}
	heads := map[string]File{}
	for _, file := range f.snapshot().Files {
		heads[file.Path] = file
	}
	if _, live := heads["ideas.md"]; live {
		t.Error("the moved-from path is still live")
	}
	if heads["projects/ideas.md"].HeadHash != h1 {
		t.Errorf("destination head = %+v", heads["projects/ideas.md"])
	}
	if v := f.versions("projects/ideas.md"); len(v) != 1 || v[0].Kind != LogMove || v[0].ParentHash != h1 {
		t.Errorf("destination history = %+v", v)
	}
	// moving onto a tombstoned path is allowed (D62: a tombstone does not collide).
	gone := a.create("gone.md", "g\n")
	a.del("gone.md", gone)
	if res := a.push(a.op(Op{Kind: KindMove, Path: "taken.md", ToPath: "gone.md", BaseHash: Hash("taken\n")}))[0]; res.Result != ResultOK {
		t.Fatalf("move onto a tombstone = %+v, want ok", res)
	}
}

func TestBlobPutRules(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	data := []byte("not really a png, but it hashes like one")
	blob := f.store.PutBlob("image/png", data)

	// no matching bytes uploaded → invalid.
	missing := a.push(a.op(Op{
		Kind: KindBlobPut, Path: "attachments/2026/12/shot.png",
		Hash: Hash("something else"), Size: blob.Size, MediaType: "image/png",
	}))[0]
	if missing.Result != ResultInvalid || missing.Reason != "blob_missing" {
		t.Fatalf("blob.put without bytes = %+v", missing)
	}
	// wrong size or media type → invalid; unsupported type → invalid.
	if res := a.push(a.op(Op{Kind: KindBlobPut, Path: "attachments/x.png", Hash: blob.Hash, Size: blob.Size + 1, MediaType: "image/png"}))[0]; res.Result != ResultInvalid {
		t.Fatalf("blob.put size mismatch = %+v", res)
	}
	if res := a.push(a.op(Op{Kind: KindBlobPut, Path: "attachments/x.png", Hash: blob.Hash, Size: blob.Size, MediaType: "image/jpeg"}))[0]; res.Result != ResultInvalid {
		t.Fatalf("blob.put media type mismatch = %+v", res)
	}
	if res := a.push(a.op(Op{Kind: KindBlobPut, Path: "attachments/x.pdf", Hash: blob.Hash, Size: blob.Size, MediaType: "application/pdf"}))[0]; res.Result != ResultInvalid {
		t.Fatalf("blob.put unsupported media type = %+v", res)
	}
	if res := a.push(a.op(Op{Kind: KindBlobPut, Path: "attachments/x.png", Hash: blob.Hash, Size: MaxBlobBytes + 1, MediaType: "image/png"}))[0]; res.Result != ResultTooLarge {
		t.Fatalf("blob.put over the limit = %+v, want too_large", res)
	}

	// the real put: an attachment row, a version and a "blob" log entry.
	res := a.push(a.op(Op{
		Kind: KindBlobPut, Path: "attachments/2026/12/shot.png",
		Hash: blob.Hash, Size: blob.Size, MediaType: "image/png",
	}))[0]
	if res.Result != ResultOK || res.HeadHash != blob.Hash {
		t.Fatalf("blob.put = %+v", res)
	}
	files := f.snapshot().Files
	if len(files) != 1 || files[0].Kind != FileAttachment || files[0].HeadHash != blob.Hash || files[0].Size != blob.Size {
		t.Fatalf("attachment row = %+v", files)
	}
	last := f.sinceAll()
	if e := last[len(last)-1]; e.Kind != LogBlob || e.HeadHash != blob.Hash {
		t.Fatalf("blob log entry = %+v", e)
	}
	// a second put on the same live path conflicts with exists.
	again := a.push(a.op(Op{Kind: KindBlobPut, Path: "attachments/2026/12/shot.png", Hash: blob.Hash, Size: blob.Size, MediaType: "image/png"}))[0]
	if again.Result != ResultConflict || again.Reason != "exists" {
		t.Fatalf("blob.put on a live path = %+v", again)
	}
	// the bytes are readable through the transaction.
	if err := f.store.View(context.Background(), func(tx Tx) error {
		got, err := tx.Blob(context.Background(), blob.Hash)
		if err != nil {
			return err
		}
		if string(got.Data) != string(data) || got.MediaType != "image/png" {
			t.Errorf("blob round trip = %+v", got)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestRequestValidation(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")

	// no device id.
	if _, err := f.eng.Push(context.Background(), PushRequest{Ops: []Op{{MutationID: 1, Kind: KindCreate, Path: "a.md", Content: "a"}}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("push without device = %v, want ErrInvalid", err)
	}
	// a batch over the op limit.
	ops := make([]Op, 0, MaxBatchOps+1)
	for i := 1; i <= MaxBatchOps+1; i++ {
		ops = append(ops, Op{MutationID: int64(i), Kind: KindCreate, Path: "x.md", Content: "x"})
	}
	if _, err := f.eng.Push(context.Background(), PushRequest{Device: Device{ID: a.id}, Ops: ops}); !errors.Is(err, ErrTooLarge) {
		t.Errorf("oversized batch = %v, want ErrTooLarge", err)
	}
	// a non-positive mutation id refuses the batch.
	if err := a.pushErr(Op{MutationID: 0, Kind: KindCreate, Path: "a.md", Content: "a"}); !errors.Is(err, ErrInvalid) {
		t.Errorf("mutation id 0 = %v, want ErrInvalid", err)
	}

	// per-op refusals.
	cases := []struct {
		op     Op
		result string
		reason string
	}{
		{Op{Kind: "note.explode", Path: "a.md"}, ResultInvalid, "kind"},
		{Op{Kind: KindCreate, Path: "../escape.md", Content: "a"}, ResultInvalid, "dot_segment"},
		{Op{Kind: KindCreate, Path: "/abs.md", Content: "a"}, ResultInvalid, "slash"},
		{Op{Kind: KindCreate, Path: "note.txt", Content: "a"}, ResultInvalid, "not_markdown"},
		{Op{Kind: KindCreate, Path: "big.md", Content: strings.Repeat("y", MaxNoteBytes+1)}, ResultTooLarge, "note"},
		{Op{Kind: KindUpdate, Path: "bad.txt", Content: "a"}, ResultInvalid, "not_markdown"},
	}
	for i, tc := range cases {
		res := a.push(a.op(tc.op))[0]
		if res.Result != tc.result || res.Reason != tc.reason {
			t.Errorf("case %d %q: got %q/%q, want %q/%q", i, tc.op.Kind, res.Result, res.Reason, tc.result, tc.reason)
		}
	}

	// empty batch is a no-op with the epoch.
	resp, err := f.eng.Push(context.Background(), PushRequest{Device: Device{ID: "dev-empty"}})
	if err != nil || resp.Epoch != "epoch-1" || len(resp.Results) != 0 {
		t.Errorf("empty batch = %+v, %v", resp, err)
	}
}

func TestPathProblemTable(t *testing.T) {
	cases := []struct {
		path string
		note bool
		want string
	}{
		{"ideas.md", true, ""},
		{"Journal/2026/2026-12-20.md", true, ""},
		{"attachments/2026/12/shot.png", false, ""},
		{"screenshot.png", false, ""},
		{"", true, "empty"},
		{strings.Repeat("a", 509) + ".md", true, ""}, // exactly 512 bytes
		{strings.Repeat("a", 510) + ".md", true, "too_long"},
		{strings.Repeat("a", 513), true, "too_long"},
		{"bad\xff.md", true, "not_utf8"},
		{"nul\x00.md", true, "nul"},
		{`back\slash.md`, true, "backslash"},
		{"/leading.md", true, "slash"},
		{"trailing.md/", true, "slash"},
		{"a//b.md", true, "empty_segment"},
		{"./a.md", true, "dot_segment"},
		{"a/../b.md", true, "dot_segment"},
		{"a/./b.md", true, "dot_segment"},
		{"note.txt", true, "not_markdown"},
		{".md", true, "empty_name"},
		{"folder/.md", true, "empty_name"},
		{"attachments/x.png", true, "not_markdown"},
	}
	for _, tc := range cases {
		if got := PathProblem(tc.path, tc.note); got != tc.want {
			t.Errorf("PathProblem(%q, %v) = %q, want %q", tc.path, tc.note, got, tc.want)
		}
	}
}

func TestHashAndValidHash(t *testing.T) {
	if got := Hash(""); got != "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" {
		t.Errorf("Hash(\"\") = %s", got)
	}
	if !ValidHash(Hash("anything")) {
		t.Error("ValidHash refused a real hash")
	}
	for _, bad := range []string{"", "abc", strings.ToUpper(Hash("x")), strings.Repeat("g", 64), Hash("x") + "0"} {
		if ValidHash(bad) {
			t.Errorf("ValidHash(%q) = true", bad)
		}
	}
	if ValidMediaType("text/plain") || !ValidMediaType("image/webp") || !ValidMediaType("audio/mp4") {
		t.Error("ValidMediaType")
	}
	// S3c (D101): the attachment cap fits the largest file in the real vault (a 47.1 MiB recording).
	if MaxBlobBytes < 50<<20 {
		t.Errorf("MaxBlobBytes = %d, want at least 50 MiB", MaxBlobBytes)
	}
}

func TestSincePagingAndErrors(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	for i := 1; i <= 5; i++ {
		a.appendTo("log.md", "line\n", true)
	}

	page, err := f.eng.Since(context.Background(), 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Ops) != 2 || !page.More || page.HeadSeq != 5 || page.Epoch != "epoch-1" {
		t.Fatalf("first page = %+v", page)
	}
	if page.Ops[0].Seq != 1 || page.Ops[1].Seq != 2 {
		t.Fatalf("page order = %+v", page.Ops)
	}
	page2, err := f.eng.Since(context.Background(), 2, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(page2.Ops) != 2 || !page2.More || page2.Ops[0].Seq != 3 {
		t.Fatalf("second page = %+v", page2)
	}
	last, err := f.eng.Since(context.Background(), 4, 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(last.Ops) != 1 || last.More || last.Ops[0].Seq != 5 {
		t.Fatalf("third page = %+v", last)
	}
	// a cursor at the head returns nothing.
	empty, err := f.eng.Since(context.Background(), 5, 100)
	if err != nil || len(empty.Ops) != 0 || empty.More || empty.HeadSeq != 5 {
		t.Fatalf("cursor at head = %+v, %v", empty, err)
	}
	// limit 0 takes the default, an oversized limit is capped.
	if page, err := f.eng.Since(context.Background(), 0, 0); err != nil || len(page.Ops) != 5 {
		t.Fatalf("default limit = %+v, %v", page, err)
	}
	if _, err := f.eng.Since(context.Background(), -1, 10); !errors.Is(err, ErrInvalid) {
		t.Errorf("negative cursor = %v, want ErrInvalid", err)
	}
	// Content: a malformed hash is invalid, a well-formed unknown hash is not found.
	if _, err := f.eng.Content(context.Background(), "zzz"); !errors.Is(err, ErrInvalid) {
		t.Errorf("malformed hash = %v, want ErrInvalid", err)
	}
	if _, err := f.eng.Content(context.Background(), Hash("never stored")); !errors.Is(err, ErrNotFound) {
		t.Errorf("unknown hash = %v, want ErrNotFound", err)
	}
}

func TestContextCancelled(t *testing.T) {
	f := newFixture(t, "epoch-1")
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := f.eng.Push(ctx, PushRequest{Device: Device{ID: "dev-a"}, Ops: []Op{{MutationID: 1, Kind: KindCreate, Path: "a.md"}}}); !errors.Is(err, context.Canceled) {
		t.Errorf("push on a cancelled context = %v", err)
	}
	if _, err := f.eng.Since(ctx, 0, 10); !errors.Is(err, context.Canceled) {
		t.Errorf("since on a cancelled context = %v", err)
	}
	if _, err := f.eng.Snapshot(ctx, ""); !errors.Is(err, context.Canceled) {
		t.Errorf("snapshot on a cancelled context = %v", err)
	}
}

// D61: an append keeps its own version and closes the coalescing window, so a same-device update inside
// five minutes must not replace the append's row. MemStore mirrors the SQLite store's rule.
func TestCoalescingAppendClosesWindow(t *testing.T) {
	f := newFixture(t, "epoch-1")
	dev := f.device("dev1", "dev1")

	head := dev.create("journal.md", "0\n")
	upd := dev.update("journal.md", head, "1\n")
	if upd.Result != ResultOK {
		t.Fatalf("update: %+v", upd)
	}
	app := dev.appendTo("journal.md", "- capture\n", false)
	if app.Result != ResultOK {
		t.Fatalf("append: %+v", app)
	}
	upd2 := dev.update("journal.md", app.HeadHash, "2\n")
	if upd2.Result != ResultOK {
		t.Fatalf("update after append: %+v", upd2)
	}
	versions, logLen := f.counts()
	if logLen != 4 {
		t.Fatalf("log rows = %d, want 4", logLen)
	}
	if versions != 4 {
		t.Fatalf("versions = %d, want 4: create, update window, append, new update window", versions)
	}
	// The append's version still holds the appended content (it was not replaced).
	appended := false
	for _, v := range f.versions("journal.md") {
		if v.Hash == Hash("1\n- capture\n") {
			appended = true
		}
	}
	if !appended {
		t.Fatal("the append's version is gone")
	}
	// A further update inside the new window coalesces into it.
	upd3 := dev.update("journal.md", upd2.HeadHash, "3\n")
	if upd3.Result != ResultOK {
		t.Fatalf("second update in window: %+v", upd3)
	}
	if versions, _ = f.counts(); versions != 4 {
		t.Fatalf("versions after another update in the window = %d, want 4", versions)
	}
}

// trackingStore records whether a callback ran while the store's write transaction was held.
type trackingStore struct {
	*MemStore
	inUpdate bool
}

func (s *trackingStore) Update(ctx context.Context, fn func(Tx) error) error {
	s.inUpdate = true
	defer func() { s.inUpdate = false }()
	return s.MemStore.Update(ctx, fn)
}

// The filesystem watcher's disk read must happen inside the writer lock: reading before it let an
// update-then-move in one push be resurrected at the old path by the queued watcher event.
func TestApplyLocalSourceReadsInsideTheWriteTransaction(t *testing.T) {
	st := &trackingStore{MemStore: NewMemStore("epoch")}
	eng := New(st)
	ctx := context.Background()
	var sourceInside bool
	err := eng.ApplyLocalSource(ctx, DeviceFS, "Inbox/slip.md", func() ([]byte, bool, bool, error) {
		sourceInside = st.inUpdate
		return []byte("a thought\n"), true, true, nil
	})
	if err != nil {
		t.Fatalf("ApplyLocalSource: %v", err)
	}
	if !sourceInside {
		t.Fatal("the source read ran outside the write transaction")
	}
	// apply=false is a clean no-op; exists=false tombstones the live note.
	if skipErr := eng.ApplyLocalSource(ctx, DeviceFS, "Inbox/slip.md", func() ([]byte, bool, bool, error) {
		return nil, false, false, nil
	}); skipErr != nil {
		t.Fatalf("skip: %v", skipErr)
	}
	err = st.View(ctx, func(tx Tx) error {
		f, ferr := tx.File(ctx, "Inbox/slip.md")
		if ferr != nil {
			return ferr
		}
		if f == nil || f.Deleted {
			t.Fatalf("file after apply = %+v, want a live note", f)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("View: %v", err)
	}
	if delErr := eng.ApplyLocalSource(ctx, DeviceFS, "Inbox/slip.md", func() ([]byte, bool, bool, error) {
		return nil, false, true, nil
	}); delErr != nil {
		t.Fatalf("tombstone: %v", delErr)
	}
	err = st.View(ctx, func(tx Tx) error {
		f, ferr := tx.File(ctx, "Inbox/slip.md")
		if ferr != nil {
			return ferr
		}
		if f == nil || !f.Deleted {
			t.Fatalf("file after tombstone = %+v, want deleted", f)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("View: %v", err)
	}
}

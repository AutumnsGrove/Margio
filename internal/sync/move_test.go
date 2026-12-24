package sync

import (
	"context"
	"strings"
	"testing"
)

// liveContent returns the head content of one live note in the fixture store.
func (f *fixture) liveContent(path string) string {
	f.t.Helper()
	var out string
	err := f.store.View(context.Background(), func(tx Tx) error {
		file, err := tx.File(context.Background(), path)
		if err != nil {
			return err
		}
		if file == nil || file.Deleted {
			return nil
		}
		out, err = tx.NoteContent(context.Background(), file.HeadHash)
		return err
	})
	if err != nil {
		f.t.Fatalf("liveContent %s: %v", path, err)
	}
	return out
}

func (f *fixture) fileID(path string) int64 {
	f.t.Helper()
	var id int64
	err := f.store.View(context.Background(), func(tx Tx) error {
		file, err := tx.File(context.Background(), path)
		if err != nil || file == nil {
			return err
		}
		id = file.ID
		return nil
	})
	if err != nil {
		f.t.Fatalf("fileID %s: %v", path, err)
	}
	return id
}

func TestMoveRewritesIncomingBasenameLinks(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("Ideas.md", "The note itself links [[Ideas]] and stays as written.\n")
	a.create("notes/Index.md", "Links: [[Ideas]], [[ideas|alias]], [[Ideas#H|shown]], ![[Ideas]].\n")
	indexHash := Hash("Links: [[Ideas]], [[ideas|alias]], [[Ideas#H|shown]], ![[Ideas]].\n")
	a.create("notes/Path.md", "A path link [[notes/Ideas|path]] is not a basename link.\n")
	a.create("notes/Code.md", "Inline `[[Ideas]]` and\n```\n[[Ideas]]\n```\nstay.\n")
	headBefore := f.headSeq()

	res := a.push(a.op(Op{Kind: KindMove, Path: "Ideas.md", ToPath: "Projects/New ideas.md", BaseHash: h}))[0]
	if res.Result != ResultOK || res.ToPath != "Projects/New ideas.md" {
		t.Fatalf("move = %+v", res)
	}
	selfHash := Hash("The note itself links [[New ideas]] and stays as written.\n")
	if res.HeadHash != selfHash {
		t.Errorf("move result head = %s, want the rewritten self-link hash %s", res.HeadHash, selfHash)
	}

	// The moved note's own self-link is rewritten to its new title, and the source is a tombstone.
	if got := f.liveContent("Projects/New ideas.md"); got != "The note itself links [[New ideas]] and stays as written.\n" {
		t.Errorf("moved note body = %q", got)
	}
	selfVersions := f.versions("Projects/New ideas.md")
	if len(selfVersions) != 2 || selfVersions[1].Kind != LogUpdate ||
		selfVersions[1].Device != DeviceRename ||
		selfVersions[1].Hash != Hash("The note itself links [[New ideas]] and stays as written.\n") {
		t.Errorf("moved note versions = %+v, want move + self rewrite", selfVersions)
	}
	if got := f.liveContent("Ideas.md"); got != "" {
		t.Errorf("source still live: %q", got)
	}
	// The linking note is rewritten, one version, one log row, attributed to the mechanical rename device.
	if got := f.liveContent("notes/Index.md"); got != "Links: [[New ideas]], [[New ideas|alias]], [[New ideas#H|shown]], ![[New ideas]].\n" {
		t.Errorf("rewritten link note = %q", got)
	}
	// Path-qualified links and links in code are left alone.
	if got := f.liveContent("notes/Path.md"); got != "A path link [[notes/Ideas|path]] is not a basename link.\n" {
		t.Errorf("path link changed: %q", got)
	}
	if got := f.liveContent("notes/Code.md"); got != "Inline `[[Ideas]]` and\n```\n[[Ideas]]\n```\nstay.\n" {
		t.Errorf("code changed: %q", got)
	}

	versions := f.versions("notes/Index.md")
	if len(versions) != 2 {
		t.Fatalf("versions of rewritten note = %+v, want create + one rewrite", versions)
	}
	rewrite := versions[len(versions)-1]
	wantHash := Hash("Links: [[New ideas]], [[New ideas|alias]], [[New ideas#H|shown]], ![[New ideas]].\n")
	if rewrite.Hash != wantHash || rewrite.ParentHash != indexHash || rewrite.Kind != LogUpdate ||
		rewrite.Device != DeviceRename || rewrite.Coalesce {
		t.Errorf("rewrite version = %+v", rewrite)
	}
	if got := f.versions("notes/Path.md"); len(got) != 1 {
		t.Errorf("untouched note gained versions: %+v", got)
	}

	// Log: the move row, the other note's rewrite, then the moved note's own self-link rewrite.
	log := f.sinceAll()[headBefore:]
	if len(log) != 3 {
		t.Fatalf("log entries after move = %+v, want move + two rewrites", log)
	}
	if log[0].Kind != LogMove || log[0].Path != "Projects/New ideas.md" || log[0].FromPath != "Ideas.md" {
		t.Errorf("move log row = %+v", log[0])
	}
	if log[1].Kind != LogUpdate || log[1].Path != "notes/Index.md" || log[1].Device != DeviceRename || log[1].HeadHash != wantHash {
		t.Errorf("rewrite log row = %+v", log[1])
	}
	if log[2].Kind != LogUpdate || log[2].Path != "Projects/New ideas.md" || log[2].Device != DeviceRename ||
		log[2].HeadHash != Hash("The note itself links [[New ideas]] and stays as written.\n") {
		t.Errorf("self rewrite log row = %+v", log[2])
	}
}

func TestMoveFolderOnlyDoesNotRewrite(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("Ideas.md", "body\n")
	a.create("A.md", "See [[Ideas]].\n")
	headBefore := f.headSeq()

	res := a.push(a.op(Op{Kind: KindMove, Path: "Ideas.md", ToPath: "Projects/Ideas.md", BaseHash: h}))[0]
	if res.Result != ResultOK {
		t.Fatalf("move = %+v", res)
	}
	if got := f.liveContent("A.md"); got != "See [[Ideas]].\n" {
		t.Errorf("folder move rewrote a link: %q", got)
	}
	if got := len(f.sinceAll()[headBefore:]); got != 1 {
		t.Errorf("log rows after folder-only move = %d, want 1", got)
	}
	if got := f.versions("A.md"); len(got) != 1 {
		t.Errorf("A.md gained versions: %+v", got)
	}
}

func TestMoveRewritesOnlyLinksThatResolvedToTheMovedNote(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h1 := a.create("a/Ideas.md", "one\n")
	h2 := a.create("b/Ideas.md", "two\n")
	a.create("b/Note.md", "Same folder link [[Ideas]].\n")

	// A basename link from b/ resolves to b/Ideas.md (same folder), so renaming a/Ideas.md leaves it alone.
	if res := a.push(a.op(Op{Kind: KindMove, Path: "a/Ideas.md", ToPath: "a/Other.md", BaseHash: h1}))[0]; res.Result != ResultOK {
		t.Fatalf("first move = %+v", res)
	}
	if got := f.liveContent("b/Note.md"); got != "Same folder link [[Ideas]].\n" {
		t.Errorf("unrelated note rewritten: %q", got)
	}

	// Renaming b/Ideas.md touches the note whose link resolved to it.
	if res := a.push(a.op(Op{Kind: KindMove, Path: "b/Ideas.md", ToPath: "b/Same ideas.md", BaseHash: h2}))[0]; res.Result != ResultOK {
		t.Fatalf("second move = %+v", res)
	}
	if got := f.liveContent("b/Note.md"); got != "Same folder link [[Same ideas]].\n" {
		t.Errorf("incoming link not rewritten: %q", got)
	}
}

func TestMoveCaseOnlyRenamesInPlaceAndRewrites(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("ideas.md", "body\n")
	a.create("A.md", "See [[ideas]].\n")
	idBefore := f.fileID("ideas.md")
	headBefore := f.headSeq()

	res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "Ideas.md", BaseHash: h}))[0]
	if res.Result != ResultOK || res.ToPath != "Ideas.md" {
		t.Fatalf("case-only move = %+v", res)
	}
	if got := f.fileID("Ideas.md"); got != idBefore {
		t.Errorf("case-only rename changed the file row: %d -> %d", idBefore, got)
	}
	if got := f.liveContent("Ideas.md"); got != "body\n" {
		t.Errorf("moved content = %q", got)
	}
	for _, file := range f.snapshot().Files {
		if file.Path == "ideas.md" {
			t.Errorf("old spelling is still live: %+v", file)
		}
	}
	versions := f.versions("Ideas.md")
	if len(versions) != 2 || versions[1].Kind != LogMove || versions[1].ParentHash != h {
		t.Errorf("case-only rename versions = %+v", versions)
	}
	log := f.sinceAll()[headBefore:]
	if len(log) != 2 || log[0].Kind != LogMove || log[0].Path != "Ideas.md" || log[0].FromPath != "ideas.md" {
		t.Fatalf("case-only log = %+v", log)
	}
	if got := f.liveContent("A.md"); got != "See [[Ideas]].\n" {
		t.Errorf("incoming link spelling not rewritten: %q", got)
	}
}

func TestMoveOntoTombstonedPathRevivesIt(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	gone := a.create("gone.md", "old words\n")
	if res := a.del("gone.md", gone); res.Result != ResultOK {
		t.Fatalf("delete = %+v", res)
	}
	taken := a.create("taken.md", "new words\n")
	headBefore := f.headSeq()

	res := a.push(a.op(Op{Kind: KindMove, Path: "taken.md", ToPath: "gone.md", BaseHash: taken}))[0]
	if res.Result != ResultOK {
		t.Fatalf("move onto tombstone = %+v", res)
	}
	if got := f.liveContent("gone.md"); got != "new words\n" {
		t.Errorf("revived destination content = %q", got)
	}
	if got := f.liveContent("taken.md"); got != "" {
		t.Errorf("source still live: %q", got)
	}
	versions := f.versions("gone.md")
	last := versions[len(versions)-1]
	if last.Kind != LogMove || last.Hash != Hash("new words\n") {
		t.Errorf("destination history = %+v", versions)
	}
	log := f.sinceAll()[headBefore:]
	if len(log) != 1 || log[0].Kind != LogMove || log[0].Path != "gone.md" || log[0].FromPath != "taken.md" {
		t.Errorf("move onto tombstone log = %+v", log)
	}
}

func TestMoveRefusesLiveCaseFoldCollision(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("ideas.md", "one\n")
	a.create("Taken.md", "two\n")
	res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "TAKEN.md", BaseHash: h}))[0]
	if res.Result != ResultConflict || res.Reason != "exists" {
		t.Fatalf("fold collision move = %+v", res)
	}
}

func TestMoveSkipsRewriteThatWouldExceedTheSizeLimit(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("Ideas.md", "body\n")
	big := strings.Repeat("a", MaxNoteBytes-10) + "[[Ideas]]"
	if len(big) > MaxNoteBytes {
		t.Fatalf("fixture note too large: %d", len(big))
	}
	a.create("Big.md", big)

	res := a.push(a.op(Op{Kind: KindMove, Path: "Ideas.md", ToPath: "A much longer title for ideas.md", BaseHash: h}))[0]
	if res.Result != ResultOK {
		t.Fatalf("move = %+v", res)
	}
	if got := f.liveContent("Big.md"); got != big {
		t.Errorf("oversized rewrite changed the note (len %d, want %d)", len(got), len(big))
	}
	if got := f.versions("Big.md"); len(got) != 1 {
		t.Errorf("skipped rewrite minted a version: %+v", got)
	}
}

func TestMoveLeavesLinkAloneWhenNewBasenameResolvesElsewhere(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	a.create("b/New.md", "already here\n")
	h := a.create("a/Old.md", "body\n")
	a.create("b/Note.md", "See [[Old]].\n")
	a.create("a/Other.md", "See [[Old]] too.\n")
	headBefore := f.headSeq()

	res := a.push(a.op(Op{Kind: KindMove, Path: "a/Old.md", ToPath: "a/New.md", BaseHash: h}))[0]
	if res.Result != ResultOK {
		t.Fatalf("move = %+v", res)
	}
	// From b/, [[New]] prefers the same-folder b/New.md, so rewriting would silently retarget the link.
	if got := f.liveContent("b/Note.md"); got != "See [[Old]].\n" {
		t.Errorf("link that would retarget was rewritten: %q", got)
	}
	// From a/, [[New]] resolves to the moved note, so the rewrite is safe.
	if got := f.liveContent("a/Other.md"); got != "See [[New]] too.\n" {
		t.Errorf("safe incoming link not rewritten: %q", got)
	}
	if got := len(f.sinceAll()[headBefore:]); got != 2 {
		t.Errorf("log rows = %d, want the move and one rewrite", got)
	}
}

func TestMoveCaseOnlyOntoTombstonedPath(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	old := a.create("Ideas.md", "old words\n")
	if res := a.del("Ideas.md", old); res.Result != ResultOK {
		t.Fatalf("delete = %+v", res)
	}
	h := a.create("ideas.md", "new words\n")

	res := a.push(a.op(Op{Kind: KindMove, Path: "ideas.md", ToPath: "Ideas.md", BaseHash: h}))[0]
	if res.Result != ResultOK || res.ToPath != "Ideas.md" {
		t.Fatalf("case-only move onto tombstone = %+v", res)
	}
	if got := f.liveContent("Ideas.md"); got != "new words\n" {
		t.Errorf("revived content = %q", got)
	}
	if got := f.liveContent("ideas.md"); got != "" {
		t.Errorf("source still live: %q", got)
	}
	versions := f.versions("Ideas.md")
	if len(versions) < 2 || versions[len(versions)-1].Kind != LogMove {
		t.Errorf("destination versions = %+v", versions)
	}
}

func TestMoveRewritesPathQualifiedAndMarkdownLinks(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("Projects/Old.md", "body\n")
	a.create("Notes/A.md", "Path [[Projects/Old|shown]] and [md](Projects/Old.md \"t\") plus [[Projects/Old#H]].\n")
	headBefore := f.headSeq()

	res := a.push(a.op(Op{Kind: KindMove, Path: "Projects/Old.md", ToPath: "Archive/New.md", BaseHash: h}))[0]
	if res.Result != ResultOK {
		t.Fatalf("move = %+v", res)
	}
	want := "Path [[Archive/New|shown]] and [md](Archive/New.md \"t\") plus [[Archive/New#H]].\n"
	if got := f.liveContent("Notes/A.md"); got != want {
		t.Errorf("rewritten = %q, want %q", got, want)
	}
	if got := len(f.sinceAll()[headBefore:]); got != 2 {
		t.Errorf("log rows after move + one rewrite = %d, want 2", got)
	}
}

func TestMoveSelfLinkRewritesAtDestinationRanking(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("a/Old.md", "Self [[Old]] and [[Old|shown]].\n")
	a.create("a/New.md", "other new\n")
	res := a.push(a.op(Op{Kind: KindMove, Path: "a/Old.md", ToPath: "b/New.md", BaseHash: h}))[0]
	if res.Result != ResultOK || res.HeadHash != Hash("Self [[New]] and [[New|shown]].\n") {
		t.Fatalf("move across a colliding old folder = %+v", res)
	}
	if got := f.liveContent("b/New.md"); got != "Self [[New]] and [[New|shown]].\n" {
		t.Errorf("moved note = %q, want the self-link rewritten from the new folder", got)
	}

	// A folder move that keeps the title leaves a still-valid basename self-link alone even when the old
	// folder has a same-named note elsewhere whose shorter path would win from the old source path.
	h2 := a.create("a/Keep.md", "Self [[Keep]].\n")
	a.create("a2/Keep.md", "shorter same-title note\n")
	res = a.push(a.op(Op{Kind: KindMove, Path: "a/Keep.md", ToPath: "Projects/Keep.md", BaseHash: h2}))[0]
	if res.Result != ResultOK {
		t.Fatalf("folder move = %+v", res)
	}
	if got := f.liveContent("Projects/Keep.md"); got != "Self [[Keep]].\n" {
		t.Errorf("folder-moved self-link rewritten: %q", got)
	}
}

func TestMoveReconcilesQueuedUpdateOnRewrittenDestination(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("a/Old.md", "Original [[Old]].\n")
	// The device moved offline, then edited the destination based on the pre-rewrite destination hash.
	edited := "Edited offline [[Old]] and more.\n"
	res := a.push(
		a.op(Op{Kind: KindMove, Path: "a/Old.md", ToPath: "b/New.md", BaseHash: h}),
		a.op(Op{Kind: KindUpdate, Path: "b/New.md", BaseHash: h, Content: edited}),
	)
	if res[0].Result != ResultOK || res[1].Result != ResultOK {
		t.Fatalf("move + queued edit = %+v, want both ok", res)
	}
	want := "Edited offline [[New]] and more.\n"
	if got := f.liveContent("b/New.md"); got != want {
		t.Errorf("destination = %q, want %q", got, want)
	}
	if res[1].HeadHash != Hash(want) {
		t.Errorf("update result head = %s, want %s", res[1].HeadHash, Hash(want))
	}
	if got := f.versions("b/New.md"); len(got) < 3 {
		t.Errorf("destination versions = %+v, want move + self rewrite + edit", got)
	}
}

func TestMoveReconcilesChainedEditsOnRewrittenDestination(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("a/Old.md", "Original [[Old]].\n")
	edit1 := "Edit one [[Old]].\n"
	edit2 := "Edit two [[Old]] more.\n"
	h1 := Hash(edit1)
	res := a.push(
		a.op(Op{Kind: KindMove, Path: "a/Old.md", ToPath: "b/New.md", BaseHash: h}),
		a.op(Op{Kind: KindUpdate, Path: "b/New.md", BaseHash: h, Content: edit1}),
		a.op(Op{Kind: KindUpdate, Path: "b/New.md", BaseHash: h1, Content: edit2}),
	)
	for i, r := range res {
		if r.Result != ResultOK {
			t.Fatalf("op %d = %+v, want ok", i, r)
		}
	}
	want1 := "Edit one [[New]].\n"
	want2 := "Edit two [[New]] more.\n"
	if res[1].HeadHash != Hash(want1) || res[2].HeadHash != Hash(want2) {
		t.Errorf("edit heads = %s, %s; want %s, %s", res[1].HeadHash, res[2].HeadHash, Hash(want1), Hash(want2))
	}
	if got := f.liveContent("b/New.md"); got != want2 {
		t.Errorf("destination = %q, want %q", got, want2)
	}
}

func TestMoveReconcilesConsecutiveMovesThenEdit(t *testing.T) {
	f := newFixture(t, "epoch-1")
	a := f.device("dev-a", "Mac")
	h := a.create("a/Old.md", "Original [[Old]].\n")
	edited := "Edited [[Old]].\n"
	res := a.push(
		a.op(Op{Kind: KindMove, Path: "a/Old.md", ToPath: "b/Mid.md", BaseHash: h}),
		a.op(Op{Kind: KindMove, Path: "b/Mid.md", ToPath: "c/Final.md", BaseHash: h}),
		a.op(Op{Kind: KindUpdate, Path: "c/Final.md", BaseHash: h, Content: edited}),
	)
	for i, r := range res {
		if r.Result != ResultOK {
			t.Fatalf("op %d = %+v, want ok", i, r)
		}
	}
	want := "Edited [[Final]].\n"
	if got := f.liveContent("c/Final.md"); got != want {
		t.Errorf("destination = %q, want %q", got, want)
	}
	if res[1].HeadHash != Hash("Original [[Final]].\n") {
		t.Errorf("second move head = %s, want %s", res[1].HeadHash, Hash("Original [[Final]].\n"))
	}
	if res[2].HeadHash != Hash(want) {
		t.Errorf("edit head = %s, want %s", res[2].HeadHash, Hash(want))
	}
}

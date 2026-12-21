package store

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

func TestMoveRewritesIncomingLinksOnDiskAndInTheIndex(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	h := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "Ideas.md", Content: "one\n"}).HeadHash
	pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindCreate, Path: "notes/A.md", Content: "See [[Ideas]] and [[Ideas|x]].\n",
	})
	res := pushOne(t, eng, "dev1", 3, sync.Op{
		Kind: sync.KindMove, Path: "Ideas.md", ToPath: "Projects/New ideas.md", BaseHash: h,
	})
	if res.Result != sync.ResultOK {
		t.Fatalf("move: %+v", res)
	}

	// Disk: destination written, source gone, incoming link updated.
	if _, err := os.Stat(filepath.Join(s.VaultDir(), "Ideas.md")); !os.IsNotExist(err) {
		t.Errorf("source still on disk: %v", err)
	}
	if got, err := vault.Read(s.VaultDir(), "Projects/New ideas.md"); err != nil || string(got) != "one\n" {
		t.Errorf("destination = %q, %v", got, err)
	}
	if got, err := vault.Read(s.VaultDir(), "notes/A.md"); err != nil || string(got) != "See [[New ideas]] and [[New ideas|x]].\n" {
		t.Errorf("rewritten note = %q, %v", got, err)
	}

	// Index: the note list has the new title and the backlinks point there.
	notes, _, err := s.ListNotes(ctx, "", "", "", 100)
	if err != nil {
		t.Fatalf("ListNotes: %v", err)
	}
	titles := map[string]string{}
	for _, n := range notes {
		titles[n.Path] = n.Title
	}
	if _, old := titles["Ideas.md"]; old {
		t.Errorf("old path still listed: %v", titles)
	}
	if titles["Projects/New ideas.md"] != "New ideas" {
		t.Errorf("new title = %q, want New ideas", titles["Projects/New ideas.md"])
	}
	out, _, err := s.Links(ctx, "notes/A.md")
	if err != nil {
		t.Fatalf("Links: %v", err)
	}
	if len(out) != 1 || out[0].DstRaw != "New ideas" || out[0].DstPath != "Projects/New ideas.md" {
		t.Errorf("outgoing links = %+v", out)
	}
	_, targetBack, err := s.Links(ctx, "Projects/New ideas.md")
	if err != nil {
		t.Fatalf("target Links: %v", err)
	}
	if len(targetBack) != 1 || targetBack[0].Path != "notes/A.md" {
		t.Errorf("backlinks = %+v", targetBack)
	}
	versions, err := s.Versions(ctx, "notes/A.md")
	if err != nil || len(versions) != 2 {
		t.Fatalf("versions = %+v, %v, want create + rewrite", versions, err)
	}
	if versions[0].Device != sync.DeviceRename {
		t.Errorf("rewrite version device = %q, want %q", versions[0].Device, sync.DeviceRename)
	}
}

func TestMoveCaseOnlyUpdatesRowOnDiskAndIndex(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	h := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "idea.md", Content: "one\n"}).HeadHash
	pushOne(t, eng, "dev1", 2, sync.Op{Kind: sync.KindCreate, Path: "A.md", Content: "See [[idea]].\n"})
	idBefore := fileID(t, s, "idea.md")

	res := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindMove, Path: "idea.md", ToPath: "Idea.md", BaseHash: h})
	if res.Result != sync.ResultOK {
		t.Fatalf("case-only move: %+v", res)
	}
	if got := fileID(t, s, "Idea.md"); got != idBefore {
		t.Errorf("case-only rename changed the row id: %d -> %d", idBefore, got)
	}
	if got, err := vault.Read(s.VaultDir(), "Idea.md"); err != nil || string(got) != "one\n" {
		t.Errorf("file after case-only rename = %q, %v", got, err)
	}
	if got, err := vault.Read(s.VaultDir(), "A.md"); err != nil || string(got) != "See [[Idea]].\n" {
		t.Errorf("incoming link after case-only rename = %q, %v", got, err)
	}
	notes, _, err := s.ListNotes(ctx, "", "", "", 100)
	if err != nil {
		t.Fatalf("ListNotes: %v", err)
	}
	live := map[string]string{}
	for _, n := range notes {
		live[n.Path] = n.Title
	}
	if _, old := live["idea.md"]; old {
		t.Errorf("old spelling still listed: %v", live)
	}
	if live["Idea.md"] != "Idea" || len(live) != 2 {
		t.Errorf("live notes = %v, want Idea.md and A.md", live)
	}
	versions, err := s.Versions(ctx, "Idea.md")
	if err != nil || len(versions) != 2 || versions[0].Kind != sync.LogMove {
		t.Errorf("versions after case-only rename = %+v, %v", versions, err)
	}
}

func TestMoveOntoTombstonedPathWritesFile(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	gone := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "gone.md", Content: "old\n"}).HeadHash
	pushOne(t, eng, "dev1", 2, sync.Op{Kind: sync.KindDelete, Path: "gone.md", BaseHash: gone})
	taken := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindCreate, Path: "taken.md", Content: "new\n"}).HeadHash
	res := pushOne(t, eng, "dev1", 4, sync.Op{Kind: sync.KindMove, Path: "taken.md", ToPath: "gone.md", BaseHash: taken})
	if res.Result != sync.ResultOK {
		t.Fatalf("move onto tombstone: %+v", res)
	}
	if got, err := vault.Read(s.VaultDir(), "gone.md"); err != nil || string(got) != "new\n" {
		t.Errorf("revived file = %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(s.VaultDir(), "taken.md")); !os.IsNotExist(err) {
		t.Errorf("source still on disk: %v", err)
	}
	if note, err := s.NoteByPath(ctx, "gone.md"); err != nil || note.Content != "new\n" {
		t.Errorf("NoteByPath(gone.md) = %+v, %v", note, err)
	}
}

func fileID(t *testing.T, s *Store, path string) int64 {
	t.Helper()
	var id int64
	err := s.View(context.Background(), func(tx sync.Tx) error {
		f, err := tx.File(context.Background(), path)
		if err != nil || f == nil {
			return err
		}
		id = f.ID
		return nil
	})
	if err != nil || id == 0 {
		t.Fatalf("fileID(%s) = %d, %v", path, id, err)
	}
	return id
}

func TestMoveCaseOnlyOntoTombstonedPathWritesFile(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	old := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "Ideas.md", Content: "old\n"}).HeadHash
	pushOne(t, eng, "dev1", 2, sync.Op{Kind: sync.KindDelete, Path: "Ideas.md", BaseHash: old})
	h := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindCreate, Path: "ideas.md", Content: "new\n"}).HeadHash

	// Case-only rename back onto the tombstoned spelling: files.path is UNIQUE, so the tombstone row
	// must be the one revived rather than a second row taking its path.
	res := pushOne(t, eng, "dev1", 4, sync.Op{Kind: sync.KindMove, Path: "ideas.md", ToPath: "Ideas.md", BaseHash: h})
	if res.Result != sync.ResultOK {
		t.Fatalf("case-only move onto tombstone: %+v", res)
	}
	if got, err := vault.Read(s.VaultDir(), "Ideas.md"); err != nil || string(got) != "new\n" {
		t.Errorf("revived file = %q, %v", got, err)
	}
	if note, err := s.NoteByPath(ctx, "Ideas.md"); err != nil || note.Content != "new\n" {
		t.Errorf("NoteByPath(Ideas.md) = %+v, %v", note, err)
	}
	if _, err := s.NoteByPath(ctx, "ideas.md"); err == nil {
		t.Error("the old spelling is still a live note in the store")
	}
}

func TestCaseOnlyMoveReResolvesPathLinks(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()

	h := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "notes/idea.md", Content: "x\n"}).HeadHash
	pushOne(t, eng, "dev1", 2, sync.Op{
		Kind: sync.KindCreate, Path: "A.md",
		Content: "See [[notes/idea.md]] and [md](notes/idea.md).\n",
	})
	res := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindMove, Path: "notes/idea.md", ToPath: "notes/Idea.md", BaseHash: h})
	if res.Result != sync.ResultOK {
		t.Fatalf("case-only move: %+v", res)
	}
	out, _, err := s.Links(ctx, "A.md")
	if err != nil {
		t.Fatalf("Links: %v", err)
	}
	if len(out) != 2 {
		t.Fatalf("outgoing = %+v", out)
	}
	for _, l := range out {
		if l.DstPath != "notes/Idea.md" {
			t.Errorf("path link %q still resolves to %q", l.DstRaw, l.DstPath)
		}
	}
	_, targetBack, backErr := s.Links(ctx, "notes/Idea.md")
	if backErr != nil {
		t.Fatalf("target Links: %v", backErr)
	}
	if len(targetBack) == 0 || targetBack[0].Path != "A.md" {
		t.Errorf("backlinks to the renamed path = %+v", targetBack)
	}
	_, edges, err := s.Graph(ctx)
	if err != nil {
		t.Fatalf("Graph: %v", err)
	}
	found := false
	for _, e := range edges {
		if e.Source == "A.md" && e.Target == "notes/Idea.md" {
			found = true
		}
	}
	if !found {
		t.Errorf("graph edges after case-only rename = %+v", edges)
	}
}

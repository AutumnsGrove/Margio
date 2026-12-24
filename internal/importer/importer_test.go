package importer

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

func writeFile(t *testing.T, dir, rel, content string) {
	t.Helper()
	full := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func paths(notes []Note) []string {
	out := make([]string, 0, len(notes))
	for _, n := range notes {
		out = append(out, n.Path)
	}
	return out
}

// Plan is the happy path: it reads markdown, maps paths, skips hidden trees and thumbnails, leaves
// envelopes alone, and reports unresolved links split by note and attachment.
func TestPlanHappy(t *testing.T) {
	dir := t.TempDir()
	welcome := "---\ntags: [trip]\n---\n\n# Welcome\n\n[[Garden]] [[Garden alias]] [[Missing]] [[Alias note|alias]] ![[photo.png]]\n\n```dataview\nLIST FROM #trip\n```\n"
	writeFile(t, dir, "Inbox/Welcome.md", welcome)
	writeFile(t, dir, "Notes/Garden.md", "# Garden\n\nLinks back to [[Welcome]].\n")
	writeFile(t, dir, "Notes/Alias note.md", "---\naliases:\n  - Garden alias\n---\n\nBody\n")
	writeFile(t, dir, "Journal/2026/2026-12-23.md", "A day with #tag\n")
	writeFile(t, dir, "Inbox/photo.png", "not markdown")
	writeFile(t, dir, ".DS_Store", "junk")
	writeFile(t, dir, ".obsidian/workspace.json", "{}")
	writeFile(t, dir, ".obsidian/notes.md", "never imported")
	writeFile(t, dir, "thumbnails/thumb.md", "never imported")
	writeFile(t, dir, ".trash/Old.md", "deleted")

	rep, err := Plan(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Found != 4 {
		t.Errorf("found = %d, want 4", rep.Found)
	}
	wantPaths := []string{
		"Inbox/Welcome.md",
		"Journal/2026/2026-12-23.md",
		"Notes/Alias note.md",
		"Notes/Garden.md",
	}
	if got := paths(rep.Notes); strings.Join(got, ",") != strings.Join(wantPaths, ",") {
		t.Errorf("notes = %v, want %v", got, wantPaths)
	}
	if string(rep.Notes[0].Content) != welcome {
		t.Errorf("content bytes changed on import")
	}
	if got := strings.Join(rep.SkippedTrees, ","); got != ".obsidian,.trash,thumbnails" {
		t.Errorf("skipped trees = %q", got)
	}
	if rep.NonMarkdown != 2 {
		t.Errorf("non-markdown = %d, want 2 (photo.png and .DS_Store)", rep.NonMarkdown)
	}
	if rep.UnresolvedNotes != 1 || rep.UnresolvedAttachments != 1 {
		t.Errorf("unresolved = %d notes, %d attachments; want 1, 1", rep.UnresolvedNotes, rep.UnresolvedAttachments)
	}
	if rep.DataviewBlocks != 1 || rep.DataviewNotes != 1 {
		t.Errorf("dataview = %d blocks in %d notes, want 1 in 1", rep.DataviewBlocks, rep.DataviewNotes)
	}
	if len(rep.Collisions) != 0 || len(rep.Invalid) != 0 || len(rep.Identical) != 0 || len(rep.Renamed) != 0 {
		t.Errorf("unexpected findings: %+v", rep)
	}
}

// A second run against a vault holding the same notes imports nothing and adds no versions, but still
// reports what the folder holds (links and dataview blocks) and resolves links to existing aliases.
func TestPlanSecondRunIsNoOp(t *testing.T) {
	dir := t.TempDir()
	content := "# Same bytes\n"
	writeFile(t, dir, "Notes/Same.md", content)
	existing := []Existing{{Path: "Notes/Same.md", Hash: sync.Hash(content)}}

	rep, err := Plan(dir, existing)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.Notes) != 0 || len(rep.Identical) != 1 || rep.Identical[0] != "Notes/Same.md" {
		t.Errorf("notes = %v, identical = %v", paths(rep.Notes), rep.Identical)
	}
	if rep.Blocking() {
		t.Errorf("a no-op run should not block")
	}

	// A rerun of a richer note still reports its unresolved link and dataview block.
	rich := "# Rich\n\n[[Missing]]\n\n```dataview\nLIST\n```\n"
	dir2 := t.TempDir()
	writeFile(t, dir2, "Notes/Rich.md", rich)
	rep2, err := Plan(dir2, []Existing{{Path: "Notes/Rich.md", Hash: sync.Hash(rich)}})
	if err != nil {
		t.Fatal(err)
	}
	if len(rep2.Identical) != 1 || len(rep2.Notes) != 0 {
		t.Errorf("rich rerun: identical = %v, notes = %v", rep2.Identical, paths(rep2.Notes))
	}
	if rep2.UnresolvedNotes != 1 || rep2.DataviewBlocks != 1 || rep2.DataviewNotes != 1 {
		t.Errorf("rerun report = %d unresolved notes, %d blocks in %d notes; want 1, 1, 1",
			rep2.UnresolvedNotes, rep2.DataviewBlocks, rep2.DataviewNotes)
	}
}

// A link to an existing vault note's frontmatter alias resolves; it is not reported unresolved.
func TestPlanResolvesExistingAliases(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Notes/New.md", "Link to [[Old alias]].\n")
	existing := []Existing{{Path: "Notes/Old.md", Hash: sync.Hash("old"), Aliases: []string{"Old alias"}}}

	rep, err := Plan(dir, existing)
	if err != nil {
		t.Fatal(err)
	}
	if rep.UnresolvedNotes != 0 {
		t.Errorf("unresolved notes = %d, want 0 for an existing alias", rep.UnresolvedNotes)
	}
	if got := paths(rep.Notes); len(got) != 1 || got[0] != "Notes/New.md" {
		t.Errorf("notes = %v", got)
	}
}

// Existing paths with different bytes, and names that collide after case folding, block the import.
func TestPlanCollisions(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Notes/Changed.md", "new words")
	existing := []Existing{{Path: "Notes/Changed.md", Hash: sync.Hash("old words")}}

	rep, err := Plan(dir, existing)
	if err != nil {
		t.Fatal(err)
	}
	if !rep.Blocking() || len(rep.Collisions) != 1 || rep.Collisions[0].Reason != "exists" {
		t.Errorf("collisions = %+v, want one exists", rep.Collisions)
	}
	if len(rep.Notes) != 0 {
		t.Errorf("a colliding path must not be in Notes: %v", paths(rep.Notes))
	}

	// Synthetic entries: a case-fold collision cannot exist on a case-insensitive disk, so Build sees it.
	src := Source{Files: []Entry{
		{RawPath: "Notes/Alpha.md", Content: []byte("one")},
		{RawPath: "notes/alpha.md", Content: []byte("two")},
	}}
	built := Build(src, nil)
	if !built.Blocking() || len(built.Collisions) != 1 || built.Collisions[0].Reason != "case_fold" {
		t.Errorf("collisions = %+v, want one case_fold", built.Collisions)
	}
}

// An existing case-fold neighbour with a different spelling blocks too.
func TestPlanExistingFoldCollision(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Notes/trip.md", "words")
	existing := []Existing{{Path: "notes/Trip.md", Hash: sync.Hash("other")}}

	rep, err := Plan(dir, existing)
	if err != nil {
		t.Fatal(err)
	}
	if len(rep.Collisions) != 1 || rep.Collisions[0].Reason != "case_fold" {
		t.Errorf("collisions = %+v, want one case_fold", rep.Collisions)
	}
}

// macOS writes NFD names; the vault is NFC (D62), so the path is normalised and reported as renamed while
// the bytes stay untouched.
func TestPlanRenamesNonNFC(t *testing.T) {
	dir := t.TempDir()
	raw := "Notes/Cafe\u0301.md"
	nfc := "Notes/Caf\u00e9.md"
	writeFile(t, dir, raw, "body\n")

	rep, err := Plan(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := paths(rep.Notes); len(got) != 1 || got[0] != nfc {
		t.Errorf("notes = %v, want [%s]", got, nfc)
	}
	if len(rep.Renamed) != 1 || rep.Renamed[0].To != nfc {
		t.Errorf("renamed = %+v, want one entry to %q", rep.Renamed, nfc)
	}
	if rep.Renamed[0].From == nfc {
		t.Errorf("renamed from %q, want the non-NFC source name", rep.Renamed[0].From)
	}
}

// Path problems and too-large notes are reported and left out; they do not block the rest.
func TestPlanInvalid(t *testing.T) {
	src := Source{Files: []Entry{
		{RawPath: ".md", Content: []byte("no name")},
		{RawPath: "Notes/Big.md", Content: []byte(strings.Repeat("x", sync.MaxNoteBytes+1))},
		{RawPath: "Notes/Good.md", Content: []byte("fine")},
	}}
	rep := Build(src, nil)
	if rep.Blocking() {
		t.Errorf("invalid entries should not block")
	}
	if len(rep.Invalid) != 2 {
		t.Errorf("invalid = %+v, want 2", rep.Invalid)
	}
	if got := paths(rep.Notes); len(got) != 1 || got[0] != "Notes/Good.md" {
		t.Errorf("notes = %v", got)
	}
}

func TestMapPath(t *testing.T) {
	cases := []struct {
		raw, path, reason string
	}{
		{"Notes/Garden.md", "Notes/Garden.md", ""},
		{"Notes/Cafe\u0301.md", "Notes/Caf\u00e9.md", ""},
		{"Notes//squeeze.md", "Notes//squeeze.md", "empty_segment"},
		{"Notes/.md", "Notes/.md", "empty_name"},
		{"../up.md", "../up.md", "dot_segment"},
		{"Notes/" + strings.Repeat("a", 520) + ".md", "Notes/" + strings.Repeat("a", 520) + ".md", "too_long"},
	}
	for _, c := range cases {
		path, reason := MapPath(c.raw)
		if path != c.path || reason != c.reason {
			t.Errorf("MapPath(%q) = (%q, %q), want (%q, %q)", c.raw, path, reason, c.path, c.reason)
		}
	}
}

func TestPlanMissingDir(t *testing.T) {
	if _, err := Plan(filepath.Join(t.TempDir(), "absent"), nil); err == nil {
		t.Fatal("Plan of a missing directory should error")
	}
}

type recordingWriter struct {
	paths []string
	fail  string
}

func (w *recordingWriter) ApplyLocal(_ context.Context, path string, content []byte) error {
	if path == w.fail {
		return errors.New("disk full")
	}
	if len(content) == 0 {
		return errors.New("empty content")
	}
	w.paths = append(w.paths, path)
	return nil
}

func TestApply(t *testing.T) {
	rep := Report{Notes: []Note{
		{Path: "Inbox/A.md", Content: []byte("a")},
		{Path: "Notes/B.md", Content: []byte("b")},
	}}
	w := &recordingWriter{}
	if err := Apply(context.Background(), rep, w); err != nil {
		t.Fatal(err)
	}
	if strings.Join(w.paths, ",") != "Inbox/A.md,Notes/B.md" {
		t.Errorf("applied %v", w.paths)
	}

	// Blocked plans write nothing and say why.
	blocked := Report{
		Notes:      rep.Notes,
		Collisions: []Collision{{Path: "Notes/B.md", Other: "Notes/b.md", Reason: "case_fold"}},
	}
	w2 := &recordingWriter{}
	if err := Apply(context.Background(), blocked, w2); !errors.Is(err, ErrBlocked) {
		t.Errorf("err = %v, want ErrBlocked", err)
	}
	if len(w2.paths) != 0 {
		t.Errorf("a blocked plan wrote %v", w2.paths)
	}

	// A write failure stops the run and reports the note; the next run skips what already landed.
	w3 := &recordingWriter{fail: "Notes/B.md"}
	if err := Apply(context.Background(), rep, w3); err == nil {
		t.Fatal("expected the write failure")
	}
	if strings.Join(w3.paths, ",") != "Inbox/A.md" {
		t.Errorf("paths before failure = %v", w3.paths)
	}
}

func TestDataviewBlocks(t *testing.T) {
	cases := []struct {
		name, content string
		want          int
	}{
		{"none", "# Plain\n\nNo blocks.", 0},
		{"one", "```dataview\nLIST\n```\n", 1},
		{"two and tilde fence", "```dataview\nA\n```\n~~~dataview\nB\n~~~\n", 2},
		{"dataviewjs", "```dataviewjs\ndv.list()\n```\n", 1},
		{"not dataview", "```go\nfmt.Println()\n```\n", 0},
		{"inline mention", "The word dataview in prose.\n", 0},
	}
	for _, c := range cases {
		if got := countDataviewBlocks(c.content); got != c.want {
			t.Errorf("%s: got %d, want %d", c.name, got, c.want)
		}
	}
}

func FuzzMapPath(f *testing.F) {
	for _, seed := range []string{"Notes/Garden.md", "Notes/Cafe\u0301.md", "../up.md", "a\\b.md", ""} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		path, reason := MapPath(raw)
		if reason == "" {
			if path != vault.Normalize(path) {
				t.Fatalf("%q accepted but not NFC", path)
			}
			if !strings.HasSuffix(path, ".md") {
				t.Fatalf("%q accepted without .md", path)
			}
		}
	})
}

func TestExistingFromVault(t *testing.T) {
	dir := t.TempDir()
	garden := "---\naliases:\n  - Garden alias\n---\n\n# Garden\n"
	writeFile(t, dir, "Notes/Garden.md", garden)
	writeFile(t, dir, "Inbox/Welcome.md", "# Welcome\n")
	writeFile(t, dir, ".DS_Store", "junk")
	writeFile(t, dir, ".obsidian/secret.md", "skipped")
	writeFile(t, dir, "attachments/photo.png", "bytes")

	got, err := ExistingFromVault(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("existing = %+v, want 2 notes", got)
	}
	if got[0].Path != "Inbox/Welcome.md" || got[0].Hash != sync.Hash("# Welcome\n") {
		t.Errorf("first = %+v", got[0])
	}
	if got[1].Path != "Notes/Garden.md" || got[1].Hash != sync.Hash(garden) ||
		len(got[1].Aliases) != 1 || got[1].Aliases[0] != "Garden alias" {
		t.Errorf("second = %+v", got[1])
	}

	empty, err := ExistingFromVault(filepath.Join(t.TempDir(), "absent"))
	if err != nil || len(empty) != 0 {
		t.Errorf("missing vault = %v, %v; want empty and no error", empty, err)
	}
}

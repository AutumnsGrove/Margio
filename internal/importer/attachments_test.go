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

func TestAttachmentMediaType(t *testing.T) {
	want := map[string]string{
		"Journal/a.png":      "image/png",
		"Journal/a.PNG":      "image/png",
		"Journal/a.jpg":      "image/jpeg",
		"Journal/a.JPEG":     "image/jpeg",
		"Journal/a.gif":      "image/gif",
		"Journal/a.webp":     "image/webp",
		"Journal/voice.m4a":  "audio/mp4",
		"Journal/voice.M4A":  "audio/mp4",
		"Journal/song.wav":   "",
		"Journal/song.mp3":   "",
		"Journal/doc.pdf":    "",
		"Journal/clip.mov":   "",
		"Journal/noext":      "",
		"Journal/.hidden.md": "",
	}
	for p, want := range want {
		if got := AttachmentMediaType(p); got != want {
			t.Errorf("AttachmentMediaType(%q) = %q, want %q", p, got, want)
		}
	}
}

// ScanAttachments walks a folder the way the notes scan does: hidden trees and thumbnails/ skipped
// whole, dot files and symlinks left alone and counted, markdown not an attachment.
func TestScanAttachments(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Journal/2024/pic.png", "PNGDATA")
	writeFile(t, dir, "Journal/2024/voice.M4A", "M4ADATA")
	writeFile(t, dir, "Journal/2024/note.md", "# not an attachment\n")
	writeFile(t, dir, "Journal/2024/song.wav", "WAVDATA")
	writeFile(t, dir, ".DS_Store", "junk")
	writeFile(t, dir, ".obsidian/thing.png", "never")
	writeFile(t, dir, "thumbnails/t.png", "never")
	if err := os.Symlink(filepath.Join(dir, "Journal/2024/pic.png"), filepath.Join(dir, "Journal/2024/link.png")); err != nil {
		t.Skipf("symlink: %v", err)
	}

	src, err := ScanAttachments(dir)
	if err != nil {
		t.Fatal(err)
	}
	if src.From != dir {
		t.Errorf("From = %q", src.From)
	}
	if len(src.Files) != 3 {
		t.Fatalf("files = %d, want 3 (png, m4a, wav)", len(src.Files))
	}
	byPath := map[string]SourceAttachment{}
	for _, f := range src.Files {
		byPath[f.RawPath] = f
	}
	if got := byPath["Journal/2024/pic.png"]; got.MediaType != "image/png" || got.Size != 7 || got.Hash != sync.Hash("PNGDATA") {
		t.Errorf("pic = %+v", got)
	}
	if got := byPath["Journal/2024/voice.M4A"]; got.MediaType != "audio/mp4" {
		t.Errorf("voice = %+v", got)
	}
	if got := byPath["Journal/2024/song.wav"]; got.MediaType != "" {
		t.Errorf("wav should be unsupported, got %+v", got)
	}
	if got := strings.Join(src.SkippedTrees, ","); got != ".obsidian,thumbnails" {
		t.Errorf("skipped trees = %q", got)
	}
	if src.Skipped != 2 {
		t.Errorf("Skipped = %d, want 2 (.DS_Store and the symlink)", src.Skipped)
	}
}

// PlanAttachments is the happy path: supported files plan at their mirrored vault path, an existing
// identical attachment is a no-op, unsupported types are tallied by extension and left behind.
func TestPlanAttachmentsHappy(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Journal/2024/11 - November/attachments/one.png", "PNG-ONE")
	writeFile(t, dir, "Journal/2024/11 - November/attachments/Recording 1.m4a", "M4A-VOICE")
	writeFile(t, dir, "Journal/2024/11 - November/attachments/two.jpg", "JPG-TWO")
	writeFile(t, dir, "Journal/2024/11 - November/attachments/three.webp", "WEBP-THREE")
	writeFile(t, dir, "Journal/2024/11 - November/attachments/stray.wav", "WAVDATA")
	writeFile(t, dir, "Journal/2024/11 - November/note.md", "# a note, not an attachment\n")

	existing := []ExistingFile{
		{Path: "Journal/2024/11 - November/attachments/two.jpg", Kind: sync.FileAttachment, Hash: sync.Hash("JPG-TWO")},
		{Path: "Journal/2024/11 - November/note.md", Kind: sync.FileNote, Hash: sync.Hash("# a note, not an attachment\n")},
	}
	rep, err := PlanAttachments(dir, existing)
	if err != nil {
		t.Fatal(err)
	}
	if rep.Found != 5 {
		t.Errorf("Found = %d, want 5 (four supported + the wav)", rep.Found)
	}
	wantTo := []string{
		"Journal/2024/11 - November/attachments/Recording 1.m4a",
		"Journal/2024/11 - November/attachments/one.png",
		"Journal/2024/11 - November/attachments/three.webp",
	}
	if got := attachmentPaths(rep.ToImport); strings.Join(got, ",") != strings.Join(wantTo, ",") {
		t.Errorf("to import = %v, want %v", got, wantTo)
	}
	if len(rep.Identical) != 1 || rep.Identical[0] != "Journal/2024/11 - November/attachments/two.jpg" {
		t.Errorf("identical = %v", rep.Identical)
	}
	if got := attachmentPaths(rep.ToImport); len(got) == 3 {
		byPath := map[string]Attachment{}
		for _, a := range rep.ToImport {
			byPath[a.Path] = a
		}
		voice := byPath["Journal/2024/11 - November/attachments/Recording 1.m4a"]
		if voice.MediaType != "audio/mp4" || voice.Size != 9 || voice.Hash != sync.Hash("M4A-VOICE") {
			t.Errorf("voice = %+v", voice)
		}
		if voice.RawPath != "Journal/2024/11 - November/attachments/Recording 1.m4a" {
			t.Errorf("voice raw = %q", voice.RawPath)
		}
	}
	if want := int64(len("PNG-ONE") + len("M4A-VOICE") + len("WEBP-THREE")); rep.Bytes != want {
		t.Errorf("Bytes = %d, want %d", rep.Bytes, want)
	}
	if len(rep.Unsupported) != 1 || rep.Unsupported[0].Ext != ".wav" || rep.Unsupported[0].Count != 1 || rep.Unsupported[0].Bytes != 7 {
		t.Errorf("unsupported = %+v", rep.Unsupported)
	}
	if len(rep.Collisions) != 0 || len(rep.Invalid) != 0 || len(rep.OverLimit) != 0 {
		t.Errorf("unexpected: collisions=%v invalid=%v over=%v", rep.Collisions, rep.Invalid, rep.OverLimit)
	}
}

// A second run over the same folder is a no-op: every planned attachment is identical to the vault's.
func TestPlanAttachmentsSecondRunIsNoOp(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Journal/2024/pic.png", "PNGDATA")
	writeFile(t, dir, "Journal/2024/voice.m4a", "M4ADATA")
	first, err := PlanAttachments(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	var existing []ExistingFile
	for _, a := range first.ToImport {
		existing = append(existing, ExistingFile{Path: a.Path, Kind: sync.FileAttachment, Hash: a.Hash})
	}
	second, err := PlanAttachments(dir, existing)
	if err != nil {
		t.Fatal(err)
	}
	if len(second.ToImport) != 0 || second.Bytes != 0 {
		t.Errorf("second run would import %d files (%d bytes)", len(second.ToImport), second.Bytes)
	}
	if len(second.Identical) != 2 {
		t.Errorf("identical = %v", second.Identical)
	}
}

// Over-limit files are reported by path and type, never imported; unsupported types are tallied by
// extension and sorted.
func TestBuildAttachmentsOverLimitAndUnsupported(t *testing.T) {
	src := AttachmentSource{
		From: "/src",
		Files: []SourceAttachment{
			{RawPath: "Journal/huge.png", Size: sync.MaxBlobBytes + 1, MediaType: "image/png"},
			{RawPath: "Journal/huge.m4a", Size: sync.MaxBlobBytes + 500, MediaType: "audio/mp4"},
			{RawPath: "Journal/ok.png", Size: 3, Hash: sync.Hash("PNG"), MediaType: "image/png"},
			{RawPath: "Journal/a.wav", Size: 10, MediaType: ""},
			{RawPath: "Journal/b.wav", Size: 20, MediaType: ""},
			{RawPath: "Journal/c.pdf", Size: 30, MediaType: ""},
		},
	}
	rep := BuildAttachments(src, nil)
	if len(rep.ToImport) != 1 || rep.ToImport[0].Path != "Journal/ok.png" {
		t.Errorf("to import = %+v", rep.ToImport)
	}
	if rep.Bytes != 3 {
		t.Errorf("Bytes = %d, want 3", rep.Bytes)
	}
	if len(rep.OverLimit) != 2 {
		t.Fatalf("over limit = %+v", rep.OverLimit)
	}
	if rep.OverLimit[0].Path != "Journal/huge.m4a" || rep.OverLimit[1].Path != "Journal/huge.png" {
		t.Errorf("over limit paths = %v", rep.OverLimit)
	}
	if rep.OverLimit[1].MediaType != "image/png" || rep.OverLimit[1].Size != sync.MaxBlobBytes+1 {
		t.Errorf("over limit entry = %+v", rep.OverLimit[1])
	}
	want := []UnsupportedType{{Ext: ".pdf", Count: 1, Bytes: 30}, {Ext: ".wav", Count: 2, Bytes: 30}}
	if len(rep.Unsupported) != len(want) {
		t.Fatalf("unsupported = %+v", rep.Unsupported)
	}
	for i := range want {
		if rep.Unsupported[i] != want[i] {
			t.Errorf("unsupported[%d] = %+v, want %+v", i, rep.Unsupported[i], want[i])
		}
	}
}

func TestBuildAttachmentsCollisionsInvalidRenamed(t *testing.T) {
	src := AttachmentSource{
		From: "/src",
		Files: []SourceAttachment{
			{RawPath: "Journal/x/dup.png", Size: 3, Hash: sync.Hash("aaa"), MediaType: "image/png"},
			{RawPath: "Journal/x/DUP.PNG", Size: 4, Hash: sync.Hash("bbbb"), MediaType: "image/png"},
			{RawPath: "Journal/x/taken.png", Size: 2, Hash: sync.Hash("cc"), MediaType: "image/png"},
			{RawPath: "Journal/x/zero.gif", Size: 0, MediaType: "image/gif"},
			{RawPath: "Journal/../evil.png", Size: 5, Hash: sync.Hash("evil"), MediaType: "image/png"},
			{RawPath: "Journal/Cafe\u0301.webp", Size: 2, Hash: sync.Hash("dd"), MediaType: "image/webp"},
		},
	}
	existing := []ExistingFile{
		{Path: "Journal/x/taken.png", Kind: sync.FileAttachment, Hash: sync.Hash("different")},
		{Path: "Journal/x/notdup.png", Kind: sync.FileAttachment, Hash: sync.Hash("ee")},
	}
	rep := BuildAttachments(src, existing)
	// "DUP.PNG" sorts before "dup.png", so the lowercase one is the case-fold collision.
	if len(rep.ToImport) != 2 || rep.ToImport[0].Path != "Journal/Caf\u00e9.webp" || rep.ToImport[1].Path != "Journal/x/DUP.PNG" {
		t.Errorf("to import = %+v", rep.ToImport)
	}
	if len(rep.Renamed) != 1 || rep.Renamed[0].From != "Journal/Cafe\u0301.webp" || rep.Renamed[0].To != "Journal/Caf\u00e9.webp" {
		t.Errorf("renamed = %+v", rep.Renamed)
	}
	if len(rep.Collisions) != 2 {
		t.Fatalf("collisions = %+v", rep.Collisions)
	}
	reasons := map[string]string{}
	for _, c := range rep.Collisions {
		reasons[c.Path] = c.Reason
	}
	if reasons["Journal/x/dup.png"] != "case_fold" {
		t.Errorf("dup collision = %+v", rep.Collisions)
	}
	if reasons["Journal/x/taken.png"] != "exists" {
		t.Errorf("taken collision = %+v", rep.Collisions)
	}
	if len(rep.Invalid) != 2 {
		t.Fatalf("invalid = %+v", rep.Invalid)
	}
	invReasons := map[string]string{}
	for _, inv := range rep.Invalid {
		invReasons[inv.Path] = inv.Reason
	}
	if invReasons["Journal/x/zero.gif"] != "empty_blob" {
		t.Errorf("zero collision = %+v", rep.Invalid)
	}
	if invReasons["Journal/../evil.png"] != "dot_segment" {
		t.Errorf("evil collision = %+v", rep.Invalid)
	}
	if !rep.Blocking() {
		t.Error("collisions should block the apply")
	}
}

type fakeAttachmentApplier struct {
	got  []Attachment
	data map[string][]byte
	fail string
}

func (f *fakeAttachmentApplier) ApplyAttachment(_ context.Context, path, mediaType, hash string, size int64, data []byte) error {
	if f.fail == path {
		return errors.New("disk full")
	}
	if f.data == nil {
		f.data = map[string][]byte{}
	}
	f.data[path] = append([]byte(nil), data...)
	f.got = append(f.got, Attachment{Path: path, MediaType: mediaType, Hash: hash, Size: size})
	return nil
}

func TestApplyAttachments(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Journal/b.png", "PNG-B")
	writeFile(t, dir, "Journal/a.m4a", "M4A-A")
	rep, err := PlanAttachments(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	app := &fakeAttachmentApplier{}
	if err := ApplyAttachments(context.Background(), rep, app); err != nil {
		t.Fatal(err)
	}
	if len(app.got) != 2 {
		t.Fatalf("applied %d", len(app.got))
	}
	if app.got[0].Path != "Journal/a.m4a" || app.got[1].Path != "Journal/b.png" {
		t.Errorf("order = %v", attachmentPathsFromApply(app.got))
	}
	if app.got[0].MediaType != "audio/mp4" || app.got[0].Hash != sync.Hash("M4A-A") || string(app.data["Journal/a.m4a"]) != "M4A-A" {
		t.Errorf("a.m4a applied = %+v, data %q", app.got[0], app.data["Journal/a.m4a"])
	}
	if app.got[1].MediaType != "image/png" || string(app.data["Journal/b.png"]) != "PNG-B" {
		t.Errorf("b.png applied = %+v", app.got[1])
	}
	// A blocking report writes nothing.
	blocked := rep
	blocked.Collisions = []Collision{{Path: "Journal/b.png", Reason: "exists", Other: "Journal/b.png"}}
	app2 := &fakeAttachmentApplier{}
	if err := ApplyAttachments(context.Background(), blocked, app2); !errors.Is(err, ErrAttachmentBlocked) || len(app2.got) != 0 {
		t.Errorf("blocked apply: err %v, applied %d", err, len(app2.got))
	}
	// A write failure stops the run and names the path.
	app3 := &fakeAttachmentApplier{fail: "Journal/a.m4a"}
	if err := ApplyAttachments(context.Background(), rep, app3); err == nil || !strings.Contains(err.Error(), "Journal/a.m4a") {
		t.Errorf("failure = %v", err)
	}
	if len(app3.got) != 0 {
		t.Errorf("kept writing after a failure: %+v", app3.got)
	}
}

func TestApplyAttachmentsSourceChanged(t *testing.T) {
	dir := t.TempDir()
	writeFile(t, dir, "Journal/pic.png", "ORIGINAL")
	rep, err := PlanAttachments(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, dir, "Journal/pic.png", "CHANGED!")
	app := &fakeAttachmentApplier{}
	err = ApplyAttachments(context.Background(), rep, app)
	if err == nil || !strings.Contains(err.Error(), "source changed") {
		t.Fatalf("err = %v, want source changed", err)
	}
	if len(app.got) != 0 {
		t.Errorf("applied a changed file: %+v", app.got)
	}
}

func attachmentPaths(list []Attachment) []string {
	out := make([]string, 0, len(list))
	for _, a := range list {
		out = append(out, a.Path)
	}
	return out
}

func attachmentPathsFromApply(list []Attachment) []string { return attachmentPaths(list) }

func FuzzAttachmentPath(f *testing.F) {
	for _, seed := range []string{"Journal/pic.png", "Journal/Cafe\u0301.png", "../up.png", "a\\b.png", "", "Journal/voice.m4a"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		p, reason := MapAttachmentPath(raw)
		if reason == "" {
			if p != vault.Normalize(p) {
				t.Fatalf("%q accepted but not NFC", p)
			}
			if vault.PathProblem(p, false) != "" {
				t.Fatalf("%q accepted but PathProblem objects", p)
			}
		}
	})
}

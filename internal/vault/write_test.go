package vault

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAtomicWriteAndRead(t *testing.T) {
	dir := t.TempDir()
	if err := AtomicWrite(dir, "Journal/2026/2026-12-21.md", []byte("hello\n")); err != nil {
		t.Fatalf("AtomicWrite: %v", err)
	}
	got, err := Read(dir, "Journal/2026/2026-12-21.md")
	if err != nil {
		t.Fatalf("Read: %v", err)
	}
	if string(got) != "hello\n" {
		t.Fatalf("Read = %q", got)
	}
	// Overwriting replaces the whole file.
	if writeErr := AtomicWrite(dir, "Journal/2026/2026-12-21.md", []byte("second")); writeErr != nil {
		t.Fatalf("AtomicWrite overwrite: %v", writeErr)
	}
	got, readErr := Read(dir, "Journal/2026/2026-12-21.md")
	if readErr != nil || string(got) != "second" {
		t.Fatalf("Read after overwrite = %q, %v", got, readErr)
	}
	// No temp files are left behind.
	entries, err := os.ReadDir(filepath.Join(dir, "Journal", "2026"))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	if len(entries) != 1 {
		t.Fatalf("leftover files after atomic write: %v", entries)
	}
}

func TestAtomicWriteRefusesBadPaths(t *testing.T) {
	dir := t.TempDir()
	for _, p := range []string{"", "../escape.md", "/abs.md", `a\b.md`, "a\x00b.md", "a/../b.md", "a//b.md"} {
		if err := AtomicWrite(dir, p, []byte("x")); err == nil {
			t.Errorf("AtomicWrite(%q) succeeded, want refusal", p)
		}
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(dir), "escape.md")); err == nil {
		t.Fatal("AtomicWrite escaped the vault directory")
	}
}

func TestAtomicWriteSadPathLeavesNoTemp(t *testing.T) {
	dir := t.TempDir()
	// A directory where the file should go makes the rename fail.
	if err := os.MkdirAll(filepath.Join(dir, "notes", "blocked.md"), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := AtomicWrite(dir, "notes/blocked.md", []byte("x")); err == nil {
		t.Fatal("AtomicWrite over a directory succeeded")
	}
	entries, err := os.ReadDir(filepath.Join(dir, "notes"))
	if err != nil {
		t.Fatalf("readdir: %v", err)
	}
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), tempPrefix) {
			t.Fatalf("temp file left behind after failure: %s", e.Name())
		}
	}
}

func TestRemove(t *testing.T) {
	dir := t.TempDir()
	if err := AtomicWrite(dir, "a.md", []byte("x")); err != nil {
		t.Fatalf("write: %v", err)
	}
	if err := Remove(dir, "a.md"); err != nil {
		t.Fatalf("Remove: %v", err)
	}
	if _, err := Read(dir, "a.md"); !os.IsNotExist(err) {
		t.Fatalf("Read after Remove: %v, want not-exist", err)
	}
	// Removing something already gone is not an error: deletes are idempotent.
	if err := Remove(dir, "a.md"); err != nil {
		t.Fatalf("second Remove: %v", err)
	}
	if err := Remove(dir, "../outside.md"); err == nil {
		t.Fatal("Remove accepted a path outside the vault")
	}
}

// TestRootConfinesSymlinks proves the os.Root containment: a symlink inside the vault that points outside
// it is never followed. A read through it fails; a write replaces the link itself with a regular file and
// a remove deletes only the link, so the file outside the vault is never read, written or deleted.
func TestRootConfinesSymlinks(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(t.TempDir(), "secret.md")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatalf("write outside: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link.md")); err != nil {
		t.Skipf("symlink not supported: %v", err)
	}
	if _, err := Read(dir, "link.md"); err == nil {
		t.Fatal("Read followed a symlink leaving the vault")
	}
	if err := AtomicWrite(dir, "link.md", []byte("overwrite")); err != nil {
		t.Fatalf("AtomicWrite over a symlink: %v", err)
	}
	if got, err := os.ReadFile(outside); err != nil || string(got) != "secret" {
		t.Fatalf("outside file changed by AtomicWrite: %q, %v", got, err)
	}
	if got, err := Read(dir, "link.md"); err != nil || string(got) != "overwrite" {
		t.Fatalf("link.md after AtomicWrite = %q, %v; want the new regular file", got, err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "link2.md")); err != nil {
		t.Fatalf("second symlink: %v", err)
	}
	if err := Remove(dir, "link2.md"); err != nil {
		t.Fatalf("Remove over a symlink: %v", err)
	}
	if got, err := os.ReadFile(outside); err != nil || string(got) != "secret" {
		t.Fatalf("outside file changed by Remove: %q, %v", got, err)
	}
}

func TestReadNameExistsSameFileRename(t *testing.T) {
	dir := t.TempDir()
	// Missing names.
	if _, err := ReadName(dir, "a.md"); !os.IsNotExist(err) {
		t.Errorf("ReadName missing = %v, want not-exist", err)
	}
	if ok, err := Exists(dir, "a.md"); err != nil || ok {
		t.Errorf("Exists missing = %v, %v; want false, nil", ok, err)
	}
	if err := AtomicWrite(dir, "a.md", []byte("x\n")); err != nil {
		t.Fatalf("AtomicWrite: %v", err)
	}
	if got, err := ReadName(dir, "a.md"); err != nil || string(got) != "x\n" {
		t.Errorf("ReadName = %q, %v", got, err)
	}
	if ok, err := Exists(dir, "a.md"); err != nil || !ok {
		t.Errorf("Exists = %v, %v; want true", ok, err)
	}
	// ReadName accepts a non-NFC name: the fs watcher reads names as the disk reports them (D62).
	nfd := "Cafe\u0301.md"
	if err := os.WriteFile(filepath.Join(dir, nfd), []byte("nfd\n"), 0o600); err != nil {
		t.Fatalf("write nfd: %v", err)
	}
	if got, err := ReadName(dir, nfd); err != nil || string(got) != "nfd\n" {
		t.Errorf("ReadName(nfd) = %q, %v", got, err)
	}
	if _, err := Read(dir, nfd); err == nil {
		t.Error("Read accepted a non-NFC name; only ReadName should")
	}
	// Structural rules still apply to the raw helpers.
	for _, bad := range []string{"", "../escape.md", "/abs.md", `a\b.md`, "a\x00b.md", "a//b.md"} {
		if _, err := ReadName(dir, bad); err == nil {
			t.Errorf("ReadName(%q) succeeded", bad)
		}
		if _, err := Exists(dir, bad); err == nil {
			t.Errorf("Exists(%q) succeeded", bad)
		}
		if err := Rename(dir, bad, "b.md"); err == nil {
			t.Errorf("Rename(%q, b.md) succeeded", bad)
		}
		if err := Rename(dir, "a.md", bad); err == nil {
			t.Errorf("Rename(a.md, %q) succeeded", bad)
		}
		if _, err := SameFile(dir, bad, "a.md"); err == nil {
			t.Errorf("SameFile(%q) succeeded", bad)
		}
	}
	// Rename moves a file and creates the destination folder when it does not exist yet.
	if err := Rename(dir, "a.md", "moved/b.md"); err != nil {
		t.Fatalf("Rename into a new folder: %v", err)
	}
	if ok, _ := Exists(dir, "moved/b.md"); !ok {
		t.Fatal("moved/b.md is missing after Rename")
	}
	if err := AtomicWrite(dir, "a.md", []byte("x\n")); err != nil {
		t.Fatalf("rewrite a.md: %v", err)
	}
	if err := Rename(dir, "a.md", "b.md"); err != nil {
		t.Fatalf("Rename: %v", err)
	}
	if ok, _ := Exists(dir, "a.md"); ok {
		t.Error("a.md still exists after Rename")
	}
	if err := Rename(dir, "missing.md", "c.md"); err == nil {
		t.Error("Rename of a missing file succeeded")
	}
	// SameFile: same file, different files, one missing.
	if same, err := SameFile(dir, "b.md", "b.md"); err != nil || !same {
		t.Errorf("SameFile(b.md, b.md) = %v, %v; want true", same, err)
	}
	if same, err := SameFile(dir, "b.md", nfd); err != nil || same {
		t.Errorf("SameFile(b.md, nfd) = %v, %v; want false", same, err)
	}
	if same, err := SameFile(dir, "b.md", "missing.md"); err != nil || same {
		t.Errorf("SameFile(b.md, missing) = %v, %v; want false, nil", same, err)
	}
	// A vault directory that does not exist is an error, not a silent no-op.
	if _, err := Read(t.TempDir()+"/nope", "a.md"); err == nil {
		t.Error("Read from a missing vault directory succeeded")
	}
	if err := AtomicWrite(t.TempDir()+"/nope", "a.md", []byte("x")); err == nil {
		t.Error("AtomicWrite into a missing vault directory succeeded")
	}
	if err := Remove(t.TempDir()+"/nope", "a.md"); err == nil {
		t.Error("Remove from a missing vault directory succeeded")
	}
}

func TestNameProblemAllowsNonNFC(t *testing.T) {
	nfd := "Cafe\u0301.md"
	if got := PathProblem(nfd, true); got != "not_nfc" {
		t.Errorf("PathProblem(nfd) = %q, want not_nfc", got)
	}
	if got := NameProblem(nfd, true); got != "" {
		t.Errorf("NameProblem(nfd) = %q, want valid", got)
	}
	// NameProblem still enforces every other rule.
	for path, want := range map[string]string{
		"": "empty", "/x.md": "slash", "a//b.md": "empty_segment", "../x.md": "dot_segment",
		"a\\b.md": "backslash", "a\x00b.md": "nul", "notes.txt": "not_markdown", ".md": "empty_name",
	} {
		if got := NameProblem(path, true); got != want {
			t.Errorf("NameProblem(%q) = %q, want %q", path, got, want)
		}
	}
	if got := NameProblem(string([]byte{0xff})+".md", true); got != "not_utf8" {
		t.Errorf("NameProblem(invalid utf8) = %q, want not_utf8", got)
	}
}

// A note inside an NFD-named folder is renamed into the NFC folder: the destination folder does not exist
// yet and must be created, and the emptied source folder is removed.
func TestRenameCreatesNFCFolder(t *testing.T) {
	dir := t.TempDir()
	oldPath := "Cafe\u0301/note.md"
	newPath := "Caf\u00e9/note.md"
	if err := os.MkdirAll(filepath.Join(dir, "Cafe\u0301"), 0o750); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(oldPath)), []byte("note\n"), 0o600); err != nil {
		t.Fatalf("write: %v", err)
	}
	if same, err := SameFile(dir, oldPath, newPath); err == nil && same {
		t.Skip("filesystem normalises NFD and NFC folder names to one")
	}
	if err := Rename(dir, oldPath, newPath); err != nil {
		t.Fatalf("Rename: %v", err)
	}
	if got, err := Read(dir, newPath); err != nil || string(got) != "note\n" {
		t.Fatalf("Read after Rename = %q, %v", got, err)
	}
	if ok, _ := Exists(dir, oldPath); ok {
		t.Error("old NFD path still exists after Rename")
	}
	if ok, _ := Exists(dir, "Cafe\u0301"); ok {
		t.Error("emptied NFD folder was left behind")
	}
}

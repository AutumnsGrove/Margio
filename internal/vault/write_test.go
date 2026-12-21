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

func TestResolveStaysInsideDir(t *testing.T) {
	dir := t.TempDir()
	got, err := Resolve(dir, "Journal/a.md")
	if err != nil {
		t.Fatalf("Resolve: %v", err)
	}
	if want := filepath.Join(dir, "Journal", "a.md"); got != want {
		t.Fatalf("Resolve = %q, want %q", got, want)
	}
}

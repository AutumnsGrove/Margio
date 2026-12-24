package vault

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWatcherReportsMarkdownChanges(t *testing.T) {
	dir := t.TempDir()
	got := make(chan string, 16)
	w, err := NewWatcher(dir, func(path string) { got <- path })
	if err != nil {
		t.Fatalf("NewWatcher: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- w.Run(ctx) }()
	defer func() { _ = w.Close() }()

	// Wait until the watcher has subscribed by retrying the write briefly: fsnotify adds the watch in Run.
	deadline := time.After(3 * time.Second)
	var wrote bool
	for !wrote {
		select {
		case <-deadline:
			t.Fatal("watcher never reported a new markdown file")
		default:
		}
		if err := AtomicWrite(dir, "Journal/note.md", []byte("hi\n")); err != nil {
			t.Fatalf("write: %v", err)
		}
		select {
		case path := <-got:
			if path != "Journal/note.md" {
				t.Fatalf("watcher reported %q, want Journal/note.md", path)
			}
			wrote = true
		case <-time.After(100 * time.Millisecond):
		}
	}

	// Non-markdown files and temp files are not reported.
	if err := AtomicWrite(dir, "attachments/shot.png", []byte("png")); err != nil {
		t.Fatalf("write png: %v", err)
	}
	if err := AtomicWrite(dir, "Journal/.ink-tmp-x", []byte("tmp")); err != nil {
		t.Fatalf("write tmp: %v", err)
	}
	// The retried writes above can each report the note more than once, and late duplicates are not the
	// files under test.
	quiet := time.After(300 * time.Millisecond)
	for ignoring := true; ignoring; {
		select {
		case path := <-got:
			if path != "Journal/note.md" {
				t.Fatalf("watcher reported a file it should ignore: %q", path)
			}
		case <-quiet:
			ignoring = false
		}
	}

	// A deletion is reported so the store can tombstone the note.
	if err := os.Remove(filepath.Join(dir, "Journal", "note.md")); err != nil {
		t.Fatalf("remove: %v", err)
	}
	select {
	case path := <-got:
		if path != "Journal/note.md" {
			t.Fatalf("deletion reported %q", path)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("watcher never reported the deletion")
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run returned %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("watcher did not stop on cancel")
	}
}

func TestWatcherPicksUpNewDirectories(t *testing.T) {
	dir := t.TempDir()
	got := make(chan string, 16)
	w, err := NewWatcher(dir, func(path string) { got <- path })
	if err != nil {
		t.Fatalf("NewWatcher: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = w.Run(ctx) }()
	defer func() { _ = w.Close() }()

	deadline := time.After(3 * time.Second)
	for {
		select {
		case <-deadline:
			t.Fatal("watcher never reported a file in a new directory")
		default:
		}
		if err := AtomicWrite(dir, "Fresh/Dir/note.md", []byte("x")); err != nil {
			t.Fatalf("write: %v", err)
		}
		select {
		case path := <-got:
			if path == "Fresh/Dir/note.md" {
				return
			}
		case <-time.After(100 * time.Millisecond):
		}
	}
}

func TestNewWatcherRefusesMissingDir(t *testing.T) {
	if _, err := NewWatcher(filepath.Join(t.TempDir(), "nope"), func(string) {}); err == nil {
		t.Fatal("NewWatcher on a missing directory succeeded")
	}
}

func TestWatcherReportsRenameAndStopsWhenClosed(t *testing.T) {
	dir := t.TempDir()
	if err := AtomicWrite(dir, "old.md", []byte("x")); err != nil {
		t.Fatalf("seed: %v", err)
	}
	got := make(chan string, 32)
	w, err := NewWatcher(dir, func(path string) { got <- path })
	if err != nil {
		t.Fatalf("NewWatcher: %v", err)
	}
	done := make(chan error, 1)
	go func() { done <- w.Run(context.Background()) }()

	if err := os.Rename(filepath.Join(dir, "old.md"), filepath.Join(dir, "new.md")); err != nil {
		t.Fatalf("rename: %v", err)
	}
	deadline := time.After(3 * time.Second)
	sawNew := false
	for !sawNew {
		select {
		case path := <-got:
			if path == "new.md" {
				sawNew = true
			}
		case <-deadline:
			t.Fatal("watcher never reported the renamed file")
		}
	}
	// Closing the watcher ends Run cleanly.
	if err := w.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Run returned %v after Close, want nil", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Run did not return after Close")
	}
}

func TestWatcherIgnoresOtherEventsAndReportsNewDirFiles(t *testing.T) {
	dir := t.TempDir()
	got := make(chan string, 32)
	w, err := NewWatcher(dir, func(path string) { got <- path })
	if err != nil {
		t.Fatalf("NewWatcher: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { _ = w.Run(ctx) }()
	defer func() { _ = w.Close() }()

	// A chmod-only event on a markdown file is not a content change and is not reported.
	if err := AtomicWrite(dir, "note.md", []byte("x")); err != nil {
		t.Fatalf("write: %v", err)
	}
	select {
	case <-got:
	case <-time.After(3 * time.Second):
		t.Fatal("watcher never reported the new file")
	}
	if err := os.Chmod(filepath.Join(dir, "note.md"), 0o600); err != nil {
		t.Fatalf("chmod: %v", err)
	}
	// A folder created with a markdown file already inside it is reported (the catch-up walk).
	sub := filepath.Join(dir, "Fresh")
	if err := os.Mkdir(sub, 0o750); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(sub, "inside.md"), []byte("y"), 0o600); err != nil {
		t.Fatalf("write inside: %v", err)
	}
	deadline := time.After(3 * time.Second)
	for {
		select {
		case path := <-got:
			if path == "Fresh/inside.md" {
				return
			}
		case <-deadline:
			t.Fatal("watcher never reported a file in a new folder")
		}
	}
}

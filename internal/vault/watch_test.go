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
	select {
	case path := <-got:
		t.Fatalf("watcher reported a file it should ignore: %q", path)
	case <-time.After(300 * time.Millisecond):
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

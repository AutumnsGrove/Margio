package store

import (
	"context"
	"testing"
	"time"

	"github.com/AutumnsGrove/ink/internal/sync"
	"github.com/AutumnsGrove/ink/internal/vault"
)

// TestDroppedFileIsIndexedAndVersionedFS is S3's acceptance case: a .md dropped into the vault is indexed
// and versioned `fs` within 1 s, and the app's own writes do not echo back as fs versions.
func TestDroppedFileIsIndexedAndVersionedFS(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	reconcileErrs := make(chan error, 8)
	w, err := vault.NewWatcher(s.VaultDir(), func(rel string) {
		if err := s.ReconcilePath(ctx, eng, rel); err != nil {
			reconcileErrs <- err
		}
	})
	if err != nil {
		t.Fatalf("NewWatcher: %v", err)
	}
	go func() { _ = w.Run(ctx) }()
	defer func() { _ = w.Close() }()

	waitIndexed := func(path, want string, within time.Duration) {
		t.Helper()
		deadline := time.Now().Add(within)
		for time.Now().Before(deadline) {
			if note, err := s.NoteByPath(ctx, path); err == nil && note.Content == want {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		t.Fatalf("%s was not indexed within %s", path, within)
	}

	// Warm up: the watcher adds its watches in Run, so the first write may race the subscription.
	if err := vault.AtomicWrite(s.VaultDir(), "warmup.md", []byte("warm\n")); err != nil {
		t.Fatalf("warmup write: %v", err)
	}
	waitIndexed("warmup.md", "warm\n", 3*time.Second)

	// The acceptance case: a dropped file is indexed and versioned fs within one second.
	start := time.Now()
	if err := vault.AtomicWrite(s.VaultDir(), "Journal/2026/2026-12-21.md", []byte("# Today\n\nDropped in. #journal\n")); err != nil {
		t.Fatalf("drop file: %v", err)
	}
	waitIndexed("Journal/2026/2026-12-21.md", "# Today\n\nDropped in. #journal\n", time.Second)
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("indexed after %s, want under 1 s", elapsed)
	}
	versions := mustVersions(t, s, "Journal/2026/2026-12-21.md")
	if len(versions) != 1 || versions[0].Device != sync.DeviceFS {
		t.Fatalf("versions = %+v, want one fs version", versions)
	}
	// It is indexed: searchable and tagged.
	if found, err := s.Search(ctx, "Dropped", "", "", 10); err != nil || len(found) != 1 {
		t.Fatalf("Search = %+v, %v", found, err)
	}
	if tags, err := s.Tags(ctx); err != nil || len(tags) == 0 {
		t.Fatalf("Tags = %+v, %v", tags, err)
	}

	// The app's own write through the engine must not echo back as an fs version.
	if res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "app.md", Content: "app wrote this\n"}); res.Result != sync.ResultOK {
		t.Fatalf("push: %+v", res)
	}
	time.Sleep(250 * time.Millisecond)
	if got := mustVersions(t, s, "app.md"); len(got) != 1 || got[0].Device != "dev1" {
		t.Fatalf("app write echoed as fs: %+v", got)
	}

	select {
	case err := <-reconcileErrs:
		t.Fatalf("reconcile error: %v", err)
	default:
	}
}

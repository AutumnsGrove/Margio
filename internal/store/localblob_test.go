package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/AutumnsGrove/ink/internal/sync"
)

// LiveFilesReadOnly is the attachments dry run's view: every live file with its kind and head hash, a
// missing database is an empty vault, and nothing is created or migrated on disk.
func TestLiveFilesReadOnly(t *testing.T) {
	ctx := context.Background()
	// A data directory with no database yet: empty, and no ink.db created.
	emptyDir := filepath.Join(t.TempDir(), "fresh")
	if err := os.MkdirAll(emptyDir, 0o750); err != nil {
		t.Fatal(err)
	}
	files, err := LiveFilesReadOnly(ctx, emptyDir)
	if err != nil || len(files) != 0 {
		t.Fatalf("empty dir = %v, %v", files, err)
	}
	if _, statErr := os.Stat(filepath.Join(emptyDir, "ink.db")); !os.IsNotExist(statErr) {
		t.Errorf("LiveFilesReadOnly created ink.db: %v", statErr)
	}

	// A live store: one note, one attachment, one tombstone.
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	if res := pushOne(t, eng, "dev1", 1, sync.Op{Kind: sync.KindCreate, Path: "Journal/note.md", Content: "hi\n"}); res.Result != sync.ResultOK {
		t.Fatalf("create: %+v", res)
	}
	if res := pushOne(t, eng, "dev1", 2, sync.Op{Kind: sync.KindCreate, Path: "Journal/gone.md", Content: "bye\n"}); res.Result != sync.ResultOK {
		t.Fatalf("create gone: %+v", res)
	}
	head := sync.Hash("bye\n")
	if res := pushOne(t, eng, "dev1", 3, sync.Op{Kind: sync.KindDelete, Path: "Journal/gone.md", BaseHash: head}); res.Result != sync.ResultOK {
		t.Fatalf("delete: %+v", res)
	}
	blob, err := s.PutBlob(ctx, "image/png", []byte("PNGDATA"))
	if err != nil {
		t.Fatalf("PutBlob: %v", err)
	}
	if res := pushOne(t, eng, "dev1", 4, sync.Op{
		Kind: sync.KindBlobPut, Path: "Journal/pic.png", Hash: blob.Hash, Size: blob.Size, MediaType: "image/png",
	}); res.Result != sync.ResultOK {
		t.Fatalf("blob.put: %+v", res)
	}

	files, err = LiveFilesReadOnly(ctx, s.DataDir())
	if err != nil {
		t.Fatalf("LiveFilesReadOnly: %v", err)
	}
	if len(files) != 2 {
		t.Fatalf("files = %+v, want the note and the attachment", files)
	}
	byPath := map[string]FileRef{}
	for _, f := range files {
		byPath[f.Path] = f
	}
	if got := byPath["Journal/note.md"]; got.Kind != sync.FileNote || got.Hash != sync.Hash("hi\n") {
		t.Errorf("note ref = %+v", got)
	}
	if got := byPath["Journal/pic.png"]; got.Kind != sync.FileAttachment || got.Hash != blob.Hash {
		t.Errorf("attachment ref = %+v", got)
	}
	if _, tomb := byPath["Journal/gone.md"]; tomb {
		t.Error("a tombstoned note came back as live")
	}
}

// ApplyLocalBlob registers an already-stored blob as a local change (device `import`): one file row, one
// version and one sync_log row, a second call is a no-op, and the blob may back two paths.
func TestApplyLocalBlob(t *testing.T) {
	ctx := context.Background()
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	blob, err := s.PutBlob(ctx, "audio/mp4", []byte("M4ADATA"))
	if err != nil {
		t.Fatalf("PutBlob: %v", err)
	}
	path := "Journal/2024/attachments/Recording 1.m4a"
	if err := eng.ApplyLocalBlob(ctx, sync.DeviceImport, path, blob.Hash, blob.Size, blob.MediaType); err != nil {
		t.Fatalf("ApplyLocalBlob: %v", err)
	}
	versions := mustVersions(t, s, path)
	if len(versions) != 1 || versions[0].Device != sync.DeviceImport || versions[0].Kind != "create" || versions[0].Hash != blob.Hash {
		t.Fatalf("versions = %+v", versions)
	}
	var logRows int
	var lastDevice, lastKind string
	if err := s.readers.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_log WHERE path = ?`, path).Scan(&logRows); err != nil {
		t.Fatal(err)
	}
	if logRows != 1 {
		t.Errorf("sync_log rows = %d, want 1", logRows)
	}
	if err := s.readers.QueryRowContext(ctx, `SELECT device, kind FROM sync_log WHERE path = ?`, path).Scan(&lastDevice, &lastKind); err != nil {
		t.Fatal(err)
	}
	if lastDevice != sync.DeviceImport || lastKind != sync.LogBlob {
		t.Errorf("log row = %s %s", lastDevice, lastKind)
	}
	// A second call is a no-op: no new version, no new log row.
	if err := eng.ApplyLocalBlob(ctx, sync.DeviceImport, path, blob.Hash, blob.Size, blob.MediaType); err != nil {
		t.Fatalf("second ApplyLocalBlob: %v", err)
	}
	if got := len(mustVersions(t, s, path)); got != 1 {
		t.Errorf("versions after rerun = %d, want 1", got)
	}
	if err := s.readers.QueryRowContext(ctx, `SELECT COUNT(*) FROM sync_log WHERE path = ?`, path).Scan(&logRows); err != nil {
		t.Fatal(err)
	}
	if logRows != 1 {
		t.Errorf("sync_log rows after rerun = %d, want 1", logRows)
	}
	// The same bytes may back a second path (dedupe by hash).
	other := "Journal/2024/attachments/Copy.m4a"
	if err := eng.ApplyLocalBlob(ctx, sync.DeviceImport, other, blob.Hash, blob.Size, blob.MediaType); err != nil {
		t.Fatalf("copy ApplyLocalBlob: %v", err)
	}
	if got := len(mustVersions(t, s, other)); got != 1 {
		t.Errorf("copy versions = %d, want 1", got)
	}
	// A blob that was never uploaded, a bad media type and an over-cap size are refused.
	if err := eng.ApplyLocalBlob(ctx, sync.DeviceImport, "Journal/x.png", sync.Hash("nope"), 4, "image/png"); !errors.Is(err, sync.ErrInvalid) {
		t.Errorf("missing blob err = %v, want invalid", err)
	}
	if err := eng.ApplyLocalBlob(ctx, sync.DeviceImport, "Journal/y.png", blob.Hash, blob.Size, "image/png"); !errors.Is(err, sync.ErrInvalid) {
		t.Errorf("media type mismatch err = %v, want invalid", err)
	}
	if err := eng.ApplyLocalBlob(ctx, sync.DeviceImport, "Journal/z.png", blob.Hash, sync.MaxBlobBytes+1, "image/png"); !errors.Is(err, sync.ErrInvalid) && !errors.Is(err, sync.ErrTooLarge) {
		t.Errorf("oversize err = %v, want invalid or too_large", err)
	}
}

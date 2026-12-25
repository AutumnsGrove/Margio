package cli

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
)

// The attachments dry run reports by type, names what it leaves behind, and touches nothing on disk.
func TestImportAttachmentsDryRunWritesNothing(t *testing.T) {
	src := writeImportSource(t, map[string]string{
		"Journal/2024/pic.png":   "PNGDATA",
		"Journal/2024/shot.jpeg": "JPEGDATA",
		"Journal/2024/voice.m4a": "M4ADATA",
		"Journal/2024/song.wav":  "WAVDATA",
		"Journal/2024/note.md":   "# a note, not an attachment\n",
	})
	data := filepath.Join(t.TempDir(), "data")
	if err := os.MkdirAll(data, 0o750); err != nil {
		t.Fatal(err)
	}
	code, out, errOut := run(t, "import", "-data", data, "-from", src, "-mode", "attachments")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	for _, want := range []string{
		"non-markdown files found: 4",
		"to import: 3 (",
		"image/png: 1",
		"image/jpeg: 1",
		"audio/mp4: 1",
		"already identical: 0",
		"over the 64.0 MiB limit: 0",
		"unsupported, left behind: 1",
		".wav: 1",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("stdout missing %q:\n%s", want, out)
		}
	}
	if _, statErr := os.Stat(filepath.Join(data, "ink.db")); !os.IsNotExist(statErr) {
		t.Errorf("the dry run created ink.db: %v", statErr)
	}
	if entries, err := os.ReadDir(data); err != nil || len(entries) != 0 {
		t.Errorf("the dry run wrote into the data dir: %v, %v", entries, err)
	}
	if strings.Contains(out, "wrote ") {
		t.Errorf("a dry run said it wrote: %q", out)
	}
}

// Apply stores the bytes by hash, registers each mirrored path through the log as device `import`, and
// a second run is a no-op; identical bytes at two paths dedupe to one blob file.
func TestImportAttachmentsApplyAndRerun(t *testing.T) {
	src := writeImportSource(t, map[string]string{
		"Journal/2024/11 - November/attachments/pic.png":    "PNGDATA",
		"Journal/2024/11 - November/attachments/Copy.png":   "PNGDATA",
		"Journal/2024/11 - November/attachments/Note.m4a":   "M4ADATA",
		"Journal/2024/11 - November/attachments/stray.wav":  "WAVDATA",
		"Journal/2024/11 - November/attachments/stray2.pdf": "PDFDATA",
	})
	data := t.TempDir()
	code, out, errOut := run(t, "import", "-data", data, "-from", src, "-mode", "attachments", "-apply")
	if code != 0 {
		t.Fatalf("apply exit = %d (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "import: wrote 3 attachments (") {
		t.Errorf("apply summary = %q", out)
	}
	state := readVaultState(t, data)
	wantPaths := []string{
		"Journal/2024/11 - November/attachments/Copy.png",
		"Journal/2024/11 - November/attachments/Note.m4a",
		"Journal/2024/11 - November/attachments/pic.png",
	}
	if strings.Join(state.paths, ",") != strings.Join(wantPaths, ",") {
		t.Errorf("vault paths = %v, want %v", state.paths, wantPaths)
	}
	// Two blobs (the two identical PNGs dedupe) and every log row attributed to `import`.
	blobs, err := os.ReadDir(filepath.Join(data, "blobs"))
	if err != nil {
		t.Fatal(err)
	}
	if len(blobs) != 2 {
		t.Errorf("blob files = %d, want 2 (deduped PNG + m4a)", len(blobs))
	}
	for _, d := range state.devices {
		if d != sync.DeviceImport {
			t.Errorf("version device = %q, want import", d)
		}
	}
	st, err := store.Open(context.Background(), data)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = st.Close() }()
	if got, err := st.BlobByHash(context.Background(), sync.Hash("M4ADATA")); err != nil || got.MediaType != "audio/mp4" {
		t.Errorf("audio blob = %+v, %v", got, err)
	}

	// A second dry run reports everything identical and imports nothing.
	code, out, errOut = run(t, "import", "-data", data, "-from", src, "-mode", "attachments")
	if code != 0 {
		t.Fatalf("rerun dry exit = %d (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "to import: 0 (") || !strings.Contains(out, "already identical: 3") {
		t.Errorf("rerun dry run = %q", out)
	}
	// A second apply writes nothing: no new versions, no new log rows.
	before := readVaultState(t, data)
	code, out, errOut = run(t, "import", "-data", data, "-from", src, "-mode", "attachments", "-apply")
	if code != 0 {
		t.Fatalf("rerun apply exit = %d (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "import: wrote 0 attachments") {
		t.Errorf("rerun apply = %q", out)
	}
	after := readVaultState(t, data)
	if after.headSeq != before.headSeq {
		t.Errorf("rerun moved head_seq %d -> %d", before.headSeq, after.headSeq)
	}
}

// A vault file already at the attachment's path with different bytes blocks the apply, and nothing is
// written.
func TestImportAttachmentsBlockedByCollision(t *testing.T) {
	src := writeImportSource(t, map[string]string{"Journal/pic.png": "FIRST"})
	data := t.TempDir()
	if code, _, errOut := run(t, "import", "-data", data, "-from", src, "-mode", "attachments", "-apply"); code != 0 {
		t.Fatalf("first apply exit = %d (stderr %q)", code, errOut)
	}
	src2 := writeImportSource(t, map[string]string{"Journal/pic.png": "CHANGED", "Journal/new.png": "NEW"})
	code, out, errOut := run(t, "import", "-data", data, "-from", src2, "-mode", "attachments", "-apply")
	if code != 1 {
		t.Fatalf("exit = %d, want 1 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "exists") || !strings.Contains(out, "nothing was written") {
		t.Errorf("stdout = %q, want the collision and the refusal", out)
	}
	state := readVaultState(t, data)
	if strings.Join(state.paths, ",") != "Journal/pic.png" {
		t.Errorf("a blocked apply wrote attachments: %v", state.paths)
	}
}

// Files over the blob cap are reported by path and type and never imported.
func TestImportAttachmentsOverLimit(t *testing.T) {
	src := writeImportSource(t, map[string]string{"Journal/small.png": "SMALL"})
	big := filepath.Join(src, "Journal", "big.png")
	f, err := os.Create(big)
	if err != nil {
		t.Fatal(err)
	}
	if err := f.Truncate(sync.MaxBlobBytes + 1); err != nil {
		_ = f.Close()
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	data := t.TempDir()
	code, out, errOut := run(t, "import", "-data", data, "-from", src, "-mode", "attachments", "-apply")
	if code != 0 {
		t.Fatalf("exit = %d (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "over the 64.0 MiB limit: 1") || !strings.Contains(out, "Journal/big.png (image/png, 64.0 MiB)") {
		t.Errorf("stdout = %q", out)
	}
	if !strings.Contains(out, "import: wrote 1 attachments") {
		t.Errorf("stdout = %q", out)
	}
}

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

func writeImportSource(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for rel, content := range files {
		full := filepath.Join(dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

type vaultState struct {
	paths   []string
	devices []string
	headSeq int64
}

func readVaultState(t *testing.T, dataDir string) vaultState {
	t.Helper()
	st, err := store.Open(context.Background(), dataDir)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer func() { _ = st.Close() }()
	var state vaultState
	viewErr := st.View(context.Background(), func(tx sync.Tx) error {
		files, listErr := tx.LiveFiles(context.Background())
		if listErr != nil {
			return listErr
		}
		for _, f := range files {
			state.paths = append(state.paths, f.Path)
		}
		seq, seqErr := tx.HeadSeq(context.Background())
		if seqErr != nil {
			return seqErr
		}
		state.headSeq = seq
		logEntries, _, logErr := tx.LogSince(context.Background(), 0, 1000)
		if logErr != nil {
			return logErr
		}
		for _, e := range logEntries {
			state.devices = append(state.devices, e.Device)
		}
		return nil
	})
	if viewErr != nil {
		t.Fatalf("View: %v", viewErr)
	}
	return state
}

// A dry run is the default: it reports what would happen and writes nothing to the vault or the store.
func TestImportDryRunWritesNothing(t *testing.T) {
	src := writeImportSource(t, map[string]string{
		"Notes/Garden.md":     "# Garden\n",
		"Inbox/Welcome.md":    "# Welcome\n\n[[Garden]] and [[Missing]].\n",
		".obsidian/secret.md": "skipped\n",
		"Notes/photo.png":     "bytes",
	})
	// An absent data directory stays absent: the dry run never opens (or creates) a store.
	fresh := filepath.Join(t.TempDir(), "data")
	code, out, errOut := run(t, "import", "-data", fresh, "-from", src)
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	for _, want := range []string{
		"dry run",
		"found 2",
		"to import: 2",
		"already identical: 0",
		"collisions: 0",
		"unresolved links: 1 notes, 0 attachments",
		"skipped trees: .obsidian",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("stdout missing %q:\n%s", want, out)
		}
	}
	if _, err := os.Stat(fresh); !os.IsNotExist(err) {
		t.Errorf("a dry run created the data directory %s (err %v)", fresh, err)
	}

	// Against an existing store the dry run still writes nothing.
	data := t.TempDir()
	seedStore(t, data)
	before := readVaultState(t, data)
	code, _, errOut = run(t, "import", "-data", data, "-from", src)
	if code != 0 {
		t.Fatalf("seeded exit = %d (stderr %q)", code, errOut)
	}
	after := readVaultState(t, data)
	if after.headSeq != before.headSeq || strings.Join(after.paths, ",") != strings.Join(before.paths, ",") {
		t.Errorf("a dry run changed the store: before %+v, after %+v", before, after)
	}
}

// Apply writes each note as an ordinary version and log row attributed to `import`; a second apply is
// a no-op.
func TestImportApplyAndRerun(t *testing.T) {
	data := t.TempDir()
	garden := "# Garden\n\nLinks back to [[Welcome]].\n"
	welcome := "# Welcome\n\n[[Garden]]\n"
	src := writeImportSource(t, map[string]string{
		"Notes/Garden.md":  garden,
		"Inbox/Welcome.md": welcome,
	})

	code, out, errOut := run(t, "import", "-data", data, "-from", src, "-apply")
	if code != 0 {
		t.Fatalf("exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "wrote 2 notes") {
		t.Errorf("stdout = %q, want the wrote line", out)
	}
	state := readVaultState(t, data)
	if strings.Join(state.paths, ",") != "Inbox/Welcome.md,Notes/Garden.md" {
		t.Errorf("vault paths = %v", state.paths)
	}
	for _, d := range state.devices {
		if d != sync.DeviceImport {
			t.Errorf("log device = %q, want %q", d, sync.DeviceImport)
		}
	}
	if len(state.devices) != 2 {
		t.Errorf("log rows = %v, want 2", state.devices)
	}
	got, err := os.ReadFile(filepath.Join(data, "vault", "Notes", "Garden.md"))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != garden {
		t.Errorf("bytes changed on import: %q", got)
	}

	before := state.headSeq
	code, out, errOut = run(t, "import", "-data", data, "-from", src, "-apply")
	if code != 0 {
		t.Fatalf("second exit = %d, want 0 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "already identical: 2") || !strings.Contains(out, "wrote 0 notes") {
		t.Errorf("second run stdout = %q, want a no-op", out)
	}
	after := readVaultState(t, data)
	if after.headSeq != before || len(after.paths) != 2 {
		t.Errorf("second run changed the store: before %d, after %+v", before, after)
	}
}

// A path already in the vault with different bytes blocks the whole import: nothing is written.
func TestImportBlockedByCollision(t *testing.T) {
	data := t.TempDir()
	seedStore(t, data) // has ideas.md = "hello\n"
	src := writeImportSource(t, map[string]string{
		"ideas.md":     "different words\n",
		"Notes/New.md": "# New\n",
	})
	code, out, errOut := run(t, "import", "-data", data, "-from", src, "-apply")
	if code != 1 {
		t.Fatalf("exit = %d, want 1 (stderr %q)", code, errOut)
	}
	if !strings.Contains(out, "exists") || !strings.Contains(out, "nothing was written") {
		t.Errorf("stdout = %q, want the collision and the refusal", out)
	}
	state := readVaultState(t, data)
	if strings.Join(state.paths, ",") != "ideas.md" {
		t.Errorf("a blocked import wrote notes: %v", state.paths)
	}
}

func TestImportFlags(t *testing.T) {
	cases := []struct {
		name string
		args []string
		code int
		want string
	}{
		{"missing -from", []string{"import"}, 2, "-from"},
		{"unknown mode", []string{"import", "-from", t.TempDir(), "-mode", "wat"}, 2, "notes or attachments"},
		{"missing source dir", []string{"import", "-data", t.TempDir(), "-from", filepath.Join(t.TempDir(), "absent")}, 1, "import"},
	}
	for _, c := range cases {
		code, out, errOut := run(t, c.args...)
		if code != c.code {
			t.Errorf("%s: exit = %d, want %d (stderr %q)", c.name, code, c.code, errOut)
		}
		if !strings.Contains(out+errOut, c.want) {
			t.Errorf("%s: output %q missing %q", c.name, out+errOut, c.want)
		}
	}
}

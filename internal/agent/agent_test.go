package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/sync"
)

type testInk struct {
	engine *sync.Engine
	store  *sync.MemStore
	srv    *httptest.Server
	seedID int64
}

func newTestInk(t *testing.T, epoch string) *testInk {
	t.Helper()
	store := sync.NewMemStore(epoch)
	engine := sync.New(store)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/sync/since", func(w http.ResponseWriter, r *http.Request) {
		after := int64(0)
		if raw := r.URL.Query().Get("seq"); raw != "" {
			n, err := strconv.ParseInt(raw, 10, 64)
			if err != nil {
				http.Error(w, "bad seq", http.StatusBadRequest)
				return
			}
			after = n
		}
		limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
		resp, err := engine.Since(r.Context(), after, limit)
		if err != nil {
			writeTestError(w, err)
			return
		}
		_ = json.NewEncoder(w).Encode(resp)
	})
	mux.HandleFunc("GET /api/sync/snapshot", func(w http.ResponseWriter, r *http.Request) {
		snap, err := engine.Snapshot(r.Context(), r.URL.Query().Get("device"))
		if err != nil {
			writeTestError(w, err)
			return
		}
		_ = json.NewEncoder(w).Encode(snap)
	})
	mux.HandleFunc("POST /api/sync/push", func(w http.ResponseWriter, r *http.Request) {
		var req sync.PushRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		resp, err := engine.Push(r.Context(), req)
		if err != nil {
			writeTestError(w, err)
			return
		}
		_ = json.NewEncoder(w).Encode(resp)
	})
	mux.HandleFunc("POST /api/contents/batch", func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Hashes []string `json:"hashes"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		type item struct {
			Hash    string `json:"hash"`
			Content string `json:"content"`
		}
		resp := struct {
			Contents []item   `json:"contents"`
			Missing  []string `json:"missing"`
		}{Contents: []item{}, Missing: []string{}}
		for _, h := range req.Hashes {
			content, err := engine.Content(r.Context(), h)
			if err != nil {
				if errors.Is(err, sync.ErrNotFound) {
					resp.Missing = append(resp.Missing, h)
					continue
				}
				writeTestError(w, err)
				return
			}
			resp.Contents = append(resp.Contents, item{Hash: h, Content: content})
		}
		_ = json.NewEncoder(w).Encode(resp)
	})
	mux.HandleFunc("GET /api/contents/{hash}", func(w http.ResponseWriter, r *http.Request) {
		content, err := engine.Content(r.Context(), r.PathValue("hash"))
		if err != nil {
			writeTestError(w, err)
			return
		}
		w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
		_, _ = io.WriteString(w, content)
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return &testInk{engine: engine, store: store, srv: srv}
}

func writeTestError(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	code := "internal"
	switch {
	case errors.Is(err, sync.ErrGap):
		status, code = http.StatusConflict, "gap"
	case errors.Is(err, sync.ErrInvalid):
		status, code = http.StatusBadRequest, "invalid"
	case errors.Is(err, sync.ErrNotFound):
		status, code = http.StatusNotFound, "not_found"
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]string{"code": code}})
}

func (s *testInk) push(t *testing.T, ops ...sync.Op) sync.PushResponse {
	t.Helper()
	for i := range ops {
		s.seedID++
		ops[i].MutationID = s.seedID
	}
	resp, err := s.engine.Push(context.Background(), sync.PushRequest{
		Device: sync.Device{ID: "seed-device", Name: "Seed"},
		Ops:    ops,
	})
	if err != nil {
		t.Fatalf("seed push: %v", err)
	}
	return resp
}

func (s *testInk) content(t *testing.T, path string) (string, bool) {
	t.Helper()
	snap, err := s.engine.Snapshot(context.Background(), "")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	for _, f := range snap.Files {
		if f.Path == path && f.Kind == sync.FileNote && !f.Deleted {
			c, err := s.engine.Content(context.Background(), f.HeadHash)
			if err != nil {
				t.Fatalf("content: %v", err)
			}
			return c, true
		}
	}
	return "", false
}

func testConfig(server, folder string) Config {
	return Config{Server: server, Folder: folder, DeviceName: "Test Mac"}
}

func readFile(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(b)
}

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestFreshSyncDownloadsAndPushLocalChanges(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t,
		sync.Op{Kind: sync.KindCreate, Path: "Journal/2026/a.md", Content: "# A\nhello\n"},
		sync.Op{Kind: sync.KindCreate, Path: "Inbox/b.md", Content: "beep\n"},
	)
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()

	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	if got := readFile(t, filepath.Join(folder, "Journal/2026/a.md")); got != "# A\nhello\n" {
		t.Fatalf("downloaded note = %q", got)
	}
	if got := readFile(t, filepath.Join(folder, "Inbox/b.md")); got != "beep\n" {
		t.Fatalf("downloaded note = %q", got)
	}

	// Local create.
	writeFile(t, filepath.Join(folder, "Inbox/new.md"), "new words\n")
	rep, err := a.Sync(ctx)
	if err != nil {
		t.Fatalf("sync create: %v", err)
	}
	if rep.Pushed != 1 {
		t.Fatalf("pushed = %d, want 1", rep.Pushed)
	}
	if got, ok := ink.content(t, "Inbox/new.md"); !ok || got != "new words\n" {
		t.Fatalf("server new note = %q, %v", got, ok)
	}

	// Local update.
	writeFile(t, filepath.Join(folder, "Journal/2026/a.md"), "# A\nchanged here\n")
	rep, err = a.Sync(ctx)
	if err != nil {
		t.Fatalf("sync update: %v", err)
	}
	if rep.Pushed != 1 {
		t.Fatalf("pushed = %d, want 1", rep.Pushed)
	}
	if got, _ := ink.content(t, "Journal/2026/a.md"); got != "# A\nchanged here\n" {
		t.Fatalf("server updated note = %q", got)
	}

	// Local delete.
	if removeErr := os.Remove(filepath.Join(folder, "Inbox/b.md")); removeErr != nil {
		t.Fatalf("remove: %v", removeErr)
	}
	rep, err = a.Sync(ctx)
	if err != nil {
		t.Fatalf("sync delete: %v", err)
	}
	if rep.Pushed != 1 {
		t.Fatalf("pushed = %d, want 1", rep.Pushed)
	}
	if _, ok := ink.content(t, "Inbox/b.md"); ok {
		t.Fatalf("server note still live after local delete")
	}
}

func TestRemoteChangesPullDown(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t,
		sync.Op{Kind: sync.KindCreate, Path: "a.md", Content: "one"},
		sync.Op{Kind: sync.KindCreate, Path: "b.md", Content: "two"},
	)
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	snap, _ := ink.engine.Snapshot(ctx, "")
	var aHash, bHash string
	for _, f := range snap.Files {
		switch f.Path {
		case "a.md":
			aHash = f.HeadHash
		case "b.md":
			bHash = f.HeadHash
		}
	}
	ink.push(t,
		sync.Op{Kind: sync.KindUpdate, Path: "a.md", BaseHash: aHash, Content: "one changed"},
		sync.Op{Kind: sync.KindDelete, Path: "b.md", BaseHash: bHash},
		sync.Op{Kind: sync.KindCreate, Path: "deep/new.md", Content: "fresh"},
	)
	rep, err := a.Sync(ctx)
	if err != nil {
		t.Fatalf("pull sync: %v", err)
	}
	if rep.Pulled != 3 {
		t.Fatalf("pulled = %d, want 3", rep.Pulled)
	}
	if got := readFile(t, filepath.Join(folder, "a.md")); got != "one changed" {
		t.Fatalf("updated note = %q", got)
	}
	if _, err := os.Stat(filepath.Join(folder, "b.md")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("deleted note still on disk: %v", err)
	}
	if got := readFile(t, filepath.Join(folder, "deep/new.md")); got != "fresh" {
		t.Fatalf("new note = %q", got)
	}
}

func TestConflictKeepsBothSides(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "base"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	snap, _ := ink.engine.Snapshot(ctx, "")
	baseHash := snap.Files[0].HeadHash
	ink.push(t, sync.Op{Kind: sync.KindUpdate, Path: "note.md", BaseHash: baseHash, Content: "server words"})
	writeFile(t, filepath.Join(folder, "note.md"), "local words")

	rep, err := a.Sync(ctx)
	if err != nil {
		t.Fatalf("conflict sync: %v", err)
	}
	if rep.Conflicts != 1 {
		t.Fatalf("conflicts = %d, want 1", rep.Conflicts)
	}
	if got := readFile(t, filepath.Join(folder, "note.md")); got != "server words" {
		t.Fatalf("note.md = %q, want server head", got)
	}
	var copyName string
	_ = filepath.WalkDir(folder, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.Contains(d.Name(), "(conflict") {
			copyName = d.Name()
		}
		return nil
	})
	if copyName == "" {
		t.Fatalf("no conflict copy was written")
	}
	if got := readFile(t, filepath.Join(folder, copyName)); got != "local words" {
		t.Fatalf("conflict copy = %q", got)
	}
	if got, ok := ink.content(t, copyName); !ok || got != "local words" {
		t.Fatalf("conflict copy on server = %q, %v", got, ok)
	}
	if a.Status().Conflicts != 1 {
		t.Fatalf("conflict notices = %d, want 1", a.Status().Conflicts)
	}
}

func TestFirstSyncKeepsLocalWordsThatDiffer(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t, sync.Op{Kind: sync.KindCreate, Path: "Journal/existing.md", Content: "server"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	writeFile(t, filepath.Join(folder, "Journal/existing.md"), "local")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	rep, err := a.Sync(ctx)
	if err != nil {
		t.Fatalf("first sync: %v", err)
	}
	if rep.Conflicts != 1 {
		t.Fatalf("conflicts = %d, want 1", rep.Conflicts)
	}
	if got := readFile(t, filepath.Join(folder, "Journal/existing.md")); got != "server" {
		t.Fatalf("existing.md = %q", got)
	}
	snap, _ := ink.engine.Snapshot(ctx, "")
	foundLocal := false
	for _, f := range snap.Files {
		if strings.Contains(f.Path, "(conflict") {
			c, _ := ink.engine.Content(ctx, f.HeadHash)
			if c == "local" {
				foundLocal = true
			}
		}
	}
	if !foundLocal {
		t.Fatalf("local words were not uploaded as a conflict copy")
	}
}

func TestServerBehindResyncRepushesLocalNotes(t *testing.T) {
	first := newTestInk(t, "epoch-one")
	first.push(t, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "old"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(first.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	writeFile(t, filepath.Join(folder, "note.md"), "local newer")
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("update sync: %v", err)
	}

	// A restored/empty server instance with a new epoch: the device's cursor is past its head.
	second := newTestInk(t, "epoch-two")
	a.transport = NewTransport(second.srv.URL, nil)
	rep, err := a.Sync(ctx)
	if err != nil {
		t.Fatalf("resync: %v", err)
	}
	if !rep.Resynced {
		t.Fatalf("resynced = false, want true")
	}
	if got, ok := second.content(t, "note.md"); !ok || got != "local newer" {
		t.Fatalf("re-pushed note = %q, %v", got, ok)
	}
}

func TestScanSkipsHiddenAndNonMarkdown(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	folder := filepath.Join(t.TempDir(), "InkVault")
	writeFile(t, filepath.Join(folder, ".hidden/secret.md"), "hidden")
	writeFile(t, filepath.Join(folder, ".dot.md"), "dot")
	writeFile(t, filepath.Join(folder, "Notes/photo.png"), "png")
	writeFile(t, filepath.Join(folder, "Notes/ok.md"), "ok")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	rep, err := a.Sync(context.Background())
	if err != nil {
		t.Fatalf("sync: %v", err)
	}
	if rep.Pushed != 1 {
		t.Fatalf("pushed = %d, want 1", rep.Pushed)
	}
	if _, ok := ink.content(t, "Notes/ok.md"); !ok {
		t.Fatalf("ok.md not on server")
	}
	for _, p := range []string{".hidden/secret.md", ".dot.md", "Notes/photo.png"} {
		if _, ok := ink.content(t, p); ok {
			t.Fatalf("%s should have been skipped", p)
		}
	}
}

func TestRunOnceWritesStatus(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "hello"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	dir := t.TempDir()
	var out bytes.Buffer
	if err := RunOnce(context.Background(), testConfig(ink.srv.URL, folder), dir, &out); err != nil {
		t.Fatalf("run once: %v", err)
	}
	if !strings.Contains(out.String(), "synced:") {
		t.Fatalf("output = %q", out.String())
	}
	data, err := os.ReadFile(filepath.Join(dir, StatusFile))
	if err != nil {
		t.Fatalf("status file: %v", err)
	}
	var st Status
	if err := json.Unmarshal(data, &st); err != nil {
		t.Fatalf("parse status: %v", err)
	}
	if st.State != StatusSynced {
		t.Fatalf("state = %q, want %q", st.State, StatusSynced)
	}
	if st.Folder != folder || st.Server != ink.srv.URL {
		t.Fatalf("status = %+v", st)
	}
}

func TestConfigRoundTripAndValidation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	cfg := Config{Server: "https://example.test:8902", Folder: "/tmp/vault", DeviceName: "Mac"}
	if err := SaveConfig(path, cfg); err != nil {
		t.Fatalf("save: %v", err)
	}
	got, err := LoadConfig(path)
	if err != nil {
		t.Fatalf("load: %v", err)
	}
	if got != cfg {
		t.Fatalf("loaded = %+v, want %+v", got, cfg)
	}
	if err := (Config{Server: "ftp://x", Folder: "/tmp"}).Validate(); err == nil {
		t.Fatalf("bad scheme validated")
	}
	if err := (Config{Server: "https://x"}).Validate(); err == nil {
		t.Fatalf("missing folder validated")
	}
	if got := (Config{}).ScanInterval().String(); got != "1s" {
		t.Fatalf("scan interval = %s", got)
	}
	if got := (Config{}).PollInterval().String(); got != "5s" {
		t.Fatalf("poll interval = %s", got)
	}
}

func TestConflictCopyPathTrimsLongNames(t *testing.T) {
	long := strings.Repeat("a", 600) + ".md"
	got := conflictCopyPath(long, "2026-12-26 000000", 0)
	if prob := sync.PathProblem(got, true); prob != "" {
		t.Fatalf("path invalid (%s): %q", prob, got)
	}
	if !strings.HasSuffix(got, ".md") || !strings.Contains(got, "(conflict") {
		t.Fatalf("unexpected conflict path %q", got)
	}
}

func TestTransportSurfacesAPIErrorCode(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		_, _ = io.WriteString(w, `{"error":{"code":"gap","message":"mutation ids must be contiguous"}}`)
	}))
	defer srv.Close()
	tr := NewTransport(srv.URL, nil)
	_, err := tr.Since(context.Background(), 0, 10)
	var apiErr *APIError
	if !errors.As(err, &apiErr) || apiErr.Code != "gap" || apiErr.Status != http.StatusConflict {
		t.Fatalf("error = %v, want gap APIError", err)
	}
	if !isAPICode(err, "gap") {
		t.Fatalf("isAPICode(gap) = false")
	}
}

func TestRunOnceTakesTheAgentLock(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	folder := filepath.Join(t.TempDir(), "InkVault")
	dir := t.TempDir()
	lock, err := lockDir(dir)
	if err != nil {
		t.Fatalf("lock: %v", err)
	}
	if err := RunOnce(context.Background(), testConfig(ink.srv.URL, folder), dir, &bytes.Buffer{}); err == nil || !strings.Contains(err.Error(), "already running") {
		t.Fatalf("RunOnce while locked = %v, want already running", err)
	}
	unlockDir(lock)
	if err := RunOnce(context.Background(), testConfig(ink.srv.URL, folder), dir, &bytes.Buffer{}); err != nil {
		t.Fatalf("RunOnce after unlock: %v", err)
	}
}

func TestPullPreservesLocalEditAfterScan(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "one"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	snap, _ := ink.engine.Snapshot(ctx, "")
	baseHash := snap.Files[0].HeadHash
	ink.push(t, sync.Op{Kind: sync.KindUpdate, Path: "note.md", BaseHash: baseHash, Content: "server two"})
	if err := a.scanLocal(); err != nil {
		t.Fatalf("scan: %v", err)
	}
	// The edit lands after the scan and before the pull, as it would during a real sync pass.
	writeFile(t, filepath.Join(folder, "note.md"), "local two")
	var rep Report
	if err := a.pull(ctx, &rep); err != nil {
		t.Fatalf("pull: %v", err)
	}
	if got := readFile(t, filepath.Join(folder, "note.md")); got != "server two" {
		t.Fatalf("note.md = %q, want server head", got)
	}
	copyPath := findConflictCopy(t, folder)
	if got := readFile(t, filepath.Join(folder, copyPath)); got != "local two" {
		t.Fatalf("conflict copy = %q, want local words", got)
	}
}

func TestPullDeletePreservesLocalEditAfterScan(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "one"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	snap, _ := ink.engine.Snapshot(ctx, "")
	baseHash := snap.Files[0].HeadHash
	ink.push(t, sync.Op{Kind: sync.KindDelete, Path: "note.md", BaseHash: baseHash})
	if err := a.scanLocal(); err != nil {
		t.Fatalf("scan: %v", err)
	}
	writeFile(t, filepath.Join(folder, "note.md"), "local after scan")
	var rep Report
	if err := a.pull(ctx, &rep); err != nil {
		t.Fatalf("pull: %v", err)
	}
	if _, err := os.Stat(filepath.Join(folder, "note.md")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("deleted note still on disk: %v", err)
	}
	copyPath := findConflictCopy(t, folder)
	if got := readFile(t, filepath.Join(folder, copyPath)); got != "local after scan" {
		t.Fatalf("conflict copy = %q, want local words", got)
	}
}

func findConflictCopy(t *testing.T, folder string) string {
	t.Helper()
	var found string
	_ = filepath.WalkDir(folder, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.Contains(d.Name(), "(conflict") {
			rel, relErr := filepath.Rel(folder, p)
			if relErr == nil {
				found = filepath.ToSlash(rel)
			}
		}
		return nil
	})
	if found == "" {
		t.Fatalf("no conflict copy under %s", folder)
	}
	return found
}

func TestPendingDeleteRecreatedFileKeepsCopy(t *testing.T) {
	ink := newTestInk(t, "epoch-one")
	ink.push(t, sync.Op{Kind: sync.KindCreate, Path: "note.md", Content: "original"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(ink.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	// Delete locally, then let the push fail so the delete op keeps its assigned mutation id.
	if removeErr := os.Remove(filepath.Join(folder, "note.md")); removeErr != nil {
		t.Fatalf("remove: %v", removeErr)
	}
	if err := a.scanLocal(); err != nil {
		t.Fatalf("scan delete: %v", err)
	}
	a.transport = NewTransport(ink.srv.URL, &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Method == http.MethodPost && req.URL.Path == "/api/sync/push" {
			return nil, errors.New("push down")
		}
		return http.DefaultTransport.RoundTrip(req)
	})})
	if _, err := a.Sync(ctx); err == nil {
		t.Fatalf("expected failing push to fail the sync")
	}
	if len(a.state.Outbox) != 1 || a.state.Outbox[0].MutationID == 0 {
		t.Fatalf("expected one assigned delete op, got %+v", a.state.Outbox)
	}
	// The file comes back before the retry.
	writeFile(t, filepath.Join(folder, "note.md"), "recreated words")
	a.transport = NewTransport(ink.srv.URL, nil)
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("retry sync: %v", err)
	}
	if _, ok := ink.content(t, "note.md"); ok {
		t.Fatalf("delete did not settle on the server")
	}
	copyPath := findConflictCopy(t, folder)
	if got := readFile(t, filepath.Join(folder, copyPath)); got != "recreated words" {
		t.Fatalf("conflict copy = %q", got)
	}
	if got, ok := ink.content(t, copyPath); !ok || got != "recreated words" {
		t.Fatalf("conflict copy on server = %q, %v", got, ok)
	}
}

func TestResyncKeepsEditedNoteAbsentFromNewSnapshot(t *testing.T) {
	first := newTestInk(t, "epoch-one")
	first.push(t, sync.Op{Kind: sync.KindCreate, Path: "old.md", Content: "old"})
	folder := filepath.Join(t.TempDir(), "InkVault")
	a, newErr := New(testConfig(first.srv.URL, folder), t.TempDir())
	if newErr != nil {
		t.Fatalf("new agent: %v", newErr)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	if _, err := a.Sync(ctx); err != nil {
		t.Fatalf("first sync: %v", err)
	}
	// Edit locally after the last sync, without running a scan/push.
	writeFile(t, filepath.Join(folder, "old.md"), "local edit since sync")
	// A rebuilt server with a new epoch and a head at or above our cursor, whose snapshot lacks old.md.
	second := newTestInk(t, "epoch-two")
	second.push(t,
		sync.Op{Kind: sync.KindCreate, Path: "one.md", Content: "1"},
		sync.Op{Kind: sync.KindCreate, Path: "two.md", Content: "2"},
	)
	a.transport = NewTransport(second.srv.URL, nil)
	rep, err := a.Sync(ctx)
	if err != nil {
		t.Fatalf("resync: %v", err)
	}
	if !rep.Resynced {
		t.Fatalf("resynced = false, want true")
	}
	if got := readFile(t, filepath.Join(folder, "one.md")); got != "1" {
		t.Fatalf("one.md = %q", got)
	}
	if _, statErr := os.Stat(filepath.Join(folder, "old.md")); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("old.md should be gone from disk: %v", statErr)
	}
	copyPath := findConflictCopy(t, folder)
	if got := readFile(t, filepath.Join(folder, copyPath)); got != "local edit since sync" {
		t.Fatalf("conflict copy = %q", got)
	}
	if got, ok := second.content(t, copyPath); !ok || got != "local edit since sync" {
		t.Fatalf("conflict copy on server = %q, %v", got, ok)
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

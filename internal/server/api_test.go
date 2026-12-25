package server

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
)

func newDataServer(t *testing.T) (http.Handler, *store.Store, *sync.Engine) {
	t.Helper()
	s, err := store.Open(t.Context(), t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	eng := sync.New(s)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := New("r99.abc1234", log, testStatic(), testConfig(), WithData(s, eng)).Handler()
	return h, s, eng
}

func requestBody(t *testing.T, h http.Handler, method, target string, body []byte, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(t.Context(), method, target, bytes.NewReader(body))
	req.Host = "example.test"
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	h.ServeHTTP(rec, req)
	return rec
}

// writeHeaders are what a same-origin browser request carries: identity plus an allowlisted Origin.
func writeHeaders(extra map[string]string) map[string]string {
	out := map[string]string{"Tailscale-User-Login": testOwner, "Origin": "https://example.test"}
	for k, v := range extra {
		out[k] = v
	}
	return out
}

func pushNote(t *testing.T, h http.Handler, device string, id int64, path, content string) sync.Result {
	t.Helper()
	body, _ := json.Marshal(sync.PushRequest{
		Device: sync.Device{ID: device, Name: device},
		Ops: []sync.Op{{
			MutationID: id, Kind: sync.KindCreate, Path: path, Content: content,
		}},
	})
	rec := requestBody(t, h, http.MethodPost, "/api/sync/push", body, writeHeaders(nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("push status = %d: %s", rec.Code, rec.Body.String())
	}
	var resp sync.PushResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("push response: %v", err)
	}
	if len(resp.Results) != 1 {
		t.Fatalf("push returned %d results", len(resp.Results))
	}
	return resp.Results[0]
}

func TestAPIHappyPath(t *testing.T) {
	h, s, _ := newDataServer(t)
	ctx := t.Context()

	// Push a note through the API.
	res := pushNote(t, h, "dev1", 1, "Journal/2026-12-21.md", "# Today\n\nA lamplit page. #journal [[ideas]]\n")
	if res.Result != sync.ResultOK || res.HeadHash == "" {
		t.Fatalf("push result = %+v", res)
	}
	pushNote(t, h, "dev1", 2, "ideas.md", "An idea. #writing\n")

	// Every /api/* response carries the epoch; /healthz does not.
	for _, target := range []string{"/api/status", "/api/notes", "/api/tags", "/api/graph"} {
		rec := request(t, h, http.MethodGet, target, "example.test", authed())
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d: %s", target, rec.Code, rec.Body.String())
		}
		if got := rec.Header().Get(sync.EpochHeader); got != s.Epoch() {
			t.Errorf("GET %s epoch header = %q, want %q", target, got, s.Epoch())
		}
	}
	health := request(t, h, http.MethodGet, "/healthz", "example.test", nil)
	if health.Header().Get(sync.EpochHeader) != "" {
		t.Error("/healthz carries an epoch header")
	}
	var healthBody map[string]any
	if err := json.Unmarshal(health.Body.Bytes(), &healthBody); err != nil || len(healthBody) != 2 {
		t.Errorf("/healthz body = %v, want exactly two fields", healthBody)
	}

	// Status.
	rec := request(t, h, http.MethodGet, "/api/status", "example.test", authed())
	var status struct {
		Version       string `json:"version"`
		Notes         int    `json:"notes"`
		Attachments   int    `json:"attachments"`
		HeadSeq       int64  `json:"head_seq"`
		SchemaVersion int    `json:"schema_version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatalf("status body: %v", err)
	}
	if status.Version != "r99.abc1234" || status.Notes != 2 || status.HeadSeq != 2 || status.SchemaVersion != 3 {
		t.Errorf("status = %+v", status)
	}

	// Notes list and one note.
	rec = request(t, h, http.MethodGet, "/api/notes?folder=Journal", "example.test", authed())
	var list struct {
		Notes []store.NoteSummary `json:"notes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &list); err != nil || len(list.Notes) != 1 {
		t.Fatalf("notes list = %s (%v)", rec.Body.String(), err)
	}
	if list.Notes[0].Path != "Journal/2026-12-21.md" || list.Notes[0].Title != "2026-12-21" {
		t.Errorf("note summary = %+v", list.Notes[0])
	}
	rec = request(t, h, http.MethodGet, "/api/notes/ideas.md", "example.test", authed())
	var note store.Note
	if err := json.Unmarshal(rec.Body.Bytes(), &note); err != nil || note.Content != "An idea. #writing\n" {
		t.Fatalf("note = %+v (%v)", note, err)
	}

	// Versions, contents, contents batch.
	rec = request(t, h, http.MethodGet, "/api/versions/ideas.md", "example.test", authed())
	var versions struct {
		Versions []store.VersionRow `json:"versions"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &versions); err != nil || len(versions.Versions) != 1 {
		t.Fatalf("versions = %s (%v)", rec.Body.String(), err)
	}
	rec = request(t, h, http.MethodGet, "/api/contents/"+res.HeadHash, "example.test", authed())
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "lamplit") {
		t.Fatalf("content = %d %q", rec.Code, rec.Body.String())
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/markdown") {
		t.Errorf("content type = %q", ct)
	}
	batch, _ := json.Marshal(map[string]any{"hashes": []string{res.HeadHash, strings.Repeat("0", 64)}})
	rec = requestBody(t, h, http.MethodPost, "/api/contents/batch", batch, writeHeaders(nil))
	var batchResp struct {
		Contents []struct {
			Hash    string `json:"hash"`
			Content string `json:"content"`
		} `json:"contents"`
		Missing []string `json:"missing"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &batchResp); err != nil {
		t.Fatalf("batch = %s (%v)", rec.Body.String(), err)
	}
	if len(batchResp.Contents) != 1 || len(batchResp.Missing) != 1 {
		t.Errorf("batch = %+v", batchResp)
	}

	// Search, tags, links, graph.
	rec = request(t, h, http.MethodGet, "/api/search?q=lamplit", "example.test", authed())
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Journal/2026-12-21.md") {
		t.Fatalf("search = %d %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/tags", "example.test", authed())
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "writing") {
		t.Fatalf("tags = %d %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/links/Journal/2026-12-21.md", "example.test", authed())
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "ideas.md") {
		t.Fatalf("links = %d %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/graph", "example.test", authed())
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"edges"`) {
		t.Fatalf("graph = %d %s", rec.Code, rec.Body.String())
	}

	// Sync since and snapshot.
	rec = request(t, h, http.MethodGet, "/api/sync/since?seq=0", "example.test", authed())
	var since sync.SinceResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &since); err != nil || len(since.Ops) != 2 || since.Epoch != s.Epoch() {
		t.Fatalf("since = %s (%v)", rec.Body.String(), err)
	}
	rec = request(t, h, http.MethodGet, "/api/sync/snapshot?device=dev1", "example.test", authed())
	var snap sync.Snapshot
	if err := json.Unmarshal(rec.Body.Bytes(), &snap); err != nil || len(snap.Files) != 2 {
		t.Fatalf("snapshot = %s (%v)", rec.Body.String(), err)
	}
	if snap.NextMutationID != 3 {
		t.Errorf("next_mutation_id = %d, want 3", snap.NextMutationID)
	}

	// Blobs: PUT then GET.
	png := []byte("\x89PNG\r\n\x1a\nfake")
	sum := sha256.Sum256(png)
	hash := hex.EncodeToString(sum[:])
	rec = requestBody(t, h, http.MethodPut, "/api/blobs/"+hash, png, writeHeaders(map[string]string{"Content-Type": "image/png"}))
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT blob = %d %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/blobs/"+hash, "example.test", authed())
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), png) {
		t.Fatalf("GET blob = %d %q", rec.Code, rec.Body.String())
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "private, no-store" {
		t.Errorf("blob Cache-Control = %q", cc)
	}
	_ = ctx
}

func TestAPIBadRequests(t *testing.T) {
	h, _, _ := newDataServer(t)

	// No identity header → 403 on every API route.
	for _, target := range []string{"/api/status", "/api/notes", "/api/graph", "/api/sync/since"} {
		rec := request(t, h, http.MethodGet, target, "example.test", nil)
		if rec.Code != http.StatusForbidden {
			t.Errorf("GET %s without identity = %d, want 403", target, rec.Code)
		}
	}
	// A state-changing push without an Origin → 403.
	rec := requestBody(t, h, http.MethodPost, "/api/sync/push", []byte(`{}`), map[string]string{"Tailscale-User-Login": testOwner})
	if rec.Code != http.StatusForbidden {
		t.Errorf("push without Origin = %d, want 403", rec.Code)
	}
	// A foreign Origin → 403.
	rec = requestBody(t, h, http.MethodPost, "/api/sync/push", []byte(`{}`), map[string]string{
		"Tailscale-User-Login": testOwner, "Origin": "https://evil.example",
	})
	if rec.Code != http.StatusForbidden {
		t.Errorf("push with foreign Origin = %d, want 403", rec.Code)
	}

	// Malformed JSON → 400 invalid with the contract's error shape.
	rec = requestBody(t, h, http.MethodPost, "/api/sync/push", []byte(`{"device":`), writeHeaders(nil))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"code":"invalid"`) {
		t.Errorf("malformed push = %d %s", rec.Code, rec.Body.String())
	}

	// A gap in mutation ids → 409 gap.
	gap, _ := json.Marshal(sync.PushRequest{
		Device: sync.Device{ID: "dev1", Name: "dev1"},
		Ops:    []sync.Op{{MutationID: 5, Kind: sync.KindCreate, Path: "a.md", Content: "x"}},
	})
	rec = requestBody(t, h, http.MethodPost, "/api/sync/push", gap, writeHeaders(nil))
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), `"code":"gap"`) {
		t.Errorf("gap push = %d %s", rec.Code, rec.Body.String())
	}

	// Bad paths and hashes.
	rec = request(t, h, http.MethodGet, "/api/notes/not-a-note.txt", "example.test", authed())
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"code":"invalid"`) {
		t.Errorf("bad note path = %d %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/notes/missing.md", "example.test", authed())
	if rec.Code != http.StatusNotFound || !strings.Contains(rec.Body.String(), `"code":"not_found"`) {
		t.Errorf("missing note = %d %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/contents/nothex", "example.test", authed())
	if rec.Code != http.StatusBadRequest {
		t.Errorf("bad hash = %d", rec.Code)
	}
	rec = request(t, h, http.MethodGet, "/api/search?limit=zero", "example.test", authed())
	if rec.Code != http.StatusBadRequest {
		t.Errorf("bad limit = %d", rec.Code)
	}
	rec = request(t, h, http.MethodGet, "/api/sync/since?seq=-1", "example.test", authed())
	if rec.Code != http.StatusBadRequest {
		t.Errorf("negative seq = %d", rec.Code)
	}
	// Blob uploads: wrong hash, wrong type, too large.
	sum := sha256.Sum256([]byte("data"))
	good := hex.EncodeToString(sum[:])
	rec = requestBody(t, h, http.MethodPut, "/api/blobs/"+strings.Repeat("0", 64), []byte("data"), writeHeaders(map[string]string{"Content-Type": "image/png"}))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("blob hash mismatch = %d", rec.Code)
	}
	rec = requestBody(t, h, http.MethodPut, "/api/blobs/"+good, []byte("data"), writeHeaders(map[string]string{"Content-Type": "application/pdf"}))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("blob bad type = %d", rec.Code)
	}
	rec = requestBody(t, h, http.MethodPut, "/api/blobs/"+good, make([]byte, sync.MaxBlobBytes+2), writeHeaders(map[string]string{"Content-Type": "image/png"}))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("blob too large = %d", rec.Code)
	}
	// S3c: audio/mp4 is accepted and served back with its media type.
	voice := []byte("synthetic m4a bytes")
	vsum := sha256.Sum256(voice)
	vhash := hex.EncodeToString(vsum[:])
	rec = requestBody(t, h, http.MethodPut, "/api/blobs/"+vhash, voice, writeHeaders(map[string]string{"Content-Type": "audio/mp4"}))
	if rec.Code != http.StatusOK {
		t.Errorf("audio blob upload = %d: %s", rec.Code, rec.Body.String())
	}
	rec = request(t, h, http.MethodGet, "/api/blobs/"+vhash, "example.test", authed())
	if rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "audio/mp4" || rec.Body.String() != string(voice) {
		t.Errorf("audio blob read = %d %q %q", rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
	}
	// A push body over the limit → 413.
	huge := []byte(`{"device":{"id":"x","name":"` + strings.Repeat("a", maxPushBody) + `"},"ops":[]}`)
	rec = requestBody(t, h, http.MethodPost, "/api/sync/push", huge, writeHeaders(nil))
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("huge push = %d", rec.Code)
	}
	// More than 100 hashes in one batch → 400.
	many := make([]string, maxBatchHashes+1)
	for i := range many {
		many[i] = strings.Repeat("a", 64)
	}
	body, _ := json.Marshal(map[string]any{"hashes": many})
	rec = requestBody(t, h, http.MethodPost, "/api/contents/batch", body, writeHeaders(nil))
	if rec.Code != http.StatusBadRequest {
		t.Errorf("too many hashes = %d", rec.Code)
	}
}

func TestStatusBackupAgeHappy(t *testing.T) {
	dir := t.TempDir()
	s, err := store.Open(t.Context(), dir)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	fixed := time.Date(2026, 12, 23, 12, 0, 0, 0, time.UTC)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := New("r99.abc1234", log, testStatic(), testConfig(), WithData(s, sync.New(s)),
		WithClock(func() time.Time { return fixed })).Handler()

	backupAge := func() string {
		t.Helper()
		rec := request(t, h, http.MethodGet, "/api/status", "example.test", authed())
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
		}
		var body struct {
			BackupAge string `json:"backup_age"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("status body: %v", err)
		}
		return body.BackupAge
	}

	if got := backupAge(); got != "none yet" {
		t.Errorf("no heartbeat: backup_age = %q, want %q", got, "none yet")
	}
	hb := filepath.Join(dir, "backups", "heartbeat")
	if err := os.WriteFile(hb, []byte("2026-12-23T10:00:00Z\n"), 0o600); err != nil {
		t.Fatalf("write heartbeat: %v", err)
	}
	twoHoursAgo := fixed.Add(-2*time.Hour - 5*time.Minute)
	if err := os.Chtimes(hb, twoHoursAgo, twoHoursAgo); err != nil {
		t.Fatalf("chtimes heartbeat: %v", err)
	}
	if got := backupAge(); got != "2h ago" {
		t.Errorf("2h old heartbeat: backup_age = %q, want %q", got, "2h ago")
	}
	threeDaysAgo := fixed.Add(-72 * time.Hour)
	if err := os.Chtimes(hb, threeDaysAgo, threeDaysAgo); err != nil {
		t.Fatalf("chtimes heartbeat: %v", err)
	}
	if got := backupAge(); got != "3d ago" {
		t.Errorf("3d old heartbeat: backup_age = %q, want %q", got, "3d ago")
	}
}

func TestStatusBackupAgeSad(t *testing.T) {
	dir := t.TempDir()
	s, err := store.Open(t.Context(), dir)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = s.Close() })
	// Make the heartbeat unreadable by replacing backups/ with a plain file: status still answers,
	// with a label that does not pretend a backup exists.
	if err := os.RemoveAll(filepath.Join(dir, "backups")); err != nil {
		t.Fatalf("remove backups: %v", err)
	}
	if err := os.WriteFile(filepath.Join(dir, "backups"), []byte("x"), 0o600); err != nil {
		t.Fatalf("write backups file: %v", err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	h := New("r99.abc1234", log, testStatic(), testConfig(), WithData(s, sync.New(s))).Handler()
	rec := request(t, h, http.MethodGet, "/api/status", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		BackupAge string `json:"backup_age"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("status body: %v", err)
	}
	if body.BackupAge != "unknown" {
		t.Errorf("unreadable heartbeat: backup_age = %q, want %q", body.BackupAge, "unknown")
	}
}

// Empty sync and list answers carry arrays, never null: a client awaiting `ops.length` or `files.map`
// must not crash on a quiet vault or a sync pass with nothing new (issue #35).
func TestEmptyCollectionsAreArrays(t *testing.T) {
	h, _, _ := newDataServer(t)
	for _, tc := range []struct{ target, want string }{
		{"/api/sync/since?seq=0", `"ops":[]`},
		{"/api/sync/snapshot", `"files":[]`},
		{"/api/notes", `"notes":[]`},
		{"/api/search?q=anything", `"results":[]`},
		{"/api/tags", `"tags":[]`},
	} {
		rec := request(t, h, http.MethodGet, tc.target, "example.test", authed())
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s = %d: %s", tc.target, rec.Code, rec.Body.String())
		}
		if !strings.Contains(rec.Body.String(), tc.want) {
			t.Errorf("GET %s body = %s, want %s", tc.target, rec.Body.String(), tc.want)
		}
	}
	// After a push, a pull with the cursor at the head still answers an empty array.
	pushNote(t, h, "dev1", 1, "ideas.md", "An idea. #writing\n")
	rec := request(t, h, http.MethodGet, "/api/sync/since?seq=1", "example.test", authed())
	if !strings.Contains(rec.Body.String(), `"ops":[]`) {
		t.Errorf("since at head = %s, want an empty ops array", rec.Body.String())
	}
}

func TestAPISadPathStoreClosed(t *testing.T) {
	h, s, _ := newDataServer(t)
	if err := s.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	rec := request(t, h, http.MethodGet, "/api/status", "example.test", authed())
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status with closed store = %d, want 500", rec.Code)
	}
	if !strings.Contains(rec.Body.String(), `"code":"internal"`) {
		t.Errorf("error body = %s", rec.Body.String())
	}
	// The internal message is generic: it never carries a path, a query or a file name.
	if strings.Contains(rec.Body.String(), "ink.db") || strings.Contains(rec.Body.String(), "sql") {
		t.Errorf("internal error leaked detail: %s", rec.Body.String())
	}
}

func TestLinkIndexEndpointReturnsAliasesAndLinks(t *testing.T) {
	h, _, _ := newDataServer(t)
	pushNote(t, h, "dev1", 1, "Projects/Slow.md", "---\naliases: [Calm software]\n---\nBody\n")
	pushNote(t, h, "dev1", 2, "Notes/Link.md", "See [[Calm software]] and [[Missing]].\n")

	rec := request(t, h, http.MethodGet, "/api/index/links", "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/index/links = %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"aliases":["Calm software"]`) ||
		!strings.Contains(rec.Body.String(), `"dst_raw":"Missing"`) {
		t.Fatalf("link index body = %s", rec.Body.String())
	}
	var body struct {
		Notes []struct {
			Path    string   `json:"path"`
			Aliases []string `json:"aliases"`
			Links   []struct {
				DstRaw string `json:"dst_raw"`
				Kind   string `json:"kind"`
			} `json:"links"`
		} `json:"notes"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode link index: %v", err)
	}
	if len(body.Notes) != 2 {
		t.Fatalf("link index notes = %+v", body.Notes)
	}
	for _, n := range body.Notes {
		if n.Aliases == nil || n.Links == nil {
			t.Errorf("%s has null arrays: %+v", n.Path, n)
		}
	}
}

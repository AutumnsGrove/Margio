package embedjob

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/embedder"
	"github.com/AutumnsGrove/ink/internal/meaning"
	"github.com/AutumnsGrove/ink/internal/store"
)

// memStore is the narrow store face the job needs, in memory: a real SQLite store is exercised in the
// cli tests and internal/store's own tests; here the job's arithmetic is what is under test.
type memStore struct {
	notes  []store.EmbedNote
	vecs   map[string]store.StoredVector
	heads  map[string]string
	writes []string
	rows   map[string][]store.EmbeddingRow
}

func newMemStore(notes ...store.EmbedNote) *memStore {
	return &memStore{
		notes: notes,
		vecs:  map[string]store.StoredVector{},
		heads: map[string]string{},
		rows:  map[string][]store.EmbeddingRow{},
	}
}

func (m *memStore) LiveNotes(context.Context) ([]store.EmbedNote, error) { return m.notes, nil }

func (m *memStore) ChunkVectors(_ context.Context, _ string) (map[string]store.StoredVector, error) {
	return m.vecs, nil
}

func (m *memStore) EmbeddingHeads(_ context.Context, _ string) (map[string]string, error) {
	return m.heads, nil
}

func (m *memStore) ModelDims(_ context.Context, _ string) (int, bool, error) {
	for _, v := range m.vecs {
		return v.Dims, true, nil
	}
	return 0, false, nil
}

func (m *memStore) ReplaceNoteEmbeddings(_ context.Context, rows []store.EmbeddingRow) error {
	for _, r := range rows {
		m.vecs[r.ChunkHash] = store.StoredVector{Dims: r.Dims, Vector: r.Vector}
		m.heads[r.Path] = r.HeadHash
		m.rows[r.Path] = rows
	}
	m.writes = append(m.writes, rows[0].Path)
	return nil
}

func (m *memStore) DeletePathEmbeddings(_ context.Context, path string) error {
	m.writes = append(m.writes, "delete:"+path)
	delete(m.heads, path)
	return nil
}

func keywordEmbedder(keywords ...string) *embedder.Fake {
	return &embedder.Fake{
		Dims: len(keywords),
		Vector: func(text string) []float32 {
			vec := make([]float32, len(keywords))
			lower := strings.ToLower(text)
			for i, k := range keywords {
				vec[i] = float32(strings.Count(lower, k))
			}
			return vec
		},
	}
}

func TestRun_DryRunReportsWithoutCallingOutOrWriting(t *testing.T) {
	ms := newMemStore(
		store.EmbedNote{Path: "Notes/a.md", Hash: "h1", Content: "alpha lamplit\n"},
		store.EmbedNote{Path: "Notes/b.md", Hash: "h2", Content: "beta\n"},
	)
	emb := keywordEmbedder("alpha", "beta")
	rep, err := Run(context.Background(), ms, emb, Options{})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if rep.Notes != 2 || rep.Chunks != 2 || rep.Planned != 2 || rep.Embedded != 0 {
		t.Errorf("report = %+v, want 2 notes, 2 chunks, 2 planned, 0 embedded", rep)
	}
	if emb.Calls != 0 {
		t.Errorf("a dry run made %d call(s)", emb.Calls)
	}
	if len(ms.writes) != 0 {
		t.Errorf("a dry run wrote %v", ms.writes)
	}
	if rep.EstimatedTokens == 0 {
		t.Error("a dry run should estimate the tokens it would spend")
	}
	if rep.Model != emb.Model() {
		t.Errorf("report model = %q, want %q", rep.Model, emb.Model())
	}
}

func TestRun_ApplyEmbedsBatchesAndWritesRowsStampedWithTheHead(t *testing.T) {
	ms := newMemStore(
		store.EmbedNote{Path: "Notes/a.md", Hash: "h1", Content: "alpha lamplit\n"},
		store.EmbedNote{Path: "Notes/b.md", Hash: "h2", Content: "beta\n"},
	)
	emb := keywordEmbedder("alpha", "beta")
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if rep.Embedded != 2 || rep.Batches != 1 {
		t.Errorf("report = %+v, want 2 embedded in 1 batch", rep)
	}
	if emb.Calls != 1 || len(emb.Batches[0]) != 2 {
		t.Errorf("calls = %d, batches = %v; want one batch of two", emb.Calls, emb.Batches)
	}
	rows := ms.rows["Notes/a.md"]
	if len(rows) != 1 || rows[0].HeadHash != "h1" || rows[0].Model != emb.Model() || rows[0].Dims != 2 {
		t.Errorf("rows for a.md = %+v", rows)
	}
	if rows[0].ChunkHash != meaning.Hash("alpha lamplit") {
		t.Errorf("chunk hash = %q, want the hash of the chunk text", rows[0].ChunkHash)
	}
	if rep.CostUSD != 0 && rep.Tokens == 0 {
		t.Error("usage did not pass through")
	}
}

func TestRun_SecondRunIsANoOpAndAnUnchangedChunkIsNotPaidForAgain(t *testing.T) {
	ms := newMemStore(
		store.EmbedNote{Path: "Notes/a.md", Hash: "h1", Content: "alpha lamplit\n"},
	)
	emb := keywordEmbedder("alpha", "beta")
	if _, err := Run(context.Background(), ms, emb, Options{Apply: true}); err != nil {
		t.Fatalf("first run: %v", err)
	}
	emb.Calls = 0
	emb.Batches = nil
	ms.writes = nil
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err != nil {
		t.Fatalf("second run: %v", err)
	}
	if rep.Planned != 0 || rep.Embedded != 0 || emb.Calls != 0 || len(ms.writes) != 0 {
		t.Errorf("second run did work: report %+v, %d calls, writes %v", rep, emb.Calls, ms.writes)
	}
	// The note's text changes but its one chunk is unchanged: the stored vector is reused, no call is made,
	// and the head hash is re-stamped so the vector counts as current.
	ms.notes[0].Hash = "h1-edited"
	emb.Calls = 0
	ms.writes = nil
	rep, err = Run(context.Background(), ms, emb, Options{Apply: true})
	if err != nil {
		t.Fatalf("re-stamp run: %v", err)
	}
	if emb.Calls != 0 || rep.Embedded != 0 {
		t.Errorf("an unchanged chunk was embedded again (%d calls)", emb.Calls)
	}
	if ms.heads["Notes/a.md"] != "h1-edited" || len(ms.writes) != 1 {
		t.Errorf("head = %q, writes = %v; want the new head re-stamped once", ms.heads["Notes/a.md"], ms.writes)
	}
}

func TestRun_ABatchOverTheLimitIsChunkedIntoSeveralCalls(t *testing.T) {
	var notes []store.EmbedNote
	for i, name := range []string{"a", "b", "c"} {
		notes = append(notes, store.EmbedNote{Path: "Notes/" + name + ".md", Hash: "h" + name, Content: "alpha " + string(rune('0'+i))})
	}
	ms := newMemStore(notes...)
	emb := keywordEmbedder("alpha")
	if _, err := run(context.Background(), ms, emb, Options{Apply: true}, 2); err != nil {
		t.Fatalf("Run: %v", err)
	}
	if emb.Calls != 2 {
		t.Errorf("calls = %d, want 2 batches for 3 chunks at a batch size of 2", emb.Calls)
	}
}

func TestRun_RefusesToMixDimensionsInOneIndex(t *testing.T) {
	ms := newMemStore(store.EmbedNote{Path: "Notes/a.md", Hash: "h1", Content: "alpha\n"})
	ms.vecs["old"] = store.StoredVector{Dims: 5, Vector: make([]float32, 5)}
	emb := keywordEmbedder("alpha", "beta")
	if _, err := Run(context.Background(), ms, emb, Options{Apply: true}); err == nil {
		t.Fatal("Run mixed a 2-dim vector into a 5-dim index, want an error")
	}
	if len(ms.writes) != 0 {
		t.Errorf("a refused run still wrote %v", ms.writes)
	}
}

func TestRun_StopsOnAProviderFailureAndWritesNothingForTheFailedBatch(t *testing.T) {
	ms := newMemStore(store.EmbedNote{Path: "Notes/a.md", Hash: "h1", Content: "alpha\n"})
	emb := keywordEmbedder("alpha")
	emb.Err = errors.New("provider is down")
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err == nil {
		t.Fatal("Run succeeded while the provider failed, want an error")
	}
	if rep.Embedded != 0 || len(ms.writes) != 0 {
		t.Errorf("report = %+v, writes = %v; want nothing embedded or written", rep, ms.writes)
	}
}

func TestRun_PersistsEveryBatchSoALaterFailureKeepsTheVectorsAlreadyPaidFor(t *testing.T) {
	ms := newMemStore(
		store.EmbedNote{Path: "Notes/a.md", Hash: "ha", Content: "alpha one"},
		store.EmbedNote{Path: "Notes/b.md", Hash: "hb", Content: "alpha two"},
		store.EmbedNote{Path: "Notes/c.md", Hash: "hc", Content: "alpha three"},
	)
	emb := keywordEmbedder("alpha")
	emb.FailAfter = 1 // the first batch of 2 succeeds, the second fails
	rep, err := run(context.Background(), ms, emb, Options{Apply: true}, 2)
	if err == nil {
		t.Fatal("Run succeeded while the second batch failed, want an error")
	}
	if rep.Embedded != 2 || rep.NotesWritten != 2 {
		t.Errorf("report = %+v, want the first batch's 2 chunks written", rep)
	}
	if _, ok := ms.rows["Notes/a.md"]; !ok {
		t.Error("a.md's rows were lost when the later batch failed")
	}
	if _, ok := ms.rows["Notes/b.md"]; !ok {
		t.Error("b.md's rows were lost when the later batch failed")
	}
	if _, ok := ms.rows["Notes/c.md"]; ok {
		t.Error("c.md was written without vectors")
	}
	// The rerun embeds only what is missing: c.md's chunk, one call.
	again := keywordEmbedder("alpha")
	rep, err = run(context.Background(), ms, again, Options{Apply: true}, 2)
	if err != nil {
		t.Fatalf("rerun: %v", err)
	}
	if again.Calls != 1 || len(again.Batches[0]) != 1 || rep.Embedded != 1 {
		t.Errorf("rerun = %d call(s), batches %v, embedded %d; want one call with the one missing chunk", again.Calls, again.Batches, rep.Embedded)
	}
	if _, ok := ms.rows["Notes/c.md"]; !ok {
		t.Error("c.md was not written by the rerun")
	}
}

func TestRun_ANoteSplitAcrossBatchesKeepsItsEarlierChunks(t *testing.T) {
	// One long note whose chunks cannot all fit in one batch: the chunker makes several of them, and
	// each section is numbered so no two chunks are the same text (identical chunks share one hash).
	var b strings.Builder
	for i := 0; i < 8; i++ {
		fmt.Fprintf(&b, "section %02d %s\n", i, strings.Repeat("alpha beta ", 140))
	}
	content := b.String()
	chunks := meaning.Chunk(content)
	total := len(chunks)
	if total < 3 {
		t.Fatalf("fixture chunked into %d chunks, want at least 3", total)
	}
	hashes := map[string]bool{}
	for _, c := range chunks {
		hashes[meaning.Hash(c)] = true
	}
	if len(hashes) != total {
		t.Fatalf("fixture has %d distinct chunk hashes for %d chunks; want them all distinct", len(hashes), total)
	}
	ms := newMemStore(store.EmbedNote{Path: "Notes/big.md", Hash: "hbig", Content: content})
	emb := keywordEmbedder("alpha")
	emb.FailAfter = 1 // the first batch of 2 succeeds, a later batch fails
	rep, err := run(context.Background(), ms, emb, Options{Apply: true}, 2)
	if err == nil {
		t.Fatal("Run succeeded while a later batch failed, want an error")
	}
	partial := len(ms.rows["Notes/big.md"])
	if partial < 2 || rep.Embedded != 2 {
		t.Fatalf("rows persisted = %d, embedded = %d; want the first batch's 2 chunks kept", partial, rep.Embedded)
	}
	// The rerun embeds only the chunks that never got a vector.
	again := keywordEmbedder("alpha")
	rep, err = run(context.Background(), ms, again, Options{Apply: true}, 2)
	if err != nil {
		t.Fatalf("rerun: %v", err)
	}
	if want := total - partial; rep.Embedded != want {
		t.Errorf("rerun embedded %d chunk(s), want %d (only what was missing)", rep.Embedded, want)
	}
	if got := len(ms.rows["Notes/big.md"]); got != total {
		t.Errorf("rows after rerun = %d, want %d", got, total)
	}
}

func TestRun_AStaleRowIsDroppedEvenWhenTheFirstBatchFails(t *testing.T) {
	ms := newMemStore(store.EmbedNote{Path: "Notes/a.md", Hash: "ha", Content: "alpha"})
	ms.heads["Notes/gone.md"] = "hx"
	emb := keywordEmbedder("alpha")
	emb.Err = errors.New("provider is down")
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err == nil {
		t.Fatal("Run succeeded while the provider failed")
	}
	if rep.Removed != 1 || len(ms.writes) != 1 || ms.writes[0] != "delete:Notes/gone.md" {
		t.Errorf("removed = %d, writes = %v; want the gone note's rows dropped before the call", rep.Removed, ms.writes)
	}
}

func TestRun_DropsRowsForNotesThatAreGone(t *testing.T) {
	ms := newMemStore(store.EmbedNote{Path: "Notes/a.md", Hash: "h1", Content: "alpha\n"})
	ms.heads["Notes/gone.md"] = "hx"
	ms.vecs["cx"] = store.StoredVector{Dims: 1, Vector: []float32{1}}
	emb := keywordEmbedder("alpha")
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if len(ms.writes) != 2 || ms.writes[0] != "delete:Notes/gone.md" {
		t.Errorf("writes = %v, want the gone note's rows dropped then a.md written", ms.writes)
	}
	if rep.Removed != 1 {
		t.Errorf("report removed = %d, want 1", rep.Removed)
	}
}

func TestRun_EmptyVaultIsAQuietZero(t *testing.T) {
	ms := newMemStore()
	emb := keywordEmbedder("alpha")
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if rep.Notes != 0 || rep.Chunks != 0 || rep.Planned != 0 || emb.Calls != 0 {
		t.Errorf("report = %+v, %d calls; want a zero report", rep, emb.Calls)
	}
}

func TestRun_ANoteWithOnlyWhitespaceHasNoChunksAndIsSkipped(t *testing.T) {
	ms := newMemStore(store.EmbedNote{Path: "Notes/blank.md", Hash: "h1", Content: "  \n\n "})
	emb := keywordEmbedder("alpha")
	rep, err := Run(context.Background(), ms, emb, Options{Apply: true})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if rep.Chunks != 0 || rep.Embedded != 0 || len(ms.writes) != 0 {
		t.Errorf("report = %+v, writes = %v", rep, ms.writes)
	}
}

package store

import (
	"context"
	"math"
	"testing"

	"github.com/AutumnsGrove/ink/internal/sync"
)

func noteWithContent(t *testing.T, s *Store, eng *sync.Engine, id int64, path, content string) string {
	t.Helper()
	res := pushOne(t, eng, "test-device", id, sync.Op{Kind: sync.KindCreate, Path: path, Content: content})
	if res.Result != sync.ResultOK {
		t.Fatalf("create %s: %s %s", path, res.Result, res.Reason)
	}
	return res.HeadHash
}

func TestLiveNotes_ReturnsEveryLiveNoteWithItsHeadContent(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	h := noteWithContent(t, s, eng, 1, "Notes/a.md", "alpha body\n")
	noteWithContent(t, s, eng, 2, "Notes/b.md", "beta body\n")
	notes, err := s.LiveNotes(ctx)
	if err != nil {
		t.Fatalf("LiveNotes: %v", err)
	}
	if len(notes) != 2 {
		t.Fatalf("LiveNotes returned %d notes, want 2", len(notes))
	}
	if notes[0].Path != "Notes/a.md" || notes[0].Content != "alpha body\n" || notes[0].Hash != h {
		t.Errorf("note 0 = %+v", notes[0])
	}
	// A deleted note leaves the list.
	if r := pushOne(t, eng, "test-device", 3, sync.Op{Kind: sync.KindDelete, Path: "Notes/b.md", BaseHash: notes[1].Hash}); r.Result != sync.ResultOK {
		t.Fatalf("delete: %s", r.Result)
	}
	notes, err = s.LiveNotes(ctx)
	if err != nil {
		t.Fatalf("LiveNotes after delete: %v", err)
	}
	if len(notes) != 1 || notes[0].Path != "Notes/a.md" {
		t.Errorf("LiveNotes after delete = %+v", notes)
	}
}

func TestReplaceNoteEmbeddings_StoresAndSkipsUnchangedChunks(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	head := noteWithContent(t, s, eng, 1, "Notes/a.md", "alpha\n")
	rows := []EmbeddingRow{
		{Path: "Notes/a.md", Chunk: 0, ChunkHash: "c0", HeadHash: head, Model: "m", Dims: 2, Vector: []float32{1, 0}},
		{Path: "Notes/a.md", Chunk: 1, ChunkHash: "c1", HeadHash: head, Model: "m", Dims: 2, Vector: []float32{0, 1}},
	}
	if err := s.ReplaceNoteEmbeddings(ctx, rows); err != nil {
		t.Fatalf("ReplaceNoteEmbeddings: %v", err)
	}
	vecs, err := s.ChunkVectors(ctx, "m")
	if err != nil {
		t.Fatalf("ChunkVectors: %v", err)
	}
	if len(vecs) != 2 || vecs["c0"].Vector[0] != 1 || vecs["c1"].Vector[1] != 1 || vecs["c0"].Dims != 2 {
		t.Errorf("chunk vectors = %v, want c0 and c1's stored vectors", vecs)
	}
	heads, err := s.EmbeddingHeads(ctx, "m")
	if err != nil || heads["Notes/a.md"] != head {
		t.Errorf("EmbeddingHeads = %v, %v; want the note's head", heads, err)
	}
	// Another model's rows are a separate index and do not report the same hashes.
	if other, otherErr := s.ChunkVectors(ctx, "other"); otherErr != nil || len(other) != 0 {
		t.Errorf("other model = %v, %v; want empty", other, otherErr)
	}
	dims, ok, err := s.ModelDims(ctx, "m")
	if err != nil || !ok || dims != 2 {
		t.Errorf("ModelDims = %d, %v, %v; want 2, true, nil", dims, ok, err)
	}
	if _, ok, _ := s.ModelDims(ctx, "other"); ok {
		t.Error("an unknown model reported dims")
	}
	// Replacing with fewer chunks drops the stale rows.
	if err := s.ReplaceNoteEmbeddings(ctx, rows[:1]); err != nil {
		t.Fatalf("ReplaceNoteEmbeddings again: %v", err)
	}
	vecs, _ = s.ChunkVectors(ctx, "m")
	if len(vecs) != 1 {
		t.Errorf("chunk vectors after replace = %v, want only c0", vecs)
	}
	if _, ok := vecs["c0"]; !ok {
		t.Error("c0 missing after replace")
	}
}

func TestReplaceNoteEmbeddings_RefusesARowThatIsNotAVector(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	cases := map[string]EmbeddingRow{
		"empty path":  {Path: "", Chunk: 0, ChunkHash: "c", HeadHash: "h", Model: "m", Dims: 2, Vector: []float32{1, 0}},
		"no hash":     {Path: "a.md", Chunk: 0, ChunkHash: "", HeadHash: "h", Model: "m", Dims: 2, Vector: []float32{1, 0}},
		"no model":    {Path: "a.md", Chunk: 0, ChunkHash: "c", HeadHash: "h", Model: "", Dims: 2, Vector: []float32{1, 0}},
		"dims wrong":  {Path: "a.md", Chunk: 0, ChunkHash: "c", HeadHash: "h", Model: "m", Dims: 3, Vector: []float32{1, 0}},
		"no vector":   {Path: "a.md", Chunk: 0, ChunkHash: "c", HeadHash: "h", Model: "m", Dims: 0, Vector: nil},
		"wrong chunk": {Path: "a.md", Chunk: -1, ChunkHash: "c", HeadHash: "h", Model: "m", Dims: 2, Vector: []float32{1, 0}},
	}
	for name, row := range cases {
		if err := s.ReplaceNoteEmbeddings(ctx, []EmbeddingRow{row}); err == nil {
			t.Errorf("%s: accepted, want an error", name)
		}
	}
	vecs, _ := s.ChunkVectors(ctx, "m")
	if len(vecs) != 0 {
		t.Errorf("a refused row was stored: %v", vecs)
	}
}

func TestRelated_ReturnsTheNearestLiveNotesByMeaning(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	hA := noteWithContent(t, s, eng, 1, "Notes/anchor.md", "anchor")
	hB := noteWithContent(t, s, eng, 2, "Notes/close.md", "close")
	hC := noteWithContent(t, s, eng, 3, "Notes/far.md", "far")
	noteWithContent(t, s, eng, 4, "Notes/plain.md", "no vector")
	headOrth := noteWithContent(t, s, eng, 4, "Notes/orthogonal.md", "orthogonal")

	rows := func(path, head string, chunks ...[]float32) []EmbeddingRow {
		out := make([]EmbeddingRow, 0, len(chunks))
		for i, v := range chunks {
			out = append(out, EmbeddingRow{
				Path: path, Chunk: i, ChunkHash: path + string(rune('a'+i)), HeadHash: head,
				Model: "m", Dims: len(v), Vector: v,
			})
		}
		return out
	}
	all := append(rows("Notes/anchor.md", hA, []float32{1, 0}),
		rows("Notes/close.md", hB, []float32{0.9, 0.1}, []float32{1, 0})...)
	all = append(all, rows("Notes/far.md", hC, []float32{0.2, 0.98})...)
	if err := s.ReplaceNoteEmbeddings(ctx, all); err != nil {
		t.Fatalf("seed: %v", err)
	}

	got, err := s.Related(ctx, "Notes/anchor.md", 3)
	if err != nil {
		t.Fatalf("Related: %v", err)
	}
	if len(got) != 2 {
		t.Fatalf("Related = %+v, want 2 notes", got)
	}
	if got[0].Path != "Notes/close.md" || got[1].Path != "Notes/far.md" {
		t.Errorf("order = %+v, want close then far", got)
	}
	if math.Abs(got[0].Score-1) > 1e-6 {
		t.Errorf("close score = %v, want 1 (the best chunk)", got[0].Score)
	}
	// The anchor never lists itself, and the limit is honoured.
	got, err = s.Related(ctx, "Notes/anchor.md", 1)
	if err != nil || len(got) != 1 || got[0].Path != "Notes/close.md" {
		t.Errorf("Related with limit 1 = %+v, %v", got, err)
	}
	// A note with no positive similarity to the anchor is not listed.
	if orthErr := s.ReplaceNoteEmbeddings(ctx, rows("Notes/orthogonal.md", headOrth, []float32{0, 1})); orthErr != nil {
		t.Fatalf("seed orthogonal: %v", orthErr)
	}
	got, err = s.Related(ctx, "Notes/anchor.md", 10)
	if err != nil {
		t.Fatalf("Related: %v", err)
	}
	for _, r := range got {
		if r.Path == "Notes/orthogonal.md" {
			t.Error("an orthogonal note was listed as related")
		}
	}
	_ = got
	// A note whose head hash moved on is not related by its stale vector.
	if r := pushOne(t, eng, "test-device", 5, sync.Op{Kind: sync.KindUpdate, Path: "Notes/close.md", BaseHash: hB, Content: "close, rewritten"}); r.Result != sync.ResultOK {
		t.Fatalf("rewrite close: %s %s", r.Result, r.Reason)
	}
	got, err = s.Related(ctx, "Notes/anchor.md", 3)
	if err != nil {
		t.Fatalf("Related after edit: %v", err)
	}
	for _, r := range got {
		if r.Path == "Notes/close.md" {
			t.Error("a stale embedding was used after the note changed")
		}
	}
}

func TestRelated_EmptyWhenTheAnchorIsNotEmbeddedOrGone(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	h := noteWithContent(t, s, eng, 1, "Notes/a.md", "alpha")
	noteWithContent(t, s, eng, 2, "Notes/b.md", "beta")

	if got, err := s.Related(ctx, "Notes/a.md", 3); err != nil || len(got) != 0 {
		t.Errorf("Related with an empty index = %+v, %v; want empty", got, err)
	}
	if err := s.ReplaceNoteEmbeddings(ctx, []EmbeddingRow{
		{Path: "Notes/a.md", Chunk: 0, ChunkHash: "ca", HeadHash: h, Model: "m", Dims: 2, Vector: []float32{1, 0}},
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if got, err := s.Related(ctx, "Notes/missing.md", 3); err != nil || len(got) != 0 {
		t.Errorf("Related of a missing anchor = %+v, %v; want empty", got, err)
	}
	if got, err := s.Related(ctx, "Notes/b.md", 3); err != nil || len(got) != 0 {
		t.Errorf("Related of an unembedded anchor = %+v, %v; want empty", got, err)
	}
	if got, err := s.Related(ctx, "Notes/a.md", 0); err != nil || len(got) != 0 {
		t.Errorf("Related with a zero limit = %+v, %v; want empty", got, err)
	}
}

func TestDeletePathEmbeddings_DropsOnlyThatPath(t *testing.T) {
	s := newTestStore(t)
	eng, _ := newTestEngine(s)
	ctx := context.Background()
	h := noteWithContent(t, s, eng, 1, "Notes/a.md", "alpha")
	if err := s.ReplaceNoteEmbeddings(ctx, []EmbeddingRow{
		{Path: "Notes/a.md", Chunk: 0, ChunkHash: "ca", HeadHash: h, Model: "m", Dims: 2, Vector: []float32{1, 0}},
		{Path: "Notes/b.md", Chunk: 0, ChunkHash: "cb", HeadHash: h, Model: "m", Dims: 2, Vector: []float32{1, 0}},
	}); err != nil {
		t.Fatalf("seed: %v", err)
	}
	if err := s.DeletePathEmbeddings(ctx, "Notes/a.md"); err != nil {
		t.Fatalf("DeletePathEmbeddings: %v", err)
	}
	vecs, _ := s.ChunkVectors(ctx, "m")
	if _, ok := vecs["ca"]; ok || len(vecs) != 1 {
		t.Errorf("chunk vectors = %v, want only cb", vecs)
	}
	if err := s.DeletePathEmbeddings(ctx, "Notes/never.md"); err != nil {
		t.Errorf("deleting an unknown path: %v", err)
	}
}

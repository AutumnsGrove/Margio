package server

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/store"
)

// seedMeaning writes vectors straight through the store: the endpoint's job is to serve the index, not
// to build it (that is `ink embed`).
func seedMeaning(t *testing.T, s *store.Store, rows []store.EmbeddingRow) {
	t.Helper()
	if err := s.ReplaceNoteEmbeddings(t.Context(), rows); err != nil {
		t.Fatalf("seed meaning: %v", err)
	}
}

func TestRelated_HappyReturnsTheNearestNotes(t *testing.T) {
	h, s, _ := newDataServer(t)
	a := pushNote(t, h, "dev1", 1, "Notes/anchor.md", "anchor words\n")
	b := pushNote(t, h, "dev1", 2, "Notes/close.md", "close words\n")
	c := pushNote(t, h, "dev1", 3, "Notes/far.md", "far words\n")
	pushNote(t, h, "dev1", 4, "Notes/plain.md", "no vector yet\n")
	seedMeaning(t, s, []store.EmbeddingRow{
		{Path: "Notes/anchor.md", Chunk: 0, ChunkHash: "ha", HeadHash: a.HeadHash, Model: "m", Dims: 2, Vector: []float32{1, 0}},
		{Path: "Notes/close.md", Chunk: 0, ChunkHash: "hb", HeadHash: b.HeadHash, Model: "m", Dims: 2, Vector: []float32{1, 0.1}},
		{Path: "Notes/far.md", Chunk: 0, ChunkHash: "hc", HeadHash: c.HeadHash, Model: "m", Dims: 2, Vector: []float32{0.2, 0.98}},
	})
	rec := request(t, h, http.MethodGet, "/api/related?path="+url.QueryEscape("Notes/anchor.md"), "example.test", authed())
	if rec.Code != http.StatusOK {
		t.Fatalf("related = %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Related []store.RelatedNote `json:"related"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("related body: %v", err)
	}
	if len(body.Related) != 2 || body.Related[0].Path != "Notes/close.md" || body.Related[1].Path != "Notes/far.md" {
		t.Errorf("related = %+v, want close then far", body.Related)
	}
	// A default limit is 3; an explicit one is honoured.
	rec = request(t, h, http.MethodGet, "/api/related?path="+url.QueryEscape("Notes/anchor.md")+"&limit=1", "example.test", authed())
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("related body: %v", err)
	}
	if len(body.Related) != 1 {
		t.Errorf("limit=1 returned %d notes", len(body.Related))
	}
}

func TestRelated_BadRequestsAreRefused(t *testing.T) {
	h, _, _ := newDataServer(t)
	for _, tc := range []struct {
		name   string
		target string
		want   int
	}{
		{"missing path", "/api/related", http.StatusBadRequest},
		{"bad limit", "/api/related?path=Notes/a.md&limit=zero", http.StatusBadRequest},
		{"negative limit", "/api/related?path=Notes/a.md&limit=-1", http.StatusBadRequest},
	} {
		rec := request(t, h, http.MethodGet, tc.target, "example.test", authed())
		if rec.Code != tc.want {
			t.Errorf("%s: %d, want %d (%s)", tc.name, rec.Code, tc.want, rec.Body.String())
		}
	}
	// Identity still holds on this route like any other.
	rec := request(t, h, http.MethodGet, "/api/related?path=Notes/a.md", "example.test", nil)
	if rec.Code != http.StatusForbidden {
		t.Errorf("unauthenticated related = %d, want 403 (the identity guard)", rec.Code)
	}
}

func TestRelated_SadAnEmptyIndexOrUnknownNoteIsAnEmptyList(t *testing.T) {
	h, _, _ := newDataServer(t)
	pushNote(t, h, "dev1", 1, "Notes/a.md", "alpha\n")
	for _, target := range []string{
		"/api/related?path=" + url.QueryEscape("Notes/a.md"),
		"/api/related?path=" + url.QueryEscape("Notes/missing.md"),
	} {
		rec := request(t, h, http.MethodGet, target, "example.test", authed())
		if rec.Code != http.StatusOK {
			t.Fatalf("%s = %d: %s", target, rec.Code, rec.Body.String())
		}
		if got := strings.TrimSpace(rec.Body.String()); got != `{"related":[]}` {
			t.Errorf("%s = %s, want an empty list", target, got)
		}
	}
}

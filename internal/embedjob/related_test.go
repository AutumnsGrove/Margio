package embedjob

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/AutumnsGrove/ink/internal/meaning"
	"github.com/AutumnsGrove/ink/internal/store"
	"github.com/AutumnsGrove/ink/internal/sync"
)

// bigNote builds one long note that chunks into several distinct chunks, for the split-note cases.
func bigNote() string {
	var b strings.Builder
	for i := 0; i < 8; i++ {
		fmt.Fprintf(&b, "section %02d %s\n", i, strings.Repeat("alpha beta ", 140))
	}
	return b.String()
}

func TestRun_APartiallyEmbeddedNoteIsNotRelatedFromASubsetOfChunks(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(ctx, t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	eng := sync.New(st)
	create := func(id int64, path, content string) {
		t.Helper()
		resp, pushErr := eng.Push(ctx, sync.PushRequest{
			Device: sync.Device{ID: "test-device", Name: "test"},
			Ops:    []sync.Op{{MutationID: id, Kind: sync.KindCreate, Path: path, Content: content}},
		})
		if pushErr != nil || len(resp.Results) != 1 || resp.Results[0].Result != sync.ResultOK {
			t.Fatalf("create %s: %v %+v", path, pushErr, resp)
		}
	}
	big := bigNote()
	total := len(meaning.Chunk(big))
	if total < 4 {
		t.Fatalf("fixture chunked into %d chunks, want at least 4", total)
	}
	create(1, "Notes/anchor.md", "alpha anchor\n")
	create(2, "Notes/big.md", big)

	// First run: the anchor and the big note's first batch land, then the provider fails.
	emb := keywordEmbedder("alpha")
	emb.FailAfter = 2
	if _, runErr := run(ctx, st, emb, Options{Apply: true}, 2); runErr == nil {
		t.Fatal("Run succeeded while a later batch failed, want an error")
	}
	// The big note is half embedded: its first batch's rows exist for reuse, but with no complete
	// embedding it carries no live head hash and must not be related from a subset of its chunks.
	got, err := st.Related(ctx, "Notes/anchor.md", 5)
	if err != nil {
		t.Fatalf("Related: %v", err)
	}
	for _, r := range got {
		if r.Path == "Notes/big.md" {
			t.Fatalf("a partially embedded note was related from its first chunks: %+v", got)
		}
	}
	// Nor can a half-embedded note stand in as an anchor.
	if anchor, anchorErr := st.Related(ctx, "Notes/big.md", 5); anchorErr != nil || len(anchor) != 0 {
		t.Errorf("Related on a half-embedded anchor = %+v, %v; want empty", anchor, anchorErr)
	}

	// The rerun finishes the note, and now it is related.
	again := keywordEmbedder("alpha")
	if _, runErr := run(ctx, st, again, Options{Apply: true}, 2); runErr != nil {
		t.Fatalf("rerun: %v", runErr)
	}
	got, err = st.Related(ctx, "Notes/anchor.md", 5)
	if err != nil {
		t.Fatalf("Related after rerun: %v", err)
	}
	found := false
	for _, r := range got {
		if r.Path == "Notes/big.md" {
			found = true
		}
	}
	if !found {
		t.Errorf("Related after a complete run = %+v, want big.md", got)
	}
}

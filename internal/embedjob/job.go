// Package embedjob is the meaning index job behind `ink embed` (S6b, D98, D99): it reads the live notes,
// chunks them, skips the chunks already embedded, embeds the rest in batches through the embedder, and
// writes the vectors back through the store. A dry run is the default: it reports what a real run would
// send and spend, and never calls out or writes a row.
package embedjob

import (
	"context"
	"fmt"
	"math"
	"strings"

	"github.com/AutumnsGrove/ink/internal/embedder"
	"github.com/AutumnsGrove/ink/internal/meaning"
	"github.com/AutumnsGrove/ink/internal/store"
)

// BatchSize is the most chunks one embedding call carries. Nova's own adapter also chunks to
// embed.MaxBatch; keeping the job's batches at the same size means a failure loses at most this much work.
const BatchSize = 128

// Store is the narrow slice of *store.Store the job needs.
type Store interface {
	LiveNotes(ctx context.Context) ([]store.EmbedNote, error)
	ChunkVectors(ctx context.Context, model string) (map[string]store.StoredVector, error)
	EmbeddingHeads(ctx context.Context, model string) (map[string]string, error)
	ModelDims(ctx context.Context, model string) (int, bool, error)
	ReplaceNoteEmbeddings(ctx context.Context, rows []store.EmbeddingRow) error
	DeletePathEmbeddings(ctx context.Context, path string) error
}

// Embedder is the one way the job reaches a model.
type Embedder interface {
	Model() string
	Embed(ctx context.Context, texts []string) (embedder.Result, error)
}

// Options decides what Run does. Apply false is a dry run.
type Options struct {
	Apply bool
}

// Report is what a run (dry or real) found and did: counts only, never note text or paths.
type Report struct {
	Model string
	// Notes is the live notes scanned, Chunks the chunks they hold.
	Notes  int
	Chunks int
	// Kept is the chunks already embedded (or repeated within this run) whose stored vector is reused.
	Kept int
	// Planned is the unique chunks a real run would send; EstimatedTokens is a 4-chars-a-token guess.
	Planned         int
	EstimatedTokens int
	// Applied is false for a dry run. Embedded, Batches, Tokens and CostUSD are the real run's numbers.
	Applied  bool
	Embedded int
	Batches  int
	Tokens   int
	CostUSD  float64
	// NotesWritten is the notes whose rows were (re)written, and Removed the stale paths whose rows were
	// dropped because the note is gone.
	NotesWritten int
	Removed      int
}

// planned is one note's place in a run: every chunk, and the subset that still needs embedding.
type planned struct {
	note    store.EmbedNote
	chunks  []chunkPlan
	pending []pending
}

// pending is one chunk waiting on a provider call.
type pending struct {
	hash string
	text string
}

// Run plans the meaning index and, with Apply, builds it.
func Run(ctx context.Context, st Store, emb Embedder, opts Options) (Report, error) {
	return run(ctx, st, emb, opts, BatchSize)
}

func run(ctx context.Context, st Store, emb Embedder, opts Options, batchSize int) (Report, error) {
	if batchSize <= 0 {
		batchSize = BatchSize
	}
	model := emb.Model()
	rep := Report{Model: model, Applied: opts.Apply}

	notes, err := st.LiveNotes(ctx)
	if err != nil {
		return rep, fmt.Errorf("embedjob: read notes: %w", err)
	}
	stored, err := st.ChunkVectors(ctx, model)
	if err != nil {
		return rep, fmt.Errorf("embedjob: read stored vectors: %w", err)
	}
	heads, err := st.EmbeddingHeads(ctx, model)
	if err != nil {
		return rep, fmt.Errorf("embedjob: read embedded heads: %w", err)
	}
	storedDims, hasDims, err := st.ModelDims(ctx, model)
	if err != nil {
		return rep, fmt.Errorf("embedjob: read model dims: %w", err)
	}

	plans := make([]planned, 0, len(notes))
	pendingChunks := make([]pending, 0)
	pendingByHash := map[string]bool{}
	live := map[string]bool{}

	rep.Notes = len(notes)
	for _, n := range notes {
		live[n.Path] = true
		chunks := meaning.Chunk(n.Content)
		rep.Chunks += len(chunks)
		plan := planned{note: n, chunks: make([]chunkPlan, 0, len(chunks))}
		for i, text := range chunks {
			hash := meaning.Hash(text)
			if _, ok := stored[hash]; ok {
				plan.chunks = append(plan.chunks, chunkPlan{index: i, hash: hash, stored: true})
				rep.Kept++
				continue
			}
			plan.chunks = append(plan.chunks, chunkPlan{index: i, hash: hash})
			if pendingByHash[hash] {
				continue
			}
			pendingByHash[hash] = true
			one := pending{hash: hash, text: text}
			pendingChunks = append(pendingChunks, one)
			plan.pending = append(plan.pending, one)
		}
		plans = append(plans, plan)
	}
	rep.Planned = len(pendingChunks)
	for _, p := range pendingChunks {
		rep.EstimatedTokens += estimateTokens(p.text)
	}

	if !opts.Apply {
		return rep, nil
	}

	// Drop rows for paths that are no longer live notes, before any call is made.
	for path := range heads {
		if live[path] {
			continue
		}
		if err := st.DeletePathEmbeddings(ctx, path); err != nil {
			return rep, fmt.Errorf("embedjob: drop stale rows: %w", err)
		}
		rep.Removed++
	}

	// Pack the pending chunks into batches by note, so a note is only split across batches when it alone
	// has more chunks than one batch holds.
	batches := make([][]pending, 0, 1+len(pendingChunks)/batchSize)
	current := make([]pending, 0, batchSize)
	for _, plan := range plans {
		if len(plan.pending) == 0 {
			continue
		}
		if len(current) > 0 && len(current)+len(plan.pending) > batchSize {
			batches = append(batches, current)
			current = make([]pending, 0, batchSize)
		}
		for _, p := range plan.pending {
			if len(current) >= batchSize {
				batches = append(batches, current)
				current = make([]pending, 0, batchSize)
			}
			current = append(current, p)
		}
	}
	if len(current) > 0 {
		batches = append(batches, current)
	}

	// Embed the pending chunks in batches, writing after every batch: a provider failure on a later
	// batch must never discard (or make us pay again for) the vectors earlier batches returned.
	fresh := map[string]store.StoredVector{}
	dims := storedDims
	// counted is a note whose rows have been written at least once; complete is a note whose every
	// chunk now has a row. A note straddling a batch boundary is written as far as it is known after
	// each batch and finished on a later pass — never rewritten from scratch once failures happen.
	counted := make(map[string]bool, len(plans))
	complete := make(map[string]bool, len(plans))
	writeReady := func() error {
		for _, plan := range plans {
			if len(plan.chunks) == 0 || complete[plan.note.Path] {
				continue
			}
			// A note whose head and chunks are unchanged is left alone.
			if heads[plan.note.Path] == plan.note.Hash && allStored(plan.chunks) {
				complete[plan.note.Path] = true
				continue
			}
			rows := make([]store.EmbeddingRow, 0, len(plan.chunks))
			missing := false
			for _, c := range plan.chunks {
				v, ok := stored[c.hash]
				if !ok {
					v, ok = fresh[c.hash]
				}
				if !ok || len(v.Vector) == 0 {
					missing = true
					continue
				}
				rows = append(rows, store.EmbeddingRow{
					Path:      plan.note.Path,
					Chunk:     c.index,
					ChunkHash: c.hash,
					Model:     model,
					Dims:      v.Dims,
					Vector:    v.Vector,
				})
			}
			if len(rows) == 0 {
				continue
			}
			// Only a complete note is stamped with its live head, which is what makes Related read it as
			// current. A partial write keeps its vectors for reuse but carries no head hash, so a
			// half-embedded note is never related from a subset of its chunks.
			if !missing {
				for i := range rows {
					rows[i].HeadHash = plan.note.Hash
				}
			}
			if err := st.ReplaceNoteEmbeddings(ctx, rows); err != nil {
				return fmt.Errorf("embedjob: write rows: %w", err)
			}
			if !counted[plan.note.Path] {
				counted[plan.note.Path] = true
				rep.NotesWritten++
			}
			if !missing {
				complete[plan.note.Path] = true
			}
		}
		return nil
	}

	// Notes that need no new vectors (a re-stamp, or chunks all stored already) are written first, so a
	// failure on the very first batch still leaves the finished work done.
	if err := writeReady(); err != nil {
		return rep, err
	}

	for _, batch := range batches {
		if err := ctx.Err(); err != nil {
			return rep, err
		}
		texts := make([]string, len(batch))
		for i, p := range batch {
			texts[i] = p.text
		}
		res, err := emb.Embed(ctx, texts)
		if err != nil {
			return rep, fmt.Errorf("embedjob: embed: %w", err)
		}
		if len(res.Vectors) != len(texts) {
			return rep, fmt.Errorf("embedjob: embedder returned %d vectors for %d chunks", len(res.Vectors), len(texts))
		}
		if !hasDims && res.Dims > 0 {
			dims, hasDims = res.Dims, true
		}
		if hasDims && res.Dims != dims {
			return rep, fmt.Errorf("embedjob: model %s returned %d dims; the index holds %d", model, res.Dims, dims)
		}
		for i, p := range batch {
			fresh[p.hash] = store.StoredVector{Dims: res.Dims, Vector: res.Vectors[i]}
		}
		rep.Batches++
		rep.Embedded += len(batch)
		rep.Tokens += res.Tokens
		rep.CostUSD += res.CostUSD
		if err := writeReady(); err != nil {
			return rep, err
		}
	}
	return rep, nil
}

// chunkPlan is one chunk of one note in a plan: its index, hash and whether the store already holds it.
type chunkPlan struct {
	index  int
	hash   string
	stored bool
}

func allStored(chunks []chunkPlan) bool {
	for _, c := range chunks {
		if !c.stored {
			return false
		}
	}
	return true
}

// estimateTokens is the dry run's guess: four characters a token, rounded up, which is what an
// English-prose tokeniser averages.
func estimateTokens(text string) int {
	n := len([]rune(strings.TrimSpace(text)))
	if n == 0 {
		return 0
	}
	return int(math.Ceil(float64(n) / 4))
}

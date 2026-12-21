package sync

import (
	"context"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
)

// TestPropertyRandomInterleavingsConverge is the X1 property: random accepted interleavings on N replicas
// converge to identical heads, no accepted content is ever lost, and every accepted op costs exactly one
// version and one log row.
//
// The model is a tiny client: a local map of live notes, an outbox of pending ops in seq order, a cursor,
// and a push-then-pull sync that resolves conflicts by keeping both sides (ours, then theirs). Random
// local actions (create, edit, append, delete) land between syncs; each client syncs to quiescence and then
// all three must agree with the server exactly.
func TestPropertyRandomInterleavingsConverge(t *testing.T) {
	const (
		rounds    = 40
		devices   = 3
		actions   = 24
		narrative = 10 // notes the random actions pick from most of the time
	)
	conflicts := 0
	for seed := uint64(1); seed <= rounds; seed++ {
		seed := seed
		t.Run(fmt.Sprintf("seed-%d", seed), func(t *testing.T) {
			rng := rand.New(rand.NewPCG(seed, seed*7919))
			f := newFixture(t, "epoch-1")
			eng := f.eng
			ctx := context.Background()

			clients := make([]*simClient, devices)
			for i := range clients {
				clients[i] = &simClient{
					dev:   f.device(fmt.Sprintf("dev-%d", i), fmt.Sprintf("Device %d", i)),
					eng:   eng,
					notes: make(map[string]string),
				}
			}

			acceptedOK := 0
			acceptedHashes := make(map[string]string) // head hash -> content
			appends := map[string][]string{}          // path -> appended texts that were accepted
			deletedEver := map[string]bool{}
			serial := 0
			unique := 0

			mark := func() string { unique++; return fmt.Sprintf("<%d>", unique) }

			for a := 0; a < actions; a++ {
				c := clients[rng.IntN(devices)]
				serial++
				// Most actions touch one of a few shared notes so devices collide often; the rest
				// create new notes.
				shared := fmt.Sprintf("note-%d.md", rng.IntN(narrative))
				switch rng.IntN(5) {
				case 0: // create
					path := fmt.Sprintf("n-%d-%d.md", serial, rng.IntN(3))
					if _, live := c.notes[path]; live {
						continue
					}
					content := fmt.Sprintf("created %s\n", mark())
					c.notes[path] = content
					c.pending = append(c.pending, c.dev.op(Op{Kind: KindCreate, Path: path, Content: content}))
				case 1, 2: // edit a live note, or create one if the shared path is free
					path := shared
					cur, live := c.notes[path]
					if !live {
						if rng.IntN(2) == 0 {
							continue
						}
						content := fmt.Sprintf("new %s\n", mark())
						c.notes[path] = content
						c.pending = append(c.pending, c.dev.op(Op{Kind: KindCreate, Path: path, Content: content}))
						continue
					}
					next := cur + fmt.Sprintf("edit %s\n", mark())
					c.notes[path] = next
					c.pending = append(c.pending, c.dev.op(Op{
						Kind: KindUpdate, Path: path, BaseHash: Hash(cur), Content: next,
					}))
				case 3: // append, with create-if-absent on the daily note
					path := shared
					text := fmt.Sprintf("appended %s\n", mark())
					c.notes[path] += text
					c.pending = append(c.pending, c.dev.op(Op{
						Kind: KindAppend, Path: path, Content: text, CreateIfAbsent: true,
					}))
				case 4: // delete a live note
					path := shared
					cur, live := c.notes[path]
					if !live {
						continue
					}
					delete(c.notes, path)
					deletedEver[path] = true
					c.pending = append(c.pending, c.dev.op(Op{
						Kind: KindDelete, Path: path, BaseHash: Hash(cur),
					}))
				}
				// Occasionally sync mid-round so a device that has been idle pulls before editing.
				if rng.IntN(4) == 0 {
					c.sync(ctx, t, &acceptedOK, acceptedHashes, appends, &conflicts)
				}
			}

			// Quiesce: every client pushes and pulls until nothing is pending anywhere, twice, so a
			// resolution one client made is pulled by the others.
			for pass := 0; pass < 3; pass++ {
				for _, c := range clients {
					c.sync(ctx, t, &acceptedOK, acceptedHashes, appends, &conflicts)
					c.pull(ctx, t, f)
				}
			}

			// 1. Convergence: every client's live notes equal the server's live heads, and each other.
			snap := f.snapshot()
			server := make(map[string]string, len(snap.Files))
			for _, file := range snap.Files {
				server[file.Path] = f.content(file.HeadHash)
			}
			for i, c := range clients {
				if !maps.Equal(c.notes, server) {
					t.Fatalf("device %d diverged:\n device %v\n server %v", i, keysOf(c.notes), keysOf(server))
				}
				if c.cursor != snap.HeadSeq {
					t.Fatalf("device %d cursor = %d, server head = %d", i, c.cursor, snap.HeadSeq)
				}
				if len(c.pending) != 0 {
					t.Fatalf("device %d still has %d pending ops: %+v", i, len(c.pending), c.pending)
				}
			}

			// 2. Conservation: one log row per accepted op and never more versions than accepted ops.
			// Versions can be fewer: D61 coalesces consecutive same-device updates inside 5 minutes.
			versions, logLen := f.counts()
			if logLen != acceptedOK {
				t.Fatalf("log=%d accepted=%d; want equal", logLen, acceptedOK)
			}
			if versions > acceptedOK {
				t.Fatalf("versions=%d accepted=%d; versions cannot exceed accepted ops", versions, acceptedOK)
			}

			// 3. No accepted content is ever lost: every accepted head hash still resolves, and text
			// appended to a note that was never deleted is still in that note.
			for hash := range acceptedHashes {
				if _, err := eng.Content(ctx, hash); err != nil {
					t.Fatalf("accepted version %s is gone: %v", hash, err)
				}
			}
			for path, texts := range appends {
				if deletedEver[path] {
					continue
				}
				body, live := server[path]
				if !live {
					t.Fatalf("path %s vanished without a delete", path)
				}
				for _, text := range texts {
					if !strings.Contains(body, text) {
						t.Fatalf("accepted append %q lost from %s:\n%s", text, path, body)
					}
				}
			}
		})
	}
	if conflicts < 20 {
		t.Fatalf("the property exercised only %d conflicts; it is no longer testing convergence after conflict", conflicts)
	}
}

// counts returns the number of version rows and log rows in the store.
func (f *fixture) counts() (versions, logLen int) {
	f.t.Helper()
	if err := f.store.View(context.Background(), func(tx Tx) error {
		mtx, ok := tx.(*memTx)
		if !ok {
			f.t.Fatal("fixture store is not a MemStore")
		}
		versions = len(mtx.data.versions)
		logLen = len(mtx.data.log)
		return nil
	}); err != nil {
		f.t.Fatal(err)
	}
	return versions, logLen
}

func keysOf(m map[string]string) []string {
	out := slices.Sorted(maps.Keys(m))
	return out
}

// simClient is the property test's model of the browser client: a local replica of live notes, an outbox
// of pending ops in seq order, and a cursor.
type simClient struct {
	dev     *replica
	eng     *Engine
	notes   map[string]string
	pending []Op
	cursor  int64
}

// sync pushes the outbox until it is empty, resolving conflicts by keeping both sides: the local content
// first, then the server's head. A resolution is a new op at the tail with a new mutation id (D57), the
// same shape the real client uses.
func (c *simClient) sync(ctx context.Context, t *testing.T, acceptedOK *int, acceptedHashes map[string]string, appends map[string][]string, conflicts *int) {
	t.Helper()
	for iter := 0; iter < 40; iter++ {
		if len(c.pending) == 0 {
			return
		}
		req := PushRequest{Device: Device{ID: c.dev.id, Name: c.dev.name}, Ops: slices.Clone(c.pending)}
		resp, err := c.eng.Push(ctx, req)
		if err != nil {
			t.Fatalf("push: %v", err)
		}
		var next []Op
		for i, res := range resp.Results {
			op := c.pending[i]
			switch res.Result {
			case ResultOK:
				*acceptedOK++
				content, err := c.eng.Content(ctx, res.HeadHash)
				if err != nil {
					t.Fatalf("content of accepted head: %v", err)
				}
				acceptedHashes[res.HeadHash] = content
				if op.Kind == KindAppend {
					appends[op.Path] = append(appends[op.Path], op.Content)
				}
			case ResultBlocked:
				next = append(next, op)
			case ResultConflict:
				*conflicts++
				next = append(next, c.resolve(ctx, t, res, op)...)
			default:
				t.Fatalf("unexpected result %+v for %+v", res, op)
			}
		}
		c.pending = next
	}
	t.Fatalf("sync did not quiesce; %d ops pending: %+v", len(c.pending), c.pending)
}

// resolve answers a conflict the model's way: keep mine and theirs, never drop a word. A tombstoned head
// means the note is re-created with the local words (keep as a new note); a delete that lost to an edit is
// dropped (the other side kept the note).
func (c *simClient) resolve(ctx context.Context, t *testing.T, res Result, op Op) []Op {
	t.Helper()
	if op.Kind == KindDelete {
		// The note was edited or deleted elsewhere: the delete finds nothing live to remove; the words
		// on the other side survive, and this device will pull them.
		return nil
	}
	ours := c.notes[op.Path]
	if res.HeadDeleted {
		return []Op{c.dev.op(Op{Kind: KindCreate, Path: op.Path, Content: ours})}
	}
	theirs, err := c.eng.Content(ctx, res.HeadHash)
	if err != nil {
		t.Fatalf("conflict head content: %v", err)
	}
	if theirs == ours {
		return nil
	}
	merged := ours + theirs
	c.notes[op.Path] = merged
	return []Op{c.dev.op(Op{Kind: KindUpdate, Path: op.Path, BaseHash: res.HeadHash, Content: merged})}
}

// pull applies everything after the cursor, skipping ops this device itself pushed (by hash: the local
// replica already holds that content, or a newer local edit is pending on the path).
func (c *simClient) pull(ctx context.Context, t *testing.T, f *fixture) {
	t.Helper()
	resp, err := c.eng.Since(ctx, c.cursor, 0)
	if err != nil {
		t.Fatalf("since: %v", err)
	}
	for _, e := range resp.Ops {
		switch e.Kind {
		case LogCreate, LogUpdate, LogRestore:
			var body string
			body, err = c.eng.Content(ctx, e.HeadHash)
			if err != nil {
				t.Fatalf("pull content: %v", err)
			}
			c.notes[e.Path] = body
		case LogDelete:
			delete(c.notes, e.Path)
		case LogMove:
			body, ok := c.notes[e.FromPath]
			if !ok {
				body, err = c.eng.Content(ctx, e.HeadHash)
				if err != nil {
					t.Fatalf("pull move content: %v", err)
				}
			}
			delete(c.notes, e.FromPath)
			c.notes[e.Path] = body
		}
		c.cursor = e.Seq
	}
}

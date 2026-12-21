# X1 — the sync spike

Built 2026-12-20 on `feat/the-sync-spike` against the contract in `docs/BUILD.md` §4–§5 and the gate
decisions D56 (note.append), D57 (per-path push order) and D58 (instance epoch).

**Verdict:** D2 holds. Two fake devices, an offline edit, a lost response, a crash mid-commit, a delete
against an edit, a restored server and random interleavings all resolve correctly over the pure core, and
every accepted op costs exactly one version and one log row. The contract needed one addition the plan did
not foresee (D59, below). Nothing in the binary changed: this slice lands the two pure cores and their tests;
S3 wires the Go core to SQLite and HTTP.

## What landed

| Where | What |
|---|---|
| `internal/sync/sync.go` | The wire types and rules: ops, results, log, snapshot, path and hash validation, limits |
| `internal/sync/engine.go` | `Engine.Push/Since/Snapshot/Content` over a `Store`/`Tx` interface (one transaction per batch, all or nothing) |
| `internal/sync/memstore.go` | `MemStore`: the in-process `Store` for the spike. Each transaction runs on a copy and installs only on success, so atomicity is provable without SQLite |
| `web/src/lib/sync/merge3.ts` | Line-based Myers diff and the three-way merge: non-overlapping hunks apply, overlapping or adjacent become per-hunk conflicts, identical changes apply once |
| `web/src/lib/sync/client.ts` + `types.ts` | The DOM-free client core: replica interface, one-transaction local writes and outbox ids, push-then-pull, order per path, conflict resolution as a new entry at the tail, restore diff + renumber |
| tests | Go: scenarios 1–5, G5, G11, G12, a 40-seed × 3-replica property test (convergence, conservation, no loss, ≥ 20 conflicts exercised). TS: 14 merge3 tests (including identity, no-loss, convergence properties) and 9 client scenario tests against a fake server that mirrors the Go contract |

## The acceptance scenarios, point by point

1. **Two devices, one conflict** — Go `TestScenario1ConflictKeepsBothEdits`, TS "scenario 1". Both edits
   survive; the conflict carries base and head; keep-mine writes a third version.
2. **Lost response** — Go `TestScenario2ReplayIsIdempotent`, TS "scenario 2". A replayed mutation id returns
   the stored result, even when the bytes differ, and mints no second version.
3. **Crash mid-sync** — Go `TestScenario3BatchIsAtomic` (a failing log append after the version insert
   leaves no file, version, log row or device counter), TS "one transaction" (a failing outbox write after
   the note write leaves neither).
4. **Delete vs edit** — Go `TestScenario4DeleteVsEdit`, TS "scenario 4". The edit gets a `deleted` conflict
   and is never resurrected silently; keeping it as a new note is a `note.create` on the tombstoned path.
5. **Resync** — Go `TestScenario5SnapshotAndCatchUpMatchHeads`, TS "fresh device", TS "G12". The
   `410 resync_required` floor path needs `ink prune`, which does not exist (v1 keeps everything); the
   spike proves the snapshot bootstrap and `Since` catch-up that the full resync is made of.
6. **G5 / G11 / G12** — Go `TestG5AppendAndCreateIfAbsent`, `TestG5AppendTooLarge`,
   `TestG11ConflictBlocksOnlyItsPath`, `TestG12RestoreFromBackupDiffsInsteadOfWiping`,
   `TestG12NewDatabaseGetsNewEpoch`; TS "G5", "G11", "G12".

## What was harder or different than the plan

- **D59 — a restored server's device counter rolls back too.** D58 anticipated the cursor and the epoch, but
  the mutation ledger lives in `ink.db` as well: after a restore, a device's new op ids are a gap against the
  rolled-back counter, and the device cannot learn the counter from an error. `GET /api/sync/snapshot?device=`
  now answers `next_mutation_id`, and the client renumbers its pending outbox from it before re-pushing.
- **A `blocked` op has to be recorded to keep ids contiguous.** If a conflicted op is id 3 and an op on
  another path is id 4, the ledger must know 3 was seen, or 4 is a gap. So a blocked op is stored as
  `blocked` — the one non-terminal result, and the one id that is re-evaluated when sent again rather than
  answered from the ledger. A blocked op whose path has cleared is re-sent under its original id.
- **The client must not send ops behind a conflict on the same path at all.** The server blocks only within
  one batch; across batches the client's outbox order is what keeps a path's ops behind its conflict. Both
  halves are tested.
- **A resolution is a new entry at the tail** (D57), never a rewrite in place: rewriting would put a higher
  id ahead of unsent lower ones. A pending append that was blocked behind a conflict applies cleanly after
  the resolution; a pending *update* computed from the old base conflicts again — S8a should rebase or ask.
- **Adjacency means conflict**, as the plan says: two insertions at the same spot conflict, which is exactly
  why the daily-note capture uses `note.append` and not a merge (G5).
- **The pull skips a note that has a pending local op.** Its words are safe in the outbox, and `resolve`
  always fetches the head by hash. S8a decides what the screen shows meanwhile; the spike keeps the replica
  from clobbering an optimistic local edit.
- **The in-memory store has to run transactions on a copy** — a map field shared by reference and a slice
  header copied by value commit half a transaction if the tx holds a struct rather than a pointer. Found by
  the scenario-3 test; `memTx` holds a pointer to its work copy.

## From the pi-review pass

pi-review found three client holes, all around the conflict and restore paths, and the regression test for
the second one surfaced a fourth of the same family. All are fixed, tested and recorded as D60:

1. A pull overwrote a conflicted path's local replica (the skip set only covered `pending`), so keep-mine
   with no explicit content pushed the server's text back. The skip set is every unresolved outbox entry,
   the conflict head is kept current from skipped ops, and `resolve` defaults to the conflicted op's content.
2. Resync queued pending edits twice (renumbered outbox entry *and* a snapshot diff op). Unresolved paths are
   skipped by the diff, and the diff only re-pushes when the server is behind.
3. A push answered under a new epoch discarded its per-op results before resyncing, turning accepted creates
   into `conflict: exists`. Results are now recorded before the resync.
4. (Surfaced by the tests) a restored server's `head_seq` can rise back past a device's cursor after another
   device re-pushes, masking the `head_seq < cursor` check while seq numbers are reused for different ops.
   The client now keeps `cursorMark` and does a preflight `Since(cursor-1, 2)` before pushing.

## Left for the next slices

- **S3** — the SQLite store behind the same `Store`/`Tx` interface, `PUT /api/blobs/{hash}` and the upload
  path for `blob.put`, `410` below the retained floor with `ink prune`, real HTTP routes and the
  `X-Ink-Epoch` header, G14 coalescing and G16 path rules (NFC, case-fold) before the schema freezes.
- **S8a** — the IndexedDB `Replica`, `navigator.locks` flusher, backoff/jitter, the conflict UI over
  `merge3`, rebasing pending updates after a resolution, rebasing the pull against unsent edits.
- **Move onto a tombstoned path** is refused in the spike (`conflict: exists`); S3 settles whether it should
  revive the destination the way `note.create` does.
- **Shared fixtures** between the Go and TS implementations (the desktop agent's honesty check, S13) are not
  built; the TS scenario tests use a fake server that mirrors the Go contract by hand.
- The **spike report is one file**; the contract text in `docs/BUILD.md` §4–§5 and D56–D59 were kept in step
  as each rule was settled.

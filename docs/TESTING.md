# Testing

The house rules are in `../homelab/docs/project-start.md` §2.10. This is the short form for Inky Letters, with the
boundaries that matter here called out.

## Routes

Every boundary gets **happy, bad and sad** routes in the same red-green step, named that way:

- **happy** — the intended input does the intended thing.
- **bad** — malformed, hostile or out-of-contract input is refused with a clear, non-leaking error.
- **sad** — an outside dependency fails (disk full, database locked, network gone, clock skew) and the code
  degrades without losing data or lying about what happened.

For Inky Letters the boundaries are: the HTTP API (host/origin/identity guards, the `/healthz` exemptions, the `/api/ingest` service-token path, path validation), the markdown parser (wikilinks, tags, front matter, code fences — wikilinks inside code fences are not links), the vault writer (atomic write, rename, delete, watcher events), the SQLite store (migrations, constraints, FTS index), the sync engine (push/pull/cursor/idempotency/conflict/tombstone), and the client outbox and three-way merge logic.

## Layers

- **TDD, always**: write the test, watch it fail for the right reason, least code, refactor. Every bug gets a
  regression test seen failing without the fix.
- **Integration over mocks**: a `world` package of in-process fakes for the filesystem, clock, IDs and any
  outside service, with fault injection (slow, error, malformed, huge, drop, sticky). The store tests run
  against a real SQLite file in `t.TempDir()`; the sync tests run against a real HTTP handler.
- **No sleeping, no wall clock, no network beyond `httptest`**. Inject clock and IDs. `-race -shuffle=on`.
- **Fuzz every parser and every security-boundary validator** with a seed corpus; commit crashers. At
  minimum: markdown link/tag parsing, note path validation, sync push payload decoding, cursor parsing, and
  the header/config allowlist validators.
- **Property tests for the sync engine**: any interleaving of accepted pushes and pulls on N replicas ends
  with every replica at the same head hashes, and no accepted content is ever lost. Conflicts always keep
  both versions. A retried mutation never applies twice. For `merge3`: identity, no-loss, and convergence
  of non-conflicting edits (docs/BUILD.md §5).
- **Coverage floors per critical package**, never a global percentage; floors live in `tools/covercheck`
  and only go up.
- **Architecture test**: `internal/archtest` enforces the import rules and invariants in `docs/BUILD.md` §2.
- **Frontend**: Vitest for pure logic (outbox, sync client, markdown ↔ editor), Testing Library for
  behaviour, Playwright against the real binary with the fake world, axe on every state. Offline behaviour
  is tested by cutting the route in Playwright (context.setOffline / route abort) — write a note offline,
  reload, reconnect, sync, no lost words.
- **Host shell scripts** have offline tests next to them (`deploy/watcher/test.sh`, `deploy/backup/test.sh`),
  run by `make test-watcher` and `make test-backup` in `make check`: fake `docker`, `curl`, `rclone` and
  `timeout` first on `PATH`, real `tar` and SHA-256, no box, no bucket, no network.
- **The service worker test** pins both halves: the shell is precached; `/api/*`, `/healthz` and note content
  are never cached.
- Screenshot baselines are a local check, not CI.
- Evals against a real model are the operator's run, never a required check.

## The sync spike's acceptance (X1)

Before any of the engine is trusted, a scripted scenario must pass:

1. Two clients, both start from the same version of a note. Both edit offline. Both reconnect. First pushes
   and is accepted. Second pushes and gets `409`; its edit is intact in its outbox; the conflict carries
   base, head and incoming. Resolving with "keep mine" makes a new version; the server's history keeps both.
2. A push succeeds on the server but the response is lost; the client retries the same mutation id. The note
   has one new version, not two, and the second response matches the first.
3. A client crashes between writing the note and writing the outbox (and the reverse) — after restart there
   is either both or neither. (The write is one IndexedDB transaction; a Go-side equivalent for the server's
   store transaction.)
4. A delete on device A and an edit on device B offline: the edit's push is refused with a `deleted`
   conflict (never a silent resurrection, never a silent loss); the UI asks the person: keep the edit as a
   new note, or discard it (docs/BUILD.md §4).
5. A client offline past the tombstone horizon does a full resync and matches the server's heads exactly.
6. The G5/G11/G12 cases: `note.append` and create-if-absent for today's note; a conflict on one path does
   not block ops for another path; an epoch mismatch makes clients diff and re-push instead of wiping.

## Definition of done for a slice

- `make check` is green (fmt-check, vet, lint, test -race, guard).
- New boundary has happy/bad/sad tests; new parser has a fuzz target with seeds.
- Frontend changes: `pnpm check`, ESLint, Prettier, Vitest, Playwright states, axe green.
- No real note content in a fixture, a log or a screenshot.

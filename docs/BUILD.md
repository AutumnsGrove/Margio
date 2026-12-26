# Inky Letters — build brief

The standing brief for the build: the invariants, the concrete data model, the HTTP API, the limits, the
gates that stop a session, and what "done" means for each slice. `PLAN.md` says **what** and **why**;
`docs/DECISIONS.md` holds the settled calls (D1–D51); this file says **how the build runs** and is updated as
slices land. If this file and `PLAN.md` disagree, stop and fix the wrong one.

Written 2026-12-18, after Q&A rounds 1–3, before S1; §8 regrouped under the buildout phases on 2026-12-19
(D46); aligned with the house sheet on 2026-12-20 (D49). A concrete thing here is a sketch with a slice
attached ("final at S3", "final at S4") — the invariants and rules are not sketches.

## 1. Invariants

Each one is written so a test or the architecture test can enforce it.

1. **The vault directory is the truth.** Every note byte lives in `~/ink/data/vault/`. Deleting
   `ink.db` and running `ink reindex` loses nothing except history; that is a test.
2. **One writer.** Everything that writes a vault file or the database goes through `internal/store`'s single
   writer (one writer connection, serialised `IMMEDIATE` transactions) plus one reader pool. No other package
   opens SQLite for writing; there is no second write path to vault files (the fs watcher feeds the same
   writer).
3. **Never lose a word.** A push whose `base_hash` does not equal the file's `head_hash` is refused with
   `409 conflict`; both versions remain retrievable. Conflicts are resolved by a person's explicit choice.
   A three-way merge is an explicit action against the base version — never a silent auto-merge. Deletes are
   tombstones, never hard deletes of content.
4. **Writes are atomic.** Vault files are written temp-file + fsync + rename (fsync the directory too);
   database writes are in a transaction. A crash leaves the old file or the new file, never half of one.
5. **`/healthz` returns exactly `{"status":"ok","version":"<v>"}`** and touches no database, model, clock or
   lock. It is exempt from the Host, Origin and identity guards so probes and Meridian work. `/api/ingest` is
   the only other route not behind the identity header: it requires an allowlisted Host and a per-service
   bearer token, accepts an absent Origin for server-to-server calls, and refuses a mismatched Origin (D49).
6. **Auth on everything else.** Allowlisted `Host`; the operator's `Tailscale-User-Login` on every route
   except the two above; state-changing requests and socket upgrades also need a matching `Origin`. Tokens
   are compared in constant time and never logged.
7. **No note content outside the vault.** Not in a log line, an error body, a fixture, a test, CI output, a
   screenshot or a service-worker cache. Note paths are titles and are not logged either: logs carry route
   templates, statuses and counts only (D49). Synthetic notes only.
8. **Secrets only in `~/ink/.env` (0600).** `doctor` reports present/empty/missing, never values.
9. **The service worker caches the shell only** — never `/api/*`, `/healthz`, a socket upgrade, note content
   or blobs. Versioned with the build; the shell is served `no-cache` with a validator, hashed assets
   immutable, and API responses including blobs are `Cache-Control: no-store` (D49).
10. **Devices read and write only their local replica through the sync client.** No component fetches or
    saves a note directly; the sync client (`web/src/lib/sync`, plain TS, no DOM or Svelte imports) is the
    only note writer on a device. The future desktop sync agent (D36) is a second implementation, held to the
    same JSON sync fixtures (base hashes, 409s, tombstones, idempotent ids) that this client passes.
11. **No dependency without a `STACK.md` row.** Standard library first; pure Go, `CGO_ENABLED=0` except
    `go test -race`; `modernc.org/sqlite`, never `mattn/go-sqlite3`.
12. **No outbound call in the core.** Two deliberate exceptions, each named in its service doc before the first
    call: the meaning index's operator-run backfill (`ink embed -apply`, note chunk text to OpenRouter's
embeddings endpoint via Nova; D98, D100), the AI slice (OpenRouter for answers and, later, embeddings) and the capture door's poll of
    its own Cloudflare Worker queue (D45). No live model or Worker in a test or CI; both sit behind an interface
    with a hand-written fake.
13. **Every slice is green, documented and committed.** `make check` passes; docs change in the same commit
    as the code; a decision is appended to `docs/DECISIONS.md`, never edited into an old entry.

## 2. Package layout and import rules

```
cmd/ink/                  thin main; the only os.Exit in the tree, calling internal/cli
cmd/covercheck/           thin main for the coverage floors (S9), calling internal/covercheck
internal/cli/             subcommands: serve, healthcheck, snapshot (no-op stub in S1), version;
                          doctor, reindex, import, prune added later
internal/config/          INK_* environment loading and validation
internal/server/          HTTP: route table, guards (host, origin, identity, ingest token), handlers, shell
internal/vault/           path validation, atomic file IO, markdown parse (wikilinks, embeds, tags,
                          frontmatter), fs watcher
internal/store/           SQLite: schema/migrations, single writer, reader pool, FTS, queries
internal/sync/            version-log core: push/pull/conflict/cursor/idempotency (pure, no HTTP, no SQL)
internal/importer/        markdown-folder importer (S3b)
internal/world/           in-process fakes for filesystem, clock, IDs and outside services (tests)
internal/archtest/        architecture and invariant tests
internal/covercheck/      per-package statement coverage floors (S9)
internal/webui/           embedded SvelteKit build (imported only by internal/cli)
web/src/lib/sync/         DOM-free TS sync client: outbox, replica, three-way merge, transport interface
web/src/lib/api/          typed fetch client, used by the sync transport and read endpoints
web/src/lib/store/        IndexedDB replica behind one small module (raw API or a 1 KB helper)
web/src/lib/editor/       CodeMirror 6 live-preview extensions + reading-mode renderer
web/src/lib/graph/        d3-force layout shared by the full and local graph
web/src/routes/           SvelteKit routes: capture, note, search, graph, conflict, settings
```

Import rules the architecture test enforces: each `cmd/<name>` imports only its matching internal package
(`cmd/ink` → `internal/cli`, `cmd/covercheck` → `internal/covercheck`); nothing outside `internal/cli` imports
`internal/webui`; no `os.Exit` outside `cmd/`; no `database/sql` outside `internal/store`; no `net/http` route
handling outside `internal/server`; `internal/sync` imports only the standard library, `golang.org/x/text` for
NFC (D62) and `internal/vault` for the shared path rules; `internal/vault` is a leaf (no store, sync, HTTP or
SQL); `web/src/lib/sync` imports no Svelte/DOM module.

## 3. Data model (sketch — final columns at S3, rules stay)

SQLite, `modernc.org/sqlite`, WAL, file mode `0600`, foreign keys on, `busy_timeout=5000`. Migrations are
embedded (`internal/store/migrations/0001_init.sql`, `0002_aliases.sql`, …), append-only and positional; a typo in `0001` is
fixed before S3 lands, and after that only a new migration.

```sql
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- schema_version, created_at, instance (D58 epoch)

-- Every file in the vault: notes (.md) and attachments.
CREATE TABLE files (
  id         INTEGER PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE,           -- vault-relative, '/'-separated, no leading slash, NFC (D62)
  path_fold  TEXT NOT NULL UNIQUE,           -- case-folded path, the collision key (D62)
  kind       TEXT NOT NULL CHECK (kind IN ('note','attachment')),
  head_hash  TEXT NOT NULL,                  -- sha256 hex of the exact bytes at head
  size       INTEGER NOT NULL CHECK (size >= 0),
  created_at INTEGER NOT NULL,               -- unix ms, server clock
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1))
);

-- Note bytes by hash: every accepted version, deduplicated.
CREATE TABLE note_contents (
  hash  TEXT PRIMARY KEY,
  size  INTEGER NOT NULL,
  bytes BLOB NOT NULL
);

-- Append-only history for every file. A version row is never updated or deleted (until prune).
CREATE TABLE versions (
  id          INTEGER PRIMARY KEY,
  file_id     INTEGER NOT NULL REFERENCES files(id),
  hash        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  ts          INTEGER NOT NULL,
  device      TEXT NOT NULL,                 -- device id, 'fs', 'import', 'reindex', 'rename', 'ingest:<service>'
  parent_hash TEXT,                          -- base_hash the mutation declared; NULL for creation; the head an append was applied to (D56)
  kind        TEXT NOT NULL CHECK (kind IN ('create','update','delete','move','restore')),
  coalesce    INTEGER NOT NULL DEFAULT 0 CHECK (coalesce IN (0,1)) -- 1: a plain update a later one may replace (D61)
);
CREATE INDEX versions_by_file ON versions(file_id, id);

-- Attachment bytes live on disk at files.path; the hash is identity for sync and dedupe.
CREATE TABLE blobs (
  hash       TEXT PRIMARY KEY,
  size       INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  path       TEXT NOT NULL                   -- canonical on-disk path for GET /api/blobs/{hash}
);

-- Migration 0002 (S5, D89) adds frontmatter aliases as indexed link targets:
--   CREATE TABLE note_aliases (path, alias, alias_fold, PRIMARY KEY (path, alias_fold));
-- and backfills it for an existing vault.

-- Markdown index: rebuildable, derived from note content, never the truth.
CREATE TABLE links (
  src_path TEXT NOT NULL,
  dst_raw  TEXT NOT NULL,                    -- as written: 'Note', 'projects/x/sync', 'image.png'
  dst_path TEXT,                             -- resolved vault path, NULL while unresolved
  kind     TEXT NOT NULL CHECK (kind IN ('wikilink','embed','mdlink')),
  UNIQUE (src_path, dst_raw, kind)
);
CREATE INDEX links_by_dst ON links(dst_path);

CREATE TABLE tags (
  path TEXT NOT NULL,
  tag  TEXT NOT NULL,                        -- normalised lowercase, nested 'a/b' kept
  PRIMARY KEY (path, tag)
);

CREATE VIRTUAL TABLE notes_fts USING fts5(
  path UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2'
);

-- The sync cursor: one row per accepted change, monotonic seq.
CREATE TABLE sync_log (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        INTEGER NOT NULL,
  device    TEXT NOT NULL,
  path      TEXT NOT NULL,
  from_path TEXT,                            -- old path for moves, else NULL
  kind      TEXT NOT NULL CHECK (kind IN ('create','update','delete','move','restore','blob')),
  head_hash TEXT,                            -- NULL for delete
  deleted   INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1))
);

CREATE TABLE devices (
  id               TEXT PRIMARY KEY,         -- stable client-generated UUID v4, persisted per device
  name             TEXT NOT NULL,
  last_seen_at     INTEGER,
  last_mutation_id INTEGER NOT NULL DEFAULT 0 -- contiguous per device; a gap is refused
);

CREATE TABLE mutations (                     -- idempotency: a retried mutation returns the stored result
  device      TEXT NOT NULL,
  mutation_id INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  PRIMARY KEY (device, mutation_id)
);
```

Rules that ride with the schema:

- **Paths**: vault-relative, `/` separators, UTF-8, at most 512 bytes, no leading or trailing `/`, no segment
  `.` or `..`, no `\` or NUL. A note path ends in `.md`. Only `attachments/` is reserved (pasted images);
  every other folder is a user folder. Folders are implicit in paths — an empty folder does not sync.
  Paths are normalised to Unicode NFC on the way in; a path whose case-folded form collides with a different
  live path is refused as `conflict: exists`, and `files.path_fold` holds the folded, NFC path (D62, G16).
- **Wikilink resolution (D10)**: `[[Note]]` resolves by basename (without `.md`) among live notes, case-
  insensitively; a path in the link (`[[projects/ink/sync]]`) resolves exactly; ambiguity prefers the
  same folder, then the shortest path, then lexicographic order; unresolved is a dangling link (kept in the
  index with `dst_path NULL` and shown as a "create this note" affordance). A basename-changing move rewrites
  incoming basename-only links in the touched notes (one version per touched note, recorded in the log).
- **Link syntax the real vault uses (G6 audit, 2026-12-21, read-only, 2,107 notes)**: `[[Note]]` 5,669
  (1,114 with `|display`, 61 with `#Heading`), `![[...]]` 1,390 (1,235 `.png`; 822 with a `|size`; 4 with
  `#Heading`; 27 with no extension = note transclusion), markdown links 1,161 (1,100 external, 61 internal),
  footnote refs 724 (354 defs), inline `#tags` about 626, frontmatter in 1,819 notes (`tags:` 1,723,
  `aliases:` 1,674, `type:` 1,721 — the vault's own key, never app-owned), callouts 274, tasks 1,274, inline
  math about 304 and one `$$` block, Mermaid fences 21, `==highlights==` 11, raw HTML lines 963, tables 777
  rows. **Block refs `[[Note^block]]`: zero.** Rules that follow: `[[Note#Heading]]` resolves the note and
  keeps the heading as an anchor (display strips it unless `|display` is given); `[[Note^block]]` is not
  implemented in v1 and falls back to the note with the rest as text; `aliases:` entries resolve as link
  targets and `tags:` count as tags; `![[file.png|300]]` embeds the attachment at width 300, `![[Note]]`
  transcludes (S5); three notes have an unclosed fence and the parser reads a fence to end of file, never an
  error. Raw HTML is escaped by the renderer (HTML off); Mermaid `securityLevel: 'strict'`, KaTeX
  `trust: false`, remote images one tap each (D65).
- **Tags**: `#tag`, nested `#a/b`, letters/digits/`_`/`-`/`/` only; never inside code fences or inline code;
  normalised to lowercase for the index.
- **Frontmatter**: a leading `---` YAML block is parsed for the properties editor and stored byte-for-byte
  when not edited (no re-serialisation). A malformed block is shown as text, not an error. The app owns
  exactly four keys — `created`, `updated`, `tags`, `aliases` — and may maintain them in a sorted key
  order; every other key and its position stays verbatim, and an automatic rewrite is a version she can undo
  (D35, D65).
- **Daily notes**: `Journal/YYYY/YYYY-MM-DD.md`; created on first write through a normal outbox mutation
  (`note.append` with `create_if_absent`), never on a read-only visit; a new note starts blank (D35).
  `_ink/settings.md` holds the daily settings in frontmatter: `timezone` (IANA name, default
  `America/New_York`) and `day_start` (`0`, `3` or `4`, default `0`); missing or invalid values fall back
  to the defaults. The server computes today from them (D42, D75) and `_ink/` notes are hidden from
  `GET /api/notes` while direct reads, versions and sync still include them.
- **Fleeting notes**: a fleeting capture is `Inbox/<title>.md` with `fleeting` in frontmatter `tags`; the
  slip box is the live notes carrying that tag. Filing strips the tag and moves the note; sending back to
  the slip box adds the tag and moves it to `Inbox/`; Let it go strips the tag and moves it to `Archive/`
  (D40, D29, D75).
- **Delete then re-create**: a tombstoned path may be re-created with `note.create` (`base_hash` absent).
  `update`/`move` against a tombstoned file is refused with a deleted conflict — never a silent resurrection.
  A `note.move` whose *destination* is a tombstone revives that path; a case-only move updates the note's
  own row in place so the live fold key never collides (D72).
- **History retention**: consecutive `note.update` ops by one device on one path inside 5 minutes coalesce
  into one `versions` row — the window's first version stays and its last row (a `coalesce = 1` row) is
  replaced in place; an append, a create, a delete or a move closes the window (D61, D64, G14). `sync_log` still keeps one row per accepted op and `note_contents` every content its log row needs,
  so the cursor and pull are unchanged. v1 keeps every other version and every `sync_log` row. `ink prune`
  (later slice) is the only thing that removes them, and when it does, `/api/sync/since` answers `410
  resync_required` below the retained floor.
- **Import attribution**: the importer writes versions attributed to `import` (or `reindex` for a rebuild)
  and never invents an `fs` version for a file it wrote itself.

## 4. HTTP API (v1 contract — shapes frozen at S3)

Every `/api/*` response carries `X-Ink-Epoch` (D58) and `X-Ink-Build` (G10: the build the server is serving;
the shell it serves is stamped with the same build; `/healthz` stays exactly its two fields and carries no
header).
JSON UTF-8. Errors are `{"error":{"code":"…","message":"…"}}` with a short message that never contains note
content: `invalid` 400, `unauthorized` 401, `forbidden` 403, `not_found` 404, `method_not_allowed` 405,
`conflict` 409, `gap` 409, `resync_required` 410, `too_large` 413, `internal` 500. Note paths in routes are
vault-relative with `/` separators, each segment URL-escaped.

| Route | Auth | What it does |
|---|---|---|
| `GET /healthz` | none (exempt) | `{"status":"ok","version":"…"}` exactly; no state. |
| `GET /api/busy` | identity | `{"busy":bool}` — whether a state-changing request is in flight; for the host update watcher before snapshot (S9). |
| `GET /api/update` | identity | The update mailbox for the app's Updates screen (S4, D66): `{build, updater: installed\|not_installed, heartbeat?, requested, check, available?, result?}` read from `INK_UPDATE_DIR`; malformed or oversized files are omitted, never an error. |
| `POST /api/update` | identity + Origin | `{action: "update"\|"check"}` → writes `requested` (`latest`) or `check` atomically for the host watcher; `409 conflict` when no heartbeat means the updater is not installed; any other action or field is `invalid`. |
| `GET /api/status` | identity | `{version, notes, attachments, head_seq, schema_version, backup_age}` — for the tile and debugging; counts and stamps only. `backup_age` is the age of the last successful nightly backup (`"2h ago"`, `"3d ago"`, `"none yet"`, `"unknown"`), read from `data/backups/heartbeat` (S10). |
| `GET /api/today` | identity | `{date, path, time, zone, day_start}` — the logical day and home-zone capture time from `_ink/settings.md` and the server clock (D42, D75); before `day_start` the date is the previous day. |
| `GET /api/notes?folder=&tag=&limit=&cursor=` | identity | List live notes: `{notes:[{path, hash, size, updated_at, title, tags}], next_cursor?}`; `limit` default 200, max 1000. |
| `GET /api/notes/{path}` | identity | Head note: `{path, hash, size, updated_at, content}`; 404 if missing or deleted. |
| `GET /api/search?q=&folder=&tag=&limit=` | identity | FTS5 bm25: `{results:[{path, title, snippet, score}]}`; snippet markers `[...]`. |
| `GET /api/tags` | identity | `{tags:[{tag, count}]}` |
| `GET /api/links/{path}` | identity | `{outgoing:[{dst_raw, dst_path, kind}], backlinks:[{path, kind}]}` |
| `GET /api/graph` | identity | `{nodes:[{path, title, folder, tags}], edges:[{source, target, kind}]}` — resolved links only. |
| `GET /api/index/links` | identity | `{notes:[{path, aliases:[...], links:[{dst_raw, kind}]}]}` — every live note's raw links and aliases for the device-side link index (S5, D89); no-store, gzip-able. |
| `GET /api/versions/{path}` | identity | `{versions:[{id, hash, size, ts, device, kind, parent_hash}]}`, newest first. |
| `GET /api/contents/{hash}` | identity | Raw bytes of any stored note version (`text/markdown; charset=utf-8`) — the merge base/head/incoming. |
| `POST /api/contents/batch` | identity + Origin | `{hashes:[...]}` (at most 100) → `{contents:[{hash, content}], missing:[hash]}`. Many note bodies in one gzipped response, for first sync and the phone's catch-up. A malformed hash is `invalid`; the response is capped at 8 MiB and a request that would exceed it returns what fits, with the rest in `missing`. Read-only. |
| `GET /api/blobs/{hash}` | identity | Raw attachment bytes with `blobs.media_type`; `Cache-Control: private, no-store` — the IndexedDB replica is the offline store, never the browser HTTP cache (D49). |
| `GET /api/sync/since?seq=N&limit=` | identity | `{epoch, head_seq, ops:[{seq, ts, device, path, from_path?, kind, head_hash, deleted}], more}`; `410 resync_required` if `N` is below the retained floor. `limit` default 200, max 1000. The `epoch` body field mirrors `X-Ink-Epoch` (D58; the client reads the body). |
| `GET /api/sync/snapshot?device=` | identity | `{epoch, head_seq, files:[{path, kind, head_hash, size, deleted, updated_at}], next_mutation_id?}` — full live state for bootstrap/resync; `device` adds the id that device's next new op must carry (D59), so a client that detected an instance mismatch can renumber its pending outbox. |
| `POST /api/sync/push` | identity + Origin | A batch of outbox ops from one device (below). |
| `PUT /api/blobs/{hash}` | identity + Origin | Raw attachment bytes, idempotent by hash; size and media type checked; hash mismatch → `invalid`. |
| `POST /api/ingest` | service bearer token | `{path?, title, body, metadata?}` → writes/overwrites the service's canonical note (S12). Allowlisted Host; no identity header; absent Origin accepted, mismatched refused (D49). |

**Push** — `POST /api/sync/push`:

```json
{ "device": {"id": "<uuid>", "name": "Autumn's iPhone"},
  "ops": [
    {"mutation_id": 41, "kind": "note.create", "path": "Journal/2026/2026-12-18.md", "content": "…"},
    {"mutation_id": 42, "kind": "note.update", "path": "ideas.md", "base_hash": "<sha256>", "content": "…"},
    {"mutation_id": 43, "kind": "note.delete", "path": "old.md", "base_hash": "<sha256>"},
    {"mutation_id": 44, "kind": "note.move",   "path": "ideas.md", "to_path": "projects/ideas.md", "base_hash": "<sha256>"},
    {"mutation_id": 45, "kind": "blob.put",    "path": "attachments/2026/12/shot.png", "hash": "<sha256>", "size": 51234, "media_type": "image/png"},
    {"mutation_id": 46, "kind": "note.append", "path": "Journal/2026/2026-12-18.md", "content": "- 14:02 …", "create_if_absent": true}
  ] }
```

- The server walks the batch in order (D57, G11): a non-ok result blocks **only that path**. A `conflict`
  (or `not_found`, `invalid`, `too_large`) is recorded in `mutations` so the device's id counter stays
  contiguous; later ops in the batch on the same path come back `blocked` without being applied; ops on other
  paths are applied and `ok`. The response is `200` with `{epoch, results:[{mutation_id, result, …}]}`, one
  entry per op in order. `note.create` on a live path → `conflict` (`exists`). `update`/`delete`/`move` with a
  stale `base_hash` → `conflict`; against a tombstoned file → `conflict` (`deleted`). `blob.put` with no
  matching uploaded bytes → `invalid`. A `conflict` carries `{path, base_hash, head_hash, head_deleted}`.
  `note.append` (D56, G5) has **no `base_hash`**: the server appends `content` verbatim to the current head
  in the same transaction; with `create_if_absent: true` and no live note it creates the note instead.
  `create_if_absent: false` on a missing or tombstoned path → `not_found`.
- `base_hash` is the hash of the version the edit started from; for a creation and an append it is absent.
  Every accepted op appends one `versions` row and one `sync_log` row in the same transaction.
- **Idempotency**: `mutation_id` is a per-device contiguous counter starting at 1, assigned inside the same
  IndexedDB transaction that writes the local edit and the outbox entry. A duplicate `(device, mutation_id)`
  returns the stored result (no second version); a gap returns `409 gap` and the client resends from the
  missing id (its FIFO outbox makes it contiguous). Outbox entries are never rewritten once they have an id:
  the resolution of a conflicted op is a new entry at the tail with a new `mutation_id` (D57).
- **Instance epoch** (D58, G12): every `/api/*` response carries `X-Ink-Epoch`, the random id minted when
  `ink.db` was created (`/healthz` stays exactly its two fields). A client that sees a different epoch **or**
  a server `head_seq` below its own cursor does not wipe: it fetches `/api/sync/snapshot`, diffs its replica
  against the heads, re-pushes what is newer as normal ops, pulls what it lacks, and adopts the new epoch and
  cursor.
- A delete sets `files.deleted = 1` and keeps `head_hash`; content stays in `note_contents` so history and
  restore work.
- **No server-side merge endpoint.** The client computes the three-way merge (`merge3(base, ours, theirs)` in
  `web/src/lib/sync`) after fetching `GET /api/contents/{base_hash}` and the head, and pushes the result as a
  normal update with `base_hash` = the current head. Base/ours/theirs stay visible until the person chooses
  keep mine, keep theirs, or merge.

**WebSocket / SSE**: not in v1. The client polls (push-then-pull on startup, `online`, `visibilitychange`→
visible, after a local write debounced, and every 30 s while visible). A push channel (SSE) is a later
nicety and must not change the sync contract.

## 5. The sync client (DOM-free TS, `web/src/lib/sync`)

- **Replica** in IndexedDB: `notes` (path, hash, content, updated_at, deleted), `blobs` (Blob by hash), `links` (D89),
  `outbox` (`seq` autoIncrement, `mutation_id`, kind, path, base_hash, content/blob, `status:
  pending|conflict`, conflict detail), `meta` (`deviceId`, `deviceName`, `lastMutationId`, `cursor`,
  `lastSyncedAt`). One module (`web/src/lib/store/`) owns the database name, version and migrations; the
  sync client talks to it through an interface so the spike's tests can use an in-memory implementation.
- **Local write = one transaction**: put the note content with its real sha256 (no placeholder hash: the
  content address is the next op's `base_hash`, G20) and append the outbox entry with its `mutation_id`
  (reading and bumping `meta.lastMutationId`) in the same readwrite transaction. After a crash the two exist
  or neither does.
- **Sync loop**: push first, then pull; **order per path** (D57): a `conflict` on one path leaves that path's
  later ops pending and does not stop ops for other paths; delete an outbox entry only after the server's ok
  result; one flusher per origin via `navigator.locks.request('ink-sync', {ifAvailable: true})`; triggers
  as above; network failures back off 2 s → 60 s (capped, jittered) and never block editing. Background Sync
  is Chromium-only, so it is an optimisation, never the path.
- **Conflict flow**: an op that returns `conflict` is kept in the outbox as `conflict` with
  `{base_hash, head_hash, head_deleted}`. The UI offers base / ours / theirs (fetched by hash),
  keep mine (push with `base_hash` = current head), keep theirs (drop the op and take the head), or merge
  (`merge3` against the base, then push with `base_hash` = current head). A resolution is a new outbox entry
  with a new `mutation_id` at the tail (D57), never a rewrite of the conflicted one; it defaults to the
  conflicted op's own content, and the conflict's stored head is refreshed from pulls that skip its path
  (D60). A `deleted` conflict says "deleted on another device" and offers keep as a new note or discard —
  never a silent resurrection. A delete or move conflict answers the same way (D78): keep mine pushes that
  delete or move onto the current head, keep theirs drops the op and keeps the server's version (a move puts
  the note back at its source); neither can be merged.
- **Instance mismatch** (D58, D59, D60): remember the `X-Ink-Epoch`, the cursor and `cursorMark` (the
  `seq|kind|path|from_path|head_hash|device|ts` fingerprint of the log entry at the cursor). On an initialised device every `sync()` starts with
  one preflight `Since(cursor-1, 2)` before pushing: a different epoch, a `head_seq` below the cursor, or an
  entry at the cursor that does not match `cursorMark` means the server was restored or rebuilt. Then the
  device fetches `/api/sync/snapshot?device=<id>`, adopts snapshot bodies for paths with no unresolved outbox
  entry, tombstones local notes absent from the snapshot when the server is not behind, renumbers its
  pending outbox from `next_mutation_id` (D59), re-pushes local notes only when `cursor > snapshot head_seq`
  (the server lost rows the device applied), and pulls what it lacks; never wipe the replica or the outbox.
  Per-op results from a push are recorded before any resync, and a path with an unresolved outbox entry is
  never overwritten by a pull or duplicated by the snapshot diff. A move whose destination is busy still
  tombstones its source, and a conflict carried across a restore has its stored head refreshed from the
  snapshot.
- **Replica size is per device (D39, D44)**: the desktop keeps every note body. The phone's default is medium:
  the whole title and path index, today, recents, bookmarks and pinned notes, plus a rolling history of the last
  200 opened notes or a size cap, whichever is reached first, with least recently used evicted. Unsent outbox
  entries and today's note are never evicted. Bodies are fetched with `POST /api/contents/batch`. The notes below
  describe the full replica the desktop keeps.
- **Full replica**: a fresh device (or one answering `410 resync_required`) fetches `/api/sync/snapshot`,
  then prefetches note contents and referenced blobs in the background so every note reads offline. The
  first full sync of the real vault (~2,110 notes) is the acceptance case for this.
- **`merge3`**: line-based three-way merge (Myers diff of base→ours and base→theirs); non-overlapping hunks
  apply both; overlapping or adjacent edits become per-hunk conflicts the UI resolves. Property tests:
  identity, no-loss, and convergence of non-conflicting edits.

## 6. Limits

| Limit | Value |
|---|---|
| Note content | ≤ 1 MiB UTF-8 (`too_large` above) |
| Attachment blob | ≤ 64 MiB (D101); media types `image/png`, `image/jpeg`, `image/webp`, `image/gif` and `audio/mp4` (v1) |
| JSON request body | ≤ 4 MiB generally; `POST /api/sync/push` ≤ 16 MiB |
| Push batch | ≤ 200 ops; one batch in flight per device |
| Batch bodies | ≤ 100 hashes per request; response ≤ 8 MiB |
| Pull page | default 200 ops, max 1000; snapshot response ≤ 8 MiB (the real 2,110-note snapshot is ~0.5 MiB) |
| Ingest | title ≤ 200 chars, body ≤ 1 MiB, path ≤ 512 bytes; slug `[a-z0-9-]+`, ≤ 80 chars |
| Vault path | ≤ 512 bytes; segments no `.`/`..`/`\`/NUL; no leading or trailing `/`; notes end `.md` |
| Server timeouts | `ReadHeaderTimeout` 5 s, `ReadTimeout` 30 s, `WriteTimeout` 60 s, `IdleTimeout` 120 s; handler context deadline 10 s (blob upload 60 s) |
| Error body | ≤ 1 KiB, never contains note content |
| Path validation | fuzzed; `..`, absolute paths, NUL, overlong — all refused with `invalid` |
| Container memory | `mem_limit: 256m`, `memswap_limit: 384m` as starting caps; measured baseline after deploy recorded in `homelab/docs/ink.md` (house §2.17, D49) |

## 7. Gates and triggers — when a session stops and asks her

- **Before building UI** (S4, S7's graph look, S8a's icons): mockups approved by her. She owns taste; ask with
  concrete frames and options (the Q&A tool / previews), never propose and assume.
- **Before S4 finalises the renderers**: the G6 link-syntax audit of the real vault, the G13 sanitised
  renderer/remote-image rule, and the D35 frontmatter ownership rule (which keys the app owns, unknown keys
  preserved, and an automatic rewrite is a version she can undo) are settled.
- **Before a new dependency**: a `STACK.md` row and a sentence on why stdlib is not enough; anything
  large or licence-awkward is her call.
- **Before touching the box**: deploy, R2 bucket/token creation, the Meridian issue and tile, anything
  outside the repo. Bucket names and tokens are hers.
- **Before importing the real vault**: a passing restore drill (S10) before S3b, and the test folder checked
  with her before the real pass. Inky Letters is never the only copy until the drill passes (G17).
- **Before an outbound provider call**: boundary written in the service doc; for S11 she picks/approves the
  provider and model at the time (the AI slice was left open-ended on purpose).
- **Before changing a shipped migration**: never edit `000N`; add a migration and an invariant note.
- **Before reopening a settled decision (D1–D51)**: say so plainly and append a superseding entry.
- **When a slice would run past roughly twice its expected size**: stop, write
  `docs/handoffs/YYYY-MM-DD-<gate>.md`, hand off — do not quietly shrink an acceptance criterion.
- **When a house-sheet rule is deliberately broken**: record the divergence in `docs/DECISIONS.md`.

## 8. Slice plans and acceptance criteria

The phase table and the slice status live in `PLAN.md`; the slices below are grouped under the phase they
land in. "Done when" is the gate — a slice is not done because the code exists.

## Phase 1 — A way in: the release cycle live

### S1 — A way in

- **Lands**: `Dockerfile` (web stage + Go stage pinned to `$BUILDPLATFORM`, runtime
  `gcr.io/distroless/static-debian12:nonroot` per-arch; base images pinned by digest; version ldflag;
  `-trimpath -buildvcs=false -ldflags "-s -w -X ...Version=$VERSION"`; OCI labels; `HEALTHCHECK`
  `/ink healthcheck` asking itself on loopback); `docker-compose.yml` (bridge network,
  `127.0.0.1:${INK_PORT}:8080`, `read_only`, `cap_drop: [ALL]`, `no-new-privileges`, tmpfs `/tmp`,
  `user: 1000:1000`, `mem_limit: 256m`, `memswap_limit: 384m`, `./data:/data`,
  `./update-signal:/update-signal`, `./.env:/run/ink/env:ro` for `doctor`, explicit environment
  passthrough (`INK_ADDR`, `INK_OWNER_LOGIN`, `INK_ALLOWED_HOSTS`, `INK_ALLOWED_ORIGINS`), `restart:
  unless-stopped`, no `build:` key); `.env.example` and the config-surface table (`INK_IMAGE`, `INK_UID`,
  `INK_GID`, `INK_PORT`, `INK_ADDR`, `INK_DATA_DIR`, `INK_UPDATE_DIR`, `INK_OWNER_LOGIN`,
  `INK_ALLOWED_HOSTS`, `INK_ALLOWED_ORIGINS`; G21, D49); `deploy/install.sh` (idempotent: creates
  `~/ink`, `data/`, `update-signal/`, writes `.env` only if missing with mode `0600`, refuses a port owned by
  something else, pulls, starts, waits for health); the guards in `internal/server` — Host allowlist, Origin,
  `Tailscale-User-Login` equality on every route except `/healthz` (exempt from Host, Origin and identity)
  and `/api/ingest` (service bearer token, allowlisted Host, absent Origin accepted, mismatched refused); the
  security headers from G13 (`Content-Security-Policy` served by the Go server: `default-src 'self'`,
  `script-src 'self'` plus the SvelteKit build hashes and no `'unsafe-inline'` script, `img-src 'self'
  blob: data:`, `connect-src 'self'` in production with dev-only ws, `frame-ancestors 'none'`, `object-src
  'none'`, `base-uri 'self'`, `form-action 'self'`; `X-Content-Type-Options: nosniff`;
  `Referrer-Policy: no-referrer`; `style-src` settled by test at S4); shell cache headers (`no-cache` +
  validator on the shell; `/_app/immutable/*` immutable); `ink healthcheck` and a minimal `ink snapshot`
  (succeeds as a no-op while there is no database, becomes `VACUUM INTO` at S3); `.github/workflows/ci.yml`
  (go + web + guard jobs copied from Sepia, trimmed to what exists, with ESLint/Prettier/Vitest tooling and
  `STACK.md` rows; pi-review is already installed); `internal/archtest` initial invariant tests;
  `scripts/guard.sh` expanded (embed placeholder, no committed build output, exit only under cmd, STACK/import
  check, fuzz seeds, no live provider in tests, pinned actions) and the CI `guard` job runs gitleaks;
  `make check-fast` for the pre-commit hook; docs: `docs/INSTALL.md` skeleton.
- **Done when**: `docker compose up -d` on the laptop serves `/` and `/healthz` on loopback; requests to
  `/api/*` other than `/api/ingest` without the identity header → 403, with it + matching Host → passes
  guards, with a foreign Origin → 403; `/api/ingest` skips the identity header, passes with an allowlisted Host
  and absent Origin, and refuses a mismatched Origin with 403; `/healthz` answers with none of the
  identity/Origin headers and passes any Host; the shell response carries the CSP, no-inline-script policy
  and cache headers; `make check` and CI green; guards have happy/bad/sad tests and a fuzz target for the
  header validators; `ink healthcheck` hits loopback and `ink snapshot` is a tested no-op; `docker compose
  config` shows both memory caps and no `build:` key.
- **Gates**: none expected. (The container binding `0.0.0.0:8080` inside the bridge namespace is not the
  host-interface trap — the published port is loopback-only.)

### S9 — Release cycle, Meridian, homelab

- **Lands**: `.github/workflows/docker-publish.yml` copied from Sepia's shape (runs on green `main`,
  version `r<commit count>.<short sha>` as the ldflag, the image label and the index annotation the watcher
  reads; multi-arch `linux/amd64,linux/arm64`; SBOM and provenance; Trivy on the arm64 image; `:latest` moved
  only after the scan passes); `deploy/watcher/update.sh` + `ink-update.path/.service`, `ink-tick.timer`
  + `ink-tick.service` and `deploy/watcher/test.sh` copied from Warbler's shape (digest-only targets, flock,
  atomic signals, `json_escape`, bounded idle check through the authenticated `GET /api/busy`, snapshot, pin,
  pull, recreate, health poll, rollback, result on every path); the path unit triggers `ink-update-signal.service`
  (`--signals`, a no-op without a signal file) so a deletion event never becomes a bare update start; the busy
  check is behind the identity lock and the watcher sends `Tailscale-User-Login` from `.env`, so it is not an
  exempt route (D49, D51, D52); `docs/UPDATE.md`
  and the fleshed-out `docs/INSTALL.md`, including
  `tailscale serve --https=8902 http://127.0.0.1:8902` (trap 7); **file the Meridian planning issue**; install
  on the potato through `deploy/install.sh`; `deploy/meridian/*` from the snippets in `homelab/docs/ink.md`
  (everyday section, build-stamp vital, control target, observed watcher unit); the homelab README service
  entry, Quick Access row, port-map row (stop saying reserved), backup row and changelog entry;
  `homelab/docs/ink.md` moved from "planned" to live with the measured memory baseline, `mem_limit`/`memswap_limit`
  and known gaps; `service-healthcheck.sh` (`check_docker_health ink` + `check_http`). The app's own update
  screen (requested / check / result / heartbeat / "the updater is not installed") is **not here** — the empty
  shell has no settings screen yet; it lands with the shell in S4. Also here: `.github/workflows/ci.yml`
  brought up to the full house job set in `docs/CI.md`, adding each job as its target exists — `nocgo`,
  `coverage` (with `cmd/covercheck` and `internal/covercheck`), `deps` and `codeql` now, `drift` and `e2e` when
  there is generated code and a browser suite to run (S4 onwards), plus the watcher shell tests in `go`.
  `fuzz-smoke` was already wired in S1 with the header validators. The job table in `docs/CI.md` says which
  slice adds which.
- **Done when**: a real commit on `main` publishes an image; the watcher installs it; a deliberately broken
  image fails health and rolls back with the snapshot restored; `result` is valid JSON on every path; the tile
  is green with the build stamp, all four buttons work, the audit log has a receipt; the post-boot check
  passes; the measured memory baseline and both caps are recorded in `homelab/docs/ink.md`; opening the
  tailnet URL from the Mac and the phone shows the shell.
- **Gates**: the Meridian planning issue, the R2 bucket and the tile are hers; touching the box is hers.

## Phase 2 — The engine

### X1 — Sync spike (timeboxed, ~1 day)

- **Goal**: prove D2 end to end before anything depends on it. Promote what survives; write up what was
  measured in `docs/spikes/sync.md`; no UI, no editors.
- **Lands**: `internal/sync` pure core (push/pull/conflict/cursor/idempotency over a minimal in-process
  store with the §3 tables it needs); `web/src/lib/sync` core (outbox, replica interface, `merge3`,
  transport interface); tests.
- **Done when** the five scenarios in `docs/TESTING.md` "X1 acceptance" pass, the extra scenarios from review
  gaps G11 (a conflict on one path does not block another path), G5 (`note.append` and create-if-absent for
  today's note) and G12 (an instance epoch in every response, so a restored server is detected without a
  destructive resync) pass, and the property test (random accepted interleavings on N replicas converge to
  identical heads, no accepted content ever lost) is green. The spike report lists what was slower or harder
  than the plan and what it means.
- **Gates**: G5, G11 and G12 are decided and appended as decisions before the spike freezes the contract.
  This is the slice that de-risks the rest.
- **Landed 2026-12-20** (D56–D59): the report is `docs/spikes/sync.md`; the cores are `internal/sync` and
  `web/src/lib/sync`.

### S3 — Data layer

- **Lands**: `internal/store` full schema/migrations `0001`, single writer + reader pool, FTS5 confirmed
  (`modernc.org/sqlite` `sqlite_fts5` build tag recorded in `STACK.md`, Makefile and CI), `internal/vault`
  (path validation, atomic write, markdown parse, fs watcher via `fsnotify` — its own `STACK.md` row),
  `internal/sync` promoted and wired to the real store, `internal/server` real push/pull/blob/notes routes,
  CLI: `snapshot` (real `VACUUM INTO`, replacing the S1 no-op), `doctor` (binding, data dir writable, `.env`
  mode/owner via the read-only mount, db mode, backup heartbeat — exits non-zero with an actionable sentence
  naming each check), `reindex` (rebuild index from the vault without minting versions). Version retention
  (D61, G14: coalescing consecutive same-device updates) and the path edge cases (D62, G16: NFC, case-fold
  collisions, invalid UTF-8) were settled before the schema froze.
- **Done when**: a `.md` dropped into the vault is indexed and versioned `fs` within 1 s; the push/pull path
  persists versions + `sync_log` in one transaction; deleting `ink.db` and running `reindex` restores
  identical notes/links/tags/FTS and heads on a seeded vault; the app's own writes do not echo back as `fs`
  versions (hash compare); migration test and FTS5 query test exist; path validation fuzz target with seeds
  passes; `doctor` names each check on the box.
- **Gate**: schema is append-only from here.

## Phase 3 — A place to write

### S4 — Editor and shell

- **Lands**: the existing `mockups/` are the UI spec: update them first if needed and make every frame a
  named Playwright state (editor, reading, note list slide-over, backlinks strip, quick capture, slip box,
  search, conflict, graph, settings); `web/src/lib/editor` — CM6 live preview extensions for headings,
  emphasis, inline code, links, images (remote images blocked until clicked, G13), task checkboxes
  (interactive), tables, frontmatter properties, highlights, callouts, math (KaTeX, `trust: false`), fenced
  code highlighting, Mermaid widget (lazy, `securityLevel: 'strict'`), wikilink/embed display; Reading mode
  renderer (sanitised, G13); tokens in `web/src/app.css` (dark estate palette); note open/save through the
  sync client (debounced ~500 ms, local replica + outbox); writing-first shell (slim rail, slide-over note
  list, backlinks footer strip); the settings screen shell, including the update screen (S9's contract:
  requested / check / result / heartbeat) that names its own build; the note title rule (G22) and the D35
  frontmatter rule (unknown keys preserved, automatic rewrites are versions); Testing Library, Playwright
  and axe setup with STACK rows; visible-control walker test (D31) and responsive boundary checks.
- **Done when**: editing round-trips byte-for-byte except explicit frontmatter edits or the settled D35
  automatic action (property test on a markdown corpus); every extra renders in Playwright; Reading mode
  toggles; phone and laptop layouts both reachable (walker test) and axe-clean; 44 px targets, focus rings,
  reduced motion, breakpoint and one-pixel-under checks; `make check` + web checks green; the update screen
  reads the watcher's files and shows the last result on the deployed app; the shell names its build.
- **Gates**: mockups approved by her before UI code; her input on the rail icon set; the G6 vault link audit,
  G13 remote-image/log rules and the D35 frontmatter rule settled before renderers finalise.

### S4b — Note menu: rename and delete (D70)

- **Lands**: the header title edits in place (title is the filename, G22) and the ⋯ menu carries Rename and
  Delete; Rename queues `note.move` (same folder, NFC title) and the server rewrites incoming basename-only
  wikilinks in other live notes in the same transaction and log, one version per touched note attributed to
  the reserved device `rename` (G20, D72), only where the new basename still resolves to the moved note
  (D73); case-only renames and tombstoned destinations (including case-only onto a tombstone) work; Delete confirms
  once in a dialog, tombstones via `note.delete`, and the toast's Undo re-creates the note at the same path.
- **Done when**: rename moves the note and its title in the list, rewrites incoming basename links and
  leaves code/path links/self-links alone; case-only rename succeeds; empty, path-like and taken titles are
  refused inline; delete confirms once, the note is gone on the server after push, and Undo restores its
  words; axe, walker and responsive checks stay green on desktop and phone; `make check` green.
- **Gates**: none; D70 settled the calls and the title-tap/menu + small-dialog taste was chosen 2026-12-21.

### S6a — Daily notes, capture and the slip box

- **Lands**: daily notes at `Journal/YYYY/YYYY-MM-DD.md` (D42, D75: `timezone` + `day_start` in
  `_ink/settings.md`, defaults `America/New_York` / midnight); `GET /api/today` computed server-side from
  the settings and an injected clock (`time/tzdata` embedded); `create_if_absent` and `note.append` (G5)
  so two devices capturing the same day do not collide; the Today screen as drawn in the mockups (day
  pager, Captured today card, month calendar with dots, live-preview body editor, file created on first
  write); quick capture composer sheet (`+` on rail and tab bar, desktop `n`, `Cmd/Ctrl+Enter` sends)
  with the note-first shape (D22, D40, D74): today's note `- HH:MM <text>` append, a new fleeting note in
  `Inbox/` tagged `fleeting`, or a new note in a chosen folder (picker starts at Inbox each time); the
  destination remembered per device and the also-log toggle off each open; the slip box screen listing
  fleeting notes with open, Move to folder, Let it go (to `Archive/`) and Send to slip box in the note
  menu (D75); Settings > Daily notes edits the day start and home zone; the minimal `online` sync retry
  so an offline capture lands on sync; `_ink/` hidden from `/api/notes`.
- **Done when**: the daily note is created once, on first write, and not on read-only visits; the composer
  sheet appends offline (queued in the outbox) and lands on sync; a note captured on one device while
  another device edits the same day does not conflict (append path); the slip box moves a note into a folder
  without duplicating it and sends it back; the day boundary is tested at the spring and autumn clock
  changes and a zone change with an existing note; axe green.
- **Gates**: none left; the mockups were looked at and D74/D75 settled the calls (Q&A round 12).

### S8a — Replica core, offline shell and conflicts

- **Lands**: the `web/src/lib/sync` client wired to the real transport (typed fetch client in
  `web/src/lib/api/`), the IndexedDB replica and outbox behind `web/src/lib/store/` (one module owns the
  database name, version and migrations; version 2 adds `blobs` with a migration test), the sync triggers
  (startup, `online`, `visibilitychange`, debounced after a write, every 30 s while visible), one flusher per
  origin via Web Locks; the conflict/merge UI (base / ours / theirs, keep mine / keep theirs / merge,
  deleted-on-device flow, delete and move conflicts, one-tap merge when hunks do not overlap, G7, sync
  status chip); the service worker (precache build shell only, versioned with the build, **never** `/api/*`,
  `/healthz`, note content or blobs) and its shell-only cache test; the staleness/reload banner (G10:
  `X-Ink-Build` on every `/api/*` response and the shell stamped with its build, an old shell names its
  build). The manifest and icons landed early (D55, `pwa.test.ts`), and the S1 shell cache header tests
  (`no-cache` + validator; `/_app/immutable/*` immutable) were pinned then too; S8a keeps them green.
- **Done when**: the PWA installs on the Mac and the installed app shows a new build after a merge to
  `main`; a note written offline survives reload and syncs on reconnect; two devices editing the same note
  get the three-way view and every resolution keeps both versions; the SW cache test pins both halves (shell
  precached, no content cached); the header test is green; axe green.
- **Gates**: none left; D77 settled the conflict view (as drawn, one-tap clean merge, "Keep theirs" with the history hint) and the icon master direction landed early (D55).
- **Landed 2026-12-21** (D78): the header and stamped shell, the worker and its tests, the loop and lock,
  the conflict screen and banner, the replica v2 migration, and the offline/conflict Playwright specs
  across Chromium and WebKit.

## Phase 4 — On the phone

### S8b — On the phone: install, medium cache, history and export

- **Lands**: Home Screen install on the iPhone (safe-area, 44 px targets, the sheet opening first, cold start
  from the shell with no network wait); the per-device replica sizing (D39, D44): the phone's medium default
  (whole title and path index, today, recents, bookmarks, pinned, bodies of the last 200 opened notes or a
  size cap, LRU eviction, outbox and today never evicted), bodies fetched with `POST /api/contents/batch`,
  attachments never bulk-downloaded; `navigator.storage.persist()` on first run with the result shown in
  settings and an old-outbox warning (G4); blob sync (upload by hash, fetch on demand into IndexedDB, never
  the HTTP cache); the version history and trash screens (G3: restore writes a new version, no permanent
  delete); export-all zip from the replica (G8); gzip on compressible API responses and the shell (D44: never
  blobs, `Vary: Accept-Encoding`, ETag of the identity bytes); the sync engine never assumes a device holds
  a given note (D39); the offline Playwright suite in WebKit and Chromium (offline write → reload →
  reconnect → sync → no lost words); the device-side index decision from G1 recorded (because search and
  backlinks read it next).
- **Done when**: the offline Playwright suite is green in both browsers; the SW cache test still pins both
  halves; cold start on the phone goes straight to capture without waiting on the network; writing with no
  signal and syncing when back loses nothing; export produces a readable zip; history restores a version as
  a new one; axe green.
- **Gates**: the cache cap numbers measured before locking them (D44: bytes of the `.md` files only, largest
  note, 200 typical opens, first-sync time with and without the batch endpoint — numbers only in the repo).
- **Landed 2026-12-22** (D79–D81): the D80 numbers (14.1 MB of markdown in 2,110 notes, largest 149,816 B,
  200 typical opens ~784 KB, first sync 0.34–0.73 s one body at a time vs 0.11–0.12 s batched) lock the
  medium cap at 200 notes or 8 MiB; the G1 device index is in-tree TS; replica v3, gzip, persist(), the
  capture-first cold start, history and trash screens, export-all zip, the first-sync screen and the
  offline/phone/firstsync/export/history/trash Playwright specs across Chromium and WebKit.

## Phase 5 — Your vault, and keeping it safe — `v0.1.0`

### S10 — Backups (before the import)

- **Lands**: `ink snapshot` (VACUUM INTO) wired into `ink-backup.service` + `.timer` (nightly,
  jittered); vault tar + DB snapshot → encrypted rclone → R2 `ink-backups` (bucket + scoped token created
  by her); integrity check; prune 30; read-back compare; the restore runbook in `docs/INSTALL.md`, including
  the G12 epoch check (a restored server makes clients diff and re-push, never wipe); the backup line in the
  Meridian tile and the homelab service doc; the password kept off the potato.
- **Done when**: a restore drill into an empty directory matches counts and hashes; the job has run once and
  the tile shows its heartbeat; a restore with a client that has a newer cursor re-pushes the newer notes
  instead of losing them.
- **Gates**: bucket/remote creation and the token are hers.
- **Changed 2026-12-25** (D102, before the attachments pass): the bundle is `ink.db` + `vault/` only; 30
  bundles roll in `data/backups/` on the potato; R2 keeps the latest bundle and the blob store copied once
  by content hash (never synced or deleted), the blob listing checked and the bundle read back before the
  older remote bundle is deleted.

### S3b — Import, and the cutover

- **Lands**: `internal/importer`, `ink import --from <dir> [--mode notes|attachments] [--apply]` (dry-run
  by default, prints counts + collisions + unresolved links + dataview block count); **test folder first**
  (the AmberSync Test Vault, 1 note, then a small real folder copy) before the real vault; then the
  AutumnsGarden **markdown-only pass** — `.obsidian/` and `thumbnails/` never imported, folders and
  frontmatter verbatim, dataview blocks left as fences; path edge cases named and reported (G16: NFC,
  case collisions); the cutover runbook in `docs/INSTALL.md` (G17: freeze Obsidian, final import, point the
  Mac and the phone at Inky Letters, keep Obsidian read-only until the first backup after cutover); `v0.1.0` tag
  and release notes.
- **Done when**: the test folder imports byte-identically (frontmatter + body); the real pass reconciles its
  count against a dry-run count of `.md` files (2,110), sample notes are byte-identical, no `.obsidian/` or
  `thumbnails/` path exists in the index, link/backlink counts are recorded, a second run is a no-op (adds no
  versions), and a dry run writes nothing; the cutover has happened and she is writing in Inky Letters daily;
  `v0.1.0` is tagged on a green `main` with release notes saying what it does not do yet.
- **Gates**: run the real vault pass only after the test folder is checked with her; the cutover day is hers;
  the first backup after cutover has run before Obsidian is retired.
- **Landed 2026-12-24** (D97): `internal/importer` (pure `Scan`/`Build`/`Plan` + `Apply`), including hidden-tree
  and `thumbnails/` skipping, NFC mapping reported as renames, source and existing collision blocking,
  invalid/over-size reporting, unresolved link split note/attachment, dataview block count and a path
  mapping fuzz target (dataview and dataviewjs fences counted); `ink import` flags, report, apply loop through `ApplyLocal` with device `import`,
  exit codes and CLI tests; coverage floor 90% for `internal/importer`; cutover runbook in
  `docs/INSTALL.md`. The test-folder check with her, the small real folder copy, the real pass and the
  `v0.1.0` tag follow the gates above.

## Phase 6 — The good parts — `v1.0.0`

### S5 — Links, backlinks, tags

- **Lands**: wikilink/embed/mdlink/tag parser in `internal/vault` (code-fence and inline-code exclusion,
  frontmatter aware) with fuzz seeds; resolution rule as in §3; index writers; the link syntax the old vault
  already uses (G6: `[[Note#Heading]]`, `[[Note^block]]`, `![[img.png|300]]`, frontmatter `aliases:` as link
  targets, frontmatter `tags:` counted as tags); backlinks panel + tag list and tag filter UI; the `[[` /
  `![[` picker — a mini command-palette overlay under the cursor: typing `[[` opens it, typed text filters
  notes by FTS5 search (`GET /api/search`, body text included) plus title/path match from the replica, and
  `![[` also matches attachments by filename; Enter inserts the link or embed (aliases preserved), arrows
  move, Escape closes without touching the editor; a `Create note "name"` row when the typed name matches
  no note creates and links it; `#` tag autocomplete stays; embed transclusion rendering; tapping a
  dangling `[[Note]]` (Reading mode or a live-preview link) creates and opens the note once, through the
  normal write path, offline-safe via the outbox; generalises the move/rename basename-only link rewrite
  that landed with S4b (one version per touched note, recorded in the log, attributed to `rename` per G20)
  to the full link syntax and resolution ranking; device-side link/tag index from the replica (G1) with
  shared conformance fixtures the Go and TS parsers both pass.
- **Done when**: resolution table tests + parser fuzz green; backlinks match the index on the real vault;
  rename produces the expected versions and the graph stays consistent; tags exclude code; backlinks work
  offline on a note written offline; the `[[`/`![[` picker lists FTS5 matches as you type, inserts the
  chosen note or attachment, offers create-new when nothing matches, is fully keyboard-operable, and
  never traps the editor; tapping a dangling link creates and opens its note exactly once (including
  offline); Playwright states green.
- **Landed 2026-12-24** (D89, D90): migration `0002` (`note_aliases`) and the in-memory `LinkResolver`
  with shared Go/TS conformance fixtures (parse, tags, aliases, resolve, rewrite); incremental link
  resolution and general move/rename rewriting (wikilinks, embeds and internal markdown links); device
  link index sync (`GET /api/index/links`, replica v4 `links` store, local writes parsed in the same
  transaction) with offline backlinks/links out; the `[[`/`![[` picker (local title/path + FTS5 body
  search, attachment filenames for `![[`, create-new for `[[`, keyboard/touch/ARIA, viewport clamped),
  `#` tag autocomplete, dangling-link visual affordance and tap-to-create in both modes, Reading-mode
  `![[Note]]` transclusion with cycle/unheld guards and a live-preview embed card, heading anchors,
  and the Drawer tag filter. 15 new Playwright cases across Chromium, WebKit and the phone (axe clean);
  Go parser/store/sync tests and Vitest cover the rest.

### S6b — Search, quick switcher, command palette

- **Lands**: FTS5 query + snippets, search UI (desktop shortcut, slide-over), folder and tag filters; match
  on the device from the replica so search works offline (G1); the quick switcher (Cmd/Ctrl+K: notes by
  fuzzy title plus commands, G2) and the command palette; the capture sheet's command mode; the
  device-side search index also backs the S5 `[[`/`![[` picker offline and shares its ranking with search;
  the embedding-index decision recorded if suggestions are still in scope (PLAN remaining question 6).
- **Done when**: search results and snippets correct with a seeded vault, online and offline, and an
  offline-created note is findable before it syncs; the `[[` picker gives the same matches offline as
  online; switcher and palette reach every screen from the keyboard; Playwright states green; axe green.
- **Landed 2026-12-24, PR 1** (D98, D99): `web/src/lib/app/search.ts` (in-tree device index, `tag:`/`path:`
  operators, ranking, marked snippets, body matches wired into the `[[`/`![[` picker's local path so
  offline gives the same matches as online for the bodies a device holds), `commands.ts` (the registry,
  pins and recents per device) and `switcher.ts` (fuzzy titles); the Search screen replacing the
  placeholder, the switcher and command palette overlay (Cmd/Ctrl+K, Cmd/Ctrl+Shift+P, a leading `>`,
  capture-phase keys), the capture sheet's `/` command mode (empty-sheet only, slash text never saved as a
  draft), the phone handle and held `+`, More's palette row, and Settings > Shortcuts. The index refreshes
  after every replica mutation, so an offline rename is searchable at its new title at once. Vitest and
  Playwright across Chromium, WebKit and the phone, axe and walker green. PR 2, the meaning index
  (embeddings through Nova's `embed` contract on OpenRouter, `ink embed`, `/api/related` and Related by
  meaning in Search), follows.
- **Landed 2026-12-24, PR 2** (D100): `internal/meaning` (chunk, hash, cosine, vector encode, `FuzzChunk`),
  `internal/embedder` over Nova's `embed`/`embed/openrouter` (v0.5.0, STACK row), migration
  `0003_embeddings` and the store queries, `internal/embedjob`, `ink embed [-data DIR] [-env FILE]
  [-model ID] [-apply]` (dry run by default, counts only), `GET /api/related` and Related by meaning under
  the search results (anchored on the top word hit, hidden offline or with no index). **Done 2026-12-25**:
  deployed `r265.45c07ff`; the real backfill ran on the box through the boundary in `homelab/docs/ink.md`
  (7,419 chunks, 1,185 notes, 62 calls, $0.0130; rerun a no-op).

### S7 — Graph

- **Lands**: `web/src/lib/graph` d3-force layout shared by the full graph and a note's local graph;
  deterministic node order (sorted by path); weaker/longer edges across folders (Polaris's lesson: same-
  folder strength 0.6 / distance 70, cross-folder 0.15 / 170, charge −90, collide 26, 300 ticks); full graph
  page with pan/zoom, click-to-open, search/filter; local note graph (1-hop).
- **Done when**: same input → identical coordinates (snapshot test); layout of the real vault within the
  agreed budget (measure and record — e.g. under 500 ms for ~2,100 nodes); `/api/graph` shape test; an
  accessible list fallback for the canvas; axe green.
- **Gates**: graph look/feel mockup approved before code.

### S3c — Attachments pass

- **Lands**: the AutumnsGarden attachments pass (`ink import --mode attachments`) under the size and type
  rules (G15, settled D101: 64 MiB cap, four image types plus `audio/mp4`; what is over the limit is
  reported by type, never silently dropped); the mirrored path layout; images and audio shown inline in
  notes from the replica on demand.
- **Done when**: the dry run lists files over the limit by type; the pass imports what fits, sample images
  render inline, a second run is a no-op; the vault's blob total is recorded.
- **Gates**: the size/type plan and attachment path layout (what happens to over-limit files, G15) are hers
  before the real pass.
- **Landed 2026-12-25** (D101): `sync.MaxBlobBytes` 64 MiB and `audio/mp4`; `ink import -mode attachments`
  (dry run reads the live file index read-only; scans non-markdown with the notes skip rules, mirrored
  vault paths, reports by type what would import, what is already identical, over the limit or
  unsupported, collisions and invalid names; `-apply` stores bytes by hash and registers each path
  through the log as device `import`, rerun a no-op); `store.LiveFilesReadOnly` and
  `Engine.ApplyLocalBlob`; inline images and audio in Reading mode and the live-preview editor from the
  replica on demand (replica blobs stored as `{type, bytes}` records because WebKit refuses Blobs in
  IndexedDB); `make check`, Vitest and the `attachments` Playwright spec green on Chromium, WebKit and
  the phone. **The real pass ran 2026-12-25 on the box** (after the `r286.d24f368` deploy and her go): dry
  run over `~/ink-import-stage` (1,356 to import, 1,674.6 MiB; 4 unsupported, 0 over the cap, 0 collisions),
  then `-apply` — 1,356 attachments written, 1,335 blobs, 1,732,553,542 bytes, rerun a no-op, dangling
  attachment targets 1,267 → 79; the nightly backup ran right after and seeded R2's `blobs/` (1,335).

### R — Release `v1.0.0`

- `v1.0.0` tag on a green `main`, GitHub release notes saying what it does and does not, image digest named,
  homelab changelog line, service doc status moved to production, the four drills re-run (`/healthz`, the
  tile, an update, a restore).

## Phase 7 — Later

### S11 — AI: ask your notes (optional, open-ended)

- **Lands**: `POST /api/ask` retrieve top-k → OpenRouter (nova `decide`, model approved by her at the time)
  → answer with `[[note]]` citations; an ask panel in the UI; boundary and provider written in the service
  doc; an operator-run `make eval` against a fixture corpus. The embeddings this slice retrieves over are
  already built (S6b, D100: chunk ≈ 500 tokens with overlap, vectors in SQLite, brute-force cosine in Go,
  `ink embed` backfill, `GET /api/related`) — via OpenRouter through Nova's `embed` contract, model
  `perplexity/pplx-embed-v1-0.6b`, not the Ollama line this plan first assumed.
- **Done when**: fake-world tests for retrieval/citations; boundary documented in `homelab/docs/ink.md`;
  no model in tests or CI; one real eval run recorded.
- **Gates**: she approves provider/model/feature scope at scheduling; the boundary is written before the
  first outbound call. The embedding index may ship before "ask your notes" if link suggestions, related
  notes or slip-box triage want it (D23); it needs her approval of the model and a `STACK.md` row first.

### S12 — Ingest API

- **Lands**: `POST /api/ingest` per §4 with per-service tokens in `~/ink/.env` (names never values);
  canonical path convention (`services/<service>/<slug>.md` by default, explicit `path` accepted; apps that
  follow `docs/EXPORT.md` (D41) use its paths instead: `Literature/<App>/` and `Saved/<kind-slug>/`);
  attribution `ingest:<service>`; overwrite semantics (the service owns its path); a `curl` example and a
  short integration doc per wired service; wire whichever of Sepia, pixelsort-go, Harbor, Outpost she
  picks first; the boundary written in the service doc before the first ingest from another app.
- **Done when**: happy/bad/sad tests (valid token → note appears on the sync cursor; wrong/absent token →
  401; unknown service → 403; oversize → 413; invalid path → 400); tokens absent from logs and errors; a
  real `curl` from the potato lands a note visible through sync.
- **Gates**: token storage and rotation (env vs database) settled before code; the service doc boundary written
  before the first ingest from another app.

### S12b — Capture door

- **Lands**: Inky Letters' own Cloudflare Worker (separate from Harbor's, D40) with an append-only queue and
  hashed, revocable, per-token rate limits; server-side poll over the tailnet delivering items through the
  single write path as `note.create` into `Inbox/` (D38, D40); the iOS Shortcut; the boundary written in
  the service doc first (D45: the Worker holds only captured text until acknowledgement, expires
  unacknowledged items, has no read path, size-caps each item, logs no content, never sees the vault); a
  hand-written fake behind an interface for tests; a `STACK.md` row if the Worker takes any dependency.
- **Done when**: an item posted by the Shortcut lands in `Inbox/` and appears in the slip box; a bad or
  revoked token fails loudly in the Shortcut; no live Worker in tests or CI; the boundary is documented.
- **Gates**: the Worker, its tokens and the separate-queue choice are hers before the first call; token
  storage (hash only, revocable) settled with S12.

### S13 — Desktop app (later, out of v1)

- **Lands**: a small sync agent (D36) that owns a real local folder of `.md` files and syncs against the same
  API, passing the shared sync fixtures the TS client passes; a native SwiftUI app is the later target.
  Edits made in the folder while the agent was not running become normal changes on the next start.
- **Landed 2026-12-26 (early mirror, D104)**: `internal/agent` + `cmd/inkagent` mirror `~/InkVault` in two
  ways (notes only) over the sync API; `mac/InkySync` is a menu-bar wrapper (icon + status text, Sync now,
  Open folder, Pause, Start at login, Quit) bundling the agent, installed to `~/Applications`. Conflicts
  keep both sides as conflict copies. Still open: shared TS sync fixtures, attachments mirroring, and the
  native SwiftUI app.
- **Gate**: agent language and menu-bar item are hers (settled D104: Go + AppKit menu bar). Do not start
  before v1 ships; the mirror is the temporary exception for CameraSync's transcripts.

# Margio

**A note-taking editor with only the good parts.** Plain markdown files you own, a writing surface that
renders formatting in place, links that know who links back, instant search, tags, daily notes, and a
force-directed graph of how notes connect. Everything else — the plugin marketplace, the theme SDK, the
configuration project — is deliberately left out.

The name is a blend of **Folio** (a leaf of a book) and **Margins** (where the notes go), settled 2026-12-18.

**Status:** planning + stage-0 skeleton (2026-12-18). No feature code yet; S0 landed. This file is the source of truth
for **what** and **why**; if another doc disagrees, this one wins and the other doc is wrong.

## What it is for

One person: Autumn. Devices: a MacBook Air, an iPhone (installed to the Home Screen via `tailscale serve`),
and later a Mac mini. The vault lives on Le Potato (`~/Margio/data/vault`, a directory of `.md` files) and
is served on the tailnet; every device keeps a full offline replica so writing works with no connection.

The job to be done: think in notes. Write quickly, link freely, find anything by search or by graph, and
never lose a word to a sync bug. It is not a wiki for a team, not a second brain with databases, not a
publishing platform.

## The good parts, and the parts we leave out

**In, day one (decided 2026-12-18):**

- Markdown files, plain on disk. The vault is a directory; any other tool can read or write it.
- A CodeMirror 6 **Live Preview** editor: the document is plain markdown, rendered in place, syntax markers
  appear on the active line.
- Wikilinks `[[Note]]` (plus aliases `[[Note|label]]`) and a backlinks panel on every note.
- Tags, nested (`#writing/essays`) or inline, parsed from markdown.
- Full-text search over the vault.
- Daily notes: one note per day, quick capture that lands in today's note.
- A force-directed graph (d3-force), the Polaris constellation approach.

**Deliberately out:**

- A plugin system, themes, CSS snippets, a community marketplace.
- Databases / Bases views, Dataview queries, canvases, whiteboards.
- Real-time co-editing, accounts, sharing, publishing.
- Anyone else's vault: this is a single-user tool.

**Later slices, only if wanted:**

- AI in the flow (ask your notes, summarise, suggest links) — provider TBD, house pattern is OpenRouter.
- Writing docs into the vault from other services (Sepia, pixelsort-go, Harbor, Outpost).
- A desktop app (Tauri-shaped) that owns a real local folder; the web PWA comes first and the sync engine is
  the same.

## Architecture, in one page

```
SvelteKit PWA (static, embedded)         Go binary on Le Potato            ~/Margio/data/
  CodeMirror 6 live preview  ◄──►  net/http API + WebSocket  ◄──►  vault/*.md  (the truth)
  local replica: IndexedDB             sync engine                  margio.db  (SQLite: index,
  outbox queue                         vault index, FTS5                        versions, sync log)
  service worker shell                 fs watcher                               backups/)
```

- **One Go binary**, SvelteKit built with `adapter-static` and embedded (`go:embed`). No Node at runtime.
  `CGO_ENABLED=0`, SQLite via `modernc.org/sqlite`. The same house shape as every other service on the box.
- **The vault is the truth.** A directory of `.md` files in `~/Margio/data/vault`. The SQLite database is a
  rebuildable index plus the sync history; deleting it and reindexing the directory must lose nothing but
  history. Files written by other tools (or by hand) are picked up by a filesystem watcher and become a
  version attributed to `fs`.
- **The sync engine is the hard part, so it is proved first.** Server-authoritative append-only version log
  (D2): the server is the single writer; every save is an immutable version addressed by content hash;
  clients pull "everything since cursor N" and push edits with the version they started from. Offline, the
  client writes to IndexedDB and an outbox in one transaction. Conflicts are shown, never silently merged.

### Sync engine (D2) — the shape

Tables (sketch; the final schema lands with the data layer slice):

| Table | What it holds |
|---|---|
| `notes` | one row per note: id, path, head hash, created/updated, deleted flag |
| `versions` | append-only: id, note id, content hash, bytes (or blob), ts, device, parent hash |
| `sync_log` | `seq INTEGER PRIMARY KEY AUTOINCREMENT` — one row per accepted change, a monotonic cursor |
| `devices` | device id, name, last seen, highest applied mutation id |
| `mutations` | idempotency: (device id, mutation id) → result, so a lost response is a harmless replay |

The rest of the contract:

- **Push**: `POST /api/sync/push` with a batch of outbox entries `{device, mutation_id, note path, base_hash,
  content, kind: create|update|delete|rename}`.
  - If the note's `head_hash` equals `base_hash` → accept: store a new version, append to `sync_log`, return
    the new seq + head hash.
  - If it does not match → `409` conflict; nothing is overwritten. Return the server's current version so the
    client can show base / ours / theirs side-by-side. The client's queued edit stays in the outbox as
    `conflict` until the person resolves it. Resolution: keep mine, keep theirs, or merge.
  - The merge action runs a real **three-way diff against the base version** (which lives in `versions`:
    base, head and incoming are all known to the server) and writes the result as a new version — never as a
    silent auto-merge.
- **Pull**: `GET /api/sync/since?seq=N` → changes after N (note path, head hash, deleted, ts, device). Content
  is fetched by hash. A client behind the tombstone horizon does a full resync.
- **Idempotency**: every outbox entry has a client-generated mutation id; the server stores the highest
  applied per device, so retrying after a lost response is safe.
- **Push before pull** in the sync loop, so the pull reflects our own accepted writes and the outbox drains
  in the same step.
- **Offline client**: one IndexedDB transaction writes the note content + the outbox entry. FIFO outbox; one
  flusher per origin via Web Locks; flush on startup, `online`, and visibility change (Background Sync is
  Chromium-only, so it is an optimisation, not the path). The service worker precaches only the shell —
  never note content into the HTTP cache.
- **Deleted/renamed notes** are entries in the log too (tombstone + move), so the same cursor covers them.
- **Attachments** are a later slice; images will be content-addressed blobs with the same cursor.

Why not the alternatives (full reasons in `docs/RESEARCH.md` §3 and `docs/DECISIONS.md` D2):

- **Client-side three-way diff + snapshot** (what AmberSync built): the snapshot is a second source of truth
  that can be lost or drift (iOS eviction, reinstall, two tabs), it re-hashes the whole vault on the phone
  every cycle, and it decides in N places. The server-log design keeps the same information — base, head,
  incoming — with an authoritative base.
- **CRDTs (Yjs/Loro/Automerge)**: they keep all concurrent edits, but "conflict-free is not intent
  preserving", tombstones grow with edit history, markdown round-tripping becomes ours to own, and for one
  person on two devices the benefit is small next to the complexity.
- **Git as the engine**: great history, awkward for a phone PWA and offline queueing.

### Editor, search, graph

- **CodeMirror 6 + live-preview decorations**: headings, emphasis, inline code, links, images, task lists
  render in place; markers reveal on the active line; raw markdown stays the source of truth so copy/save
  round-trips byte-for-byte. Reading mode is the same surface locked read-only.
- **Search**: SQLite FTS5 over note bodies (verify `modernc.org/sqlite`'s `sqlite_fts5` build tag in the data
  layer slice), plus title/path/tag filters. Rebuildable if the index is dropped.
- **Graph**: d3-force (`forceSimulation`, `forceLink`, `forceManyBody`, `forceCollide`), borrowing Polaris's
  `constellationLayout.ts` lessons: deterministic node order (sort by id), weaker/longer links for
  cross-folder or cross-tag edges so clusters don't collapse into one blob, and a shared layout function for
  the full graph and the local (per-note) graph.

### AI and integrations (later)

- AI follows the house shape: OpenRouter via nova's `decide` contract where useful, local embeddings via the
  box's Ollama (`nomic-embed-text`) for "ask your notes"; a real model only ever in an operator-run eval,
  never in CI or a test. The boundaries (which content may reach which provider) go in the service doc
  before the first call.
- Integrations use the vault's own property: anything on the tailnet that can write a `.md` file into
  `~/Margio/data/vault` is already integrated. A later slice decides whether named services get an ingest
  endpoint or just drop files.

## Exposure, identity and data

- **Port 8901** reserved 2026-12-18 (verified free on the potato). Loopback only; `tailscale serve` is the
  only way in. Compose project `~/Margio`, image `ghcr.io/autumnsgrove/margio` pinned by digest.
- **Identity lock**: Host + Origin guards as the floor. Notes are the most personal data on the box, so the
  plan is to enforce the `Tailscale-User-Login` header that `tailscale serve` adds (decided at stage 1;
  `/healthz` exempt).
- **Irreplaceable data**: `~/Margio/data/vault/` (the `.md` files) and, for history, `margio.db`. Backups:
  nightly snapshot (`VACUUM INTO` for the DB plus a tar of the vault) → its own R2 bucket, encrypted,
  pruned, restore drilled. The bucket does not exist yet (named by her, not an agent).
- **Secrets**: none required for the core app. If AI lands: `OPENROUTER_KEY` in `~/Margio/.env` (mode 0600),
  names only in docs. Public repo means synthetic notes only in fixtures, tests and CI logs.
- **Outbound calls**: none for the core. Documented as a deliberate exception when AI lands (OpenRouter).

## Intake sheet (from homelab/docs/project-start.md §4)

| Line | Answer |
|---|---|
| Name | Margio |
| One sentence | A personal markdown notebook with only the good parts — live-preview writing, links and backlinks, search, tags, daily notes and a force graph, offline-first with its own sync engine. For Autumn. |
| Homelab doc | `homelab/docs/margio.md` |
| Port | **8901** — verified free, reserved 2026-12-18; next free becomes 8902 |
| Backend | Go (house default; this is not the Rust project) |
| Frontend | SvelteKit (Svelte 5 runes, adapter-static, TS strict, pnpm); installable PWA |
| Data | `vault/*.md` = the truth; `margio.db` = index + versions + sync log (rebuildable except history) |
| Backup | Own R2 bucket `margio-backups`, nightly, 30 days; restore drill before it counts. **Bucket does not exist yet** |
| Exposure | loopback + `tailscale serve`; no exception, no Funnel, no accounts |
| Identity lock | Host+Origin floor; plan to enforce `Tailscale-User-Login` (notes are sensitive) — confirm round 2 |
| Outbound calls | none in the core; the AI slice will name OpenRouter and put the boundary in the service doc |
| Secrets | none core; `OPENROUTER_KEY` name only if AI lands, in `~/Margio/.env` 0600 |
| Models/providers | none yet; AI slice: OpenRouter (nova decide) + local Ollama `nomic-embed-text` embeddings |
| Irreversible actions in UI | Deleting a note or a version, restore-from-version. Deletes are tombstones (restorable from version history); destructive UI confirms |
| Limits | request body cap (1 MB notes, 8 MB attachments later), batch cap on sync push, deadlines on every network call, cursor page size. Exact table lands with the data layer |
| Mockups | none yet — needed before the editor slice |
| Meridian | everyday section, build stamp vital; actions restart/stop/start/update; snippets in `homelab/docs/margio.md`; issue filed at planning time |
| Installable app | manifest + icon set + service worker **yes** (offline requires the worker). Icon master: to draw |
| Post-boot check | `check_docker_health` + `check_http http://localhost:8901/healthz` |
| Cloudflare Worker | no |
| Licence | MIT |

## Build order and status

The house rule is to prove the blocking capability first. The blocking capability here is the sync engine
(two devices editing offline, reconnecting, no lost words), so the sync spike comes before any editor
polish, and the UI exists first as the thinnest thing that can write a note.

| # | Slice | Status |
|---|---|---|
| S0 | Skeleton and rules: repo, docs, Go module, `/healthz`, Makefile, SvelteKit placeholder | **done 2026-12-18** — `make check` green, `/healthz` two fields, `/` serves the embedded shell. public GitHub remote created 2026-12-18; `pi-review.json` and CI workflows to come |
| S1 | A way in: compose, Dockerfile, install, Host/Origin + identity lock, `/` serves the shell | not started |
| X1 | **Sync spike** (timeboxed): server version log + two fake clients, offline edits, conflict, lost response, crash mid-sync | not started |
| S3 | Data layer: vault dir, SQLite schema + migrations, FTS5 check, fs watcher, `snapshot`, `doctor` | not started |
| S4 | Editor: CM6 live preview, note open/save, reading mode | not started |
| S5 | Links: wikilinks, backlinks, tags, autocomplete | not started |
| S6 | Search + daily notes | not started |
| S7 | Graph: d3-force, full + local | not started |
| S8 | Offline PWA: IndexedDB replica, outbox, sync engine client, conflict/merge UI, service worker | not started |
| S9 | Update handshake + Meridian tile + homelab doc + health check | not started |
| S10 | Backups: R2 bucket, nightly timer, restore drill | not started |
| S11 | AI (ask your notes, suggest links, summarise) — optional | not started |
| S12 | Integrations: Sepia, pixelsort-go, Harbor, Outpost docs into the vault — optional | not started |
| R | Release `v1.0.0` | not started |

Each slice lands as a branch and a PR with docs in the same commit. Keep commits small and conventional.

## Open questions (Q&A round 2)

These shape the data model or the slice order; they are not details to settle at 11pm:

1. **Identity lock**: enforce `Tailscale-User-Login` on every API route (exempt `/healthz`), or Host/Origin
   only? Notes are sensitive, so enforcement is the house's stronger-option default.
2. **Vault layout**: flat (tags + links organize, Bear-like) or folders allowed/primary (Obsidian-like)? This
   shapes wikilink resolution and the graph's clustering.
3. **Importing an existing vault**: is there an Obsidian vault (or the AmberSync `files/` mirror) to bring in
   at slice one? A one-time importer would be its own slice.
4. **Attachments**: images/PDFs in notes from day one, or text-only until later?
5. **AI slice**: what should it do first (ask-your-notes / link suggestions / summarise / none yet), and is
   OpenRouter + local embeddings right?
6. **Integrations**: which services' docs flow in first, and is "write a `.md` into the vault" enough or do
   they need structure (front matter, a folder per service)?
7. **Desktop app**: Tauri later — is PWA-only acceptable for v1, and should the sync client be written as a
   plain TS module with no DOM/Svelte dependency so the desktop app can reuse it?
8. **Phone capture**: on the iPhone, should the app open straight into today's daily note / a quick capture
   box, or the note list?

## Non-goals for v1

Plugin system; themes; databases/Bases/Dataview; canvas/whiteboard; real-time collaboration; sharing and
publishing; accounts; native mobile apps (PWA first); hosting anyone else's vault.

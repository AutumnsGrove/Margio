# Margio

**A note-taking editor with only the good parts.** Plain markdown files you own, a writing surface that
renders formatting in place, links that know who links back, instant search, tags, daily notes, and a
force-directed graph of how notes connect. Everything else — the plugin marketplace, the theme SDK, the
configuration project — is deliberately left out.

The name is a blend of **Folio** (a leaf of a book) and **Margins** (where the notes go), settled 2026-12-18.

**Status:** planning complete through Q&A rounds 1–3 + the build brief (2026-12-18); stage-0 skeleton
landed. No feature code yet. This file is the source of truth for **what** and **why**; if another doc
disagrees, this one wins and the other doc is wrong. Settled calls are numbered in `docs/DECISIONS.md`
(D1–D17), her own words are in `docs/qa-log.md`, and the build brief — invariants, concrete data model,
HTTP API, limits, gates and per-slice acceptance criteria — is `docs/BUILD.md`.

## What it is for

One person: Autumn. Devices: a MacBook Air, an iPhone (installed to the Home Screen via `tailscale serve`),
and later a Mac mini. The vault lives on Le Potato (`~/Margio/data/vault`, a directory of `.md` files plus
`attachments/`) and is served on the tailnet; every device keeps an offline replica so writing works with
no connection. How much each device keeps is a per-device option (D39, D44): the Mac keeps every note body by
default, the phone keeps a medium set and fetches the rest on open.

The job to be done: think in notes. Write quickly, link freely, find anything by search or by graph, and
never lose a word to a sync bug. It is not a wiki for a team, not a second brain with databases, not a
publishing platform.

## The good parts, and the parts we leave out

**In, day one (D5, D17):**

- Markdown files, plain on disk. The vault is a directory (folders allowed, Obsidian-compatible); any other
  tool can read or write it.
- A CodeMirror 6 **Live Preview** editor (D3) plus **Reading mode** (D17): the document is plain markdown,
  rendered in place, syntax markers appear on the active line; Reading mode is the same document rendered
  read-only. Two modes, no raw-source mode.
- Wikilinks `[[Note]]` (plus aliases `[[Note|label]]`) and a backlinks panel on every note.
- Tags, nested (`#writing/essays`) or inline, parsed from markdown.
- Full-text search over the vault.
- Daily notes in `Journal/YYYY` (matching the existing vault's convention) and a **quick capture composer
  sheet** that appends to today's note (D16).
- A force-directed graph (d3-force), the Polaris constellation approach.
- Markdown extras she actually uses, kept working (D17): task lists `- [ ]` (interactive), frontmatter
  properties (YAML, read + edit), highlights `==text==` and callouts `> [!note]`, embeds `![[Note]]` /
  `![[image.png]]`, math (`$...$` / `$$...$$`) and syntax highlighting in code fences, and **Mermaid** diagram
  rendering in fenced code blocks.
- **Writing-first layout**: the note is a centered column; a slim rail opens the note list as a slide-over
  and backlinks live in a footer strip or slide-over, not a permanent pane (D17).
- **Dark only**, estate palette (warm near-black field, amber accent) (D17).
- Images in notes from day one: paste/drop → a content-addressed blob in `vault/attachments/`, synced on the
  same cursor as notes, shown inline (D12). PDFs later.

**Deliberately out:**

- A plugin system, themes, CSS snippets, a community marketplace. Obsidian vault config (`.obsidian/`) is
  never imported; its plugin syntax stays as plain text/fences (a `dataview` block is a code block here).
- Databases / Bases views, Dataview queries, canvases, whiteboards.
- Real-time co-editing, accounts, sharing, publishing.
- Anyone else's vault: this is a single-user tool.

**Later slices:**

- **AI (D13, optional):** first feature is **ask your notes** — RAG Q&A that cites `[[notes]]`. Embeddings
  locally via the box's Ollama (`nomic-embed-text`); generation via OpenRouter following the house `decide`
  contract. Deliberately open-ended: no fixed model/feature contract yet.
- **Integrations (D14):** a `POST /api/ingest` endpoint with a per-service token and structured JSON, writing
  one canonical note per service/doc. The pitch names Sepia, pixelsort-go, Harbor and Outpost; which goes
  first is settled when that slice is scheduled.
- **Desktop app (D15):** a real local-folder replica, Obsidian-like — owns a folder of `.md` files on the Mac
  and syncs against the same API; the server vault stays canonical. **First a small sync agent, later a native
  SwiftUI app (D36); not Tauri.** The agent is a second sync implementation, kept honest by shared sync
  fixtures that the TypeScript client also passes. The TS client is still written DOM-free from day one.

## Architecture, in one page

```
SvelteKit PWA (static, embedded)         Go binary on Le Potato            ~/Margio/data/
  CodeMirror 6 live preview  ◄──►  net/http API (pull, not sockets)  ◄──►  vault/*.md  (the truth)
  local replica: IndexedDB             sync engine                  vault/attachments/  (blobs)
  outbox queue                         vault index, FTS5            margio.db  (SQLite: index,
  service worker shell                 fs watcher                               versions, sync log)
                                                                             backups/)
```

- **One Go binary**, SvelteKit built with `adapter-static` and embedded (`go:embed`). No Node at runtime.
  `CGO_ENABLED=0`, SQLite via `modernc.org/sqlite`. The same house shape as every other service on the box.
- **The vault is the truth.** A directory of `.md` files in `~/Margio/data/vault` (folders allowed, D10).
  The SQLite database is a rebuildable index plus the sync history; deleting it and reindexing the directory
  must lose nothing but history. Files written by other tools (or by hand) are picked up by a filesystem
  watcher and become a version attributed to `fs`.
- **The sync engine is the hard part, so it is proved first.** Server-authoritative append-only version log
  (D2): the server is the single writer; every save is an immutable version addressed by content hash;
  clients pull "everything since cursor N" and push edits with the version they started from. Offline, the
  client writes to IndexedDB and an outbox in one transaction. Conflicts are shown, never silently merged.

### Sync engine (D2) — the shape

Tables (sketch; the final schema lands with the data layer slice):

| Table | What it holds |
|---|---|
| `notes` | one row per note: id, path (folder-aware), head hash, created/updated, deleted flag |
| `versions` | append-only: id, note id, content hash, bytes (or blob ref), ts, device, parent hash |
| `blobs` | content-addressed attachments: hash, size, media type, refcount; bytes live in `vault/attachments/` |
| `sync_log` | `seq INTEGER PRIMARY KEY AUTOINCREMENT` — one row per accepted change, a monotonic cursor |
| `devices` | device id, name, last seen, highest applied mutation id |
| `mutations` | idempotency: (device id, mutation id) → result, so a lost response is a harmless replay |

The rest of the contract:

- **Push**: `POST /api/sync/push` with a batch of outbox entries `{device, mutation_id, note path, base_hash,
  content, kind: create|update|delete|rename|move}`.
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
- **Deleted/renamed/moved notes** are entries in the log too (tombstone + move), so the same cursor covers
  them. Moves are real sync events because folders are allowed (D10); filename collisions resolve by a rule
  written with the schema.
- **Blobs** (images, D12) are content-addressed and ride the same cursor: upload by hash, reference from a
  note, refcount prunes only when nothing references a blob and no version history does.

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

- **CodeMirror 6 + live-preview decorations** (D3): headings, emphasis, inline code, links, images, task
  lists, tables, frontmatter properties, highlights, callouts, math and embeds render in place; markers
  reveal on the active line; raw markdown stays the source of truth so copy/save round-trips byte-for-byte.
  **Reading mode** (D17) is the same document rendered read-only. Mermaid fences render as diagrams.
- **Writing-first layout** (D17): centered column, slim rail, slide-over note list, backlinks in a footer
  strip/slide-over. Dark only, estate palette.
- **Search**: SQLite FTS5 over note bodies (verify `modernc.org/sqlite`'s `sqlite_fts5` build tag in the data
  layer slice), plus title/path/tag filters. Rebuildable if the index is dropped.
- **Graph**: d3-force (`forceSimulation`, `forceLink`, `forceManyBody`, `forceCollide`), borrowing Polaris's
  `constellationLayout.ts` lessons: deterministic node order (sort by id), weaker/longer links for
  cross-folder or cross-tag edges so clusters don't collapse into one blob, and a shared layout function for
  the full graph and the local (per-note) graph.

### Import (D11)

The existing vault is `~/AutumnsGarden`: 2,110 notes, 2.6 GB, Journal 1.7 G, a 376 M `thumbnails/` cache,
`Archive/`, `Notes/`, `Bookmarks/`, `Certifications/`; 1,011 notes use wikilinks, 383 use `![[embeds]]`, no
canvases; plugins include dataview, Raindrop highlights, quickadd and daily notes (`Journal/2026`).

- **Test folder first**, like AmberSync's test vault: run the importer against a small folder and check every
  note, link and backlink before touching the real vault.
- Then **AutumnsGarden, markdown-only first pass**: all 2,110 notes, folders and frontmatter verbatim,
  `.obsidian/` config and `thumbnails/` never imported. A second pass brings attachments.
- Dataview blocks stay as code fences; frontmatter is untouched.

### AI and integrations (later)

- AI (D13): first feature is ask your notes. Embeddings via Ollama (`nomic-embed-text`, local), generation
  via OpenRouter with the house `decide` contract where useful; a real model only ever in an operator-run
  eval, never in CI or a test. The boundaries (which content may reach which provider) go in the service doc
  before the first call. Open-ended on purpose.
- Integrations (D14): `POST /api/ingest` with a per-service token and structured JSON (title, body,
  metadata) → one canonical note per service/doc, created through the same single-writer path as everything
  else.

## Exposure, identity and data

- **Port 8901** reserved 2026-12-18 (verified free on the potato). Loopback only; `tailscale serve` is the
  only way in. Compose project `~/Margio`, image `ghcr.io/autumnsgrove/margio` pinned by digest.
- **Identity lock (D9)**: **enforce `Tailscale-User-Login` on every route except `/healthz`** — the header
  `tailscale serve` injects for her tailnet identity; a request without it (or from anyone else) is refused.
  Host + Origin guards stay as the floor beneath it. The loopback health probe is the one exemption.
- **Irreplaceable data**: `~/Margio/data/vault/` (the `.md` files and `attachments/`) and, for history,
  `margio.db`. Backups: nightly snapshot (`VACUUM INTO` for the DB plus a tar of the vault) → its own R2
  bucket, encrypted, pruned, restore drilled. The bucket does not exist yet (named by her, not an agent).
- **Secrets**: none required for the core app; ingest tokens (per service) and, if AI lands, `OPENROUTER_KEY`
  live in `~/Margio/.env` (mode 0600), names only in docs. Public repo means synthetic notes only in
  fixtures, tests and CI logs.
- **Outbound calls**: none for the core. Two deliberate exceptions, each with its boundary written in a service doc: the AI slice (OpenRouter, via Nova) and the capture door's poll of its own small Cloudflare Worker queue (D45).

## Intake sheet (from homelab/docs/project-start.md §4)

| Line | Answer |
|---|---|
| Name | Margio |
| One sentence | A personal markdown notebook with only the good parts — writing-first live-preview editor, wikilinks and backlinks, search, tags, daily notes with quick capture and a force graph, offline-first with its own sync engine. For Autumn. |
| Homelab doc | `homelab/docs/margio.md` (merged: homelab PR #21) |
| Port | **8901** — verified free, reserved 2026-12-18; next free is 8902 |
| Backend | Go (house default; this is not the Rust project) |
| Frontend | SvelteKit (Svelte 5 runes, adapter-static, TS strict, pnpm); installable PWA; writing-first layout; dark only |
| Data | `vault/*.md` + `vault/attachments/` = the truth; `margio.db` = index + versions + sync log (rebuildable except history); folders allowed |
| Backup | Own R2 bucket `margio-backups`, nightly, 30 days; restore drill before it counts. **Bucket does not exist yet** |
| Exposure | loopback + `tailscale serve`; no exception, no Funnel, no accounts |
| Identity lock | Enforce `Tailscale-User-Login` on every route except `/healthz`; Host+Origin beneath it (D9) |
| Outbound calls | none in the core; two named exceptions: the AI slice (OpenRouter) and the capture door poll (D45), each with its boundary in a service doc |
| Secrets | none core; per-service ingest tokens and `OPENROUTER_KEY` names only if those slices land, in `~/Margio/.env` 0600 |
| Models/providers | AI slice: OpenRouter (nova decide) for answers + local Ollama `nomic-embed-text` embeddings; ask-your-notes first (D13) |
| Irreversible actions in UI | Deleting a note or a version, restore-from-version. Deletes are tombstones (restorable from version history); destructive UI confirms |
| Limits | request body cap (1 MB notes, 8 MB attachments), batch cap on sync push, deadlines on every network call, cursor page size. Exact table lands with the data layer |
| Mockups | interactive, in `mockups/` (PR #4), reviewed in Q&A rounds 4 and 5; layout/theme direction settled (D17), later features proposed in D22 to D26 |
| Meridian | everyday section, build stamp vital; actions restart/stop/start/update; snippets in `homelab/docs/margio.md` (PR #21); planning-time issue still to file |
| Installable app | manifest + icon set + service worker **yes** (offline requires the worker). Icon master: to draw |
| Post-boot check | `check_docker_health` + `check_http http://localhost:8901/healthz` |
| Cloudflare Worker | the core: no. The optional capture door (D38, D40) has its own separate Worker and queue, see D45 |
| Licence | MIT |

## Build order and status

The house rule is to prove the blocking capability first. The blocking capability here is the sync engine
(two devices editing offline, reconnecting, no lost words), so the sync spike comes before any editor
polish, and the UI exists first as the thinnest thing that can write a note.

| # | Slice | Status |
|---|---|---|
| S0 | Skeleton and rules: repo, docs, Go module, `/healthz`, Makefile, SvelteKit placeholder | **done 2026-12-18** — `make check` green, `/healthz` two fields, `/` serves the embedded shell. Public GitHub remote created; `pi-review.json` and CI workflows to come |
| S1 | A way in: compose, Dockerfile, install, Host/Origin + `Tailscale-User-Login` identity lock (D9), `margio healthcheck`, `ci.yml`, `/` serves the shell | not started |
| X1 | **Sync spike** (timeboxed): server version log + two fake clients, offline edits, conflict, lost response, crash mid-sync | not started |
| S3 | Data layer: vault dir (folders), `attachments/` blobs, SQLite schema + migrations, FTS5 check, fs watcher, `snapshot`, `doctor`, `margio import` CLI shape | not started |
| S3b | Import: test folder first, then AutumnsGarden markdown-only pass; attachments second pass (D11) | not started |
| S4 | Editor: CM6 live preview + Reading mode, extras (tasks, frontmatter, highlights/callouts, embeds, math, Mermaid), note open/save, writing-first shell, dark estate palette | not started |
| S5 | Links: wikilinks, file-resolved links, backlinks, tags, embed transclusion, autocomplete | not started |
| S6 | Search + daily notes (`Journal/YYYY`) + quick capture composer sheet; round 5 proposes widening capture to note-first with a slip box (D22) | not started |
| S7 | Graph: d3-force, full + local | not started |
| S8 | Offline PWA: IndexedDB replica, outbox, sync client (DOM-free TS), conflict/merge UI, blob sync, service worker | not started |
| S9 | Update handshake + Meridian tile + homelab service doc + post-boot check + Meridian issue | not started |
| S10 | Backups: R2 bucket, nightly timer, restore drill | not started |
| S11 | AI: ask your notes (local embeddings, OpenRouter answers citing `[[notes]]`) — optional, open-ended | not started |
| S12 | Ingest API: `POST /api/ingest` with per-service tokens; wire service docs (Sepia, pixelsort-go, Harbor, Glimmer, Outpost; order at scheduling; Harbor and Glimmer highlights land in `Literature/`, D29) | not started |
| S13 | Desktop: a small sync agent mirroring a real folder, shared sync fixtures with the TS client (D36); a SwiftUI Mac app later | later |
| R | Release `v1.0.0` | not started |

Each slice's acceptance criteria, tests, limits, API shapes and the gates that stop a session live in
`docs/BUILD.md` §8 (the status column above is mirrored there in prose). Each slice lands as a branch and a PR
with docs in the same commit. Keep commits small and conventional.

## Remaining questions (deliberately open)

Nothing blocks the next slices; these are the ones left open on purpose and settled when their slice is
scheduled:

1. **Capture gesture**: composer sheet is the starting point (D16); share-target from other apps and
   voice-first capture are candidates for a nicer "get things in" gesture — design it with her.
2. **Desktop toolkit**: the shape is a real local-folder replica (D15); Tauri is out, the toolkit is not
   chosen yet.
3. **Ingest order**: which of Sepia, pixelsort-go, Harbor, Outpost gets wired first — decided when S12 is
   scheduled (the pitch names all four).
4. **Daily note folder default**: working default is `Journal/YYYY` to match the existing vault; revisit if
   the vault layout changes.
5. **Attachments second pass + sizes**: the AutumnsGarden attachments pass (after the markdown-only import)
   needs a size/upload plan once the importer has run on the test folder.

6. **Capture shape (D22 to D26, proposed)**: note-first capture and the slip box; what "append to the journal
   with the specific date" means; (settled: no daily nudge, D40-era answers in Q&A round 5e; margin notes are `[^1]`, D34); widget
   names beyond the first four; where suggestions sit (links panel, chips, graph). The interactive mockups
   carry each as a question.
7. **Suggestions need the embedding index** (BUILD S11): decide whether that part ships before "ask your
   notes", and approve the embedding model, before any slice relies on it.
8. **The name** (D21): provisional, still open.

## Non-goals for v1

Plugin system; themes; databases/Bases/Dataview; canvas/whiteboard; real-time collaboration; sharing and
publishing; accounts; native mobile apps (PWA first); hosting anyone else's vault; light mode; raw-source
editor mode.

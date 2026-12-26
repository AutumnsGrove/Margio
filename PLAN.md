# Inky Letters

**A note-taking editor with only the good parts.** Plain markdown files you own, a writing surface that
renders formatting in place, links that know who links back, instant search, tags, daily notes, and a
force-directed graph of how notes connect. Everything else — the plugin marketplace, the theme SDK, the
configuration project — is deliberately left out.

The display name is **Inky Letters** — the notes are a bunch of letters, written in ink — settled 2026-12-20
(D47). The internal name is **ink**: the repo, module, command, service and paths.

**Status:** planning complete through Q&A round 12, the build brief and the buildout phases (2026-12-19),
with the house-sheet alignment pass (2026-12-20); **Phase 1 landed and deployed** (the shell answers on the
tailnet and updates itself: D54, D55). **Phase 2 has landed**: X1 (the sync spike, `docs/spikes/sync.md`)
and **S3 — the data layer** (2026-12-21). **Phase 3 has landed**: S4 (editor and shell), S4b (the note
menu), S6a (daily notes, capture and the slip box) and **S8a (replica core, offline shell and conflicts),
all 2026-12-21**; **Phase 4 has landed**: **S8b (on the phone), 2026-12-22**; **S10 (backups) landed, deployed and drilled
2026-12-23** (live on `r170.c50a4c3`: nightly encrypted backup in `ink-backups`, heartbeat on the tile,
restore drill passed); **S5 (links, backlinks, tags) landed 2026-12-24**; phone swipes and the kept capture
draft landed 2026-12-24 (D94, D95); **S3b (import) landed 2026-12-24** — the real vault and cutover follow
its gates (D97). **The Mac mirror landed 2026-12-26** (D104): `cmd/inkagent` + `mac/InkySync`, a two-way
notes mirror of `~/InkVault` with a menu bar, until the desktop app arrives.
This file is the source of truth for **what** and **why**; if another doc disagrees, this one wins and the
other doc is wrong. Settled calls are numbered in
`docs/DECISIONS.md` (D1–D97), her own words are in `docs/qa-log.md`, and the build brief — invariants,
concrete data model, HTTP API, limits, gates and per-slice acceptance criteria — is `docs/BUILD.md`.

## What it is for

One person: Autumn. Devices: a MacBook Air, an iPhone (installed to the Home Screen via `tailscale serve`),
and later a Mac mini. The vault lives on Le Potato (`~/ink/data/vault`, a directory of `.md` files plus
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
- Wikilinks `[[Note]]` (plus aliases `[[Note|label]]`) and a backlinks panel on every note. Typing `[[`
  opens a mini command-palette overlay under the cursor, searching notes and files by FTS5 (with a
  create-new row for a name that matches nothing); tapping a dangling `[[Note]]` creates that note.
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

- **AI (D13, optional):** first feature is **ask your notes** — RAG Q&A that cites `[[notes]]`. The
  embeddings it retrieves over are already here (S6b, D98/D100: OpenRouter through Nova's `embed` contract,
  `perplexity/pplx-embed-v1-0.6b`, vectors in SQLite); generation goes through OpenRouter following the
  house `decide` contract. Deliberately open-ended: no fixed model/feature contract yet.
- **Integrations (D14):** a `POST /api/ingest` endpoint with a per-service token and structured JSON, writing
  one canonical note per service/doc. The pitch names Sepia, pixelsort-go, Harbor and Outpost; which goes
  first is settled when that slice is scheduled.
- **Desktop app (D15):** a real local-folder replica, Obsidian-like — owns a folder of `.md` files on the Mac
  and syncs against the same API; the server vault stays canonical. **First a small sync agent, later a native
  SwiftUI app (D36); not Tauri.** The agent is a second sync implementation, kept honest by shared sync
  fixtures that the TypeScript client also passes. The TS client is still written DOM-free from day one.

## Architecture, in one page

```
SvelteKit PWA (static, embedded)         Go binary on Le Potato            ~/ink/data/
  CodeMirror 6 live preview  ◄──►  net/http API (pull, not sockets)  ◄──►  vault/*.md  (the truth)
  local replica: IndexedDB             sync engine                  vault/attachments/  (blobs)
  outbox queue                         vault index, FTS5            ink.db  (SQLite: index,
  service worker shell                 fs watcher                               versions, sync log)
                                                                             backups/)
```

- **One Go binary**, SvelteKit built with `adapter-static` and embedded (`go:embed`). No Node at runtime.
  `CGO_ENABLED=0`, SQLite via `modernc.org/sqlite`. The same house shape as every other service on the box.
- **The vault is the truth.** A directory of `.md` files in `~/ink/data/vault` (folders allowed, D10).
  The SQLite database is a rebuildable index plus the sync history; deleting it and reindexing the directory
  must lose nothing but history. Files written by other tools (or by hand) are picked up by a filesystem
  watcher and become a version attributed to `fs`.
- **The sync engine is the hard part, so it is proved first.** Server-authoritative append-only version log
  (D2): the server is the single writer; every save is an immutable version addressed by content hash;
  clients pull "everything since cursor N" and push edits with the version they started from. Offline, the
  client writes to IndexedDB and an outbox in one transaction. Conflicts are shown, never silently merged.

### Sync engine (D2) — the shape

Tables (the final columns land with the data layer slice; see `docs/BUILD.md` §3):

| Table | What it holds |
|---|---|
| `files` | one row per vault file (note or attachment): path, kind, head hash, size, timestamps, deleted flag |
| `note_contents` | note bytes by sha256, deduplicated: every accepted version |
| `versions` | append-only history per file: id, file id, hash, ts, device, parent hash, kind |
| `blobs` | content-addressed attachments: hash, size, media type, canonical path; bytes live in `vault/attachments/` |
| `links`, `tags`, `notes_fts` | rebuildable markdown index (never the truth) |
| `sync_log` | `seq INTEGER PRIMARY KEY AUTOINCREMENT` — one row per accepted change, a monotonic cursor |
| `devices` | device id, name, last seen, highest applied mutation id |
| `mutations` | idempotency: (device id, mutation id) → result, so a lost response is a harmless replay |

The rest of the contract:

- **Push**: `POST /api/sync/push` with a batch of outbox entries. See `docs/BUILD.md` §4 for the current
  shapes (`note.create`, `note.update`, `note.delete`, `note.move`, `blob.put`, `note.append` with
  create-if-absent). G5, G11 and G12 are settled (D56–D58): append has no `base_hash`, a conflict blocks only
  its own path, and every `/api/*` response carries the instance epoch.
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
  never `/api/*`, `/healthz`, note content or blobs. API responses are `Cache-Control: no-store`; the device
  replica in IndexedDB is the offline store (D49).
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

- AI (D13): first feature is ask your notes. Embeddings through OpenRouter via Nova's `embed` contract
  (settled in S6b, D98/D100), generation via OpenRouter with the house `decide` contract where useful; a
  real model only ever in an operator-run
  eval, never in CI or a test. The boundaries (which content may reach which provider) go in the service doc
  before the first call. Open-ended on purpose.
- Integrations (D14): `POST /api/ingest` with a per-service token and structured JSON (title, body,
  metadata) → one canonical note per service/doc, created through the same single-writer path as everything
  else.

## Exposure, identity and data

- **Port 8902** (D53; 8901 was taken by Glimmer's bridge listener on 2026-12-20). Loopback only; `tailscale serve` is the
  only way in. Compose project `~/ink`, image `ghcr.io/autumnsgrove/ink` pinned by digest.
- **Identity lock (D9, D49)**: **enforce `Tailscale-User-Login` on every route except `/healthz` and
  `/api/ingest`** — the header `tailscale serve` injects for her tailnet identity; a request without it (or
  from anyone else) is refused. Host + Origin guards stay as the floor beneath it. `/healthz` is exempt from
  Host, Origin and identity so probes work; `/api/ingest` uses a per-service bearer token instead, still
  requires an allowlisted Host, accepts an absent Origin (server-to-server), and refuses a mismatched one.
- **Irreplaceable data**: `~/ink/data/vault/` (the `.md` files and `attachments/`) and, for history,
  `ink.db`. Backups: nightly snapshot (`VACUUM INTO` for the DB plus a tar of the vault) → its own R2
  bucket `ink-backups`, uploaded through an rclone crypt remote, read back, pruned to 30 days, restore
  drilled (S10, D83; bucket, scoped token and rclone remotes created 2026-12-23 with the `cf` CLI).
- **Secrets**: none required for the core app; ingest tokens (per service) and, if AI lands, `OPENROUTER_KEY`
  live in `~/ink/.env` (mode 0600), names only in docs. Public repo means synthetic notes only in
  fixtures, tests and CI logs.
- **Outbound calls**: none for the server. Deliberate exceptions, each with its boundary written in a service doc: the meaning index's operator-run backfill (`ink embed -apply`, note chunk text to OpenRouter's embeddings endpoint via Nova, D98/D100), the AI slice (OpenRouter, via Nova) and the capture door's poll of its own small Cloudflare Worker queue (D45).

## Intake sheet (from homelab/docs/project-start.md §4)

| Line | Answer |
|---|---|
| Name | Inky Letters (internal name `ink`; D47) |
| One sentence | A personal markdown notebook with only the good parts — writing-first live-preview editor, wikilinks and backlinks, search, tags, daily notes with quick capture and a force graph, offline-first with its own sync engine. For Autumn. |
| Homelab doc | `homelab/docs/ink.md` (renamed 2026-12-20 in PR #26) |
| Port | **8902** — verified free, reserved 2026-12-18, moved from 8901 on 2026-12-20 (Glimmer's bridge listener took 8901; D53); next free is 8903 |
| Backend | Go (house default; this is not the Rust project) |
| Frontend | SvelteKit (Svelte 5 runes, adapter-static, TS strict, pnpm); installable PWA; writing-first layout; dark only |
| Data | `vault/*.md` + `vault/attachments/` = the truth; `ink.db` = index + versions + sync log (rebuildable except history); folders allowed |
| Backup | Own R2 bucket `ink-backups` (created 2026-12-23), nightly 04:10 + jitter via `ink-backup.timer` to an encrypted rclone crypt remote (`r2inkcrypt` over `r2ink`), read back, 30 days kept, heartbeat in `data/backups/heartbeat`, **restore drilled 2026-12-23** (manifest, head hashes and G12 re-push matched; S10, D83) |
| Exposure | loopback + `tailscale serve`; no exception, no Funnel, no accounts |
| Identity lock | `Tailscale-User-Login` on every route except `/healthz` (also exempt from Host and Origin) and `/api/ingest` (service bearer token, allowlisted Host; absent Origin accepted, mismatched refused) (D9, D49) |
| Outbound calls | none for the server; named exceptions: the meaning index's operator-run backfill (`ink embed -apply` to OpenRouter's embeddings endpoint via Nova, D98/D100), the AI slice (OpenRouter) and the capture door poll (D45), each with its boundary in a service doc |
| Secrets | none for the server; `OPENROUTER_KEY` (the meaning index backfill, D100) and per-service ingest tokens: names only in docs, values in `~/ink/.env` 0600 |
| Config surface | `INK_IMAGE`, `INK_UID`, `INK_GID`, `INK_PORT`, `INK_ADDR`, `INK_DATA_DIR`, `INK_UPDATE_DIR`, `INK_OWNER_LOGIN`, `INK_ALLOWED_HOSTS`, `INK_ALLOWED_ORIGINS`; later token names only (D49) |
| Models/providers | Embeddings: OpenRouter via Nova's `embed` contract, `perplexity/pplx-embed-v1-0.6b` (S6b, D98/D100); AI slice: OpenRouter (nova decide) for answers; ask-your-notes first (D13) |
| Irreversible actions in UI | Deleting a note or a version, restore-from-version. Deletes are tombstones (restorable from version history); destructive UI confirms |
| Limits | request body cap (1 MB notes, 8 MB attachments), batch cap on sync push, deadlines on every network call, cursor page size; container `mem_limit: 256m` and `memswap_limit: 384m` as starting caps, measured baseline recorded in `homelab/docs/ink.md` after deploy (house §2.17, D49). Exact request table lands with the data layer |
| Mockups | interactive, in `mockups/` (PR #4), reviewed in Q&A rounds 4 and 5; layout/theme direction settled (D17), later features proposed in D22 to D41; the visible-control walker test is still to write (D31) |
| Meridian | everyday section, build stamp vital; actions restart/stop/start/update; snippets in `homelab/docs/ink.md`; planning-time issue owed before S9 |
| Installable app | manifest + icon set + service worker **yes** (offline requires the worker). Master SVG drawn (`web/static/app-icon.svg`, D55) and rendered through `homelab/scripts/make_icons.sh`; maskable entries separate, opaque `apple-touch-icon.png` linked from `app.html` |
| Post-boot check | `check_docker_health` + `check_http http://localhost:8902/healthz` |
| Cloudflare Worker | the core: no. The optional capture door (D38, D40) has its own separate Worker and queue, see D45 |
| Licence | MIT |

## Buildout phases

This is the plan for **using Inky Letters for real as soon as it can safely hold real words** (Q&A round 6, D46).
The house rule still holds — prove the blocking capability (sync) first — but two things move ahead of
feature polish, because they are what makes it *hers* and what she asked for first:

- **The release cycle and the box come first (Phase 1).** The empty shell is published, installed on the
  potato and updated by its own watcher before there is any data to lose, the same shape as every other
  service here (Sepia's publish workflow, Warbler's watcher, Meridian's tile, the homelab page). From then
  on every slice ships to her on merge.
- **The first usable cut is thin and early (v0.1.0, end of Phase 5).** Write, sync, offline on the phone,
  your real vault imported with a backup drill behind it. Links, backlinks, tags, search and the graph are
  not in it: she chose to be writing on the real vault first and to let the good parts land on a live vault.

The slices are named (S1, X1, S3 …) and each one's lands / done-when / gates is in `docs/BUILD.md` §8.

| Phase | Name | Slices | Ends when — what she can actually do |
|---|---|---|---|
| **1** | **A way in: the release cycle live** | S1, S9 | The shell answers at its tailnet URL (`/healthz` with the build stamp); a merge to `main` publishes an image and the potato's watcher installs, health-checks and rolls back on its own; the Meridian tile is green with the build vital and all four buttons work; the homelab service page is live |
| **2** | **The engine** | X1, S3 | The sync contract is proved end to end (offline edits, conflict, lost response, crash mid-sync, delete vs edit, resync); `ink` serves the real API over a vault directory with SQLite behind it; dropping a `.md` in the vault indexes and versions it; `doctor`, `reindex` and `snapshot` work |
| **3** | **A place to write** | S4, S4b, S6a, S8a | The PWA installed on the Mac: live-preview editor and Reading mode, note list, open/save offline through the replica and outbox; the capture sheet lands text in today's note or `Inbox/`; the slip box files notes into folders; the conflict view shows base / ours / theirs; every merge reaches the installed app |
| **4** | **On the phone** | S8b | Installed to the iPhone Home Screen: cold start straight to the shell, capture sheet first, medium cache (D44) with bodies fetched on open, writes with no signal, syncs when back; history, trash and export work; the offline Playwright suite is green in WebKit and Chromium |
| **5** | **Your vault, and keeping it safe — `v0.1.0`** | S10, S3b | First the nightly backup and a **passing restore drill**; then the test folder, then AutumnsGarden markdown-only imported byte-identically; the cutover runbook (freeze Obsidian, final import, point devices) written and run; she is writing in Inky Letters daily on the real vault; `v0.1.0` tagged and released |
| **6** | **The good parts — `v1.0.0`** | S5, S6b, S7, attachments pass | Wikilinks, backlinks and tags; search with the quick switcher and command palette, offline too; the force graph; images imported; the `R` release drills re-run; `v1.0.0` |
| **7** | **Later** | S11, S12, S12b, S13 | Ask your notes (AI); the ingest API wired to the other apps; the capture door's Cloudflare Worker and iOS Shortcut; the desktop sync agent (and a SwiftUI app after it) |

Why the phases are in this order:

1. **Phase 1 before everything** because it is the only part that needs nothing to be designed, and because the
   update path (publish → watcher → health poll → rollback → Meridian tile) is much easier to trust when a
   broken image costs an empty shell, not her notes. The app's own update screen lands with the shell (S4),
   not here.
2. **Phase 2 before the editor** because the sync engine is the one thing that can lose words; the spike
   comes first and settles review gaps G5, G11 and G12 before anything else depends on the contract.
3. **Phase 3 gives her writing on the Mac, and Phase 4 the same on the phone.** The Mac writes in the
   installed PWA — no folder agent, no second sync implementation before cutover (D36 stays later). The
   phone gets its own phase because its constraints (cold start, medium cache, no signal) are what the
   offline suite exists to prove.
4. **Phase 5 is the cutover**, and its order is the safety rule (G17): backups and a restore drill *before*
   the real vault is imported, and the real vault imported *before* the good parts are built, so features
   land on a vault she is actually writing in. Until the drill passes, Inky Letters is never the only copy.
5. **Phase 6 adds the rest of the day-one feature list** (D5, D17) on the live vault; attachments come with
   it because that pass needs the blob sync the phone already proved.
6. **Phase 7 is everything that is deliberately later**: outbound calls, other apps' ingest, and the desktop
   agent.

### Slice index and status

| Slice | Phase | What it is | Status |
|---|---|---|---|
| S0 | — | Skeleton and rules: repo, docs, Go module, `/healthz`, Makefile, SvelteKit placeholder | **done 2026-12-18** — `make check` green, `/healthz` two fields, `/` serves the embedded shell |
| S1 | 1 | A way in: Dockerfile, compose (caps + config surface), install, Host/Origin + `Tailscale-User-Login` identity lock (D9, D49), security + shell cache headers (G13), `ink healthcheck`, `snapshot` stub, `ci.yml` | **done 2026-12-20** — tests, fuzz, compose config caps and local container smoke green |
| S9 | 1 | Release cycle: `docker-publish.yml` (`r<count>.<sha>`, multi-arch, SBOM, Trivy, `:latest` after the scan), watcher + systemd units, Meridian planning issue/tile/control target, homelab page + changelog + measured baseline, `INSTALL.md` + `UPDATE.md`, `ci.yml` up to the full house job set | **done 2026-12-20** — deployed on the potato on **8902** (`r56.f4815be`, image pinned by digest), watcher units active, Meridian #63 filed and tile/target/observe live with a restart receipt, homelab page/README/healthcheck updated, baseline 3.2 MiB against 256m/384m caps (port moved from reserved 8901 after Glimmer's bridge took it: D53) |
| X1 | 2 | **Sync spike** (timeboxed): server version log + two fake clients, offline edits, conflict, lost response, crash mid-sync | **done 2026-12-20** — `internal/sync` Go core (push/since/snapshot/content over a store interface, MemStore, scenarios 1–5, G5/G11/G12, 40-seed property test) and `web/src/lib/sync` TS core (merge3 + properties, client core, 9 scenario tests); gate settled D56–D58, spike report `docs/spikes/sync.md`, one contract addition found in the spike: D59 (`next_mutation_id`) |
| S3 | 2 | Data layer: vault dir (folders), `attachments/` blobs, SQLite schema + migrations, FTS5 check, fs watcher, `snapshot`, `doctor`, `reindex` | **done 2026-12-21** — `internal/store` (schema `0001`, single writer + reader pool, FTS5 compiled in, the sync Store/Tx over real tables, index maintenance, blob store, `VACUUM INTO` snapshot, reindex), `internal/vault` (D62 path rules + fuzz, markdown parser + fuzz, atomic IO, fsnotify watcher), `internal/sync` wired to SQLite with D61 coalescing and D62 fold collisions + `ApplyLocal`, real `/api/*` routes with `X-Ink-Epoch`, CLI `snapshot`/`doctor`/`reindex`; G14/G16 settled (D61, D62) |
| S4 | 3 | Editor: CM6 live preview + Reading mode, extras (tasks, frontmatter, highlights/callouts, embeds, math, Mermaid), note open/save, writing-first shell, dark estate palette, settings shell with the update screen | **done 2026-12-21** — gates settled (D65, G6 audit in BUILD §3), CM6 live preview (`web/src/lib/editor`), sanitised Reading mode (`web/src/lib/reading`, markdown-it + DOMPurify + KaTeX), IndexedDB replica `web/src/lib/store`, typed API client, the shell (rail, tab bar + More, note list slide-over, backlinks strip, suggestion chips, format bar, properties edit in place, settings, Updates), `/api/update` mailbox routes, Playwright + axe + walker + responsive checks across Chromium and WebKit desktop and phone; calls in D66 |
| S4b | 3 | Note menu: title edits in place and renames the note (incoming basename wikilinks rewritten, D70), Delete confirms once and Undo restores it in the toast | **done 2026-12-21** — engine `applyMove` rewrites incoming basename links in one transaction/log (device `rename`), case-only renames and tombstoned destinations fixed; header title/⋯ menu, delete dialog, toast Undo; Go + Playwright tests, axe/walker clean (D72) |
| S6a | 3 | Daily notes (`Journal/YYYY`), quick capture composer sheet, note-first capture into `Inbox/`, the slip box with move-to-folder (D22–D26, D40) | **done 2026-12-21** — `GET /api/today` from `_ink/settings.md` (`timezone`, `day_start`, injected clock, `time/tzdata`); Today screen with day pager, Captured today, live body and calendar; capture sheet (`+`, desktop `n`, destination memory, folder picker, also-log) writing `note.append` lines and fleeting notes tagged `fleeting`; slip box with Move to folder, Let it go to `Archive/` and note-menu Send to slip box; Settings > Daily notes; `_ink/` hidden from `/api/notes`; the offline `online` retry; watcher disk read moved inside the writer transaction (D76) |
| S8a | 3 | Replica core: IndexedDB store, outbox, sync client (DOM-free TS), conflict/merge UI, service worker shell, staleness banner (the manifest and icons landed early, D55) | **done 2026-12-21** — `X-Ink-Build` on every `/api/*` response and the shell stamped with the build it was served with (G10); replica v2 with `blobs` + migration test; service worker precaching the shell only (`web/src/lib/sw/shell.ts`, `src/service-worker/index.ts`), both halves pinned; sync triggers (visibility, 30 s poll while visible, 500 ms write debounce, 2 s→60 s jittered backoff) under the `ink-sync` Web Lock; conflict screen as drawn (Base / Yours / Theirs, Keep mine / Keep theirs with the history hint, per-hunk Merge + result preview, phone tabs, deleted-on-device, delete and move conflicts), banner with one-tap Merge when clean (G7) and Reload when stale; offline reload-and-sync and two-device conflict Playwright specs across Chromium and WebKit, axe clean; calls in D78 |
| S8b | 4 | On the phone: Home Screen install, medium cache + batch bodies (D44), gzip (D44), `persist()` (G4), history + trash (G3), export (G8), offline Playwright (WebKit + Chromium) | **done 2026-12-22** — replica v3 keeps the whole index and caches bodies per device (everything / medium 200 opened notes or 8 MiB / titles, LRU, outbox/today/open never evicted; D79–D80); batch body hydration, bodies on demand, blob upload by hash and fetch into IndexedDB on demand, tombstones carry who and when; gzip on compressible API responses and the shell with `Vary` and identity ETags, never blobs or `/healthz`; cold start renders the replica with no network wait and the phone opens the capture sheet first; `persist()` result and storage in Settings > This device, old-outbox warning (48 h) in Settings > Sync, first-sync screen on a fresh device and from Settings > Your data; history (drawer tab + menu screen, line diffs, restore as a new version) and trash (restore to the old path) screens; in-tree zip export-all from the replica; offline/phone/firstsync/export/history/trash Playwright green across Chromium and WebKit, axe and walker clean; calls in D79–D81 |
| S10 | 5 | Backups: R2 bucket, nightly timer, restore drill — **before** the import | **done 2026-12-23** — `ink-backups` bucket, its scoped token (`Workers R2 Storage Bucket Item Write`) and the `r2ink`/`r2inkcrypt` rclone remotes created with the `cf` CLI (token and crypt passphrases only in the host's rclone config, recovery copy kept off the potato; D83); `ink snapshot -out` (`VACUUM INTO`, reopened as a database, path confined to the data dir); `deploy/backup/backup.sh` snapshots through the container, bundles `ink-YYYY-MM-DD.tar.gz` (`ink.db` + `vault/` + `blobs/`), checks the tar, uploads with `rclone copyto` (never sync), verifies by read-back SHA-256, prunes to 30, writes `data/backups/heartbeat` on success; `ink-backup.service`/`.timer` at 04:10 + 20 min jitter installed and enabled on the potato (next run 2026-12-24 04:10–04:30 EST); `doctor` and `GET /api/status`'s `backup_age` read the heartbeat, Meridian tile shows `backup: 1m ago`; restore runbook and G12 check in `docs/INSTALL.md`; backup script tests in `make check`. Deployed `r170.c50a4c3` (`sha256:76ed942fbf49…`); first live run 2026-12-23 19:35 UTC printed `backup ok: ink-2026-12-23.tar.gz (8.0K), 3 note(s), 0 old backup(s) removed, remote r2inkcrypt:`; restore drill passed (vault+blobs manifest identical, 3 files / 3 `.md`; restored snapshot head_seq 4, head hashes and epoch matched live; G12 newer-cursor re-push `ok, ok` and both notes present); homelab `docs/ink.md` + README updated |
| S3b | 5 | Import: test folder first, then AutumnsGarden markdown-only pass, cutover runbook (G17) | **import landed 2026-12-24** — `internal/importer` (pure scan/plan + apply loop), `ink import -from DIR [-data DIR] [-mode notes] [-apply]` (dry run by default; skips hidden trees and `thumbnails/`; NFC paths with bytes untouched; collisions block; invalid/over-size reported and skipped; unresolved links split note/attachment; dataview blocks counted; versions and log rows attributed to `import`; rerun no-op), cutover runbook in `docs/INSTALL.md`; unit, CLI and fuzz tests (D97). The test-folder check, real pass and `v0.1.0` tag follow her gates |
| S5 | 6 | Links: wikilinks, file-resolved links, backlinks, tags, embed transclusion, `[[`/`![[` picker overlay under the cursor (FTS5-backed, select a note or file, create a missing note), tap a dangling link to create it, general link rewrite/ranking (basename-only rewrite landed with S4b) | **done 2026-12-24** — aliases resolved and indexed (migration 0002), resolver/fast link index, general move rewrite (wikilinks, embeds, mdlinks), synced device link index (replica v4) with offline backlinks/links out, `[[`/`![[` picker (local + FTS5, attachments, create-new, keyboard/touch/axe), `#` tag autocomplete, dangling affordance + tap-to-create, Reading transclusion, heading anchors, tag filter; Playwright across Chromium/WebKit/phone, `make check` green (D89, D90) |
| S6b | 6 | Search: FTS5 query + snippets, filters, quick switcher, command palette, device-side index (G1) backing the `[[` picker offline, and the meaning index through Nova's embed contract on OpenRouter | **done 2026-12-25** — the device index, Search screen, switcher, command palette, capture `/` command mode, phone handle and held `+`, Settings > Shortcuts, picker body matches and index refreshes (#45, D98, D99); the meaning index: `internal/meaning` (chunk, hash, cosine, fuzz), `internal/embedder` over Nova's `embed/openrouter` v0.5.0, migration `0003_embeddings`, `internal/embedjob`, `ink embed` (dry run by default), `GET /api/related`, Related by meaning on the Search screen (#46, D100). **Deployed `r265.45c07ff`** on the potato (schema 3); the operator-run backfill ran: 7,419 chunks over 1,185 notes in 62 calls, 3,239,400 tokens, $0.0130, second run a no-op (`kept: 7424, to embed: 0`) |
| S7 | 6 | Graph: d3-force, full + local | not started |
| S3c | 6 | Attachments pass: the real vault's images imported under the size/type rules (G15) | **done 2026-12-25** — D101 (four image types + `audio/mp4`, mirrored vault paths, 64 MiB cap); `ink import -mode attachments` (dry run reads the live index read-only; apply stores bytes by hash and registers each path through the log as device `import`; rerun no-op); inline images and audio from the replica on demand in Reading and the live preview; the real pass on the box: **1,356 attachments** (1,319 png, 7 jpeg, 30 m4a), **1,732,553,542 bytes in 1,335 blobs** (21 duplicate files deduped), 4 unsupported left behind (.mov, .mp3, .py, .wav), 0 over the 64 MiB cap, 0 collisions; dangling attachment targets 1,267 → 79; deployed `r286.d24f368` |
| S11 | 7 | AI: ask your notes (local embeddings, OpenRouter answers citing `[[notes]]`) — optional, open-ended | not started |
| S12 | 7 | Ingest API: `POST /api/ingest` with per-service tokens; wire service docs (Sepia, pixelsort-go, Harbor, Glimmer, Outpost; order at scheduling; Harbor and Glimmer highlights land in `Literature/`, D29) | not started |
| S12b | 7 | Capture door: its own Cloudflare Worker + queue, server poll, iOS Shortcut (D38, D40) | not started |
| S13 | 7 | Desktop: a small sync agent mirroring a real folder, shared sync fixtures with the TS client (D36); a SwiftUI Mac app later | **mirror agent started 2026-12-26** — `internal/agent` + `cmd/inkagent` and the `mac/InkySync` menu bar app (D104): two-way notes mirror of `~/InkVault`, conflicts keep both; shared TS fixtures and attachments mode still to do |
| R0.1 | 5 | Release `v0.1.0`: the daily driver cutover | not started |
| R | 6 | Release `v1.0.0` | not started |

Each slice lands as a branch and a PR with docs in the same commit. Keep commits small and conventional.

## Remaining questions (deliberately open)

Nothing blocks Phase 1; these are the ones left open on purpose and settled when their slice is scheduled.
G5, G11, G12, G14, G16 and the S4 gates (G6 link audit, G13 renderer/log rules, G22 title rule,
D35 frontmatter ownership) are settled (D56–D58, D61, D62, D65); G1 is settled (D79: an in-tree device index in
TS); G15 before S3c. Question 6 is settled (D98): the meaning index ships in S6b, through Nova's `embed`
contract on OpenRouter with `perplexity/pplx-embed-v1-0.6b`. The rest:

1. **Capture gesture**: the composer sheet and slip box are in the first usable cut (S6a); share-target from
   other apps (an iOS Shortcut through the capture door, S12b) and voice-first capture are candidates for a
   nicer "get things in" gesture later — design it with her.
2. **Desktop toolkit**: the shape is a real local-folder replica (D15, D36); Tauri is out, the agent's
   language and the SwiftUI app's shape are settled when S13 is scheduled.
3. **Ingest order**: which of Sepia, pixelsort-go, Harbor, Outpost gets wired first — decided when S12 is
   scheduled (the pitch names all four).
4. **Attachments pass + sizes** (S3c): the AutumnsGarden attachments pass needs a size and type plan once the
   markdown-only import has run on the test folder (G15).
5. **Margin notes, bookmarks and the rest of the D22–D26 widening**: the slip box and note-first capture are
   in S6a, and what "append to the journal with the specific date" means is settled (the also-log toggle,
   D74), as are the capture destinations and the slip box actions (D74, D75); widget names beyond the first
   four and where suggestions sit are settled when their slice is scheduled (settled so far: no daily nudge,
   margin notes are `[^1]`, D34; inbox is the capture default, D40; suggestions wait for S5/S11, D75). The
   interactive mockups carry each as a question.
6. ~~**Suggestions need the embedding index**~~ Settled 2026-12-24 (D98): it ships in S6b, through Nova's
   `embed` contract on OpenRouter (`perplexity/pplx-embed-v1-0.6b`, her approval); "ask your notes" keeps it.

## Non-goals for v1

Plugin system; themes; databases/Bases/Dataview; canvas/whiteboard; real-time collaboration; sharing and
publishing; accounts; native mobile apps (PWA first); hosting anyone else's vault; light mode; raw-source
editor mode.

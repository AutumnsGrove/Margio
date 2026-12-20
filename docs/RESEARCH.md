# Inky Letters — landscape and sync research

Surveyed 2026-12-18 before any code, to answer one question: *what should a personal note-taking app with
"only the good parts of Obsidian" actually be, and how should it sync without becoming AmberSync's
unfinished complexity?* Decisions that came out of this are in `docs/DECISIONS.md`; this file keeps the
sources and the reasoning so a later session can reopen a call deliberately.

---

## 1. The note-taking landscape

| App | Model | What people love | What they complain about |
|---|---|---|---|
| **Obsidian** | local folder of markdown, "vault" | files you own, links/backlinks, graph view, daily notes, local-first, plugin ecosystem | you are the architect: plugins, themes, CSS, settings are a project of their own; sync is paid; no real-time co-editing; a basic out-of-the-box experience |
| **Bear** | Apple-only, markdown | the best-feeling writing surface, nested `#tags` instead of folders, clean exports | Apple-only; iCloud sync is a subscription; no database views |
| **Logseq** | local-first outliner, blocks | daily journal, block references, queries, open source, local markdown/org files | mobile is slow and sync-before-you-can-type; DB version is a beta with a data-loss warning |
| **Roam** | cloud outliner | block references, daily notes | cloud-only, pricey |
| **Anytype** | local-first encrypted objects, CRDT sync | privacy, offline-by-default, typed objects, polished interface | sync bugs ("untitled" files on iPhone/Mac/mini); object model needs unlearning; more time organizing than capturing |
| **Capacities** | cloud typed objects | structure out of the box, daily notes, backlinks, graph, quick capture from chat/email | cloud, not E2E encrypted, mobile app criticised; AI/whiteboards are paid |
| **OneNote** | notebooks/sections/pages | reliable, excellent drawing, stable and polished | dated: no slash commands, no real backlinks, no fluid linking |
| **Notion** | cloud databases/blocks | teams, databases, sharing | cloud-only, weak personal linking, offline is limited |
| **Joplin** | local-first, markdown, open source | self-hosters, Evernote replacement | plain; no backlinks/graph love |
| **Reflect** | cloud daily notes + AI | fast daily notes, calendar, AI, MCP | subscription, cloud |
| **Apple Notes** | iCloud | instant capture, every Apple device | no markdown ownership, no backlinks |

### What the pattern says

1. **The beloved part is always the same**: fast capture + plain files you own + linking your own thoughts
   (backlinks, daily notes). Every app with a "because I can configure it" story gets the same complaint —
   *I spent more time configuring it than thinking in it.* That is the "extra bits" Inky Letters leaves out.
2. **The other universal complaint is sync.** Every app with a sync bug is remembered for it (Anytype's
   untitled files, Logseq's "wait 10 seconds before you type"). Sync is where trust is won or lost, and it
   is why the build order for Inky Letters proves sync before editor polish.
3. **Markdown on disk is the durable choice.** Obsidian and Logseq both anchor their appeal in it: the vault
   stays readable with any text editor, syncable by any tool, and alive after the app is gone.

---

## 2. Prior art in this estate: AmberSync (unfinished, not failed)

- **Deployed:** the Go server `amber-sync serve` at `:8080` (systemd, *not* Docker), SQLite `vault.db` + a
  `files/` mirror on the Potato. Its `files/` holds one 8 KB file today — little real vault has gone through
  it. A Cloudflare Workers variant (`worker/` + `plugin/`) is archived in the repo. Its health: `curl
  /health` → `{"instance_id":"…","status":"ok"}`. Backups are off.
- **What it built (Go rewrite, 43 of 80 TODOs done):** config, SQLite schema/migrations, REST (manifest,
  `PUT/GET/DELETE /files/{path}`, versions, non-destructive restore), WebSocket hub, line-based diff
  versions. The client side is an Obsidian plugin with `snapshot.ts` (last-synced state cache), `hasher.ts`
  (MD5), `differ.ts` (three-way diff), `engine.ts`, `ws-client.ts`, `transport.ts`.
- **The good ideas worth keeping:** optimistic concurrency via `If-Match: <hash>` (an exact, standard
  spelling of "I edited the version whose hash was H"); version history as append-only, where restoring an
  old version writes a *new* version rather than truncating forward history; line-granularity diffs stored
  as debuggable text patches; both sides of a conflict preserved, never one silently dropped.
- **The complexity we are deliberately not repeating:** the client keeps a per-device snapshot of "what I
  last synced", hashes the whole vault every cycle, and classifies every file with a three-way diff against
  that snapshot. The snapshot is a second source of truth that can be lost or drift (see §3), and the
  classification runs on N devices. Plus a manifest endpoint, MD5, an Obsidian plugin's constraints, and a
  Worker/D1/R2 deployment variant.
- **Where the difficulty actually lives:** merging finished file versions, not moving bytes. Obsidian's own
  Sync hits exactly the same wall (§3.1).

---

## 3. How sync is done in this space

### 3.1 Obsidian Sync, from its own docs

- Works on **finished files**, not keystrokes. A conflict is "the same file changed on two devices before
  they sync". More offline time ⇒ more conflicts.
- **Markdown** conflicts merge with Google's `diff-match-patch` (Myers diff + Bitap match + best-effort
  patch). Default mode "Automatically merge"; the docs themselves warn it "may sometimes create duplicate
  text or formatting problems that you will need to fix manually". Optional mode (1.9.7+) writes a
  `Note (Conflicted copy Device 202411281430).md` beside the original instead; the setting is per-device.
- **Other files** (including canvases): last-modified-wins. Settings JSON: local keys applied over remote.
- **Version history**: 1 month on Standard, 12 on Plus; attachments 2 weeks; restore from the history UI.
- **Encryption**: E2EE option uses AES-256-GCM with scrypt key derivation. File hashes are encrypted
  deterministically so the server can dedupe; path↔content mapping and timestamps are *not* E2EE (the server
  routes changes with them).
- **Third-party sync is not a substitute**: iCloud/Dropbox/OneDrive/Google Drive don't merge — Dropbox keeps a
  "conflicted copy" named after the user, Syncthing writes `<name>.sync-conflict-<date>-<time>-<modifiedBy>`,
  Git stops the pull with conflict markers. Run two sync systems on one vault and both fight; on-demand cloud
  files look like deletions to Obsidian Sync.
- Google archived `diff-match-patch` on 2024-08-05 (read-only); the best-effort patch behaviour is why a
  doubled paragraph can appear ("the rewrite goes in next to the rewrite").

**Lesson for Inky Letters:** even Obsidian's own sync is a version reconciler working on end states. When the base
version is trustworthy, a real three-way merge is possible and good; "best-effort fuzzy patch" is what you
need when it isn't. Keep the base version authoritative and make merging an explicit, reviewable act.

### 3.2 CRDT engines, in 2026

| | **Yjs** | **Automerge** | **Loro** |
|---|---|---|---|
| Core language | JS | Rust core + JS/WASM | Rust + WASM, Swift, Python |
| Data model | shared types (`Y.Text`, `Y.Array`, `Y.Map`) | JSON-like document + op log | JSON-like + **movable** list/tree |
| Merge | YATA | op-based JSON CRDT, columnar | Fugue text + movable list/tree |
| Rich text | mature editor bindings (ProseMirror/CodeMirror/etc.) | supported, more DIY | supported with text styles |
| History | snapshots you implement | built-in history/diff/branching | built-in version frontiers, shallow snapshots |
| Size/load | smallest docs, fast edits | smallest text, slowest per-splice & load | 1.5–3× Yjs size, fastest load (~4.5 ms on the benchmark doc) |
| Best fit | collaborative editors | document-centric apps wanting history | perf-sensitive, movable-tree apps |

Notes from the benchmarks and guides read: Automerge 3.0 (2025) cut memory ~10×; Yjs is the de-facto
standard for editor bindings and smallest per-transaction; Loro loads snapshots without replaying history
and has the best interleaving behaviour (Fugue) and movable collections, at the cost of a younger ecosystem.
Pitfalls every CRDT app must own: tombstones grow with edit history (plan compaction); client/actor IDs must
be stable and unique per device; undo is not a CRDT primitive; wire updates are deltas, not snapshots
(store periodic snapshots); schema migration is yours; test adversarial concurrent edits, not just one
client.

The point that decided it for Inky Letters: **"conflict-free" is not "intent-preserving."** A CRDT merges two
offline edits to the same value without raising a conflict and picks one deterministically — fine for text
two people are co-writing, not the same as keeping both versions and letting one person choose. And for a
single user on two devices, the main CRDT benefit (real-time uncoordinated merge) is small next to owning
markdown ↔ rich-text round-tripping, tombstone growth and compaction.

Sources: pistack.xyz CRDT comparison (2026-12-08), crdt-benchmarks repo, automerge.org conflicts docs, Yjs
README, mechcrate.dev corpus.

### 3.3 Sync engines and the principles worth stealing

- **ElectricSQL** is read-path sync only: it streams Postgres shapes to clients and explicitly does no
  write-path sync; conflicts are yours.
- **PowerSync** gives a client SQLite + durable upload queue (put/patch/delete), server-authoritative with
  per-field last-write-wins by default, write checkpoints so a client never applies state that dropped its
  own pending write, and a warning that a 4xx upload response blocks the queue unless rejections are handled
  as data.
- **Replicache / Zero lineage** (per the offline-first PWA guides): send **mutations (intent)** rather than
  state snapshots; the outbox entry and the local write commit in **one transaction**; **push before pull**;
  a **monotonic cursor** in commit order plus tombstones for deletes and a full resync past the horizon;
  **idempotency** via `clientID + mutationID` with `last_mutation_id` stored per client; **one flusher per
  origin** via Web Locks; exponential backoff with jitter and a dead-letter store for permanent failures.
- And the hard-won one: **don't use device wall-clock time to decide "last."** Use server receive order or a
  hybrid logical clock.

These are the ideas D2 takes (push before pull, outbox same-transaction, client+mutation IDs,
cursor, server authority, conflict rejection as data). They are engine-agnostic and cost nothing to own.

### 3.4 Offline PWA mechanics

- The UI reads only from a local store (IndexedDB). Writes are local first; the network pushes and pulls.
  Keep "confirmed server state" and "pending outbox" separate; the visible state is base + replay of pending.
- The outbox entry is written **in the same IndexedDB transaction** as the change. Strict FIFO; delete an
  entry only after the server acknowledges it, and never hold a transaction across network I/O.
- `online` reports network state, not reachability — do not disable editing on it. Flush on startup, on
  `online`, and on `visibilitychange` (visible). **Background Sync** lets a service worker flush after the
  page closes but is Chromium-only; feature-detect and fall back.
- **Storage can be evicted.** Safari caps script-writable storage for non-installed sites; an installed
  Home Screen app is exempt from the 7-day cap but not from storage pressure. So the server vault is
  canonical and the device replica is a cache, never the only copy.
- A `412`/`409` conflict keeps the outbox entry with a `conflict` status; the UI loads the server version and
  asks the user to merge or replace. Network errors keep the entry for later.
- One sync loop per origin (Web Locks leader / SharedWorker / BroadcastChannel for same-origin tabs).

Sources: progressivewebapps.com "Offline-First Data & Sync" and "IndexedDB for PWAs", openpwa.net "Offline
data sync and conflict resolution".

---

## 4. Editor options

- **Obsidian uses CodeMirror 6** (its own developer docs say so). Live Preview is a set of CM6 extensions and
  decorations over plain markdown: the source string is the document, decorations style it, and marks appear
  when the cursor touches the line. Open-source MIT examples read during the survey: `atomic-editor`
  (Obsidian-style inline live preview, virtualized, wiki links, tables), `silkdown` (smallest set of
  extensions, GFM, task checkboxes, safe-URL policy), `codemirror-live-markdown` (design doc covering the
  core `shouldShowSource` mechanics, tables, code blocks, math, callouts).
- Typical implementation: a state field builds a `DecorationSet` per element type (headings, emphasis, code,
  links, tasks, tables, code blocks); `shouldShowSource()` decides source vs rendered by checking whether a
  selection range intersects the element; markers only render on the active line. CSS transitions smooth the
  reveal. Raw markdown remains byte-for-byte intact through copy/save.
- **Alternatives considered**: Monaco (2 MB+, overkill for markdown), ProseMirror/TipTap WYSIWYG (excellent
  rich editing but the document *is* rich text — markdown is a serialization with round-trip risk), split
  pane (easy, halves the screen), plain textarea (smallest, least capable).

## 5. Graph: d3-force and Polaris's constellation

Polaris's `web/src/lib/constellationLayout.ts` is the in-house reference: `d3-force` (`forceSimulation`,
`forceLink`, `forceManyBody`, `forceX`, `forceY`, `forceCollide`) with 300 ticks, link distance 70, charge
−90, collide radius 26, cluster strength 0.35. Its two lessons transfer:

- **Determinism is in the input, not the library.** d3-force only calls `Math.random()` on exact coordinate
  ties; nodes placed by index in a sorted array give a reproducible layout. Sort by id before building nodes.
- **Not all edges are equal.** Same-category links were strength 0.6 / distance 70 while cross-category
  links were 0.15 / distance 170 — one strength and distance collapsed the whole map into a blob because
  ~45% of real edges crossed categories. The cross-folder / cross-tag links here should do the same.

## 6. What this meant for Inky Letters

1. **The product is the good parts only** — capture, live-preview markdown, links, backlinks, search, tags,
   daily notes, graph. No plugins, themes, databases or canvases (D5, non-goals).
2. **Sync engine: server-authoritative version log** (D2) with base-hash pushes, monotonic `sync_log` cursor
   pulls, idempotent mutations, tombstones, and conflict rejection. Three-way merge exists as an explicit
   conflict action using the authoritative base version, never as silent fuzzy auto-merge.
3. **Offline: full editing in the PWA now, desktop later** (D4). IndexedDB replica + outbox written in one
   transaction; the device cache is a replica; the server vault is canonical.
4. **Editor: CodeMirror 6 Live Preview** (D3) rather than WYSIWYG or split pane.
5. **Prove the blocking capability first**: the sync engine spike (X1) precedes editor polish; the UI exists
   first as the thinnest thing that can write a note.
6. **Something to double-check in the data layer**: FTS5 availability in `modernc.org/sqlite` (the driver's
   `sqlite_fts5` build tag) before designing search around it.

---

## 7. Sources

- XDA, "I tried OneNote, Obsidian, Capacities, and Anytype for a month and I have a clear winner" (2026-11-22)
- Capacities, "Best PKM Apps in 2026" (2026-10-09); saascritique.com "Second Brain Apps" (2026-11-21);
  theinterregnum.net "Best Note-Taking Apps in 2026" (2026-10-20); whennotesfly.com comparison;
  theverge.com note-taking apps; Anytype App Store reviews; Apple App Store Logseq reviews
- Obsidian Help: "Local and remote vaults", "Troubleshoot Obsidian Sync", "Version history", "Frequently
  asked questions", "Security and privacy", "Switch to Obsidian Sync"
- Baalda, "Why Obsidian sync conflicts happen, and why merging afterwards is too late" (2026-10-10)
- Obsidian Developer Docs: "Editor extensions" (CodeMirror 6)
- AmberSync repo (`~/Documents/Projects/AmberSync`): README.md, DESIGN.md, TODOS.md, `plugin/src/sync/`,
  `server/internal/`; homelab README AmberSync section
- MechCrate, "Local-First Sync Engines and CRDTs in Practice" (2026-10-05)
- Pi Stack, "Yjs vs Automerge vs Loro in 2026" (2026-12-08)
- crdt-benchmarks (KizakiCorp); automerge.org "Conflicts"; yjs/yjs README; tinyplex/tinybase README;
  priesteg.com / stribog.com "ElectricSQL, PowerSync, Automerge"
- PowerSync docs: "Local-First Software", "Demystifying Offline-First Architecture Jargon"; altixcode.com
  "Local-First Sync Engines: CRDTs, SQLite, Trade-offs"
- progressivewebapps.com: "Offline-First Data & Sync: Engines, Outboxes, CRDTs", "IndexedDB for PWAs";
  openpwa.net "Offline data sync and conflict resolution"
- GitHub: kenforthewin/atomic-editor, magarcia/silkdown, blueberrycongee/codemirror-live-markdown
- Polaris `web/src/lib/constellationLayout.ts` (d3-force)
- homelab `docs/project-start.md` §2.16 (installable web apps, service worker rules)

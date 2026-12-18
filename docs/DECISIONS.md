# Decisions

Append-only. A new decision gets the next number; an old entry is never edited (supersede it with a new one
that names it). Settled calls with their why, so a later session can reopen one deliberately instead of by
accident.

## D1 — The name is Margio

Settled 2026-12-18. A blend of **Folio** (a leaf of a book) and **Margins** (where the notes go). Autumn
narrowed the survey's options to Folio vs Margins, said she liked both but not strongly, and picked Margio
from five blends. It is the folder, repo, image, service and port-reservation name.

## D2 — The sync engine is a server-authoritative version log

Settled 2026-12-18. The server is the single writer and keeps an append-only `versions` log plus a monotonic
`sync_log` cursor. Clients keep a replica in IndexedDB and an outbox entry with `base_hash` and a mutation
id, written in the same transaction as the local edit.

- **Push**: if `base_hash == head_hash`, accept and append; else `409` and show **base / ours / theirs**.
- **Pull**: "everything since seq N"; content fetched by hash; a client behind the tombstone horizon does a
  full resync.
- **Idempotency** by (device, mutation id), so a lost response is a harmless replay.
- **Push before pull** so the pull reflects our own accepted writes.
- **Conflicts are never silently merged.** Three-way merge is an explicit conflict action against the
  authoritative base version (base, head and incoming are all in `versions`).
- Deletes are tombstones; renames are moves; both go through the same log and cursor.

Rejected:

- **Client-side three-way diff + snapshot** (AmberSync's engine): the snapshot is a second source of truth
  that can be lost or drift (iOS storage eviction, reinstall, two tabs, a missed watch event), and the
  decision happens in N places. The server-log design keeps the same information — base, head, incoming —
  with an authoritative base.
- **CRDTs (Yjs / Loro / Automerge)**: keep every concurrent edit, but "conflict-free is not intent
  preserving", tombstones grow with edit history, markdown round-tripping is ours to own, and for one
  person on two devices the benefit is small next to the complexity.
- **Git as the engine**: great history, awkward for a phone PWA and offline queueing.

Full reasoning: `docs/RESEARCH.md` §3 and §6.

## D3 — Editor is CodeMirror 6 Live Preview

Settled 2026-12-18. The file is plain markdown; decorations render it in place; markers reveal on the active
line; reading mode is the same surface locked read-only. Obsidian itself uses CodeMirror 6. Alternatives
rejected: split pane (half the screen), TipTap/ProseMirror WYSIWYG (markdown round-trip risk), plain
textarea (least capable).

## D4 — Offline: full offline editing in a PWA now, desktop later

Settled 2026-12-18 (Autumn: "a combo of 1 and 4"). The web app is a PWA with the whole vault cached in
IndexedDB and a durable outbox, so writing works with no connection. Later a desktop app (Tauri-shaped)
owns a real local folder and shares the same sync engine. The sync client is written as a plain TS module
with no DOM/Svelte dependency so the desktop app can reuse it.

## D5 — v1 core features

Settled 2026-12-18, all five: wikilinks + backlinks, force-directed graph (d3-force), full-text search, daily
notes, tags.

## D6 — Go + SvelteKit, the house shape

Settled 2026-12-18 (house default; no reason to depart). One static Go binary with SvelteKit embedded,
`modernc.org/sqlite`, distroless multi-arch image pinned by digest, host update watcher, Meridian tile.

## D7 — Port 8901

Reserved 2026-12-18, verified free on the potato (only 8900/Glimmer was listening). Recorded in the homelab
README port map and `homelab/docs/margio.md`. Next free becomes 8902.

## D8 — The vault is a directory of markdown files

Settled 2026-12-18 (from the pitch). `~/Margio/data/vault` is the truth; SQLite is an index plus version and
sync history. Files changed on disk outside the app are picked up by a watcher and attributed to `fs`.

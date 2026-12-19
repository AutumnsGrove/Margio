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

## D9 — Identity lock: `Tailscale-User-Login` on everything except `/healthz`

Settled 2026-12-18 (Q&A round 2). Every route except `/healthz` refuses a request whose `Tailscale-User-Login`
header is missing or is not her tailnet identity — the header `tailscale serve` injects. Host + Origin guards
stay as the floor beneath it, and `/healthz` is the single exemption so Meridian and the post-boot check can
poll it (the loopback probe is allowed by the Host allowlist). Warbler, Harbor and Glimmer already run this
lock; notes are the most personal data on the box.

## D10 — Vault layout: folders allowed, Obsidian-compatible

Settled 2026-12-18 (Q&A round 2). Notes may live in folders, nested freely; new notes land at the vault root
by default. `[[Note]]` resolves by filename regardless of path and rewrites on move; the sidebar shows the
folder tree; graph clustering can use folders. An Obsidian vault drops in as-is. Costs accepted: a move is a
real sync event (`kind: move`), and filename collisions need a rule written with the schema.

## D11 — Import: AutumnsGarden, test folder first, markdown-only first

Settled 2026-12-18 (Q&A round 2). The vault to import is `~/AutumnsGarden` (2,110 notes, 2.6 GB, Journal
1.7 G, `thumbnails/` 376 M cache, Archive/Notes/Bookmarks/Certifications; 1,011 notes with wikilinks, 383
with `![[embeds]]`, no canvases). The importer runs against **a small test folder first**, like AmberSync's
test vault, before touching the real vault. Then AutumnsGarden is imported **markdown-only first**: folders
and frontmatter verbatim, `.obsidian/` config and `thumbnails/` never imported, dataview blocks left as code
fences. Attachments come in a second pass (D12 capability exists from day one; the import pass is split).

## D12 — Attachments: images from day one, PDFs later

Settled 2026-12-18 (Q&A round 2). Paste/drop an image → a content-addressed blob in `vault/attachments/`,
riding the same sync cursor as notes, shown inline. Screenshots are the thing she would miss first, so the
blob table and sync path are designed in from the start. PDFs are a later slice (viewer, thumbnails).

## D13 — AI slice, first feature: ask your notes

Settled 2026-12-18 (Q&A round 2), **deliberately open-ended** ("this one is open ended on purpose"). First
feature is RAG Q&A that cites `[[notes]]`: embeddings computed locally with the box's Ollama
(`nomic-embed-text`), generation via OpenRouter following the house `decide` contract. No fixed model or
feature contract yet; provider boundaries go in the service doc before the first call.

## D14 — Integrations: an ingest API, not raw file drops

Settled 2026-12-18 (Q&A round 2). Other services send docs through `POST /api/ingest` with a per-service
token and structured JSON (title, body, metadata) → one canonical note per service/doc, created through the
same single-writer path as everything else. The pitch names Sepia, pixelsort-go, Harbor and Outpost; which
gets wired first is settled when that slice is scheduled.

## D15 — Desktop app: a real local-folder replica; toolkit open (not Tauri)

Settled 2026-12-18 (Q&A round 2). When the desktop app lands (after the PWA) it owns a real folder of `.md`
files on the Mac, Obsidian-like, and syncs through the same sync client; the server vault stays canonical.
**She does not like the vibe of Tauri** ("we can explore our options later for this one") — the toolkit is
open and revisited when that slice is scheduled. The sync client is written as a plain DOM-free TS module
from day one so any shell can reuse it.

## D16 — Phone default: quick capture, appending to today's note

Settled 2026-12-18 (Q&A round 2), **deliberately open-ended** as a gesture to design: "this is our chance to
make a really nice gesture to ingest stuff into." The starting point is a **composer sheet**: type, send, and
the text lands at the end of today's daily note (under a timestamp) and the sheet closes back to where you
were; a desktop shortcut opens the same sheet. Daily notes default to `Journal/YYYY` to match the existing
vault (a working default, revisit if the layout changes). Share-target and voice-first capture are named
candidates for a later, nicer gesture.

## D17 — Visual and interaction direction

Settled 2026-12-18 (Q&A rounds 2–3).

- **Writing-first layout, panes on demand**: the note is a centered column; a slim rail opens the note list
  as a slide-over; backlinks live in a footer strip or slide-over, never a permanent right pane.
- **Dark only, estate palette**: warm near-black field (`#15120f`), warm ink, amber accent (`#d9a066`); one
  theme done well.
- **Editor modes: Live Preview + Reading mode** — two modes on the same document; no raw-source mode and no
  split preview in v1.
- **Markdown extras kept working**: task lists `- [ ]` (interactive checkboxes), frontmatter YAML (read and
  edit), highlights `==text==` and callouts `> [!note]`, embeds `![[Note]]` / `![[image.png]]`, math
  (`$...$` / `$$...$$`) and syntax highlighting in code fences, and **Mermaid** diagrams rendered from fenced
  code blocks (she called it "pela, pele" — the thing is Mermaid; not made by Obsidian, open source).

## D18 — pi-review caller runs from `@main`, a documented exception to pin-by-SHA

Settled 2026-12-18 while onboarding the reviewer. The generated `.github/workflows/pi-review.yml` calls
`AutumnsGrove/pi-extensions/.github/workflows/pi-review-reusable.yml@main` with `secrets: inherit`, which
pi-review's own first review flagged against the pin-by-full-SHA rule in `docs/CI.md`. Chose to keep `@main`
and write the exception down (in `docs/CI.md` under Jobs) rather than hand-pinning a SHA: the workflow is
generated and `REUSABLE_REF` is hardcoded in the generator, so a hand edit is reverted on the next
`/pi-review install`/`settings` save, and the shared-job design exists so one fix in pi-extensions reaches
every repository. Risk is bounded by `@main` being owner-only, the caller declaring which secrets the job
may use, and the review token staying `contents: read`. Every other action stays pinned by SHA. If the
reviewer is ever pointed at untrusted fork code or the repo leaves the estate, drop the exception and pin a
release SHA in the generator (a pi-extensions change, not one made from here).

## D19 — D18's security rationale was wrong; supersede it with the actual exposure

Settled 2026-12-18, after pi-review read D18 back. D18 said the caller "declares which secrets the job may
use" and left the impression that the job token is read-only. Both are false: the generated caller uses
`secrets: inherit`, so the reusable workflow at `@main` receives **every** repository secret (provider key,
App id, App private key) and the generator in `pi-extensions` has no explicit secret-mapping option; the job
token grants `contents: read` **and** `pull-requests: write` and `issues: write`, which is what posting the
review needs. D18 stands only for the decision (keep `@main`, document the exception, do not hand-pin); its
rationale is replaced by this entry and by the corrected paragraph in `docs/CI.md`. What actually bounds the
risk: `@main` is owner-only, a bot-authored pull request receives no repository secrets, and the App
installation token minted for the review is narrowed to `contents: read`. Revisit triggers are unchanged,
and a narrower exposure needs an explicit secret mapping in the generator (a pi-extensions change).

## D20 — Supersede D19's bot-PR sentence: bot PRs from a same-repo branch do get the secrets

Settled 2026-12-18, again from pi-review reading the docs back. D19 listed "a bot-authored pull request
receives no repository secrets" as a risk bound. That is only true for runs GitHub withholds secrets from on
its own (a `GITHUB_TOKEN`-triggered run, and Dependabot PRs). The generated caller's `pull_request` condition
checks just `draft == false` and `head.repo.full_name == github.repository`, and the settings leave
`triggers.skipBots` false, so a bot's PR from a same-repo branch does run with `secrets: inherit`; the
`user.type != 'Bot'` guard sits only on the `issue_comment` trigger. D18's decision still stands and D19's
other corrections hold; the risk bound in `docs/CI.md` and this entry is now the enforced list: owner-only
`@main`, fork PRs excluded by the head-repo check, issue-comment triggers excluding bots, and the review's
installation token narrowed to `contents: read` — with a bot-authored PR explicitly **not** one of them until
`skipBots` is turned on. Bounds about GitHub's own behavior are worth checking against the condition before
they are written down.

## D21 — Working name Reverie, provisional; nothing renamed yet

Settled 2026-12-19 (Q&A round 4), explicitly **not final**: she is unhappy with Margio (D1) and said "let's just
call it reverie for now. It's likely going to change again." Until she settles a name, conversation and new
mockup copy may say Reverie, but D1 stands, no code, module path, image name, port-reservation text or
homelab doc is renamed, and the repo keeps `margio` everywhere. When a final name is chosen, a new entry
supersedes D1 and lists the rename scope. Note for that entry: Reverie is also a name she has considered for
another grove service, so choosing it here means retiring it there. Her taste, for the next round of names:
dreamy atmosphere, and the mouthfeel of Obsidian (firm, mineral, three beats), not sleep imagery.

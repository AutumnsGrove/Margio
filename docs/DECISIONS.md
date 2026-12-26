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

## D22 — Capture is note-first, with a slip box (proposed)

Proposed 2026-12-19 from Q&A round 5; she agreed with the direction ("what if we did that?"), not yet with
every detail. D16 stands (a composer sheet), but its shape widens: the `+` starts a **note**, not only a line
in today's journal. Destinations: a new note (with a folder picker, default `Inbox`), a **fleeting** note
(Inbox, tag `fleeting`, waits in the slip box) or today's journal. "Also log it in today's journal under the
date" is a toggle, **off by default**. The slip box is a screen that lists fleeting notes with a suggestion for
each (append to a close note, link a person, make a new permanent note); nothing moves until she taps and
"let it go" moves to Trash, never deletes. The model is the FLAP loop (capture, process, write) from
No Boilerplate's Obsidian videos: process daily while the thought is fresh. Everything is still a markdown
file; the slip box is a view over `Inbox/` and the `fleeting` tag, not a second store. Open: what she meant
exactly by "append to the journal with the specific date" (read here as the toggle above), and whether the
slip box nudges daily.

## D23 — Link suggestions: embeddings propose, a small model picks among about ten, she decides (proposed)

Proposed 2026-12-19. Her worry: a decision model "is limited to about 256 options". Answer: the model never
sees the vault. Three tiers, cheapest first. (1) **Names** match deterministically against the People folder
(file name plus `aliases`), no model, no guessing. (2) **Meaning**: the S11 embedding index (BUILD S11) gives
cosine top-k, k about 8 to 10, over the whole vault however large; this alone drives "Suggested links", the
graph's dashed edges and "Related by meaning" in search. (3) **Choosing**: only when a decision is wanted
("which of these does this fleeting note belong to?") nova `decide` picks among those ten, so the option
limit never binds. Offline or without the server, a plain word-overlap match gives weaker suggestions. Every
suggestion is a tap; accepting one is an ordinary note edit (one new version). This pulls the embedding part of
S11 earlier than the "ask your notes" part, and needs a `STACK.md` row and her approval of the model before it
is built (BUILD S11 gates).

## D24 — Margin notes ("vines") are `^1` plus a `^1:` line (proposed)

Proposed 2026-12-19. Inspired by `vines` in her Lattice repo (gutter notes pinned to an anchor: a side column
on wide screens, inline after the anchor on small ones) and theverge.com. In the file: `^1` after the words,
and a line `^1: the note` anywhere. A setting turns margin rendering on or off; off, the numbers stay and the
notes render as a list, so the file never changes and stays readable in any other editor. Math is parsed
before the marker so `$n^2$` is unaffected. Open: she may prefer the standard footnote form `[^1]` (other
tools render it); the mockup follows her wording.

## D25 — Widgets are fenced blocks; bookmarks are a markdown file (proposed)

Proposed 2026-12-19. A widget is a fenced block whose first line is the word `widget` and a name, with `key:
value` lines inside: `tasks`, `recent`, `inbox`, `bookmarks` to start. It is plain text in the file, so
nothing is lost without the app, and a widget only reads; it never writes. Bookmarks (notes, a heading or
block, a pasted URL) live in `_margio/bookmarks.md` so they sync and survive like any note (D2, "everything is
a markdown file"); suggestions to bookmark come from pasted links and often opened notes.

## D26 — Icons are Lucide, bundled (proposed)

Proposed 2026-12-19, at her invitation ("Lucide icons... that's like house icon pack"). It matches the line in
`STACK.md` ("Lucide components if any are needed, bundled") and the house sheet. The mockups inline Lucide
1.94.0 (ISC). In the real build each icon is imported as a component and bundled; nothing is fetched at
runtime. A `STACK.md` row is added in the same commit as this entry.

## D27 — A command palette, reached by pulling down from the top bar (proposed)

Proposed 2026-12-19 from her idea ("a command palette like Obsidian and VS Code have... maybe we swipe down
from the top bar area... that's where we can put a little bit of everything"). It is the quick switcher
(review item G2) with a `>` in front: one box, notes by default and grouped commands after `>`. Desktop:
Ctrl+Shift+P. Phone: pull down from the top bar, with a visible handle and a tap as the fallback (a swipe is
not discoverable and not testable in the mockups). New features may land as commands before they earn a
button. Open: the gesture, ordering by use, and commands that act on a selection once the AI slice exists.

## D28 — Palette: pinned and recent commands, hold-to-pin, + also opens it, AI tasks are commands (proposed)

Proposed 2026-12-19, building on D27 with her answers (Q&A round 5c). The palette has no mode pill. Pinned
commands, then Recent, then the full grouped list. Holding (or right clicking) a command offers Pin or Unpin.
The + button opens capture on a tap and the palette on a hold, so there are several ways in. AI tasks (compose
from this note, turn the selection into tasks, summarize, draft from fleeting notes, ask your notes) are
commands in their own group, planned with the AI slice (S11). Standing rule: a new function in the app is
registered as a command, so the palette is always the complete list of what the app can do. Pins and recents
are per device, stored in settings, not in the vault. Open: the exact hold gesture on +, whether pins sync.

## D29 — Literature shelf and an embedded Listen player (proposed)

Proposed 2026-12-19 (Q&A round 5e). Highlights and notes from Harbor (saved articles) and Glimmer (books) arrive
as plain markdown notes in a top-level `Literature/` folder, each with its source, quotes and her notes, and a
stable id comment per quote so a re-import updates instead of duplicating. The apps push through a write-only,
per-service bearer door (the S12 ingest API); the notebook writes the files, so D2 holds and neither app is read
from. Neither app exports highlights automatically yet, so each gains full markdown export; this is a request to
those repos, not a change made here. A setting, Reading, chooses where new highlights go: the slip box, or only
logged in Literature. Either way the note exists. The slip box has no daily nudge, no overdue banner and no
count; "Let it go" moves the note to `Archive/`, which stays searchable and restorable, never to Trash.
Listen: any note or Literature item can be read aloud by Glimmer's own player, embedded as an iframe pinned to
the top, with Glimmer's word highlighting. The iframe is first-party (Glimmer on the same tailnet) and is a
deliberate, narrow exception to "no third-party script at runtime": it must be served from an allowlisted
Glimmer origin, needs a frame-src entry in the notebook's CSP, and carries a per-consumer Glimmer token whose
name only appears in docs (`GLIMMER_TOKEN_<CONSUMER>`). Nothing it plays is stored in the vault. Depends on
Glimmer shipping its `/embed/{id}` route (its S6, surface still undecided); until then the notebook could link
out. Open: whether a highlight made while listening saves straight to the source note.

## D30 — Markdown stays the truth; SQLite stays the index and history (proposed)

Proposed 2026-12-19 (Q&A round 5f). Restates D8 and adds one thing. The files are the truth because the notebook
is meant to be the central markdown repository for every homelab app: other tools, git, grep and a file manager
must read the vault directly, and an export can never drift from what is stored. SQLite already is the sidecar:
the rebuildable index plus the version and sync history. Because the history exists only there, the backup unit
is one bundle: the vault directory plus a consistent copy of the database (`VACUUM INTO`), written by the
`snapshot` command as a single archive. That gives the one-file backup she likes in SQLite-first apps without
making the database the truth. Costs accepted: a file watcher, atomic writes, and a reindex on a rebuild.

## D31 — Every screen has a visible way in (proposed)

Proposed 2026-12-19 (Q&A round 5g). Rule: every screen is reachable from a visible control, never only from the
command palette. Laptop: the left rail carries Notes, Search, Today, Slip box, Literature, Graph and, at the
bottom, Settings. Phone: the tab bar is Notes, Search, +, Today and More, and More lists Slip box, Literature,
Graph, Trash, Settings and the palette. Note-level screens (History, Links) live in the note menu. The mockups
should carry a walker test that follows visible controls from the editor and fails on an unreachable screen, and
the real app should carry the same test; neither exists yet. New screens added later must be added to More or the rail in the same commit. Graph moved
off the phone tab bar to make room; she can say if it should come back.

## D32 — Books: link out to Glimmer first, no epub in the vault yet (proposed)

Proposed 2026-12-19 (Q&A round 5g). Storing whole books is a later goal. Until then the notebook does not parse
epubs: a Literature note for a book carries its Glimmer link and an "Open in Glimmer" action, and the epub stays
in Glimmer. Revisit when Glimmer's own vault (its S5) lands, since two stores of the same book would break the
one-copy rule. If books ever move here they are attachments (blobs next to the vault), and the epub parser is a
`STACK.md` row decided then. Open: whether Literature notes for books should embed the cover.

## D33 — D30 settled: one storage mode, no SQLite-first or D1 mode (settled)

Settled 2026-12-19 (Q&A round 5h). Markdown files are the truth and SQLite stays the index and history, as D8 and
D30 say. There is no SQLite-first mode and no storage-comparison spike. A hosted or Cloudflare D1 version is far
out of scope and is not designed for now. Reason in her words: the sync engine, file changes included, is far
simpler when the files are the truth. Keep storage calls behind a narrow interface only because that is good
structure anyway, not to prepare a second backend. The daily R2 backup and the one-bundle `snapshot` from D30 stand.

## D34 — Margin notes are standard footnotes (settled)

Settled 2026-12-19 (Q&A round 5i). Amends D24: a margin note is `[^1]` in the text and a `[^1]: text` line,
the standard footnote form, so other markdown tools read the vault. She will mostly never type it: the Margin
note button and shortcut write both parts. Mockups updated. The `$n^2$` math case is unaffected.

## D35 — Ingest order, models, automatic frontmatter, daily notes, phone storage (proposed)

Proposed 2026-12-19 (Q&A round 5i), from her answers.
- **Ingest order (S12):** Harbor first, since it already enriches what it saves (tags, kind, summary). Glimmer
  next; both need full markdown export, and every homelab app is to export markdown the same way (shared shape
  still to be drafted).
- **Models:** all model calls go through Nova to OpenRouter. Embeddings use whatever Nova offers that is cheapest
  and best for this use. A future chat loop uses Nova with a DeepSeek flash model she named; the exact model id
  is checked against OpenRouter when that slice is scheduled, not assumed here. No key in the repo.
- **Frontmatter is the app's job:** title, tags, dates, aliases and source fields are kept in sync and sorted
  automatically, in a fixed key order, without her touching them, in the way Harbor enriches items. Rules to
  settle when drawn: which keys the app owns versus which are left verbatim (D17 keeps unknown keys untouched),
  and that an automatic change is a version she can undo, never a silent rewrite.
- **Daily notes:** default time zone is US Eastern (America/New_York), including its daylight saving changes;
  the day boundary hour is still open.
- **Templates:** later. When built they are an easy, visible picker, not a settings dig.
- **Markdown syntax:** the editor should make richer syntax easy through buttons, commands and suggestions, so
  she never has to remember it. A link-syntax audit of the real vault comes before S4 finalises renderers (G6).
- **Journals:** her existing journal-to-Obsidian sync keeps running; importing them is a manual, later step.
- **Phone storage (open):** a 2.6 GB vault cannot be fully replicated on a phone, and a lot of the data will live
  in browser storage. Needs a load-on-demand design for note bodies and attachments (G15). Not decided.

## D36 — Desktop: a sync agent first, a native Swift app as the later target (proposed)

Proposed 2026-12-19 (Q&A round 5j). Amends D15. First, a small background agent mirrors a real folder of `.md`
files on the Mac against the server over the same API, and the editor is the installed PWA. No window toolkit is
chosen, which answers her dislike of Tauri. Later, a native SwiftUI Mac app is the target; she wants to learn
Swift and this is a good first full app. Rules for the agent: the server stays canonical and the single writer
(D2); an edit made in the folder, even while the agent was not running, becomes a normal change with its
`base_hash` on the next start and goes through the same conflict path, so nothing is lost. Shared sync fixtures
(JSON cases for base hashes, 409s, tombstones) must pass in both the TypeScript client and the agent, so the two
cannot drift. The agent keeps every note body on the Mac but fetches large attachments when first opened.
Open: the agent's language (Go is the working assumption) and whether it needs a menu-bar item.

## D37 — Phone: fast first, bodies load on demand (proposed)

Proposed 2026-12-19 (Q&A round 5j). Speed beats completeness on the phone. The shell opens straight to capture
and never waits on the network or the database (precached shell only, per the service-worker rule). The device
keeps a light replica: the title and path index of the whole vault, today's note, recents, bookmarks, pinned
notes, the outbox, and any body she has opened, cached with a size cap and evicted least recently used. Other
bodies are fetched when opened and search falls back to the server when online. Attachments are never bulk
downloaded. Her worry about bulk sync is accepted: a full replica is a desktop concern only. Budgets to set and
measure when the shell exists (not promised yet): time to a typing cursor from a cold start, and from a warm one.
Open: the cache cap, and whether the title index is small enough to keep fully (about 2,110 notes, so likely).

## D38 — A capture door modelled on Harbor's, through a public append-only Worker (proposed)

Proposed 2026-12-19 (Q&A round 5j). An iOS Shortcut posts text with a bearer token to a small public Cloudflare
Worker that can only append to a queue (no read path), and the server on the potato pulls the queue over the
tailnet. Margio itself still listens only on loopback behind `tailscale serve`; nothing inbound is added, so the
exposure rule holds. The pull is not a second writer: the poller hands each item to the same single write path
as `POST /api/ingest` (S12), as a `note.create` with source `shortcut`, landing in `Inbox/` as a fleeting note so
it appears in the slip box; she can instead pick a folder in the Shortcut. A leaked token can add junk and
nothing else, and is revocable from settings; only its hash is stored. The Shortcut fails loudly on a bad token
or no network, keeps the text, and never claims success. A tailnet-only `/quick` page is the no-token fallback,
as in Harbor. Open: a separate Worker for Margio or a shared one with Harbor (a separate one is the lower-blast
radius default), and the token name, which goes in docs only. Needs a `STACK.md` row for the Worker's runtime
if any dependency is added there.

## D39 — Storage and sync behaviour are options, not fixed modes (proposed)

Proposed 2026-12-19 (Q&A round 5j). Amends D36 and D37. Keeping every note on the Mac is the default but a
setting, and so is how much each device keeps (everything, recents and bookmarks only, or titles only), how large
the cache is, and whether attachments download automatically. Each device chooses for itself, and the choice is
stored per device in settings, not in the vault. The defaults are the fast ones from D37 on the phone and
everything on the Mac. Rule for the real app: a new storage or sync behaviour ships with its setting, and the
sync engine never assumes a device holds a given note.

## D40 — Capture door: its own Worker, lands in Inbox, slip box files into folders (settled)

Settled 2026-12-19 (Q&A round 5j). Resolves the two open points in D38. The Margio Worker is separate from
Harbor's, with its own queue and tokens. Shortcut text lands in `Inbox/` as a fleeting note by default, so it
shows in the slip box. The slip box can move a note into any folder from its card (Move to folder), and a note
can be sent back to the slip box from its menu, so filing is reversible both ways. Moves go through the normal
single write path.

## D41 — One shared markdown export shape for every app (proposed)

Proposed 2026-12-19 (Q&A round 5k). Every homelab app exports to the shape in `docs/EXPORT.md`: one file per
item, Obsidian-style frontmatter in a fixed key order with `source_app` and `source_id`, files under
`Literature/<App>/` (non-reading Harbor items under `Saved/<kind>/`), and app-owned sections marked with
comments so a re-send updates only those and never her own words. Text only in version 1. This keeps the vault
the central markdown repository (D30) and the apps' exports interchangeable. Harbor adapts first, Glimmer next.
Open: the exact comment syntax after a fuzz test of the section parser, and the day this is requested from
Harbor's and Glimmer's repos (this repo only documents the contract).

## D42 — Daily note day: midnight, one home zone, set in the vault (settled)

Settled 2026-12-19 (Q&A round 5l). Settles the open part of D35 and review gap G9. The day starts at midnight by
default; settings offer 3 am and 4 am, where Today opens the previous day's note before that hour. One home time
zone decides the day for every device, default `America/New_York` (she is in Atlanta, GA), so a day is the same
note everywhere and a clock that disagrees cannot make two notes. Changing the zone is one setting if she moves;
daylight saving follows the zone automatically. The setting lives in `_margio/settings.md` in the vault, so it
syncs and survives a restore. The server computes "today" from this zone, never from the device or the wall clock
in tests (the clock is injected). Edge cases to test: the spring and autumn clock changes, a note created at
11:59 pm that syncs after midnight, and a zone change on a day that already has a note.

## D43 — Highlights made while listening (settled)

Settled 2026-12-19 (Q&A round 5m). Closes the open point in D29. Reading a Glimmer book or a saved article: the
highlight is made in Glimmer's player, Glimmer stores it (it stays the one owner, so there is no two-way sync and
no second store, per its D38) and pushes the updated export to the notebook straight away. The quote then appears
in the source's Literature note, in the app's marked highlights section (D41), and goes to the slip box or stays
only logged according to the Reading setting (D29). Listening to one of her own notes: the sentence is wrapped in
`==...==` in the note itself, which is plain markdown any editor reads; her words are wrapped, never changed, and
the edit is an ordinary note change through the single write path. Either way she sees a short toast with Undo and
playback does not pause. Undo of a Glimmer highlight deletes it in Glimmer, which then pushes again. A highlight
the push could not deliver is kept in Glimmer and retried, so nothing is lost. Needs Glimmer to push on change,
which is a request to that repo.

## D44 — Phone cache default, gzip, and a batch bodies endpoint (settled, numbers to be measured)

Settled 2026-12-19 (Q&A round 5n). Closes the open cache cap in D37, with the real numbers still to be measured.
- **Phone default is medium:** the whole title and path index, today's note, recents, bookmarks, pinned notes, and
  the bodies of a rolling history of her last 200 opened notes, or a total size cap if that is reached first
  (long "auto journals" of a couple of thousand words are bigger than a typical note), least recently used
  evicted. Attachments are never bulk-downloaded. Still a setting per device (D39).
- **The cache is disposable and the outbox is precious:** unsent edits, and today's note, are never evicted. The
  app asks the browser to keep its storage and shows the result in settings (review gap G4).
- **Compression:** gzip, from Go's standard library, on API responses and the precompressed shell. Brotli needs
  a dependency and a `STACK.md` row, so it waits for a measurement that justifies it. Images are never
  recompressed; any size savings come from serving smaller derivatives later. Tailscale already encrypts the link.
- **A batch bodies endpoint is in the plan now:** `POST /api/contents/batch`, up to 100 hashes, an 8 MiB response
  cap, `missing` for anything left out. She wants a good transit path in place before images and more apps make
  it matter, even if first measurements show a small win today.
- **To measure before locking the cap:** total bytes of the `.md` files only, the largest note, bytes for 200
  typical opens, and first-sync time with and without the batch. Only numbers go in the repo, never note content.

## D45 — Reconciling D4, D15, invariants 10 and 12, and the intake sheet (proposed)

Proposed 2026-12-19 (pi-review of PR #4). Supersedes the parts of earlier entries below; `PLAN.md` and
`docs/BUILD.md` are edited in the same commit to match.
- **D4 (full offline replica) is amended by D37, D39 and D44.** Every device keeps an offline replica, but how much
  is a per-device option: the Mac every note body by default, the phone a medium set. D35's "phone storage not
  decided" is superseded by D44.
- **D15 and D4's shared-client rule are amended by D36.** The desktop agent is a second sync implementation, so
  BUILD invariant 10 now says it must pass the same JSON sync fixtures as the TypeScript client (base hashes, 409s,
  tombstones, idempotent ids). BUILD S13 and the `PLAN.md` S13 row say the same.
- **BUILD invariant 12 and the intake sheet gain one named exception.** Besides the AI slice, the capture door
  (D38, D40) is an outbound call: the server polls its own separate Cloudflare Worker queue. Boundary, to be
  written into the capture door's service doc before the first call: the Worker holds only captured text until the
  server acknowledges it, then deletes it, and unacknowledged items expire after a set time (proposed 14 days);
  it has no read path; each token is hashed, scoped to append, rate limited, and each item is size capped
  (proposed 64 KiB); no content is logged; the Worker never sees the vault. The poll is not a second writer: items
  go through the single write path. No live Worker in tests or CI: a hand-written fake behind an interface.
- **S12 paths:** apps that follow `docs/EXPORT.md` use its paths; the `services/<service>/<slug>.md` default stays
  for services that do not. `Saved/<kind-slug>/` uses a normalised slug of `kind`, so free text can never become
  an unsafe path segment.
- **Margin notes:** the `PLAN.md` remaining-questions item no longer lists `^1` versus `[^1]` as open (D34).

## D46 — The buildout phases: release cycle first, a thin v0.1.0 cutover, the good parts on a live vault (settled)

Settled 2026-12-19 (Q&A round 6). The build order is grouped into seven phases in `PLAN.md` ("Buildout
phases"), with each slice's lands, done-when and gates under its phase in `docs/BUILD.md` §8. The calls:

- **The release cycle and the box come first.** S9's plumbing — `docker-publish.yml` (`r<commit count>.<sha>`,
  multi-arch, SBOM, Trivy, `:latest` after the scan), the watcher and its systemd units, the Meridian planning
  issue and tile, the homelab page — moves out of last place into Phase 1 beside S1, ahead of any feature code,
  so every later slice ships on merge. The app's own update screen stays with the shell (S4); the empty shell
  has no settings screen to put it in.
- **The first usable cut is thin and early (v0.1.0, end of Phase 5).** What she needs to switch is writing
  and syncing: the editor and shell (S4), daily notes, the quick capture sheet and the slip box (S6a), the
  replica, outbox, sync client, conflict view, offline shell and installable PWA (S8a, S8b), then backups with a
  passing restore drill (S10) and the real vault imported (S3b). Wikilinks, backlinks, tags, search, the quick
  switcher/palette and the graph are **not** in it: they are Phase 6 (v1.0.0) and land on a vault she is already
  writing in.
- **The real vault comes in as soon as it is safe.** Import as soon as write, sync and a restore drill pass,
  not after every feature: backups and the drill *before* the import (G17), a cutover runbook (freeze Obsidian,
  final import, point devices, first backup before Obsidian is retired), and the markdown-only pass before the
  attachments pass (S3c, Phase 6).
- **On the Mac she writes in the installed PWA.** No local-folder sync agent before cutover: D36 and the
  SwiftUI app stay in Phase 7. The phone is its own phase (S8b) because cold start, the medium cache (D44) and
  no-signal writes are what the offline suite exists to prove.
- **Phone capture in the first cut is the composer sheet plus the slip box** (note-first into `Inbox/`, move to
  a folder and back, D40). The Cloudflare Worker capture door (D38) is its own slice, S12b, in Phase 7.
- **Nothing settled in D1 to D45 is reversed.** The gaps left open stay open: G5, G11, G12 are settled at the
  start of X1, G14 before the schema freezes at S3, the D22–D26 details not named above when their slice is
  scheduled.

## D47 — The name is Inky Letters, internal name ink (settled)

Settled 2026-12-20 (Q&A round 7). Supersedes D1 (Margio) and closes D21 (Reverie, provisional). The visible
name is **Inky Letters**: paper and correspondence, a little dreamy, and the notes are a bunch of letters after
all. The internal name is **ink**, so mechanisms stay short: the Go module is `github.com/AutumnsGrove/ink`,
the command and binary are `ink` (`cmd/ink`, `bin/ink`), the repo and host directory are `ink` (`~/ink`), the
database is `ink.db`, the vault's app folder is `_ink/`, secrets are `~/ink/.env`, the env var is `INK_PORT`,
the image is `ghcr.io/autumnsgrove/ink`, systemd units are `ink-*`, the backup bucket is `ink-backups`, the web
package is `ink-web`, the sync lock is `ink-sync`, and the mockup storage key is `ink-tweaks`. UI copy and
docs use the display name "Inky Letters".

Renamed in this repository in the same slice: module path, `cmd/ink`, CLI usage and log prefix, web title and
Home Screen name, mockups, and every live doc. Still external and hers to do: rename the GitHub repo to `ink`,
rename the local checkout directory, and rename the homelab page and service entries from `margio` to `ink`
(`homelab/docs/ink.md`, port map, Meridian snippets). Until those happen the remote URL and homelab still say
`margio`.

## D48 — The rename is complete everywhere (settled)

Settled 2026-12-20. Supersedes the "still external and hers to do" paragraph of D47. The GitHub repo is
`github.com/AutumnsGrove/ink`, the local checkout is `Projects/ink`, and the homelab rename has landed
(`homelab/docs/ink.md`, the README port map and Future Services entry, and the Meridian snippets); the
homelab changelog entry for 2026-12-20 records it. No box, unit or data changes were needed because nothing is
deployed yet. Live docs now name `ink` / Inky Letters; D1, D21 and D47 remain in this log as history.

## D49 — House-sheet alignment and Phase 1 clarifications (settled)

Settled 2026-12-20 in the planning alignment pass before Phase 1. Aligns the plans with `homelab/docs/project-start.md`
(including §2.17) and resolves the contract contradictions found in review:

- **Identity exemptions.** D9's "every route except `/healthz`" is superseded by the concrete two-exemption
  rule: `/healthz` is exempt from Host, Origin and identity so probes work; `/api/ingest` is the only other
  route without the identity header, using a per-service bearer token, an allowlisted Host, accepting an
  absent Origin for server-to-server calls and refusing a mismatched one. Tokens are compared in constant time
  and never logged.
- **Logs treat paths as titles.** No note content in a log line, error body, fixture, test, CI output,
  screenshot or service-worker cache; note paths are not logged either, and logs carry route templates,
  statuses and counts only.
- **Container memory cap.** The compose file declares `mem_limit: 256m` and `memswap_limit: 384m` as starting
  caps; after deploy the measured baseline is recorded in `homelab/docs/ink.md` and the caps adjusted if the
  measurement says so (house §2.17).
- **Config surface.** `.env` carries `INK_IMAGE`, `INK_UID`, `INK_GID`, `INK_PORT`, `INK_ADDR`,
  `INK_DATA_DIR`, `INK_UPDATE_DIR`, `INK_OWNER_LOGIN`, `INK_ALLOWED_HOSTS` and `INK_ALLOWED_ORIGINS`; the
  container gets an explicit passthrough of only the runtime keys, `.env` is mode `0600` and mounted read-only
  for `doctor`, and `.env.example` documents each name. Later token names live in docs only.
- **Snapshot before the watcher.** S1 ships `ink snapshot` as a tested no-op while no database exists; S3
  replaces it with the real `VACUUM INTO`. The S9 watcher waits for a bounded idle/quiesce check through an
  internal or authenticated mechanism (not an exempt route), snapshots, then pins and pulls; rollback restores
  the snapshot.
- **Caching.** The shell is served `no-cache` with a validator and `/_app/immutable/*` immutable from S1
  (trap 23), not S8a. API responses, including blobs, are `Cache-Control: no-store`; the IndexedDB replica is
  the offline store. This supersedes the blob `max-age=31536000, immutable` sketch in BUILD §4 and the service
  worker cache wording it contradicted.
- **CSP.** The production CSP is an HTTP header from the Go server: `default-src 'self'`, `script-src 'self'`
  plus the SvelteKit build's generated hashes with no `'unsafe-inline'` script, `img-src 'self' blob: data:`,
  `connect-src 'self'` (dev-only ws), `frame-ancestors 'none'`, `object-src 'none'`, `base-uri 'self'`,
  `form-action 'self'`; `style-src` is settled by test at S4. The SvelteKit meta CSP is aligned with or removed
  in favour of the header.
- **House tooling in the slices.** S1 adds ESLint/Prettier/Vitest tooling with `STACK.md` rows, the initial
  `internal/archtest` invariant tests, an expanded `guard` with gitleaks, and `make check-fast` for the
  pre-commit hook. S9 adds `tools/covercheck` and the remaining CI jobs; `fuzz-smoke` joins `go` with the first
  fuzz target at S3. The missing Testing Library, Playwright and axe rows are in `STACK.md` for S4.
- **Docs moved with it.** `PLAN.md`, `docs/BUILD.md`, `README.md`, `STACK.md`, `docs/CI.md`,
  `docs/STANDARDS.md`, `docs/TESTING.md`, `SECURITY.md` and `CLAUDE.md` are updated in the same commit as this
  entry.

## D50 — S1 implementation choices (settled)

Settled 2026-12-20 while landing S1. None changes a settled call; these are the choices the spec left to
the slice:

- **Config lives in `internal/config`.** `Load` validates `INK_ADDR`, `INK_DATA_DIR`, `INK_UPDATE_DIR`,
  `INK_OWNER_LOGIN`, `INK_ALLOWED_HOSTS` and `INK_ALLOWED_ORIGINS` with actionable errors and refuses the
  placeholder owner login, so a half-filled `.env` fails at startup rather than serving with a weak lock.
- **CSP hashing happens in the Go server.** The production header is built at startup from the embedded
  `index.html`: the exact inline SvelteKit boot script bytes are SHA-256 hashed so `script-src` stays
  `'self'` with no `'unsafe-inline'` script. The SvelteKit meta CSP was removed so one header owns the
  policy. `style-src` keeps `'unsafe-inline'` until S4 tests whether the shell's inline style can go.
- **`ink healthcheck` only probes loopback.** Wildcard binds (`0.0.0.0`, `::`, empty) become `127.0.0.1`;
  `localhost` and `127.0.0.1` are accepted; any other host is refused so the flag cannot be pointed at
  another machine.
- **`ink snapshot` is a silent no-op in S1.** It prints that there is no database yet and creates nothing;
  S3 replaces it with the real `VACUUM INTO`.
- **Gitleaks stays one scanner in one place.** `scripts/guard.sh` covers the embed placeholder, build
  output, `os.Exit`, fuzz seeds, STACK rows, no live provider in tests and pinned actions; the CI `guard`
  job runs the gitleaks action, and `make gitleaks` runs the same scan locally (the Sepia shape).
- **Dependabot config is checked in** for Go, npm (`/web`), GitHub Actions and Docker so the digest pins
  have an update path.

## D51 — S9 implementation choices (settled)

Settled 2026-12-20 while landing S9. None reverses an earlier call; it records the choices S9 made:

- **The busy check is an authenticated route.** `GET /api/busy` sits behind the identity lock and returns
  `{"busy":bool}`; the server counts in-flight state-changing requests. The watcher reads
  `INK_OWNER_LOGIN` and `INK_PORT` from `.env` and sends `Tailscale-User-Login` on the loopback call, so it
  is the D49 mechanism and not an exempt route.
- **The coverage tool lives in `cmd/covercheck` + `internal/covercheck`.** D49 sketched it under
  `tools/covercheck`, but the house rule allows `os.Exit` only under `cmd/`, so the thin main lives there and
  the tested logic is internal. S9 floors: `internal/config` 90%, `internal/cli` 80%, `internal/server` 80%;
  later slices add floors as their packages land.
- **Snapshot and rollback paths.** The watcher asks the running container for `ink snapshot` and expects
  `data/backups/pre-update.db`; rollback restores `data/ink.db` and removes `ink.db-wal`/`ink.db-shm`. In S9
  `ink snapshot` is still the tested no-op until S3.
- **Installer installs the watcher units.** `deploy/install.sh` runs with `sudo` from the deploy user
  (`SUDO_USER`), fills `@INSTALL_DIR@`/`@USER@` in the four unit templates, installs them under
  `/etc/systemd/system`, enables `ink-update.path` and `ink-tick.timer`, and needs `systemctl` and `flock`.
- **CI completes the house job set.** S9 adds `nocgo`, `coverage`, `deps` and `codeql`, and the `go` job
  runs `make test-watcher`; `drift` and `e2e` wait for generated code and the browser suite.
- **Box work stays hers.** The Meridian planning issue, tile/target/observe entries, homelab README/service
  page and the actual install on the potato are gates (docs/BUILD S9); the repository carries the snippets in
  `deploy/meridian/` and the commands in `docs/INSTALL.md`.

## D52 — S9 hardening from review (settled)

Settled 2026-12-20. Supersedes the path-unit and publish-gating details of D51 as the review found them:

- **Path triggers go through a signal-only unit.** `ink-update.path` uses `PathChanged=` and targets
  `ink-update-signal.service`, which runs `update.sh --signals`. That mode is a no-op when no signal file is
  present, so the deletion event `PathChanged=` also emits cannot become a bare update start; only
  `systemctl start ink-update.service` (Meridian's Update button or a hand-typed command) means "update to
  newest". The extra unit lives in `deploy/watcher/` and is installed by `deploy/install.sh`.
- **Publish is gated to a same-repo push on main's tip.** `docker-publish.yml` only runs when the triggering
  `workflow_run` is a `push`, from this repository, on `main`, concluded successfully, and its `head_sha` is
  still `origin/main`'s tip at run time. The tip check is a job step that skips the build/scan/latest steps
  with a notice rather than publishing an old image.
- **Rollback refuses to touch a live database.** `rollback_container` restores the snapshot and removes the
  WAL/SHM files only when `docker compose stop` succeeded; otherwise it reports rollback failure and leaves
  the files untouched. The watcher suite now covers that path (`78` checks).

## D53 — Inky Letters moves to port 8902 (settled)

Settled 2026-12-20. Supersedes the port in D7. Port **8901** was verified free and reserved for Inky
Letters on 2026-12-18, but Glimmer's Harbor bridge (merged 2026-12-20) added a bearer-only consumer listener
on `127.0.0.1:8901` on the potato. Two services cannot bind the same loopback port, so Inky Letters moves to
**8902** (verified free on the potato 2026-12-20) with a dated note in the homelab port map. Next free port
is 8903. The change touches the default address, compose mapping, `.env.example`, install/watch defaults,
Meridian snippet, scripts and live docs; the host and tile probing use `http://localhost:8902/healthz` and
`https://lepotato.taild95077.ts.net:8902`.

## D54 — S9 deployed on the potato (settled)

Settled 2026-12-20. S9 is live: the digest-pinned multi-arch image `r56.f4815be` (digest
`sha256:febf9bd6dc5d16cb79df84fd8c62571e67d8be518873b413894dc26441f3e425`) is installed at `~/ink` and serving
`/healthz` on loopback and through `tailscale serve` at `https://lepotato.taild95077.ts.net:8902` (D53 port
move). The house watcher units (`ink-update.path`, `ink-update.service`, `ink-update-signal.service`,
`ink-tick.service`, `ink-tick.timer`) are installed and active, the Meridian issue #63 tile/target/observed-unit
are live with one restart receipt in the control audit log, and the homelab README/service page/port map/
changelog/post-boot check are updated. Idle memory baseline measured by `docker stats --no-stream ink`:
**3.2 MiB** against the declared `mem_limit: 256m` / `memswap_limit: 384m`. Backups and the restore drill (S10)
remain before any real vault import; no notes live on the box yet.

## D55 — The icon is the lamplit page (settled)

Settled 2026-12-20, from six mockups in `mockups/icon/` and a combination of three of them. She picked the
night version on sight ("that's our design"). The mark is a dark page lit by one point of amber: the dot of a
lowercase i is the candle flame, the drop of ink and the graph node at once; the rings around it are the
lamplight, the ripple and the reach of the links; two small linked nodes and an amber bookmark finish it. It
joined the graph i (C), the desk at night (E) and the ripple on the page (F). A first pass used ring-shaped
nodes on thin lines and read as a pair of scissors, so the nodes are solid.

The master is `web/static/app-icon.svg` and the rest of the set is generated from it by
`homelab/scripts/make_icons.sh` and committed (house sheet §2.16). The field is `#15120f`, the page tone and
the `theme-color` in `app.html`; the colours are the app's own tokens. The whole composition is scaled to 95
percent so the page's shadow, its farthest part, sits at 203.7 from the centre inside the 204.8 radius of the
maskable safe zone, which lets one master serve both `any` and `maskable`. The other directions stay in
`mockups/icon/` so the reasons are not re-litigated: the nib (A), the i and its drop (B, which read as a candle
flame until the drop was tipped), the letter and seal (D), and the cream page (G1).

`app.html` links the manifest, the favicon and the opaque touch icon. `web/static/manifest.webmanifest` follows
Harbor's, the house reference: `any` and `maskable` are separate entries on separate files, the colours are the
page tone, and there is no share target because nothing in the plan asks for one. `web/src/lib/pwa.test.ts`
pins it (every icon exists at the size it claims, no file is both `any` and `maskable`, and the manifest, the
head and the master agree on the colour). The service worker stays with S8a. Divergence from the house sheet:
none.

Found in review: Go's type table has no entry for `.webmanifest`, so `http.FileServerFS` sent the manifest as
`text/plain`, and a source-file test cannot see that. The static handler now sets `application/manifest+json`
for that one extension, and `internal/server` tests pin the type, that it does not leak onto other files, and
that the manifest sits behind the identity lock like every other static file.

## D56 — `note.append` and create-if-absent (G5, settled)

Settled 2026-12-20, as the gate before X1 freezes the sync contract. The push batch gains one op kind:

```json
{"mutation_id": 12, "kind": "note.append", "path": "Journal/2026/2026-12-20.md",
 "content": "- 14:02 …", "create_if_absent": true}
```

- **No `base_hash`.** The server appends `content` to the current head of `path` inside the same transaction
  that mints the version, the `sync_log` row and the stored mutation result. Nothing is overwritten, so there
  is nothing to conflict on. Two devices capturing the same day both succeed, in the order the server accepted
  them.
- **Bytes, verbatim.** The server inserts no newline and rewrites nothing: the writer (the capture sheet, the
  ingest service) owns whatever separator or heading it wants, so the result is a pure function of the bytes
  and identical on every device. The version row is kind `update` with `parent_hash` set to the head the append
  was applied to (the server knows it; it is history, not a declared base).
- **Create-if-absent.** If `path` has no live note (never existed, or tombstoned), `create_if_absent: true`
  creates it with `content` as the whole body (a fresh note, kind `create`; a tombstone is not resurrected, the
  history stays). With `create_if_absent` false the result is `not_found` and nothing changes. Capture and
  ingest use the op; today's note is created this way so the first capture of the day never races.
- **Idempotent by mutation id like every op**: a replay returns the stored result and appends nothing.

Reason: the daily note and capture are the commonest write in the app (G5), and a `create` race plus an
adjacent-edit merge conflict almost every day would have taught her to fear the sync engine.

## D57 — Push orders per path, not globally (G11, settled)

Settled 2026-12-20 (same gate). A conflict on one note no longer stops every other note.

- The server walks the whole batch in order. A `conflict` (or `not_found`, `invalid`, `too_large`) result is
  **recorded in `mutations`** — so the device's contiguous `mutation_id` counter is satisfied and a retry
  returns the same result — and blocks only that path: later ops in the batch on the **same path** are
  returned as `blocked` and not applied; ops on every other path are applied and `ok`.
- The response is `200` with `{results:[…]}`, one entry per op in order, each with the op's `mutation_id` and
  its result: `ok`, `conflict` (with `{path, base_hash, head_hash, head_deleted}`), `not_found`, `invalid`,
  `too_large`, or `blocked`. A `409 gap` is still a whole-request refusal: the device's `mutation_id`s must
  arrive contiguous, duplicates included.
- The client deletes `ok` entries from the outbox, moves `conflict` entries to `status: conflict`, and leaves
  `blocked` entries pending (they are re-sent, same ids, as soon as the path clears). A conflicted op's
  resolution is a **new** outbox entry at the tail with a new `mutation_id`; the old entry is marked resolved,
  never rewritten in place (rewriting would put a higher id ahead of unsent lower ones and trip the gap rule).
- Pending ops on the conflicted path stay queued while it is unresolved; after a keep-mine or merge resolution
  the client may rebase the `base_hash` of those pending updates to the new head (S8a), which is an
  optimisation, not a contract rule.

Reason: with one bisecting entry, an unresolved conflict frozen in the outbox silently stopped the phone from
syncing every note (G11).

## D58 — An instance epoch, and a restore that never wipes (G12, settled)

Settled 2026-12-20 (same gate). A server restored from an older backup must never make a device lose the newer
words it holds.

- `meta` holds `instance`: a random 128-bit hex id minted when `ink.db` is created and never changed while that
  database lives. Every authenticated API response (every `/api/*` route; `/healthz` stays exactly its two
  fields) carries it as the header **`X-Ink-Epoch`**.
- The client stores the epoch beside its cursor and treats **either** of two conditions as an instance
  mismatch: the header's epoch differs from the stored one, **or** the server's `head_seq` is lower than the
  client's cursor. The second is what catches a restore from backup, where the database (and so the epoch)
  comes back unchanged but the log is shorter than the device's cursor.
- On a mismatch the client **does not wipe**: it fetches `/api/sync/snapshot`, compares each local note's hash
  with the snapshot's head, and re-pushes what is newer as normal ops — `update` with `base_hash` = the
  snapshot head, `create` if the snapshot lacks the path, `delete` if the device tombstoned it — then pulls
  what it lacks and adopts the new epoch and the snapshot's `head_seq`. Two devices that both re-push meet in
  the ordinary conflict flow. The outbox and its conflict entries are untouched.
- A device whose cursor is at or below the restored `head_seq` never saw the lost ops, so the server reusing
  those seq numbers after the restore is safe for it. Deleting `ink.db` and reindexing mints a new epoch, so
  devices diff and re-push rather than assume history; `reindex` on a live database keeps the epoch.
- `410 resync_required` (cursor below the pruned floor) is unchanged: a full resync, after the outbox is
  pushed.

Reason: G12. The naive answer to a server that came back shorter is a destructive resync, and the first real
use of it would be the S10 restore drill — the one day the devices hold the only copy of the newest words.

## D59 — A restored server names the device's next mutation id (settled in the X1 spike)

Settled 2026-12-20 while building X1. D58's restore diff has one collision the decision did not name: the
mutation ledger is inside `ink.db`, so restoring an older backup rolls a device's `last_mutation_id` back with
everything else. The device's pending and re-pushed ops carry ids from its own, newer counter; pushed at the
restored server they are a gap (`409`), and the device cannot learn the server's counter from an error.

- `GET /api/sync/snapshot` takes an optional `device=<id>` and then answers `next_mutation_id` — the id the
  server expects that device's next new op to carry.
- A client that has detected an instance mismatch (D58) renumbers its pending outbox from that value, in
  outbox order, before re-pushing. Fresh ids from the server's counter upward are contiguous, collide with
  nothing in the restored ledger, and keep the per-path order.
- The stolen-from-the-future case is safe by construction: a pending entry whose id is at or below the
  server's counter was never acknowledged, so the restored ledger holds either a terminal non-ok result the
  client already knows about or a `blocked` result that is re-evaluated.
- Nothing else changes: `409 gap` stays a whole-batch refusal, and an ordinary push still requires
  contiguity.

This is the rule the spike found to be missing, not a change to D58's behaviour: restore diffs and re-pushes,
never wipes.

## D60 — The client reads the log before it pushes, and remembers the entry at its cursor

Settled 2026-12-20 from the pi-review pass on X1 (PR #14). D58/D59's restore path had three gaps of the same
family — each one let a client act on a server whose log no longer said what the device thought:

- **A restored server keeps its epoch, and a push can hide the mismatch.** A server restored from a backup is
  the same database with the same epoch; D58's signal is `head_seq` below the device's cursor. But the client
  pushes before it pulls, and a push raises `head_seq` — so a device whose pending op was accepted (or a
  device that reconnects after another device has already re-pushed) sees `head_seq >= cursor` and silently
  misses the ops the restored server is reusing those seq numbers for. So:
  - `meta` gains `cursorMark`: the fingerprint `seq|kind|path|from_path|head_hash|device|ts` of the log
    entry at `cursor`, written whenever a page is applied or a resync adopts a snapshot head. The whole
    entry is in it so two different ops at the same seq — two deletes, or equal-content updates of two
    notes — can never pass for one another.
  - Every `sync()` on an initialised device (epoch known) starts with **one preflight `Since(cursor-1, 2)`**
    before any push: an epoch change, a `head_seq` below the cursor, or an entry at the cursor whose
    fingerprint differs from `cursorMark` are all an instance mismatch → resync. No contract change: it uses
    the `Since` endpoint that exists.
- **Results from the answering server are recorded even on a mismatch.** If the epoch changes between the
  preflight and the push (or a gap is otherwise not visible until push), the per-op results are applied to
  the outbox first — the ops the server already applied are removed — and only then does the resync run.
  Otherwise a create the new-epoch server accepted would stay pending, be renumbered past its counter and
  re-pushed into `conflict: exists`.
- **Resync never queues a path twice, and only re-pushes what is actually newer.** Paths with an unresolved
  outbox entry (pending, conflict or failed) are carried by their outbox entries and are neither re-queued by
  the snapshot diff nor overwritten by snapshot bodies. The diff re-pushes local notes only when the server
  is behind (`cursor > snapshot head_seq`, a restore from an older backup); otherwise the snapshot is the
  truth (a rebuilt database) and local notes absent from it become tombstones unless they have an unresolved
  outbox entry.
- **A pull never overwrites a path the device has unresolved words on.** The skip set is every path with an
  outbox entry in any status, not only `pending` — after a conflict is recorded the path's local content must
  still be the device's own. While skipping, the pull keeps that conflict's `head_hash`/`head_deleted`
  current from the ops it saw, so `resolve` pushes onto the head as it is now; and `resolve` with no
  explicit content defaults to the **conflicted op's own content**, then the replica.

All four are client rules in `web/src/lib/sync/client.ts`; the wire contract is unchanged.

## D61 — Version history coalesces a same-device editing window (G14, settled)

Settled 2026-12-21 by Autumn, before the S3 schema froze. Saves debounce at about 500 ms; without a rule a
day of editing one journal note becomes thousands of `versions` rows in the history screen.

- **The window.** A run of accepted `note.update` ops by **one device** on **one path** inside **5 minutes**
  is one history entry. The window's first version (the base before the first update — the create, or
  whatever version preceded it) stays; the window's **last** version is a single row that is **replaced in
  place** as more updates arrive: same `versions.id`, new `hash`/`size`/`ts`, `parent_hash` kept from the
  first update of the window. The history is therefore `[base, current head]`, not one row per save.
- **What closes the window** (the next update inserts a fresh row): a write by another device, a non-update
  op on the path (`create`, `delete`, `move`, `restore`), an `append` (each capture line keeps its own
  version — the journal's history of moments is the point of `note.append`), a mechanical link-rewrite
  version (G20), or 5 minutes since the window's last coalesced write.
- **What is not coalesced.** `note.append`, `create`, `delete`, `move`, `restore`, importer and ingest
  versions. The rule applies to `fs`-device updates like any other device.
- **The sync contract is untouched.** `sync_log` keeps **one row per accepted op** with its own `seq` and
  `head_hash` (the cursor is per op, D60's `cursorMark` fingerprints the row at the cursor, and the client
  pulls content for each entry's `head_hash`), and `note_contents` keeps every accepted content while its log
  row exists. Coalescing is a `versions`-table rule only; `ink prune` (later slice, `410` below the retained
  floor) is the one thing that reclaims content and log rows.
- The store enforces it inside the same transaction as the op (one query on the path's newest version row);
  no client change.

Reason: G14. The alternative — keep every save forever — makes history unreadable and the DB grow without
bound; diffs are a later optimisation and not needed for v1.

## D62 — Paths are NFC, and a case-fold collision is refused (G16, settled)

Settled 2026-12-21 by Autumn, before the S3 schema froze. The desktop replica lives on a case-insensitive
macOS filesystem and macOS hands out NFD names, so a path has to mean one thing everywhere.

- **NFC everywhere.** Every path entering the vault — a push op, ingest, the importer, the fs watcher — is
  normalised to Unicode NFC **before** validation, storage and comparison. A device that sent an NFD path
  gets the normalised `path`/`to_path` back in the op result and uses that spelling in its replica.
- **Invalid UTF-8 and the structural rules stay refused** with `invalid` and the reason already in
  `PathProblem` (`not_utf8`, `nul`, `backslash`, `slash`, `empty_segment`, `dot_segment`, `too_long`,
  `not_markdown`, `empty_name`). Over 512 bytes is `too_long`; a note over 1 MiB is `too_large`.
- **Case-fold collisions are refused, by name.** After NFC normalisation, a path whose case-folded form
  equals that of a different **live** file is refused as `conflict` with reason `exists`, carrying the live
  file's `head_hash` (so the client shows it as an ordinary conflict on that note). This covers every
  segment (`Projects/a.md` vs `projects/a.md`) and a move whose destination collides. A tombstoned path does
  not collide (it is not on disk). The `files` table carries `path_fold TEXT NOT NULL UNIQUE` (the folded,
  NFC path) so the check is an index lookup and two racing pushes cannot both win.
- **Reported, not guessed.** The importer dry run lists every path it normalised, every collision and every
  refused path by rule; nothing is silently renamed. URL-awkward characters are allowed — paths travel in
  JSON bodies and escaped query params, never as raw URL path segments.

Reason: G16. Normalising only (or allowing case variants) would let two notes share one file on the Mac
replica and lose words the first time it synced.

## D63 — The S3 data-layer calls

Settled 2026-12-21 while landing S3, each a small call the spec left open; all are reversible in a later
slice without touching the schema.

- **A note's title is its filename** (basename without `.md`) until G22 is settled at S4. One definition
  (`vault.Title`) feeds the FTS `title` column, `/api/notes` and `/api/graph`.
- **Attachment bytes live under `<data>/blobs/<hash>`**, not in the vault directory, until S3c decides the
  attachments layout (G15): `PUT /api/blobs/{hash}` arrives before the `blob.put` op names a path, so the
  blob store is hash-addressed; `blobs.path` is that relative path and `GET /api/blobs/{hash}` serves it.
- **`doctor`'s backup heartbeat is a warning until S10.** No backup job exists yet, so an absent
  `data/backups/heartbeat` is reported `warn` and does not fail the run; a heartbeat that exists and is more
  than 48 hours old is a failure, because that means backups stopped. Every other check (config, data dir,
  `.env` mode/owner/keys, database mode and readability) fails with an actionable sentence.
- **Reindex attributes versions to `reindex`** and mints nothing when a file's bytes equal the recorded
  head, so a second run is a no-op and deleting `ink.db` then reindexing restores the same heads. Live notes
  missing from the disk are tombstoned as `reindex`. A file on disk whose name is not NFC is renamed to its
  NFC form on the way in (D62).
- **Links are resolved at write time** against the live files (D10's ranking: exact path, same folder,
  shortest, lexicographic) and re-resolved when a note is created, deleted or re-created and at the end of
  reindex; backlinks are deduplicated per (source, kind). S5 owns the full link syntax and incremental
  resolution.
- **Sync JSON bodies carry `epoch`** beside the `X-Ink-Epoch` header on push, since and snapshot: the header
  is the contract (D58), the body field is what the TS client in `web/src/lib/sync` already reads.
- **Vault filesystem calls go through `os.Root`** (`internal/vault`, `os.OpenRoot`): the OS-level
  containment replaces the string-based `Resolve` check, so no request-derived path can leave the vault
  even through a symlink (and CodeQL's `go/path-injection` sees no unguarded `os.*` call). A write over a
  symlink replaces the link with a regular file; a read or remove through one is refused or removes only
  the link.
- **FTS5 is compiled into `modernc.org/sqlite` v1.64.0 by default** (`-DSQLITE_ENABLE_FTS5` in the generated
  library, pinned by the store's FTS5 test), so no `sqlite_fts5` build tag is needed in the Makefile or CI.
  The guard's STACK-row check covers direct `require`s; transitive `// indirect` modules ride with the
  direct row (`modernc.org/sqlite` pulls nine).

## D64 — Four data-safety fixes from the S3 review

Settled 2026-12-21 from the pi-review pass on S3 (PR #16), each with a regression test.

- **Every recorded mutation advances the device counter, `blocked` included.** D57 records a blocked id so the
  device's ids stay contiguous, but the SQLite store only advanced `devices.last_mutation_id` for terminal
  results; a batch ending in a blocked op left the counter behind and the next push was refused `409 gap`.
  The in-memory store advanced unconditionally, which hid it from the G11 test.
- **An append closes the D61 coalescing window.** Append versions are stored with kind `update` (there is no
  separate append kind), so the store could not tell a coalescable update from an append and a same-device
  update inside five minutes replaced the append's row. `versions` gains `coalesce INTEGER NOT NULL DEFAULT
  0`: only a row with `coalesce = 1` (a plain device/fs `note.update`) may be replaced in place; appends,
  creates, deletes, moves, restores and reindex rows set 0. Migration `0001` is amended before it ships.
- **Reindex and the fs watcher accept a non-NFC name as the disk reports it.** `vault.NameProblem` is the
  structural rule set without the NFC check; `vault.ReadName`/`Exists`/`Rename`/`SameFile` operate on the raw
  name through `os.Root`. Reindex works in two passes: collect every name and refuse any two that normalise
  or case-fold to one path (`store.ErrCollision`) before renaming or writing anything, so an NFD/NFC duplicate
  can never overwrite a note. `ReconcilePath` reads the name the watcher reported (so an NFD drop on Linux is
  found), refuses a collision with an existing note or fold-equal live path, renames to NFC and applies.
  On a normalisation-insensitive filesystem (macOS) the NFD and NFC names are one file (`vault.SameFile`) and
  that is not a collision.

## D65 — The S4 gate calls (settled)

Settled 2026-12-21 from Q&A round 9, before any S4 UI code. Each unblocks a gate named in `docs/BUILD.md` §7.

- **Mockups approved as the UI spec; the rail icon set is kept as drawn** (`notes`, `search`, `daily`,
  `inbox`, `book`, `graph`, `plus`, `prefs`; logo on top). The `ask` captions for screens after S4 stay open
  until their slice.
- **G22, a note's title is its filename** (basename without `.md`), as D63 provisionally set. One definition
  feeds the FTS `title` column, `/api/notes`, the graph and the UI.
- **G13, note paths may appear in the server's own logs on the box.** This supersedes the "route templates,
  statuses and counts only" sentence in `CLAUDE.md` and `docs/STANDARDS.md`: a log line may name a note path,
  never note content and never a secret, and fixtures, tests, CI logs and screenshots stay synthetic-only
  (the public repo rule is unchanged).
- **G13, remote images load one at a time**: each remote image needs its own tap; no remember-the-site
  allow. `img-src 'self' blob: data:` stays the CSP, `referrerpolicy="no-referrer"` on external links, raw
  HTML in notes is escaped (HTML off in the renderer), and any rendered output is sanitised regardless.
- **D35, the app owns four frontmatter keys: `created`, `updated`, `tags`, `aliases`.** It may add or
  maintain them in a sorted key order; every other key and its position is left verbatim, and a malformed
  block is shown as text. An automatic rewrite is a version she can undo, never a silent in-place rewrite.
- **Editor calls:** property values edit in place (one line rewritten); removing a property is Undo, not a
  confirm; deleting a margin note renumbers the rest (`[^3]` → `[^2]`); the format bar is on desktop and
  phone; suggestion chips appear only while typing is paused; tasks stay tickable in Reading mode; the note
  list keeps bookmarks above three tabs (Notes, Folders, Tags).
- **Update screen:** its own page under Settings > App; Update now is one tap (the server snapshots first and
  rolls back on its own); an available update shows only on that page (no dot elsewhere); the build is named
  by its image name (`r74.4e8c9f1`), also in the settings footer, the phone More page and the logo tooltip.
- **S4 ships as one PR**, not split.
- **G6 audit ran read-only over AutumnsGarden** (2,107 notes) on 2026-12-21; the counts and the link rules
  they settle are in `docs/BUILD.md` §3.

## D66 — The S4 implementation calls

Settled 2026-12-21 while landing S4, each a small call the spec left open; all are reversible in a later slice.

- **Reading mode uses markdown-it (`html: false`) + DOMPurify + KaTeX and `classHighlighter` spans** for
  fenced code; icons are `@lucide/svelte`; the content hash is synchronous `@noble/hashes` SHA-256 (the
  content address must be computed inside the same IndexedDB transaction as the edit; `crypto.subtle` is
  async and would let the transaction auto-commit). STACK rows updated; package.json puts the bundled
  runtime packages under `dependencies`.
- **The CSP gains `font-src 'self' data:` and `img-src ... https:`** (plus the existing
  `style-src 'unsafe-inline'`): KaTeX's bundled fonts are data-URI woff2 in its stylesheet, and a remote
  image the person tapped Load on needs `https:` to load. Remote images still never get a `src` until their
  own tap (G13, D65), one image at a time.
- **The live preview is one CM6 `StateField`**, not a view plugin: block replacements (tables, Mermaid, the
  folded frontmatter) may only come from a state field. Markers reveal on the line holding the cursor.
- **Properties edit above the editor** (in place, one line rewritten, remove with Undo, `Tidy` runs the
  D35 automatic rewrite as an explicit, undoable action with `updated` set to today). The frontmatter block
  in the editor folds to a chip unless the cursor is inside it. A task checkbox writes the `[x]`/`[ ]`
  marker in the source; in Reading mode `data-task-line` is the line in the whole note, frontmatter included.
- **The local replica is a minimal IndexedDB store** (`web/src/lib/store`: notes, outbox, meta) behind the
  sync client's `Replica` interface; S8a adds the blobs store, phone cache and service worker.
  `web/src/lib/api/client.ts` is the one typed API module (components never fetch), and it implements the
  sync `Transport`. Saves debounce 500 ms, commit locally then push.
- **`GET`/`POST /api/update`** expose the S9 mailbox to the Updates screen without the data layer: `GET`
  reports the build, `installed`/`not_installed` from the heartbeat, pending flags, and the parsed
  `available.json`/`result`; `POST {action}` writes `requested` (`latest`) or `check` atomically and answers
  `409 conflict` when no heartbeat means the updater is not installed. The app never names an image.
- **The S4 shell builds the rail, the phone tab bar (Notes, Search, +, Today, More) and More**, and stub
  screens for the destinations whose slices write later (Search, Today, Slip box, Literature, Graph) that say
  what is coming. The settings shell carries the pages that do something now (Updates, Sync, This device, Your
  data); the rest of the mockup's settings pages arrive with their slices, so the "which settings do you
  really want" question stays open. Bookmarks have no syntax yet (D25 lands with S6a); the note list shows the
  Bookmarks section empty.
- **The layout breakpoint is 760 px** (rail above, tab bar at and below); main-nav controls are 44 px.
  Mermaid renders lazily with `securityLevel: 'strict'`, and its SVG gets `role="img"` + an accessible name.
- **The web build size budget rises to 10 MB** (the editor bundle), and the CI `e2e` job runs Chromium and
  WebKit desktop plus WebKit phone against one real binary and one synthetic vault per project.

## D67 — S4 review fixes

Settled 2026-12-21 from the pi-review pass on S4 (PR #18), each with a regression test.

- **Tidy frontmatter never loses a line.** `tidyFrontmatter` now lifts out only the spans of the four owned
  properties and keeps every other line of the block byte-for-byte (comments, blank lines, unrecognised keys,
  block-scalar continuation lines), then appends the owned keys in their fixed order.
- **The note list follows `next_cursor`.** `listAllNotes` pages through `/api/notes` to the last page, so a
  vault over the 1,000-note page limit shows every note in the list, Folders/Tags tabs, chips and collision
  checks.
- **Protocol-relative remote images are remote.** `remoteImageHost` treats `//host/...` as remote alongside
  `http(s)://`, and both Reading mode and the live preview use that one predicate, so such an image waits
  behind its own Load tap instead of fetching under the `img-src https:` CSP.
- **Live preview wikilinks navigate.** The editor host delegates `[data-note]` clicks to
  `session.openTarget`, the same path Reading mode uses.
- **The callout marker range ends at the line.** `[!type] Title` is replaced from the marker to the end of
  the line with the title widget: the title draws once and no newline is swallowed.
- **CRLF notes stay CRLF.** The editor detects the note's line separator and sets `EditorState.lineSeparator`;
  the change listener and the sync effect compare and emit via `state.sliceDoc()`, so a CRLF note round-trips
  byte-for-byte through an edit.
- **An API-opened note seeds the replica.** When `openNote` falls back to `GET /api/notes/{path}`, the fetched
  head (hash included) is written to the replica so the next edit is an update against the real head rather
  than a conflicting `note.create`.
- **Deleting a margin note is wired into the UI.** Each footnote item in Reading mode has a Remove button;
  `session.removeMarginNote` calls `deleteFootnote` (renumbering the rest, D65), saves, and offers Undo.

## D68 — S4 review follow-up

Settled 2026-12-21 from the second pi-review pass on S4 (PR #18), each with a regression test.

- **Remote image detection resolves the src the way the browser does.** `remoteImageHost` parses the src with
  `new URL(src, 'https://ink.invalid/')`; anything resolving to a different origin (`http(s)://`, `//`, `///`,
  backslash forms) or to a non-http(s) scheme is gated behind the Load tap, while same-origin paths and the
  CSP-allowed `blob:`/`data:` URLs stay local.
- **Margin-note removal uses the source label, not the rendered index.** The Reading-mode renderer keeps
  markdown-it-footnote's original `[^label]` on each item as `data-footnote-label`; the Remove button passes
  that label to `deleteFootnote`, which deletes that label wherever it appears and renumbers numeric labels
  after it (a named label is removed without renumbering), so notes with gaps or out-of-order references
  delete the right margin note.

## D69 — Remote image resolution under both page schemes

Settled 2026-12-21 from the third pi-review pass on S4 (PR #18); supersedes D68's single-base sentence.

- `remoteImageHost` resolves the src against **both** `https://ink.invalid/` and `http://ink.invalid/`: the app
  is served over https behind `tailscale serve` and over http on loopback, in dev and in the e2e suite, and a
  single-slash form like `https:/host/p.png` resolves off-origin on an http page while staying same-origin on
  an https page. A src is remote if it resolves off-origin under either scheme (`http(s)://`, `//`, `///`,
  backslash forms, the single-slash spellings) or to a non-http(s) scheme; same-origin paths and the
  CSP-allowed `blob:`/`data:` URLs stay local. Tests cover each spelling and the Reading-mode gate.

## D70 — The note menu: rename, delete, and the order around S6a (settled)

Settled 2026-12-21 from Q&A round 10, after she used the deployed S4 live.

- **Order:** a small note-menu slice lands **before** S6a; then the plan's order stands — S6a (daily notes,
  quick capture, slip box), S8a, S8b, S10, S3b (v0.1.0), then S5/S6b/S7/S3c (v1.0.0). She asked to stay on
  the plan; nothing is skipped.
- **Rename:** the title is the filename (G22), so changing the title renames the note's path (`note.move`
  on the wire; `SyncClient.move` already exists). **Incoming basename wikilinks in other notes are rewritten
  in this slice**, one version per touched note in the same log, the way D10 describes — not deferred to S5
  (S5 still owns the full link syntax, resolution ranking and unlinked mentions).
- **Delete:** confirms once, tombstones the note (`note.delete`; nothing is lost), and offers Undo in the
  toast. A Trash screen to browse and restore (G3) stays with S8b.
- **The clipped Settings/Updates panel** she hit live was a layout bug (`.prefs` was not a scroll container
  inside `.main`); fixed in PR #19, not a decision.

## D71 — A docs-only merge after a code merge does not lose the publish

Settled 2026-12-21, found live when PR #19 (the settings/updates scroll fix) merged and then PR #20 (docs
only) merged seconds later while `ci` for #19 was still running: `docker-publish` checked the tip after #20
moved it, skipped #19's tested commit, and the docs-only merge itself never runs `ci` (it is in
`paths-ignore`), so nothing ever published the fix. The publish guard now treats a tested commit as still
publishable when every file changed between it and the tip is one of the docs-only paths `ci` ignores —
docs, mockups, PLAN.md, README.md, SECURITY.md and LICENSE, none of which are in the final image (the last
stage copies only the binary). The image is versioned from the tested commit; `:latest` moves after the scan
as before.

## D72 — The note menu: rename rewrite, case-only moves, delete with Undo

Settled 2026-12-21 while landing the note-menu slice (D70), each a small call the spec left open.

- **The incoming-link rewrite runs in the server's move transaction.** `applyMove` scans the live notes in
  sorted path order before changing anything, finds the notes whose basename-only wikilink or embed resolved
  to the moved path under D10's ranking, and rewrites them with a byte-preserving rewriter
  (`vault.RewriteWikilinks`): frontmatter, fenced code and inline code are skipped, whitespace, `|display`,
  `#heading`, `^block` and a `.md` suffix are kept, and matching is case-insensitive. Path-qualified links
  and the renamed note's own self-links are left alone (D70 says "other notes"). Each touched note gets one
  `update` version and one `sync_log` row in the same transaction, attributed to the reserved device
  `rename` — the mechanical marker S8a's merge can accept without asking (G20) — and never coalesced (D61).
- **A rewrite that would exceed 1 MiB is skipped, not fatal.** The move still succeeds and that note keeps
  its old link; refusing the rename over a link rewrite would strand the person.
- **Case-only renames and tombstoned destinations work.** A case-only move updates the note's own `files`
  row in place (same id, path and fold key updated) so the live fold index never collides; `SaveFile`
  carries a path change and moves the vault file and its index rows. A move whose destination row is a
  tombstone revives that row (D62: a tombstone does not collide); `update`/`delete`/`move` against a
  tombstoned *source* still conflicts as `deleted`.
- **The client pre-checks the common clash.** `renameTarget` keeps the folder, trims, drops a typed `.md`,
  normalises NFC and refuses empty, dotted, slash/backslash, control-character and over-long titles; the
  session refuses a fold-equal live note in the destination folder before queueing the move. The server's
  own `conflict exists` stays the authority for races and tombstone cases.
- **Delete's Undo re-creates at the same path.** Delete confirms once in a small dialog (the taste she chose
  with previews), tombstones through `client.remove`, clears the open note and offers Undo in the toast; Undo
  calls `client.create(path, content)` (allowed on a tombstoned path) and opens the note again. The Trash
  screen stays with S8b (G3).
- **The phone toast sits above the tab bar.** The e2e run found Undo/Close covering the plus button on the
  phone; the toast now clears the 64 px tab bar below 760 px.

## D73 — Note menu review fixes

Settled 2026-12-21 from the pi-review pass on the note-menu slice (PR #22), each with a regression test.

- **A rewrite that would retarget a link is skipped.** Before rewriting a note's incoming basename link,
  the move checks that `ResolveBasename(source, newTitle, postMoveLive)` is the moved path. If another
  live note already has the new basename and would win the D10 ranking for that source (for example a
  same-folder note), the link is left as written rather than silently pointing it somewhere else.
- **A case-only rename onto a tombstoned path revives the tombstone row.** `files.path` is UNIQUE and a
  tombstone can share a fold with a live case variant, so `applyMove` now handles a tombstoned destination
  before the in-place case-only branch: the source is tombstoned first, then the destination row is
  revived. The live fold index never sees two rows and the push no longer fails on the constraint.
- **A path change re-resolves every note's links.** `SaveFile` calls `resolveAllLinks` when the path
  changes, not only when the tombstone flag flips, so path-qualified and markdown links to a case-only
  renamed note update their `dst_path`, and backlinks and graph edges stay attached.
- **The session reloads backlinks after the sync.** Rename and Delete's Undo wait for their push to
  finish before reloading `/api/links/{path}`; loading before the move reached the server read an empty
  backlink set and lost the footer strip and backlink chips until the note was reopened.

## D74 — The S6a gate calls: capture and the slip box (settled)

Settled 2026-12-21 from Q&A round 11, before any S6a code.

- **Capture remembers the last destination.** The quick capture sheet opens on the destination last used on
  this device among New note, Fleeting and Today; a fresh device starts on the note-first New note (D22),
  and `+` stays always in the middle.
- **"Also log it in today's journal" stays off by default.** A new note or fleeting capture lands only in
  its own file; flipping the toggle also appends the dated `- HH:MM <text>` line to today's journal. This
  is D22's reading of "append to the journal with the date", confirmed.
- **The new-note folder picker starts at Inbox each time.** Choosing a folder applies to that capture only;
  destination memory does not carry the folder. A chosen folder path (typed or picked) still applies to
  the note it creates.
- **An empty slip box shows one quiet line.** "Nothing waiting here." under the title; no daily nudge, no
  overdue count, no streak (D29).
- **The box stays on `r110.adcc2a7` for now.** The merged scroll fix and note menu are not deployed yet;
  refreshing the potato and updating the homelab docs wait for her ok.

## D75 — The S6a design calls: daily notes, capture and the slip box (settled)

Settled 2026-12-21 from Q&A round 12 and the plan review, before any S6a code.

- **The Today screen is the daily mockup, with a live body.** Day pager, date heading and note path, a
  Captured today card parsed from the note's `- HH:MM` lines with Add to today, a month calendar whose
  dots mark days with a journal note, and a Body card that is the live-preview editor for the daily note.
  Visiting a day never creates a note; the first edit or capture does.
- **Desktop shortcut `n`** opens the capture sheet when focus is not in a field; `Cmd/Ctrl+Enter` sends
  from the sheet and Escape closes it. The phone's `+` opens the sheet directly; cold start straight to
  the sheet stays S8b (D37).
- **Slip box actions in S6a:** open, Move to folder, Let it go (to `Archive/`, D29), and Send to slip box
  in the note's menu. Suggestion chips, Later and Literature wait for S5/S11.
- **The slip box is the `fleeting` tag.** A fleeting capture lands in `Inbox/<title>.md` with `fleeting`
  in frontmatter `tags`. Move to folder strips the tag and moves the note into the chosen folder; Send
  to slip box adds the tag and moves it to `Inbox/`; Let it go strips the tag and moves it to `Archive/`.
  A destination that already holds that title refuses with a toast; capture-created names get ` 2`, ` 3`.
- **The daily settings file is `_ink/settings.md`** (D47 supersedes the `_margio/` spelling in D42). Its
  frontmatter carries `timezone` (IANA name, default `America/New_York`) and `day_start` (`0`, `3` or `4`,
  default `0`); missing, malformed or out-of-range values fall back to the defaults, never an error. It
  syncs like any note and is written through normal sync ops (no second write path). `_ink/` notes are
  hidden from `GET /api/notes` so app config never shows as a note in the list or folder picker; direct
  reads, versions and sync still include them.
- **The server computes today** (D42) through a new identity-guarded `GET /api/today`:
  `{date, path, time, zone, day_start}` computed from the settings file and the server clock (injected in
  tests), with `time/tzdata` embedded so the distroless image has the zone database. Before the day-start
  hour the logical day is the previous date and the path is the previous day's note; the capture line
  still carries the wall-clock `HH:MM`. Offline, the client computes the same rule from the cached
  settings and the device clock.
- **Capture line rules.** Today capture appends `- HH:MM <text>\n`; continuation lines are indented two
  spaces. Also-log appends `- HH:MM Captured [[Title]]\n`. A leading `\n` is added only when the known
  head is non-empty and does not end with one. When the day note does not exist the append uses
  `create_if_absent`, and the new note is the line alone (blank daily note, D35). The also-log toggle
  resets off on every open; the destination is remembered per device in `localStorage`; the folder
  picker starts at Inbox each open.
- **Capture titles.** The title field is optional; blank derives it from the first line (markdown markers
  stripped, first six words, "Untitled" when empty). Only the typed title parses `/` as a folder path;
  derived titles turn `/` into `-`. A captured note's body is the text with a trailing newline.
- **Offline capture lands on sync.** S6a adds the minimal `online` listener that calls `syncNow`; the rest
  of the sync triggers (visibilitychange, 30 s poll, Web Locks) stay S8a.
- **Every new-note entry point opens the sheet:** the rail `+`, the phone tab bar `+`, and the note list's
  New note (`+` stays always in the middle, D74). The mockup's Capture settings page and templates wait.

## D76 — The S6a watcher race (fix)

Settled 2026-12-21 from the S6a build.

- **The vault watcher reads inside the writer transaction.** Filing a fleeting note strips its tag and
  moves it in one push: the update writes the old path and the move removes it. fsnotify delivered the
  queued write event after the push committed, `ReconcilePath` had read the old file before waiting on
  the writer, and the fs apply then re-created the old path as a live `fs` note (D62's tombstone rule
  saw a missing note and created it). `Engine.ApplyLocalSource` now takes the disk read inside the
  store's write transaction, so a watcher event can only see committed disk state. Regression test:
  `TestApplyLocalSourceReadsInsideTheWriteTransaction`.
- **A case-only rename on a case-insensitive filesystem still logs one `vault change not applied`
  warning.** The watcher's event for the old spelling resolves to the renamed row's fold and is refused
  as a collision; it applies nothing and is harmless. This predates S6a and is left as is.

## D77 — The S8a conflict calls (settled)

Settled 2026-12-22 from Q&A round 13, before any S8a code.

- **Clean merges are one tap (G7).** When the conflicting versions do not overlap, the sync conflict banner
  offers a one-tap Merge that applies both sides; a conflict with a real clash still opens the three-way
  view, and nothing is saved until the person presses Save and sync (D2).
- **"Keep theirs" stays, with the history hint.** The button label is "Keep theirs"; the hint beside it
  says "Your version stays in history and can be restored." ("Keep mine" says the same about the other
  version.)
- **The conflict view is the mockup as drawn.** Base / Yours / Theirs columns with change marks, Keep mine /
  Keep theirs on the columns, Merge showing per-hunk choices (use mine / use theirs / keep both) and a
  result preview, then Save and sync; on the phone the three versions are tabs. The deleted-on-device flow
  offers keep as a new note or discard, never a silent resurrection (docs/BUILD.md §5).
- **The box was refreshed.** On 2026-12-22 the watcher installed `r136.8ff0e45` (from `r117.149a2f5`); the
  homelab page and README digest are updated in the same pass. Later deploys still wait for her ok — the S9
  grant is spent.

## D78 — The S8a calls: the build header, the shell worker, the sync loop and the conflict screen

Settled 2026-12-22 from the S8a plan review, Q&A round 14 and the build.

- **G10: the server names its build on every `/api/*` response and stamps the shell it serves.** `X-Ink-Build:
  <version>` carries the same string `/api/status` reports; `/healthz` keeps its exact two fields and gains
  no header. The Go server inserts `<meta name="ink-shell-build" content="<version>">` into the head of the
  index it serves (HTML-escaped; appended at the end when there is no head, so the doctype stays first) and
  ETags the stamped bytes — a new build is a new shell to every cache, and a cached old shell carries the
  build it was served with. The app compares its own stamp with the header (and listens for the worker's
  `shell-updated` message); a mismatch shows the reload banner in Settings > Sync, names both builds and
  offers Reload, which asks the worker to refresh the cached shell and then reloads. `session.build` is the
  shell's own build; the server's live build stays on `/api/status` and Updates. Why not a build-time stamp:
  no Makefile or Dockerfile plumbing, and the shell shows a new build after any merge to `main`, docs-only
  included.
- **The service worker precaches the shell only.** `web/src/service-worker/index.ts` (its own tsconfig,
  checked by `tsc --noEmit` in `pnpm check`) reads `$app/manifest`; the logic lives in
  `web/src/lib/sw/shell.ts`. The cache is `ink-shell-<hash of the immutable asset names>`, versioned with
  the build; it precaches `/`, the immutable build files and the static shell files (manifest, icons), and a
  failed precache fails the install rather than half-caching a shell. Navigations serve the cached shell at
  once and revalidate in the background (`cache: 'no-cache'`), announcing `shell-updated` when it changed;
  a `refresh-shell` message lets Reload update the cache before it reloads. `/api/*`, `/healthz`, non-GET,
  cross-origin and every other path are never intercepted or cached. SvelteKit's own generated shell
  registers `/service-worker.js` on load (the static fallback carries the inline registration); the app
  does not register it a second time, because two registrations in one load made Chromium install a second
  worker.
- **The sync triggers and pacing.** `web/src/lib/sync/loop.ts`: boot and manual syncs, `online`,
  `visibilitychange`→visible, a 30 s poll while visible, and a 500 ms debounce after a local write. Network
  failures back off 2 s → 60 s (capped, 0.8–1.0 jitter) and reset on the first success; a manual sync drops
  the pending write debounce. One flusher per origin through
  `navigator.locks.request('ink-sync', { ifAvailable: true })` — a busy lock skips the pass without backing
  off, and a browser without Web Locks runs the pass directly. Sync never blocks editing.
- **Conflict answers beyond plain edits.** `SyncClient.resolve` answers delete and move conflicts too: keep
  mine on a delete pushes `note.delete` onto the current head, and on a move pushes `note.move` onto the
  current head. Keep theirs on a move puts the note back at its source with the server's words — a busy
  destination named the destination's head, so the source's head is the op's `base_hash`; a stale source
  named the source's head — and tombstones the local copy at the destination, which is fetched from the
  server when it is opened. A merge on a delete or move is refused.
- **The conflict screen and its banner.** The screen is the mockup as drawn (D77): Base / Yours / Theirs with
  `chg`/`add` marks, Keep mine / Keep theirs with the history hint, Merge with per-hunk Use mine / Use
  theirs / Keep both and a result preview, Save and sync, and tabs on the phone. Deleted-on-device offers
  Keep as a new note / Discard; "deleted here, changed there" offers Keep theirs / Delete anyway; a move
  conflict offers Keep it where it was (busy destination) or Keep mine / Keep theirs (stale source). The
  banner lives in Settings > Sync only (her call, Q&A round 14): "One note needs you." with one-tap Merge
  when the three-way merge is clean (G7) and Review always; several conflicts are walked in order. The
  phone's More tab carries the same sync dot the rail's Settings button does.
- **The replica moves to version 2.** `blobs` (a Blob by content hash, out-of-line keys) joins `notes`,
  `outbox` and `meta`. The upgrade checks each store by name, so a version-1 install keeps its notes,
  outbox and meta and only gains the store; the migration test lives in `replica.test.ts`. Blob sync itself
  is S8b.
- **The e2e harness mirrors tailscale serve.** `web/e2e/server.mjs` runs the real binary one port up behind
  a tiny proxy that adds `Tailscale-User-Login` to every request, because Playwright cannot add its extra
  headers to the browser's own service-worker script fetch and production never has that gap.

## D79 — The S8b calls: device index (G1), device sizing, gzip, history, export and the first sync

Settled 2026-12-22 from the S8b plan review and her go-ahead.

- **G1: the device-side index is in-tree, in TypeScript.** No search library and no FTS on the device: S5
  and S6b build link, tag and search indexes over the replica in plain TS (a few thousand notes), and the
  Go and TS parsers pass the same conformance fixtures. The server's FTS5 index stays for ingest, AI and
  the API. A `STACK.md` row records the in-tree choice.
- **How a device knows its default size.** On first run the device picks medium when the layout
  breakpoint says phone (`max-width: 760px`), everything on the desktop, and stores the choice per device
  (`localStorage`), not in the vault. Settings > This device offers everything, medium and titles only.
- **What medium holds.** The whole title and path index (every path, head hash, size, updated time and
  tombstones), today's note, the open note, saved recents (last opened and last updated), plus bodies of
  the last 200 opened notes or the byte cap measured in D80, whichever is reached first; least recently
  opened evicted. Pending outbox paths (and both ends of a move in the outbox), today's note, the open note
  and attachments are never evicted; attachments are never bulk-downloaded. An index row with no body is
  the normal state (`hasBody: false`); the sync engine never assumes a device holds a given note, hydrates
  a body on open (`GET /api/contents/{hash}`) or in batches (`POST /api/contents/batch`) and keeps the
  head hash in the index either way.
- **Replica version 3** adds `hasBody`, `deletedAt`/`deletedBy` (for the trash list, taken from the delete
  log entry) and `openedAt` (LRU) to note rows. The upgrade checks stores by name, so v2 installs keep
  their notes, outbox, meta and blobs; a migration test pins it.
- **Blob sync.** An attachment created on the device is a `blob.put` outbox op (bytes uploaded by hash) and
  the bytes stay in the `blobs` store; pulled `blob` log entries are an index row only — bytes arrive on
  demand from `GET /api/blobs/{hash}` into IndexedDB, never the HTTP cache.
- **gzip (D44) lands here**, since no earlier slice owned it: `compress/gzip` from the standard library on
  responses the server generated or stamps (JSON, the stamped shell, build assets, markdown), only when
  the client accepts it, with `Vary: Accept-Encoding` and the ETag kept on the identity bytes. Never on
  blobs, `/healthz` stays exactly its two fields and carries no size-changing header it did not have.
- **History reads the server; restore writes through the outbox.** The versions list and its diffs need a
  connection (versions are server data); with no connection the screen says so. Restore is an ordinary
  `note.update` on the current head (or `note.create` for a tombstoned path), so it queues offline like any
  edit and lands as a new version. No permanent delete exists anywhere in the UI.
- **Trash is the tombstoned rows of the index.** Restore fetches the deleted note's last content from its
  head hash when the device does not hold the body, and creates it again at the same path.
- **Export-all zips what the device holds.** A small in-tree store-only zip writer with CRC-32 (no package,
  a `STACK.md` row), every live note body in the replica at its vault path; the UI says how many notes it
  wrote. It works with the server down, as the mockup promises.
- **First sync shows its own screen** on a fresh device while the index and bodies arrive, with counts and
  an interrupted banner that resumes; afterwards it stays reachable from Settings > Your data. The lists
  it shows are honest about what exists: list, text, and the device index (links and tags arrive with S5,
  search with S6b).
- **`navigator.storage.persist()`** runs on first boot; the result is stored and shown in Settings > This
  device with an Ask again button. A pending outbox entry older than 48 hours shows the "slow software"
  warning in Settings > Sync with Export note offered, as the mockup draws it.

## D80 — The D44 numbers, and the medium cache cap they lock

Measured 2026-12-22 with `scripts/measure-s8b.mjs`: a throwaway synthetic vault of **2,110 notes** (the
AutumnsGarden count), served by the real binary on loopback, browser-style gzip accepted. Numbers only, no
note content, and no real vault text is read.

- Markdown on disk (the `.md` files only): **14,138,563 bytes** (~13.5 MiB).
- Largest note: **149,816 bytes**; median note **3,224 bytes**; mean of the middle 90% **3,922 bytes**.
- 200 typical opens: **~784,400 bytes** (~766 KiB, 200 × the mean typical note).
- First sync of all 2,110 bodies, loopback: **one body at a time 0.34–0.73 s; `POST /api/contents/batch`
  (22 requests of 100) 0.11–0.12 s**. The win is request count — 2,110 round trips to 22 — which on a
  phone over the tailnet is the part that matters.
- **The medium cap (locked):** bodies of the last **200** opened notes or **8 MiB** of note bodies,
  whichever is reached first; least recently opened evicted. 200 typical opens fit in 8 MiB with room for
  long journal entries, while a phone never holds more than 8 MiB of markdown. Everything else in D79
  (index always whole, today/open/outbox never evicted) holds.
- Side finding for S5: reindexing 2,110 notes with no links takes ~14 s, but with a few wikilinks a note
  the same reindex goes past 3 minutes — `resolveLink` runs a `LIKE` scan over every live file for every
  link (`internal/store/index.go`). Right when the link index is S5's subject, not now.

## D81 — Where S8b's history, trash and first-sync screens live

Settled 2026-12-22 from her taste answers while S8b was being built (Q&A round 16).

- **History is in both places.** The Links drawer gains a tab row — Links | History — and the note's ⋯ menu
  gains a History row that opens the same versions list, diff and Restore controls as its own screen with
  a Back to note button. The diff shows the selected version against the one before it (first version =
  all additions), long unchanged runs collapse to an ellipsis with three lines of context, and Restoring
  selects the new head the restore writes. Versions are newest first, as the server returns them.
- **Trash is reachable from Settings > Your data and the phone's More tab**, nowhere else (no note-list
  footer button). A trash row shows the title, the folder, and "deleted <when> on <device>", where another
  device's id is shown as "Another device" since the API carries ids, not names.
- **The first-sync screen shows itself on a fresh device** while the index and bodies arrive, then stays
  reachable from Settings > Your data; it never blocks the phone's cold-start capture sheet.

## D82 — S8b review fixes: opening bodies, protecting the open note, first-sync completion

Fixed 2026-12-22 after the pi-review round and the first e2e run on PR #27.

- **`openBody` never rolls a head back.** The body fetch is by hash outside the transaction; inside it the
  row is written only when `cur.hash` still equals the hash fetched. If a pull landed a newer head while
  the fetch was in flight, the write is skipped and the open goes round again with the new hash (up to
  three tries, then an error rather than a stale word). Same guard style as `prefetch`.
- **The path being opened/prefetched is protected during its enforce.** `enforceSizing(extraProtected)`
  takes paths to keep for that pass, and `openBody(path)` / `prefetch(paths)` pass their own paths; the
  session also re-applies its sizing (`applySizing()`) whenever `currentPath` changes (delete, rename,
  move, slip-box moves), so titles mode and the medium caps never evict the open note mid-open and the
  next `reloadFromReplica` cannot blank the editor.
- **First-sync completion follows a successful sync pass, not `/api/status`'s count.** The server's
  `notes` count includes `_ink/` notes and can drift; `firstSync.indexSynced` becomes true when a sync
  pass succeeds, and from then on completion depends only on the index being here and the bodies this
  device's sizing wants having arrived. Before that, the server count is the guide. The screen shows the
  synced total once the index is complete.
- **`reloadFromReplica` never clobbers in-flight typing.** The replica read is asynchronous; the row is
  only written to the editor when the same note is still open and `content === savedContent` after the
  read too. Previously a sync that finished between the click and the first keystroke could reset the
  editor to the replica's older text and leave the debounced save with nothing to push (the CI e2e
  failure on `menu.spec` "delete confirms once"). Regression test in `session.test.ts`.

## D83 — The S10 backup calls: crypt remote, key custody, bundle, tile line, schedule and drill

Settled 2026-12-23 while building S10. She said to do all the Cloudflare work with the `cf` CLI ("you can
use CF for all the cloudflare stuff, the cli ... lets make it happen. get started right away").

- **Encryption: `rclone crypt` over a bucket-scoped remote.** `r2ink` is an R2 S3 remote for the
  `ink-backups` bucket with a token carrying only *Workers R2 Storage Bucket Item Write* on that bucket;
  `r2inkcrypt` is a `crypt` remote over `r2ink:ink-backups`. Both live only in the deploy user's
  `~/.config/rclone/rclone.conf` (mode `0600`), never in the repository, the container or `.env`. The
  bucket never holds plaintext notes, and revoking the token breaks the nightly job and nothing else.
- **Key custody.** The job runs unattended on the potato, so the obscured crypt passphrase must sit in
  that host rclone config; the passphrase's readable recovery copy is kept **off the potato** (her password
  manager, with a copy written to her Mac the day it was made) so losing the box never loses the ability
  to decrypt what it backed up. It is never in the repo, the container, a log or `.env`.
- **`ink snapshot -out PATH`** names another snapshot inside the data directory (default
  `backups/pre-update.db`), resolves it under `-data`, and refuses an absolute or escaping path. It opens
  the written copy again with `store.Readable` before reporting success. The nightly job writes
  `backups/nightly.db` so it can never satisfy the watcher's "`pre-update.db` exists" check.
- **One bundle a night: `ink-YYYY-MM-DD.tar.gz`** with `ink.db` (the snapshot) at the root and `vault/`
  (notes, paths verbatim) and `blobs/` (attachment bytes by hash, D63 — they live outside the vault)
  beside it, so restoring is extracting into an empty data directory. The archive is checked with `tar -tzf` before upload; `rclone copyto` (never `sync`) sends it
  through the crypt remote; the object is read back and its SHA-256 compared with the local bundle;
  retention keeps the newest 30 matches of `ink-*.tar.gz` and deletes the rest; nothing else in the
  bucket is touched.
- **Heartbeat: `data/backups/heartbeat`**, a UTC timestamp written atomically on success only. The store
  owns the path and threshold (`Store.BackupHeartbeat`, `BackupHeartbeatStale` = 48 h); `doctor` keeps a
  missing heartbeat as a warning (a fresh install has not had its first night) and a heartbeat older than
  48 h as a failure.
- **The tile line** is `GET /api/status`'s `backup_age`: `"2h ago"`, `"3d ago"`, `"none yet"` or
  `"unknown"` when the heartbeat cannot be read. Meridian's tile shows it as a `backup` vital; because
  `/api/status` is inside the identity lock, that probe sends `Tailscale-User-Login` in Meridian's auth
  header (Meridian's config is host-only; the repo snippet carries a placeholder login).
- **Schedule: 04:10 with `RandomizedDelaySec=20min`, `Persistent=true`** — after Harbor (03:10), Sepia
  (03:30), Cinnabar and Pixelsort (03:40) and Glimmer (03:50), and off the hour.
- **The drill**: pull the newest bundle into an empty directory; compare the vault's file count and
  SHA-256 manifest against the live `data/vault/` and the restored server's `/api/sync/snapshot` (note
  count and head hashes) against the live one; then push a newer note from a device whose cursor is above
  the restored head and see the push accepted rather than a wipe (G12: `TestG12RestoreFromBackupDiffsInsteadOfWiping`).

## D84 — The phone frame: safe-area insets grow the chrome instead of squeezing it (issue #30)

Settled 2026-12-23 from her report that the installed PWA's top and bottom were blurred/pushed like the
chrome was stretched thin and the top was not usable.

- **Insets as variables.** `:root` defines `--safe-top/right/bottom/left` from
  `env(safe-area-inset-*, 0px)`, and every rule uses the variables. That keeps production behaviour the same
  and lets Playwright simulate a notched iPhone by setting the four properties on `:root`.
- **The chrome grows; the content row stays whole.** `box-sizing: border-box` means padding inside a fixed
  height eats the row. So `.tabbar` is `height: calc(60px + var(--safe-bottom))` with the inset as
  `padding-bottom`; `.top` is `min-height: calc(52px + var(--safe-top))` with the inset as `padding-top`;
  `.main`'s phone bottom padding is `calc(64px + var(--safe-bottom))`; the toast sits at
  `calc(76px + var(--safe-bottom))`; the note menu opens at `calc(52px + var(--safe-top))`. The capture
  sheet's existing bottom/side padding switches to the variables.
- **Every screen pads itself, not just `.top`.** `.prefs` (Settings, Updates, More, slip box, history, trash,
  first sync, placeholders), `.daily` (Today) and `.conflict` now pad their own top, bottom and sides by the
  insets, because they do not sit under `.top`. The drawer `.panel` (z-index 11) pads its top by the notch
  and ends above the fixed tab bar (`bottom: calc(60px + var(--safe-bottom))`), because a bottom pad alone
  left the last rows hidden behind the z-index 20 tab bar. The dead `.page` rule is gone.
- **No body bounce or focus zoom.** `html, body` are `overflow: hidden` with `overscroll-behavior: none` and
  `text-size-adjust: 100%`; `.app` keeps `height: 100vh` before `height: 100dvh` as the fallback. Inputs that
  could be focused on the phone (`.title-input`, `.props input` — capture fields were already 16 px+) are
  16 px so iOS does not zoom the page and shift the frame on focus.
- **Tests.** `web/e2e/phone.spec.ts` gains three phone-only Playwright cases that set the four insets
  (`47px` top, `34px` bottom), then assert the top bar's height and control clearance, the tab bar's grown
  height and controls stacked above the inset, the scroll area ending above the tab bar, every screen's
  padding (More, Today), the drawer ending above the tab bar, the capture sheet and toast clearance, and the
  16 px input sizes.

## D85 — The iOS bottom band: default status bar, standalone 100vh, no root overflow lock (issue #30 follow-up)

Settled 2026-12-23 from her r177 screenshots: the top sat right after the safe-area fix, but a dead band
one status-bar tall (62 px on her iPhone) showed at the bottom in every screen and sheet.

- **Cause: the iOS 26+ Home Screen standalone viewport regression** with `apple-mobile-web-app-status-bar-style:
  black-translucent` + `viewport-fit=cover`: at launch the layout viewport is sized short by the top
  inset (`100dvh`, `innerHeight`, fixed `bottom: 0` all stop a status bar above the screen bottom) while the
  safe-area numbers still read normally. It also explained the old r152 shell's blurred top before the
  safe-area fix.
- **The status bar style becomes `default`.** Content starts below the status bar (painted with `theme-color`
  #15120f), so the viewport is never sized under it and the bottom lands flush on the screen. iOS bakes this
  meta into an already-installed icon, so existing icons keep the old style until re-added; the CSS fix
  below covers them in the meantime.
- **Standalone takes `100vh` for the root and `.app`.** In `@media (display-mode: standalone), (display-mode:
  fullscreen)`, `html, body, .app { height: 100vh }`: `100vh` is the full screen height in that context and
  makes iOS grow a short viewport to full screen (the browser-tab rule stays `100dvh`). Fixed elements
  (`position: fixed; bottom: 0`) then follow.
- **`html, body { overflow: hidden }` is reverted** (it came in with D84): the root can stay scroll-free
  because `.app` is `overflow: hidden`, and locking the root is one of the things reported to stop iOS
  growing a short standalone viewport. `overscroll-behavior: none` and `text-size-adjust: 100%` stay.
- **Tests.** `web/src/lib/pwa.test.ts` pins the `default` status-bar meta (and no `black-translucent`) and
  the standalone `100vh` rule; the phone Playwright safe-area cases still pass with the variables.

## D86 — The installed app updates its shell itself (G10 follow-up)

Settled 2026-12-23 from the r152-to-r177 stale-shell incident she hit while testing the phone frame: the
installed app stayed on a cached shell for days because it resumed without navigating, and the only Reload
button was in Settings > Sync.

- **Component drafts are tracked, not focus.** Three component-local text drafts report to the session
  and clear on unmount: the capture sheet's title/text (`captureDraftDirty`), the note title rename
  (`renameDraftDirty`), and the property editor's changed value or half-typed new row (`propDraftDirty`,
  remounted by `{#key session.noteIdentity}` (incremented only in `openNote`, not on rename/move) so
  switching notes clears it and a same-note path change keeps the editor and its draft).
  `textDraftDirty()` is true while any holds words, so focus moving off a field (or an iOS button tap that
  does not blur the editor) cannot hide a draft. The CodeMirror editor's words are covered by
  `content !== savedContent`, so a focused but saved editor does **not** block an update.
- **Cold open updates silently, once.** After boot is ready, if the shell is stale against the server's
  build (the `X-Ink-Build` header on the status call), `canAutoUpdate` requires clean state — not saving,
  content equal to the saved content, and no text draft. `claimAutoUpdate` records the
  target build in sessionStorage (`ink-auto-update-for`), so a shell that cannot refresh is never reloaded
  in a loop; the app then runs `reloadApp` (below). If auto-update cannot run, the update bar is the
  fallback.
- **A visible update bar on every screen.** Whenever the shell is stale and the app is ready, Shell renders
  a fixed pill at the top (`role="status"`, "A new version is ready" + **Update**), positioned below the
  top safe-area inset. The Settings > Sync banner still names both builds and offers Reload; the
  app-wide pill is what makes a deploy visible without hunting. Detection needs no new polling: the sync
  loop already runs a pass on `visibilitychange` → visible, so a resumed app sees the new server build in
  the response header and marks itself stale.
- **Reloading refuses to lose a draft.** `reloadApp` first refuses while any text draft is dirty (a toast
  says to save or close the draft); then it awaits `flushSave`, which returns whether the words are safe
  on this device (true when nothing was pending; false when hydration or the local write failed instead of
  swallowing it), and checks `content === savedContent`. Only when both hold does it ask the worker to
  `refresh-shell`; **after that wait (up to 2 s) it checks `stillSafeToReload` again** — any text draft or
  unsaved editor words — in case typing started in the meantime, and aborts with a toast instead of
  reloading if so. Otherwise it reloads, and the update bar stays on any abort.
- **Tests.** `web/src/lib/app/updates.test.ts` pins the clean-state rules (including a typed draft
  blocking auto-update) and the per-target claim (happy, bad, sad). `web/e2e/conflict.spec.ts`'s G10
  coverage is four cases: a cold open silently updates a cached older shell; a stale shell shows the
  update bar everywhere and Update reloads; the Settings > Sync banner still names both builds and its
  Reload works; and a typed capture draft (focus moved off the textarea) blocks Update and survives with
  the sheet still holding the words.

## D87 — Sync's empty lists were null, a retry control, and honest failure reasons (issue #35)

Settled 2026-12-23 from her report that the phone PWA said it was Offline with Tailscale on, held notes
locally that would not go, and offered no way to force a reconnect.

- **Root cause: empty Go slices encoded as `null`.** `store.txn.LogSince` and `LiveFiles` declared `var out
  []T`, so a quiet sync pass answered `{"ops":null}` (and an empty vault's snapshot `{"files":null}`). The
  TypeScript client read `page.ops.length` / `ops.find` on that null, threw a `TypeError` inside the sync
  loop, and `SyncLoop` reports any throw as a failed pass — so the app showed **Offline** even with the
  network and Tailscale fine, and every "nothing new" pass crashed the same way. Fixed in the stores
  (`out := []T{}`), in `MemStore.LogSince`, and normalised in `Engine.Since`/`Snapshot`; pinned by
  `TestEmptyCollectionsAreArrays` (ops/files/notes/results/tags, including a since at the head) and
  `TestSinceAndSnapshotEmptyAreNonNil`. Server contract: every JSON array is `[]`, never `null`.
- **Honest failure reasons.** `web/src/lib/app/syncstatus.ts` maps a failed pass to the dot and sentence
  Settings > Sync shows: `TypeError`/`AbortError` → **Offline**, "Could not reach the server. Check that
  Tailscale is connected on this device."; `ApiError` 401/403 → **Could not send**, "The server refused
  this device (…). Tailscale may not be passing your login through."; 5xx → "The server had a problem (…).";
  other statuses → "The server answered N."; anything else → a generic sentence. It never echoes the error
  message (client errors can contain a note path). A recorded conflict still outranks a failed pass, and a
  successful pass clears the reason. Unit tests cover offline, refused, 5xx, other and path-safety cases.
- **A way to force a retry and see the queue.** Settings > Sync gets a **Sync now** button (always,
  disabled while syncing) that calls `session.syncNow()` → `loop.now()`, cancelling backoff and running a
  pass immediately; when the state is offline/failed a banner shows the reason with **Try again**; the
  device card gains **Waiting to send** (pending outbox count, refreshed after each local write, after
  every pass, and in `syncNow`'s `finally` so a direct write whose pass fails offline is counted, as is a
  partial push whose pull failed).
- **Refused ops are derived from the outbox, not one pass.** Refused entries stay in the outbox as
  `status: 'failed'` and `pushPending` never retries them, so `refreshOutbox` counts both pending
  (`outboxWaiting`) and failed (`outboxFailed`) entries; `afterSync` and `onFailure` keep
  `syncDot = 'failed'`, `syncRetryable = false` and "N change(s) were refused by the server." while
  `outboxFailed > 0`, across later clean passes and network hiccups, and Settings lists **Refused by the
  server** beside Waiting to send. Try again is hidden and the copy says those changes stay on this device.
  Network/server errors with no refused entries stay retryable.
- **Failure settling is ordered and guarded.** `onFailure` stores `handleSyncFailure` in `failureWork`
  (like `afterSyncWork`), which `syncNow` awaits after `loop.now()` so callers (`afterBoot`,
  `retryFirstSync`) never read a transient `'syncing'`; a per-pass token (`passSeq`, incremented in
  `onStart`) makes a stale settle a no-op when a newer pass has started, and a rejected outbox read falls
  back to a generic retryable failure instead of an unhandled rejection stuck on Syncing. Unit tests in
  `session.test.ts` pin the refusal-then-throw path and the stale-settle guard.
- **Tests.** `web/e2e/sync.spec.ts` covers a deterministic failed fetch showing the reason and recovering
  via Try again, a seeded refused entry staying flagged across a clean pass, an offline settings change
  counted after a failed Sync now, and a note captured offline waiting (count 1) then reaching the server
  on reconnect.

## D88 — Dangling wikilinks create the note, and `[[` opens a file picker (plan addition)

Settled 2026-12-23 from her note while planning the next slices: tapping a `[[wikilink]]` with no note
named it left her with no way to create one, and there was no way to pick a file to link.

- **Tapping a dangling `[[Note]]` creates and opens it.** Works from Reading mode and the live-preview
  link; the link is already in the note, so the note is created once through the normal write path
  (offline-safe via the outbox), never twice on a double tap.
- **`[[` opens a mini command-palette overlay under the cursor.** Typed text filters notes by FTS5 search
  (body text included, `GET /api/search`) plus title/path match from the replica; `![[` uses the same
  picker and also matches attachments by filename. Enter inserts the link/embed (alias preserved), arrows
  move, Escape closes without touching the editor; `#` tag autocomplete stays.
- **A create-new row when nothing matches.** `Create note "name"` creates the note and inserts the link;
  dismissing leaves `[[` as literal text.
- **Placement.** Tap-to-create, the picker and the create-new row land in S5; S6b supplies the
  device-side search index and shared ranking so the picker works offline and the same matches power
  search and the quick switcher. The overlay's mockup frame (estate palette, anchored under the cursor,
  not a full-screen sheet on desktop) is looked at before S5 code, per D31.

## D89 — S5 links, backlinks, tags: the slice's calls and build scope

Settled 2026-12-23/24 from the S5 plan review and her answers: build the full S5 slice now (ahead of
S3b import, which stays not started); sync the full link index so backlinks are complete offline even on
a medium-cache phone; note transclusion `![[Note]]` renders the transcluded body inline in Reading mode
and as a card in the live editor.

- **Dangling link creation.** Tapping a dangling `[[Note]]` (Reading mode, live preview, or a dangling
  outgoing link in the Links panel) creates and opens the note. A basename-only link creates in the source
  note's folder (`Folder/Note.md`; root when the source is at the top level); a path-qualified link creates
  at that exact path + `.md` (NFC, trimmed; invalid paths and control characters are refused with a toast
  and create nothing). An existing case-folded match opens instead of creating; a tombstoned path is
  re-created as a normal `note.create`. One create per tap: an in-flight/pending target is deduped and the
  replica row is written immediately, so a second tap opens it. Offline goes through the ordinary outbox.
- **The `[[` / `![[` picker.** Typing `[[` in the live editor opens a mini command-palette overlay anchored
  under the cursor with the existing estate tokens, clamped into the viewport and above the phone keyboard/
  safe areas; rows are 44 px on the phone. A local title/path match is immediate, `/api/search` FTS5 body
  results merge in online (deduped; exact title/path first, then title/path, then bm25), capped at 12, and
  offline uses the local match. Empty query lists recent notes. `![[` uses the same picker and also
  matches attachment filenames from the replica. Enter/click/tap inserts basename when unique else the
  vault path (attachments use filename when unique else path), arrows move, Escape closes and leaves the
  typed text literal, `|` closes the picker so aliases are typed normally. The create-new row
  (`Create note "name"`) appears only for `[[` when the typed name matches no note and creates + inserts
  the link without navigating away. No trigger inside code fences, inline code or frontmatter. `#` tag
  autocomplete reuses the same overlay with the local tag index.
- **Sync the full link index (G1/D79 extended).** The server exposes `GET /api/index/links` (identity,
  no-store, gzip-able): every live note's `{path, aliases, links:[{dst_raw, kind}]}`. Replica version 4
  adds a `links` store keyed by source path. The device indexes server rows, overwrites them for every path
  not touched by pending outbox entries, and parses local note writes in the same replica transaction;
  attachments stay in their existing store. Resolution (path, basename ranking, aliases) runs in TS over
  the replica's own path/alias/link rows, so backlinks and Links out are complete offline on every cache
  mode. Tags stay on note rows (server lists refreshed on sync; local writes update them from the held
  body). Conflicting/pending paths keep the locally parsed row until the outbox resolves, then the next
  successful sync refreshes from the server.
- **Aliases and ranking.** `aliases:` frontmatter entries resolve as link targets in Go and TS; exact
  path wins, then basename matches, then alias matches; within a group the same ranking (same folder,
  shortest path, lexicographic) applies. The server gains migration `0002` for a `note_aliases` table and
  re-parses live notes once on upgrade. Link resolution runs against the live file list loaded once per
  transaction (removing the per-link `LIKE` scan D80 measured). A path-qualified move/rename rewrites
  incoming wikilinks, embeds and internal markdown links through full resolution, preserving aliases,
  headings, embeds' widths and percent-encoding, and never retargeting to another note.
- **Heading links.** `[[Note#Heading]]` resolves the note and carries the heading as an anchor; display
  text strips the heading unless `|display` is given. Opening scrolls to the heading (best effort, reading
  and live preview). `[[Note^block]]` stays unimplemented (v1): resolves the note only.
- **Transclusion.** Reading mode renders `![[Note]]` as the target's sanitised body inline with a small
  header link and cycle/depth guard (missing target shows the dangling create affordance). Live preview
  keeps a compact embed card that opens the note; no nested editor. Image embeds remain placeholders until
  S3c.
- **Tags UI.** The Drawer's tag rows become buttons that filter the Notes list to that tag (with a clear
  control); the `#` autocomplete lists tags from the replica's tag rows plus the open note's current words.
  Folder tree work stays with issue #34.
- **Shared fixtures.** One JSON fixture under `internal/vault/testdata/` pins markdown link/tag parsing,
  alias parsing and link resolution; both the Go tests and the TS Vitest suite read it.

## D90 — S5 landed: link index storage, aliases and picker details

Settled 2026-12-24 while building S5 on D88–D89.

- **Aliases are an indexed table, not a scan.** Migration `0002_aliases.sql` adds `note_aliases(path,
  alias, alias_fold)` with an index on `alias_fold`; the store clears and rebuilds it with links/tags and
  backfills it for an existing vault when the migration lands. Resolution runs in `vault.LinkResolver`
  over one live-file snapshot per transaction (`byPath`, `byBasename`, `byAlias`), which removes the
  per-link SQLite scan D80 measured; the TS resolver has the same maps and shares the conformance fixture.
- **One backlink row per source note.** A note that links a target with both a wikilink and an embed (or
  several spellings) appears once in the backlinks list; the panel key includes the kind and the device
  link index keeps one row per source. The server still returns distinct `(path, kind)` rows.
- **The device link index syncs from `GET /api/index/links`.** Replica version 4 adds a `links` store
  keyed by source path; the client parses its own note writes into that store in the same transaction as
  the note and outbox entry, and preserves locally parsed rows for paths touched by an unresolved outbox
  entry while replacing the rest from the server after a sync pass. Tags stay on note rows (server lists
  plus locally computed tags for held bodies). Medium-cache phones therefore have complete backlinks
  without holding every body.
- **Picker details.** `[[`/`![[` are only detected outside fenced code, inline code and frontmatter, and
  only on the current line before the cursor; offsets are converted to document offsets before inserting.
  `![[` never shows a create-new row (transclusion creates only existing notes/attachments); no row is
  shown when the query resolves to an existing note or alias. The tag picker drops the exact partial
  query (typing `#wri` shows `#writing`, not the half-typed `#wri` from the open note). The overlay is a
  fixed-position list clamped to the visual viewport, 44 px rows on the phone, with a listbox/option
  structure and keyboard handling in CodeMirror's highest-precedence keymap.
- **Transclusion fallbacks.** Reading mode renders an unheld body as an unavailable transclusion card
  naming the note, and cuts cycles at depth 3; live preview shows a compact embed card. `[[Note#Heading]]`
  strips the heading from display text, keeps it as `data-heading`, and scrolls the opened note to the
  matching heading line (best effort) in both Reading and live preview.
- **Tag filter.** The note list's Tags tab rows are buttons that filter the Notes tab (and select it);
  Clear restores the list. Folder-tree expansion stays issue #34. Notes held in the replica compute tags
  from their body; index-only rows use the server's copied tag list.

## D91 — S5 review fixes

Settled 2026-12-24 from pi-review on PR #39:

- **Self-links in a moved note rewrite too.** The move's destination row gets a rename-attributed update
  version after the other notes' rewrites; the move log row keeps the pre-rewrite head and the pull applies
  the update row, so `[[Old]]` inside `Old.md` becomes `[[New]]` on rename instead of dangling.
- **Transclusion links carry their source note.** Every rendered wikilink anchor has `data-source` (the note
  that authored it); Reading mode uses it for dangling checks and `openTarget`, so same-folder/ambiguous
  links inside a transcluded note resolve and create relative to that note, not the host. The root note's
  path seeds the cycle stack, cutting direct self-transclusion and indirect cycles at the root.
- **Closed links never trigger the picker.** Clicking inside an existing `[[...]]` whose `]]` is later on the
  line no longer opens the picker; a new unclosed `[[` before another link still does.
- **Switching notes clears the picker.** `EditorPane.mount` closes the picker, resets the dismissed offset,
  and removes the previous view's scroll/resize listeners, so a stale trigger cannot insert into a new note.
- **Path-qualified create targets ending in `.md` work.** `createTargetFromLink` strips `.md` before splitting
  segments, so `[[Projects/Ink/Sync.md]]` creates `Projects/Ink/Sync.md` like the extensionless spelling.

## D92 — S5 review follow-up: self-links, batched edits and async picker accepts

Settled 2026-12-24 from pi-review's second pass on PR #39:

- **Self-link rewrite resolves from both sides of the move.** `vault.RewriteMovedLinksFrom` takes a pre
  and post source path; the moved note uses `oldPath` before and `newPath` after, so a rename whose old
  folder holds another note with the new title still rewrites the self-link, and a folder move that keeps
  the title does not rewrite a still-valid basename link.
- **The move result names the post-rewrite head, and queued ops in the same push batch are rebased.** A
  `Push` call carries a per-batch map of destination rewrites; a later `note.update` on that destination
  with the pre-rewrite `base_hash` has its mechanical self-link rewrite applied to the edited content and
  is accepted against the rewritten head (delete/move ops just remap the base hash). The move result's
  `HeadHash` is the rewritten head so clients see the server's real state.
- **An in-flight create acceptance is tied to its view.** `EditorPane.accept` captures the `EditorView` and
  picker token; if a note switch or dismissal changes either before `createLinkedNote` resolves, the old
  trigger is not inserted into the new note.

## D93 — S5 review follow-up: chain move rebases across edits and moves

Settled 2026-12-24 from pi-review's third pass on PR #39:

- **The batch hash chain is keyed by the device's unrewritten content hashes.** A `moveFix` holds a map
  from locally authored content hashes to the server head after its mechanical steps plus the ordered
  list of rewrite steps. Every accepted rewritten update records `Hash(content before rewrite)` -> the
  new server head instead of consuming the fix, so a move followed by several queued saves chains through
  (`h0 -> head0`, `Hash(edit1) -> head1`, …).
- **Consecutive moves carry the chain and append a step.** A move that finds an existing fix copies its
  chain and steps, updates chain values that pointed at the pre-move server head to the new head, maps
  the original local base hash to the new head, and appends its own rewrite step when the self-links
  change. Update content is rewritten through every step in order. A path's fix is removed only on a
  delete or when the batch stops using it (blocked/refused path), never after the first accepted edit.

## D94 — Swipes: back, the two panels, and swipe down to close

Settled 2026-12-24 from her note while using the phone app: there was no way to swipe back, bring in a panel
or swipe a sheet closed, and she wants as much of that as the app can carry.

- **Right goes back.** On a side screen (Settings and its pages, History, Trash, Search, More, the slip box)
  a right swipe anywhere returns to the previous place. On a note or a day, where right also means "note
  list", only a swipe starting within 28 px of the left edge goes back; with nowhere to go back to it opens
  the note list.
- **Panels.** Right from the body of a note opens the note list; left opens the note's links. On the phone
  the links panel now sits on the right, so it arrives the way the finger travels. Swiping a panel or its
  scrim back toward its side closes it, following the finger.
- **Swipe down closes the capture sheet** (typed words are kept, D95). A toast can be flicked off either
  side.
- **Who keeps their own drag.** Inputs and textareas, anything that can still scroll that way (the format
  bar, link strip, tables, code), a text selection, a long press and two fingers are never taken.
- **The history is in memory only** (`web/src/lib/gesture/trail.ts`, 50 places); a reload starts fresh.
  Conflict and first-sync screens are never returned to, and deleted notes are skipped.
- **Touch events, no library.** Mouse and trackpad are unaffected, and nothing is pushed to browser history,
  so an installed app has one back gesture, not two. In a Safari tab the very edge still belongs to Safari.
- **Not included:** pull down from the top bar, which belongs to the command palette, not built yet.

## D95 — Closing the capture sheet keeps the words

Settled 2026-12-24: Close, a tap outside, Escape and swipe down used to drop whatever was typed, against
"never lose a word". She asked for that to be fixed.

- **Closing keeps the draft** (title, text, folder, also-log) and the sheet opens with it next time, also
  after a restart. It lives in this device's `localStorage`, not the vault, until saved; a browser that
  refuses storage holds it in memory for the visit.
- **No question on close.** Keeping the words costs nothing, so there is nothing to confirm.
- **Discard** appears once there are words and takes a second tap. Saving clears the draft.


## D96 — Folders expand in place

Settled 2026-12-24 (#34, her answer via the question tool: expandable folder rows). The drawer's Folders
tab listed folder counts but no way to see or open the notes inside a folder on the phone.

- **The row is the control.** Each folder row is a 44 px button with `aria-expanded` and `aria-controls`,
  a chevron that turns with the state and an open/closed folder icon. Tapping it expands that folder's
  notes in place, as note rows indented under it; tapping a note opens it and closes the drawer. Several
  folders can be open at once, and the open set lives only while the drawer is open.
- **Flat, indented rows.** One row per folder path (`Journal` and `Journal/2026` are separate rows), the
  root row `(top level)` first, the rest sorted by name, nested paths indented 18 px per level. Groups are
  keyed by the real folder path (`''` for the root) so a real folder named `(top level)` stays separate; the
  label is display only. The count is the folder's own notes, as before, not its descendants.
- **The plus makes a note there.** Each row's `+` opens the capture sheet as a new note in that folder
  (`session.openCaptureIn`) without changing the remembered destination (D74); a kept draft still keeps
  its own folder (D95). The root row's plus passes `''`, and the capture sheet names the empty folder
  `(top level)` everywhere and always offers it in the folder list.
- **Count in `--ink-dim`.** The count text sits on the row's hover fill in axe, where `--ink-faint` falls
  below 4.5:1.

## D97 — The importer is a dry run first, writing through the normal log (S3b)

Settled 2026-12-24, S3b plan reviewed and approved with the skip rule ("all hidden trees + thumbnails/").

- **Shape.** `internal/importer` is a pure `Scan` + `Build` plan plus an apply loop; `ink import -from DIR
  [-data DIR] [-mode notes] [-apply]` is a dry run unless `-apply` is passed. The plan reports found,
  to import, already identical, collisions, invalid entries, NFC renames, skipped trees, non-markdown
  files left alone, unresolved links, and dataview blocks/notes.
- **Skip rule.** Every dot-prefixed directory and `thumbnails/` is skipped whole and named; dot-prefixed
  files, non-markdown files, symlinks and other non-regular files are left alone and counted. Only
  lowercase `.md` names are candidates (the vault's own path rules).
- **Paths.** Names map to NFC (D62); a non-NFC source name is reported as renamed to its NFC path and
  its bytes are never touched (frontmatter and body verbatim).
- **Collisions block.** A source note folding to the same vault path as another source note or an
  existing vault note (`case_fold`), or an existing vault path with different bytes (`exists`), makes
  `-apply` refuse and write nothing. Invalid entries (path problem, over `MaxNoteBytes`) are reported and
  skipped, not blocking. Unresolved links are split into missing notes and attachment targets (the
  attachments pass is S3c) and never block.
- **One write path.** Notes are written through `sync.Engine.ApplyLocal` with the `import` device: one
  create version and one log row each, identical content is a no-op so a rerun writes no versions, a
  failure stops the run, and a rerun picks up what is missing. `-mode attachments` is refused until S3c.
- **Dataview blocks counted include `dataviewjs`.** The counter matches a fence whose info word is
  `dataview` or `dataviewjs` (her vault's blocks are the JS kind); the fences are left verbatim.
- **The report covers every non-colliding source note**, including ones already identical in the vault,
  so a rerun still names its unresolved links and dataview blocks. Unresolved links resolve against the
  source notes, the vault's existing note paths and the existing notes' frontmatter aliases.
- **A dry run never opens the store:** the plan reads existing notes straight from the vault directory
  (the truth, D8), so it creates nothing, runs no migrations, changes no file mode and never contends
  with the running server's writer. Only `-apply` opens the store, to write through `ApplyLocal`.
- **Exit codes.** 0 for a dry run or a successful apply; 1 for blocked or failed; 2 for usage.
- **Coverage floor** 90% for `internal/importer` (it sits with the highest bars; the pure core carries it).

## D98 — The S6b calls: device search, the one box, and the meaning index through Nova

Settled 2026-12-24 from the S6b plan review and her answers (qa round 27). S3c follows S6b.

- **S6b runs first, then S3c**, and the meaning index (the embedding vector of PLAN remaining question 6)
  ships inside S6b rather than waiting for S11. It is two PRs: `feat/search-switcher-palette` (the device
  side, nothing leaves the box) and `feat/the-meaning-index` (Go, a migration, a CLI and one outbound
  call). S3c follows with its own gates.
- **The device search index is in-tree TS over the replica** (D79's call, now real). A note's title, path
  and tags are indexed for every note; body words are indexed only for the notes this device holds, so a
  medium phone honestly covers the bodies it keeps and the screen says so. A query is the AND of its
  words, with the last word a prefix so live results keep up with typing. Ranking: a word in the title
  scores 3 and a word anywhere else 1, then the more recently updated note, then the path, so one vault
  always lists the same way. A snippet is the collapsed body window from 4 words before the first hit to
  8 after, with the hits marked.
- **Typed operators: `tag:` and `path:`** (her pick over chips only). `tag:` matches a whole tag exactly,
  as the drawer's tag filter does (nested tags are their own tags); `path:` matches anywhere in the path.
  The Folder and Tag chips are the same filters clicked, built from the vault most-used first; the
  Folder chip covers the folder and everything under it.
- **The switcher and the palette are one box** (her pick, as D27 drew it): Cmd/Ctrl+K is notes by fuzzy
  title (whole title, start, word start, substring, subsequence; ties to the recent and then the
  alphabetical) plus the short command list; a leading `>` is the full palette. Cmd/Ctrl+Shift+P opens
  the palette directly. The keys are handled in the capture phase so the editor's own Emacs-style
  Ctrl+K/Ctrl+F bindings cannot swallow them; the capture sheet keeps the keyboard and the switcher stays
  shut while it is open.
- **Commands are registered once** (`session.commands()`), grouped Capture, This note, Go to, View, Sync,
  Settings, and only what exists today is listed; a command that cannot run (no note open, no conflict) is
  hidden. Delete stays out of the palette: destructive actions keep their confirmation dialog. Pinned,
  Recent, then the full list (D28); pins and recents are per device in `localStorage`, read back with
  validation and a refused store loses only the pins. Pin/Unpin is a footer button on the highlighted
  command, and a long press or right click on a row does the same.
- **Every screen is reachable from the palette's commands**, and the Settings > Shortcuts page lists only
  keys that really work: Cmd/Ctrl+K, Cmd/Ctrl+Shift+P, Cmd/Ctrl+Shift+F (search), n (capture), d (today),
  e (reading), g (graph), Cmd/Ctrl+Enter (send capture), `/` (commands in an empty capture sheet).
- **The capture sheet's command mode is a leading `/`** (her pick): the list replaces the sheet's fields
  under the same textarea, which keeps editing the filter; arrows move, Enter runs, Escape returns to
  writing, and the slash text is a query, never a draft.
- **The phone's ways in**: the handle above the content opens the palette, a tap on `+` still captures
  and a held `+` opens the palette (rail and tab bar), and More carries a Command palette row.
- **The meaning index goes through Nova's `embed` contract on OpenRouter** (her call, superseding PLAN's
  local Ollama line): `github.com/AutumnsGrove/nova` (`embed`, `embed/openrouter`), pinned to a tag, model
  `perplexity/pplx-embed-v1-0.6b` (her approval), key name `OPENROUTER_KEY` in `~/ink/.env`. Vectors live
  in SQLite as a rebuildable index, never the truth; the boundary is written in `homelab/docs/ink.md`
  before the first call, and she adds the key and triggers the real backfill.

## D99 — S6b review fixes: the picker's body index, slash mode's edges, the palette's keys

Settled 2026-12-24 from pi-review's six findings on #45; each fix carries a regression test.

- **The `[[`/`![[` picker now reads the device index for body matches.** `pickerLocal` appends the index's
  `bodyMatches` after the title/path matches (deduped, snippet included), so body words in the notes this
  device holds match with no server at all; online the server's FTS5 results still merge in on top
  (`pickerRemote`). Offline therefore gives the same matches as online for the bodies the device holds,
  which is what S6b's done-when asked for.
- **The device index refreshes after every replica mutation**, not only on `pushSoon` and a sync pass: a
  local save, an offline rename (`client.move`), an append, a body hydrated on open and a note seeded
  from the server all re-read the replica, so an offline rename is searchable at its new title at once.
- **`/` command mode is entered only from an empty sheet** (nothing typed in the box, no title) and left
  when the slash goes: a typed title or a draft is never hidden or thrown away by it. The slash text is a
  query and never reaches the kept draft, so closing in command mode reopens empty. Escape in the textarea
  stops propagation and returns to writing instead of also closing the sheet, and Cmd/Ctrl+Enter is
  swallowed in command mode rather than saving the slash query as a note.
- **The switcher's keys belong to the dialog, not the input**: Escape, the arrows and Enter keep working
  after the footer's Pin/Unpin button takes focus (Enter on a focused button stays that button's click),
  and pinning from the footer refocuses the box.
- **Holding a palette row to pin does not also run it**: once the 550 ms hold has fired, the click that
  follows the release is swallowed, and only the primary button starts a hold (right click still opens
  the context-menu pin).
- **Second round**: the sheet's `lastText` starts from the text it mounted with, so a kept draft that
  happens to begin with `/` (a path, its title since cleared) reopens as a draft and is never mistaken for
  a slash typed into an empty box (nothing overwrites it); and the index refreshes after every body
  hydration a device performs, not only openNote's: `loadNoteIntoReplica` (Today and the slip box),
  `embedNote` and the hydration in `flushSave`.

## D100 — The meaning index: OpenRouter through Nova, note text only, a rebuildable table

Settled 2026-12-24 with D98 (her answers: include the embedding index, through OpenRouter via Nova, model
`perplexity/pplx-embed-v1-0.6b`; boundary in `homelab/docs/ink.md`).

- **One outbound door, operator-run.** `ink embed -apply` is the only thing in Inky Letters that calls a
  model, and the server never does: `GET /api/related` reads vectors SQLite already holds. What leaves the
  box is note text only, in chunks, to OpenRouter's embeddings endpoint; the boundary is written in
  `homelab/docs/ink.md` before the first call, as §7 requires. The key is `OPENROUTER_KEY` in
  `~/ink/.env`, read by the command from `-env` (default `INK_ENV_FILE`, `/run/ink/env`, `./.env`) with the
  process environment as fallback; the value is never printed, logged or returned in an error.
- **The contract is Nova's `embed` package** (`github.com/AutumnsGrove/nova` v0.5.0, `embed` and
  `embed/openrouter`), pinned to the tag and recorded in `STACK.md`. `internal/embedder` wraps it as the
  small `Embedder` interface the job and the CLI take, so a test injects a fake and no test can reach a
  provider. Nova's contract validates a batch before it leaves and refuses a response that does not match
  the request; the adapter scrubs the key from a provider error.
- **Chunks, in runes** (`internal/meaning`): up to 2,000 runes (~500 tokens at four characters a token)
  with 300 runes of overlap, breaking on a line break near the window's end, then a space, then the hard
  cap, and starting the next chunk at a word so nothing is cut. Blank text has no chunks. Deterministic,
  fuzzed, every rune covered.
- **Vectors live in `ink.db`, migration `0003_embeddings`**: one row per chunk (path, chunk index, chunk
  hash, the note's head hash, model, dims, little-endian float32). Derived data like links and tags,
  never the truth: dropping the table and re-running loses nothing but the bill. `ink reindex` does not
  touch it (vectors cannot be rebuilt for free).
- **A chunk's hash is its identity** (sha256 of the chunk text): a rerun reuses the stored vector for an
  unchanged chunk and embeds only what is new; a note whose head moved but whose chunks did not gets its
  rows re-stamped with the new head without a call; a note that changed reuses the vectors of its unchanged
  chunks. Rows of a note that is gone are dropped. A run whose dimension differs from the stored index's is
  refused rather than mixing vector sizes.
- **`ink embed` is a dry run by default** like `ink import`: it opens the store (the schema check runs) and
  sends nothing; `-apply` embeds and writes. The report is counts only (notes, chunks, kept, planned,
  estimated tokens; then embedded, calls, tokens, cost, notes written, stale paths removed), never a note
  title or path. The job returns on the first provider failure with nothing written for that batch; what
  earlier batches wrote is already consistent because each note's rows are replaced whole.
- **`GET /api/related?path=&limit=`** (default 3, most 10): for every other live note whose chunks were
  embedded from its current head hash with the anchor's model, the best cosine between any of its chunks
  and any of the anchor's; positive similarity only, sorted by score then path. An empty index, an anchor
  with no vectors or a note that changed since it was embedded gives an empty list, never an error. No
  vector extension: brute-force cosine in Go, as BUILD §S11 planned.
- **Related by meaning is under the word results**: anchored on the top result, fetched on this device
  after the query settles (250 ms), the word hits removed, at most three, hidden offline or with no index.
  The section says what it is and names its anchor.
- **`perplexity/pplx-embed-v1-0.6b`** (1024 dims) is the model; `-model` overrides it for an experiment,
  and another model is a new decision here. This supersedes D13's and PLAN's "embeddings computed locally
  with the box's Ollama (`nomic-embed-text`)" line: the box runs no embedding model now, and S11's
  retrieval reads the vectors built here.
- **Chunk edges and batching (review round)**: every chunk after the first starts at a word (the overlap
  start, `breakAt - OverlapChars`, moves forward to the first word boundary in the window, or to the cut
  when the window holds none because it is one unbroken token), and a whitespace run wider than the
  overlap is skipped whole, so no chunk is ever whitespace-only (`FuzzChunk` rejects blank chunks too).
  The job drops stale paths first, packs pending chunks into batches by note (a note is only split when it
  alone exceeds a batch), and after every batch writes every chunk it has a vector for — a note straddling
  a batch boundary gets the chunks it has so far and is completed on a later pass — so a provider failure
  part-way through keeps (and never re-bills) the vectors the earlier batches returned. A partial write
  carries **no head hash**: rows of a half-embedded note are reused by chunk hash but never match a live
  head in `Related`; only a complete write stamps the note's head.

## D101 — The S3c calls: four image types plus m4a, a mirrored tree, a 64 MiB cap (S3c gate)

Settled 2026-12-25 from the S3c gate (qa round 29), against the real Journal's numbers: 1,326 images
(1,319 png, 7 jpeg/jpg) and 30 `.m4a` voice memos; the 1,228 image embeds are bare-name wikilinks with a
handful of `Journal/…` path links; 10 basenames repeat in different folders; the largest file is a
47.1 MiB recording.

- **Image types.** All four: `image/png`, `image/jpeg`, `image/gif`, `image/webp` — what sync already
  validates for pastes. Plus `audio/mp4` for `.m4a` voice memos, imported in the same pass. The wav, mp3,
  mov and py files in the Journal are named in the dry run and left behind.
- **Layout: mirrored.** An attachment's vault path is the path it sat at beside its note (`Journal/…/x.png`),
  mapped the same way the notes were, with its bytes still content-addressed under `<data>/blobs/<hash>`
  (D63, D79). Bare-name links and `Journal/…` path links resolve untouched, and duplicate basenames in
  different folders do not collide. Flat content-addressed names, or one flat name folder, would force
  rewriting ~1,277 links inside the notes.
- **Size cap raised.** `sync.MaxBlobBytes` 8 MiB → 64 MiB so the 10 images over 8 MiB and the 47.1 MiB
  recording fit; `BUILD §6` limits and the tests that pin them change in the same commit as the constant.
  Files over the cap are still reported by type and never imported (none in the real vault at 64 MiB).
- **Staging rule.** The real attachments pass runs over the box's `~/ink-import-stage` (Journal only),
  never over the whole `~/AutumnsGarden`: 262 unrelated non-md files outside Journal would be swept in.
- **Inline from the replica.** Images and audio embeds fill in place in Reading mode and the live-preview
  editor only when their note is open: the target resolves among the replica's live attachment rows with
  the wikilink ranking, and `fetchBlob` reads the replica or fetches once into IndexedDB (never the HTTP
  cache, D79). Replica blobs are stored as `{type, bytes}` records with legacy Blob values read back as
  Blobs, because WebKit refuses to put a Blob into an object store; a failed replica write still returns
  the bytes for display. Images honour `|width`; audio is a native control with `preload="none"` and an
  accessible name; a missing target says "not available" and bytes not held say "not on this device".
- **One write path.** `Engine.ApplyLocalBlob` behaves like a pushed `blob.put` (file row, version,
  `sync_log` row) with device `import` and no device mutation record; a rerun at the same live path and
  hash is a no-op.

## D102 — The nightly backup: 30 days on the potato, the latest bundle and the blobs in R2

Settled 2026-12-25 from qa round 29 (her call, after the attachments pass put ~1.7 GB of blobs in scope).

- **Why.** A nightly full bundle carrying `blobs/` would be ~1.8 GB: ~14 min of upstream every night on
  the potato's measured ~17 Mbps, and 30 kept nights ≈ 54 GB in R2 (and both would blow through the old
  600 s upload / 120 s read-back timeouts).
- **The bundle is `ink.db` + `vault/` only** (`ink-<date>.tar.gz`), built in a staging directory and moved
  into `data/backups/` atomically. No blobs: content-addressed bytes are immutable and never deleted (no
  GC), so the one live `data/blobs/` serves every one of the 30 local bundles.
- **Local retention: 30 bundles** on the potato (`INK_BACKUP_KEEP`), pruned right after the new bundle is
  in place and before anything remote, so a multi-night R2 outage or expired token never lets them pile
  up. Only files named `ink-YYYY-MM-DD.tar.gz` are counted or deleted; `nightly.db`, the heartbeat, the
  `pre-*` snapshots and foreign files are never touched.
- **R2: one complete copy offsite.** `rclone copy data/blobs → <remote>:blobs/` (copy, never sync, never
  delete — a hash uploads once and stays), verified by a listing that contains every local blob name; then
  the bundle is `rclone copyto`'d and read back (sha256 compared); only after that is every older
  `ink-*.tar.gz` object deleted, leaving exactly the newest. Blobs upload before the bundle so no bundle
  lands naming a hash that is not offsite yet.
- **Restore** is the latest bundle extracted (`ink.db` + `vault/`) with the blobs beside it — copied from
  `<remote>:blobs/` or the local `data/blobs/`; the runbook is in `docs/INSTALL.md`.

## D103 — The Folders tab is a tree: top level first, children behind their parent

Settled 2026-12-25 from her screenshot of the real Journal and her words: "those folders aren't hiding
behind a collapse properly! it should feel like a top view only until i open things up." Supersedes D96's
flat, indented rows and its own-notes-only count.

- **Top view first.** A closed Folders tab lists only the top-level folder rows (and `(top level)` when
  root notes exist). Expanding a folder shows its own notes and its immediate child folder rows, indented;
  a child folder's notes and children stay hidden until that child is opened. Collapsing a parent hides
  the whole branch, and any number of folders can be open at once.
- **A real tree from the paths.** `folderTree` builds the rows from note paths, creating a parent row for
  an ancestor folder that holds no notes itself (`Journal/2024/3 - March` gives `Journal`, `2024`, then
  `3 - March`). Rows show their last path segment as the visible name; the full path stays the key, the
  accessible name and the capture crumb.
- **The count is the whole branch.** Each row shows every note in that folder and below it, so a closed
  parent says what is inside instead of reading zero; D96's other clauses stand, including the plus opening
  the capture sheet in that exact folder path.
- **Root stays separate.** A real folder named `(top level)` is still its own row apart from the vault root,
  keyed by the real path as D96 settled.

## D104 — The Mac mirror: a Go folder agent and a menu-bar wrapper until the desktop app

Settled 2026-12-26 from her request (mirror ink into a real folder on the Mac so CameraSync's journal
transcripts upload themselves, with a menu bar that says what is syncing) and Q&A round 32.

- **Folder `~/InkVault`** (configurable through `~/.config/ink-agent/config.json` or `INK_FOLDER`). A fresh
  mirror folder, not in place over `~/Obsidian/AutumnsGarden`; CameraSync's
  `transcription.journal_base_dir` is pointed at `~/InkVault/Journal` so camera transcripts land in the
  mirrored vault.
- **Two-way, notes only.** Local `.md` creates, edits and deletes become normal sync ops through the
  contract (`note.create`/`note.update`/`note.delete` with contiguous mutation ids, the D60 preflight and
  snapshot resync); server changes pull down through `/api/sync/since`; hidden files/dirs and non-`.md`
  files are skipped. Local renames are create + delete in v0. Attachments stay on the server for now.
- **Conflicts keep both, never overwrite.** A 409 on create/update/delete fetches the server head, writes it
  at the path, saves the local words beside it as `<name> (conflict YYYY-MM-DD HHMMSS).md` and queues that
  copy as a new note; a deleted-on-server conflict keeps the local copy as a new note; a local delete
  against a changed server keeps the server copy. The menu bar shows the count until dismissed.
- **Agent `cmd/inkagent` over `internal/agent`** (Go, stdlib plus existing dependencies): state, outbox and
  notices in `~/.config/ink-agent/state.json` (0600), live status in `status.json`, control commands in
  `control`, one instance via `flock`, 1 s folder scan and 5 s server poll, backoff 2 s→60 s, atomic note
  writes through `os.OpenRoot`; POSTs carry the server URL as `Origin` so they pass the CSRF guard behind
  tailscale serve. This is the early form of the D36 agent; it is not yet held to the shared TS fixtures.
- **Menu bar `InkySync`** (`mac/InkySync`, a thin AppKit `NSStatusItem` app built with `swiftc` and bundling
  `inkagent`): icon plus short status text ("Uploading 3", "Downloading 2", "Synced", "1 conflict",
  "Paused", "Retrying"); menu with Sync now, Open folder, Pause/Resume, Dismiss conflict notice, Start at
  login and Quit. Installs to `~/Applications` and writes the `com.autumnsgrove.inkysync` LaunchAgent.
- **No new dependency and no secret**: Swift/AppKit is the system toolchain; the tailnet URL relies on
  `tailscale serve`'s identity header.

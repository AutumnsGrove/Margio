# Q&A log

Append-only. Every round of questions and Autumn's answers, in her words, so a later session can see what
was actually said and not just the decision that came out of it. New rounds go at the bottom; old rounds are
never edited.

## Round 1 — 2026-12-18 — the big forks

Before the questions: a survey of the note-taking landscape and sync engines was presented (now
`docs/RESEARCH.md`), plus the argument that a server-authoritative version log is *more* robust than a
client-side three-way diff, because the "base" in a snapshot-based diff is a device-local copy that can be
lost or drift, whereas a base hash names a real version on the server, so the server still holds base, head
and incoming for an explicit three-way merge.

**Q: What should it be called?** (Options: Quire, Vellum, Commonplace, Margins, Folio)
> "debating between folio and margins"

**Q: How offline should it really be?**
> "a combo of 1 and 4.... i feel like eventually i want a desktop app for this. but web now can work"

(1 = full offline editing in a PWA: whole vault cached in IndexedDB + outbox. 4 = a desktop app that keeps
a real folder of .md on disk, plus a server for syncing.) → D4.

**Q: Which sync engine architecture should we build from the ground up?**
> "ok i like the vibes of option 1 but like... i feel like option 2 is more robust right?"

(1 = server-authoritative version log. 2 = AmberSync-style client three-way diff with a snapshot.) After the
teaching answer: **"Server version log, merge on request"** → D2. Three-way merge survives as an explicit
conflict action against the authoritative base.

**Q: What is the writing surface?**
> CodeMirror 6 Live Preview → D3.

**Q: Pick the "good parts" that must exist on day one.**
> Wikilinks + backlinks, Force-directed graph, Full-text search, Daily notes, Tags → D5.

**Q: A blend, or a pairing? (Folio / Margins names)**
> Margio — "hold on u kinda cooked with this one....." → D1.

### Her framing, worth keeping

- On AmberSync: "i say failed. it wasnt excactlt FAILED i hust ever finished it" — it is unfinished prior
  art, not a failure. The engine it built (client snapshot + three-way diff + conflict copies) is what we
  are deliberately simplifying away from, not what disproves the idea.
- On the project itself: "its like obsidian, the note taking editor, but only the good parts, without all
  the extra bits, and focused in on what i need." "same principles as obsidian. everything is a markdown
  file. we have rich formatters and live visuals and stuff. we use d3 force for a graph like thing like
  polaris has. and we will likely bring some AI into the flow with this." "we could integrate with all of
  our apps. sepia. pixelsort go. harbor. outpost. everything. we can unify all the docs into one flow."

## Round 2 — pending

See `PLAN.md` "Open questions (Q&A round 2)": identity lock, vault layout (flat vs folders), importing an
existing vault, attachments, AI first feature, integrations, desktop app shape, phone capture default.

## Round 2 — 2026-12-18 — import, integrations, desktop, capture, taste

**Q: Which vault? (three `.obsidian` folders found on disk)**
> AutumnsGarden. Note: "a test folder first like ambersync"

(`~/AutumnsGarden`: 2,110 `.md`, 2.6 GB; Journal 1.7 G, thumbnails/ 376 M, Archive 170 M; 1,011 notes with
wikilinks, 383 with `![[embeds]]`, no canvases; dataview / Raindrop highlights / quickadd / daily notes in
Journal/2026. AmberSync Test Vault on Desktop has 1 note.) → D11.

**Q: Import scope?**
> "Markdown only first, attachments later" → D11 (no `thumbnails/`, no `.obsidian/`).

**Q: How should other services get their docs into the vault?** (files / ingest API / mirror / later)
> "An ingest API: POST /api/ingest" → D14.

**Q: Desktop app shape?**
> "A real local-folder replica, like Obsidian". Note: "i dont like the vibe of tauri. we can explore our
> options later for this one" → D15.

**Q: Phone default?**
> "Quick capture box, appends to today's note". Note: "this is alos open ended - im not quite SURE YET but
> this is our chance tpo make a really nice gesture to ingest stuff into" → D16.

## Round 3 — 2026-12-18 — identity, layout, attachments, AI, and the taste calls

(Questions 1–5 of round 2 of the Q&A tool; listed here in the order asked.)

**Q: Identity lock?** (Tailscale-User-Login on everything except /healthz / on /api only / Host+Origin only)
> "Tailnet identity on everything except /healthz" → D9.

**Q: Vault layout?** (folders Obsidian-compatible / flat Bear-like / fixed app folders)
> "Folders allowed, Obsidian-compatible" → D10.

**Q: Attachments?** (images day one / text-only / images + PDFs)
> "Images from day one; PDFs later" → D12.

**Q: AI slice first feature?**
> "Ask your notes — Q&A that cites [[notes]]". Note: "and this one is open ended on purpose" → D13.

**Q: Desktop layout?** (three panes / writing-first panes on demand / two panes + drawers)
> "Writing-first, panes on demand" → D17.

**Q: Theme?** (dark only estate / warm paper light / both follow system)
> "Dark only, estate palette" → D17.

**Q: Markdown extras?** (multi-select)
> Task lists, Frontmatter properties (YAML), Highlights + callouts, Embeds, Math + syntax highlighting —
> and: "we can bring in pela, pele, i think is what its called.... its a damn.... mermaid chart rendered
> made by the team at obsidian but its open source" → D17. (The thing is **Mermaid**, the open-source
> diagram-from-text renderer that Obsidian itself supports; not made by Obsidian.)

**Q: Editor modes?** (Live Preview + Reading / + source / live only / + split preview)
> "Live Preview + Reading mode" → D17.

**Q: Quick capture gesture?** (composer sheet / share target / voice-first / sheet + share)
> "A composer sheet: type, send, it's in today's note" → D16; the gesture stays open-ended.

## Remaining, deliberately open

See `PLAN.md` "Remaining questions (deliberately open)": capture gesture beyond the composer sheet, desktop
toolkit (not Tauri), ingest order among the four services, daily-note folder default, attachments second-pass
sizing.

## Round 4 — 2026-12-19 — the name, again

Margio "sucks" as a name; she wants something better. Four rounds of candidates were offered (page and
margin words, growing things and domestic words; then dreamy and sleep words; then light and air words).

> "Reverie feels kind of nice. I mean... I am tracking down my thoughts over time. I could say I slept on it
> or something. It is a service in the grove but im not sold on the idea for that one anyways."
> "Not doing it for me. Let's keep drafting. Feel... dreamy" / "No not actually dream. Just stay dreamy.
> That's the vibe im liking."
> "Let's just call it reverie for now. It's likely going to change again. I'm gonna sleep on it. It just
> still doesn't feel right. I like how obsidian feels in the mouth. It also feels like it fits what the app
> does. It's like taking down the notes and stuff. It just feels right"

Read: the atmosphere she wants is dreamy and soft; the mouthfeel she wants is Obsidian's (firm, mineral,
rhythmic, a material that suits taking notes). → D21 (working name only).

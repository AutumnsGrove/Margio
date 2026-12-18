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

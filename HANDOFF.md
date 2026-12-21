# HANDOFF — read me first, then delete me

Uncommitted on purpose. This file is not part of the repo and must be deleted once you have read it
(`rm HANDOFF.md`). It exists so a fresh session can pick up Inky Letters without re-deriving this session.

Written 2026-12-21 by the session that landed the note-menu slice (PR #22), merged it on her say-so, and
stopped before S6a.

## 1. Where things are right now

- **Repo:** `/Users/autumn/Documents/Projects/ink`, branch **`main`** at **`65adeff`** (Merge PR #22), tree
  clean. `PLAN.md`'s status table has S4b as done 2026-12-21; S6a is the next slice.
- **No open PRs.** PR #22 merged 2026-12-21 23:21Z. Its head `bc2debf` was green on all 10 checks and both
  pi-review passes. The `ci` run on `65adeff` (50924139536) was **queued** when this was written, and
  `docker-publish` follows it — CI on main is **not yet confirmed green** here.
- **Live on potato (`ssh potato-remote`): still `r110.adcc2a7`** per the previous handoff; not re-checked
  this session (she said leave the box alone). So #19's scroll fix, #21's publish guard and #22's note menu
  are **merged but not deployed**. `~/ink` checkout on the box was at `f4815be` (watcher updates the
  container, not the checkout). Her two real notes still live in `Inbox/`; no backup job (S10).
- **Half-finished:** nothing in code. No stray local branches besides the merged
  `feat/the-note-menu` (can delete).

## 2. What shipped and why it matters

- **S4b — note menu: rename + delete (PR #22, merged `65adeff`, decisions D72 + D73):**
  - Title taps in place (or ⋯ menu → Rename); title is the filename (G22), so rename queues `note.move` in
    the same folder. `applyMove` rewrites incoming basename-only wikilinks/embeds in other live notes in the
    same transaction and log — one `update` version + `sync_log` row per touched note, attributed to the
    reserved device `rename` (G20's mechanical marker for S8a's merge; `Coalesce` false so it closes D61's
    window). Path links and the note's own self-links stay. A rewrite over 1 MiB is skipped, not fatal.
  - Rewriter `vault.RewriteWikilinks` is byte-preserving (skips frontmatter/fences/inline code; keeps
    whitespace, `|alias`, `#heading`, `^block`, `.md` suffix; case-insensitive); `vault.ResolveBasename`
    ranks by D10 (exact, same folder, shortest, lexicographic).
  - Move fixes found in review: case-only renames update the row in place; a tombstoned destination revives
    its row (including case-only onto a tombstone); `SaveFile` carries a path change and re-resolves all
    links; a rewrite is skipped if the new basename would resolve to a different note for that source.
  - Delete confirms once in a small dialog, tombstones via `note.delete`, clears the view; toast Undo
    re-creates at the same path with its words. Trash screen stays S8b (G3).
  - Session reloads `/api/links/{path}` only after the rename/restore push resolves (the race hid backlinks).
  - Phone `.toast` now sits above the tab bar (`bottom: 76px` <760px) so Undo/Close never cover `+`.
  - Docs: D72, D73, `docs/BUILD.md` S4b section + device/move rules, `PLAN.md` S4b row (done) and S5 wording;
    `mockups/app.js` menu gained Rename + the delete dialog; `mockups/data.js` editor asks cleared (D65/D70).
- **Earlier this day, already merged before this session:** #19 settings/Updates scroll fix, #20 note-menu
  calls (D70), #21 publish guard (D71). Nothing on the box yet for any of them.
- **pi-review rounds on #22:** first pass found four real issues (tombstone destination UNIQUE collision on a
  case-only rename; `SaveFile` not re-resolving links on a path change; the rewriter retargeting a link when
  the new basename already exists elsewhere; backlinks loaded before the move pushed) — all fixed with
  regression tests (`TestMoveLeavesLinkAloneWhenNewBasenameResolvesElsewhere`,
  `TestMoveCaseOnlyOntoTombstonedPath`, `TestCaseOnlyMoveReResolvesPathLinks`,
  `TestMoveCaseOnlyOntoTombstonedPathWritesFile` plus the menu e2e backlink assertion). Follow-up review was
  clean. Then two CI-only e2e failures: one real test race (details in §5) and one strict-mode selector.

## 3. What is next, in order

1. **S6a — daily notes, quick capture and the slip box** (`docs/BUILD.md` §8 S6a; what she asked for). Read
   it in full first. Lands: daily notes at `Journal/YYYY/YYYY-MM-DD.md` (D42: midnight default, 3 am / 4 am
   options, home zone `America/New_York` in `_ink/settings.md`), create-if-absent + `note.append` (G5),
   quick capture composer sheet (`+` always in the middle; phone opens straight to the sheet; desktop
   shortcut) with the note-first shape (D22, D40): today's note `- HH:MM <text>` append, a new fleeting
   note in `Inbox/`, or a chosen folder; the slip box screen listing `Inbox/` fleeting notes with
   move-to-folder and send-back (D40); note list recent-first already exists. **Gate:** her look at the
   `capture` and `inbox` mockup frames plus the open asks in §4 — walk her through them in one
   `pi-q-n-a` with previews and record answers in `docs/qa-log.md` / `docs/DECISIONS.md` **before code**.
   And per her standing preference: thorough plan review, then a short step list for approval.
2. **S8a** — full IndexedDB replica, outbox sync loop, conflict/merge UI (including accepting device
   `rename` rewrites without asking, G20), service worker shell, staleness banner.
3. **S8b** (phone install, medium cache, history/trash G3, export, offline Playwright), **S10** backups +
   restore drill, **S3b** import (test folder first, then AutumnsGarden, cutover, `v0.1.0`), then S5, S6b,
   S7, S3c, rest of v1.0.0. (PLAN's Phase 3 row still lists only "S4, S6a, S8a"; add S4b there in the S6a
   docs commit — tiny doc nit left on purpose.)
4. **Deploy is her call.** When she wants the box refreshed (scroll fix + note menu), wait for
   `docker-publish` on `main`, write `~/ink/update-signal/requested` (`latest`, atomic temp+mv) or use
   Updates, verify `/healthz`, then update `homelab/docs/ink.md` + README digest in the same pass. The S9
   blanket deploy grant is spent; ask first.

Start with S6a, beginning with the mockup-gate Q&A.

## 4. Open questions for Autumn

1. **S6a gate questions (capture sheet / slip box):**
   - capture: is **New note** the right default, or Fleeting? (D22 proposed note-first; recommend keep)
   - capture: the toggle "Also log it in today's journal" is **off** by default — is that what she meant by
     appending with the date?
   - capture: should the sheet remember the last folder used?
   - slip box: when it is empty, say anything at all, or just show the shelf?
2. **Box refresh:** pending her ok (see §3.4). Not touched this session by her choice.
3. **Live check only she can run:** after a deploy, open the app on Mac and phone and try renaming/deleting
   her two `Inbox/` notes; report what feels rough.
4. **Judgement calls already recorded** (D72/D73) — nothing to answer unless she disagrees.

## 5. Traps this session hit

- **Playwright's vault is shared across spec files within one project.** Any spec that creates notes must
  tombstone them before it ends (menu.spec's `deleteOpenNote`), or later specs see them: the rail button's
  label becomes `Slip box, 5 waiting` (helpers' `goTo` now matches the prefix) and shell's plus test hits
  two `/Untitled/` notes. The menu helper `newNote` **must** wait for heading `/^Untitled( \d+)?$/` before
  renaming; waiting for "any heading" raced the create and left stray Untitled notes — that was CI's first
  e2e failure on PR #22 (passed locally, failed on slower runners).
- **`getByRole` name matching is substring by default.** `{ name: 'Beta note' }` matched both the footer
  backlink chip and the suggestion chip `Related: Beta note`; use `exact: true` or scope to the strip.
- **Move invariants in the engine/store:** `files_live_fold` is a partial unique index on live rows, but
  `files.path` is fully UNIQUE (tombstones keep their path). Handle a tombstoned destination **before** the
  case-only in-place branch, and tombstone the source before reviving the destination when folds match.
  `SaveFile` is the only way a row's path changes; call `resolveAllLinks` when `pathChanged`. A rewrite is
  only safe if `ResolveBasename(source, newTitle, postMoveLive) == newPath`.
- **Backlinks race:** `loadLinks` before the push returns 200 with empty arrays for a not-yet-existing path,
  silently wiping the footer strip. Reload links only after the sync resolves.
- **Phone toast covered the tab bar's plus button** (fixed: `bottom: 76px` under 760px); toast persists
  until dismissed, so it blocks whatever sits under it.
- **`make check` order matters:** run `make fmt` first (refactor left `oldDeleted` unused → staticcheck
  `U1000`); `golangci-lint` catches govet `shadow` in table-ish tests.
- **pi-review needs the new head:** pushing a review fix triggers a fresh CI run plus a new pi-review
  review on the new SHA; release the subscription (`done: true`) only after checks settle green **and** the
  review has posted for that head. Never push while it is reading.
- Earlier traps stand (see `CLAUDE.md`/`AGENTS.md`/`docs/BUILD.md`): CM6 block decorations only from a
  `StateField`; `os.Root`; migration `0001` frozen; NFC paths; docs `DECISIONS.md`/`qa-log.md` are
  append-only (never edit a merged entry); leave `.claude/worktrees/` alone; `du -sb` is GNU-only.

## 6. How we work on this repo

One branch per slice from `main`, named after the slice (`feat/the-...`), small conventional commits
(<50 char subject, tests + docs in the same commit), commit as `Autumn Brown <autumn@grove.place>`,
`make check` green then Playwright (`make web && make build` first), PR, subscribe (`subscribe_pr_activity`),
fix pi-review findings with regression tests, reply + resolve threads via GraphQL, release with `done: true`
once green and reviewed. **She merges in the UI unless she says "merge it in"** (this time she did: `gh pr
merge <n> --merge`). Before any slice: plan review, short step list, taste via `pi-q-n-a` with previews.

## 7. Anything worth telling her

- **Glimmer's keys still need rotating** when convenient: `GLIMMER_OPENROUTER_KEY` and `GLIMMER_TOKEN_HARBOR`
  were exposed in a session transcript on 2026-12-20. No value is in any repo or handoff; never echo them.
- The box has **no backup job yet** (S10) and holds two of her real notes in `Inbox/`; fine for trying,
  not for irreplaceable writing until S10 passes.

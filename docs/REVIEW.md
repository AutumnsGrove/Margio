# Plan review: what is left out

Reviewed 2026-12-19 against `PLAN.md`, `docs/BUILD.md`, `docs/DECISIONS.md` (D1 to D20 at the time; the log now runs to D26), `docs/qa-log.md`,
`CLAUDE.md` and the stage-0 code. This is a list of questions for Autumn, not decisions. Nothing here changes
a settled call; anything she accepts becomes a new numbered entry in `docs/DECISIONS.md` and an edit to the
slice it lands in. The IDs (G1 to G22) are the same ones shown as "review flags" in the mockups
(`mockups/index.html`).

Slice names in the table below are the ones in use when this was written; S6 is now S6a (daily notes,
capture, slip box) and S6b (search, switcher, palette), S8 is now S8a (replica, shell, conflicts) and S8b
(phone, cache, history, export), and S9 moved into Phase 1 beside S1 (D46).

Severity: **A** changes the architecture or the "never lose a word" promise, decide before X1 or S3.
**B** a missing feature or screen, decide before the slice named. **C** small, fix when passing.

## A. Could lose words or change the design

| ID | Gap | Why it matters | Proposal | Slice |
|---|---|---|---|---|
| G1 | **Search, backlinks, tags and the graph are server-only.** `/api/search`, `/api/links`, `/api/tags`, `/api/graph` read the server index (BUILD §4), but the replica (§5) holds only notes and blobs. | The point of D4 is writing with no connection. Offline, search and backlinks would not work, and after an offline edit the index does not know about your new links until you sync. | Build the link/tag/search index on the device from the replica (small: a few thousand notes). Keep the server index for ingest, AI and the API. Two parsers then exist (Go and TS), so add shared conformance fixtures both must pass. Needs a `STACK.md` row for a client search library or an in-tree index. | S5, S6, S8 |
| G11 | **One conflict blocks every other note.** Push applies ops "until the first non-ok result" and the outbox is strict FIFO (BUILD §4, §5). | A single unresolved conflict stops every later edit on the phone from syncing, even to other notes. | Order per path, not globally: a conflicted op is recorded with its result (so the contiguous mutation id is satisfied) and later ops for other paths continue. Ops for the same path wait behind it. **Settled: D57** | X1 |
| G5 | **Daily note and capture collide on the commonest day.** First write of the day is `note.create`; a second device creating it gets `conflict: exists`. Two appends at the end of the note are adjacent edits, which `merge3` turns into a conflict. | Phone and laptop capture the same day, so almost every day would raise a conflict dialog. | Add a `note.append` op the server applies to the current head with no `base_hash` check (nothing is overwritten, so no word is lost). Use it for capture and for ingest. Creating today's note becomes create-if-absent. **Settled: D56** | X1, S6, S12 |
| G4 | **Unsent edits live only in the device's storage.** The plan mentions iOS eviction as a reason against AmberSync but never says what Inky Letters does about it. | Home Screen apps are exempt from the 7-day wipe but can still be evicted under storage pressure; `navigator.storage.persist()` is granted by heuristic for them and was added in iOS 15.2 (WebKit storage policy, 2023-08-10). If the outbox is evicted the words are gone. | Call `persist()` on first run and record the result; show it in settings; warn when an outbox entry is older than a threshold; offer the export in G8. State in the docs that the device is never the only copy once synced. | S8 |
| G12 | **Server restored from an older backup.** Clients keep a cursor; a restored server has a lower `head_seq`. Only "cursor below the retained floor" is handled (`410`). | The restore drill (S10) would leave devices ahead of the server. Naive behaviour is to wipe the device replica, which loses the newest words. | Give the server an instance/epoch id in every response. On mismatch the client does not resync destructively: it diffs its replica against the snapshot and re-pushes anything newer as normal ops. Add it to the X1 scenarios and the S10 drill. **Settled: D58** | X1, S10 |
| G13 | **Notes are untrusted input and nothing says so.** No CSP, no sanitiser decision (STACK.md leaves the Reading-mode renderer open), no rule for remote images, Mermaid or KaTeX settings. Imported notes contain clipped web content. | One script in one note could read every note and send it out. A remote image `![](https://...)` is a tracking beacon and breaks "no outbound calls". | Strict CSP (`default-src 'self'`, no inline script, `img-src 'self' blob: data:`, `connect-src 'self'`); sanitise rendered HTML; Mermaid `securityLevel: 'strict'`; KaTeX `trust: false`; remote images blocked with a click to load; `rel="noopener noreferrer"` on external links. Also decide whether note paths may appear in logs (a path is a title). | S1 (headers), S4 |
| G14 | **Every pause makes a version, forever.** Saves debounce at about 500 ms, each becomes a `versions` row and a full copy in `note_contents`; v1 keeps all (BUILD §3). | A long journal note edited all day could produce thousands of near-identical copies. | Coalesce: consecutive updates by one device to one path within a window (say 5 minutes) replace the previous version's head but keep the first and last. Or store diffs. Decide before S3 freezes the schema. **Settled: D61** | S3 |

## B. Missing features and screens

| ID | Gap | Proposal | Slice |
|---|---|---|---|
| G2 | **Quick switcher and command palette.** Search exists but there is no jump-by-name box and no keyboard map. For a 2,110 note vault this is the main way around. | Cmd/Ctrl+K, notes by fuzzy title plus commands (mockup: Quick switcher). | S6 |
| G3 | **Version history, restore and trash have no slice.** BUILD lists restore as an irreversible UI action and the API exists (`/api/versions`), but S4 to S8 never build the screens. | A History tab and a Trash list (mockups). Restore writes a new version; there is no permanent delete. | S8 |
| G6 | **Link syntax the old vault already uses.** Not specified: `[[Note#Heading]]`, `[[Note^block]]`, `![[img.png|300]]`, frontmatter `aliases:` resolving as link targets, frontmatter `tags:` counting as tags, and unlinked mentions with link-it. | Write each rule into BUILD §3 and the parser fuzz seeds; run the importer dry run to count how many notes use each. | S5 |
| G7 | **Conflict ergonomics.** With two devices, conflicts will be common. A conflict with no real clash should not need three columns. | Show a one-tap "merge" when hunks do not overlap; keep the three-way view for real clashes (mockup). | S8 |
| G8 | **Export from the device.** If the server is down there is no way to get words out. | "Export all notes" zip built from the replica. | S8 |
| G9 | **Daily note rules.** No time zone, no day boundary (writing at 1 am), no template, no previous/next navigation. The real file name format `YYYY-MM-DD.md` is assumed from the plan and not checked against the vault. | Client date with a "day starts at" setting (default 4:00 am); blank template to start; verify the name format in the importer dry run. | S6 |
| G10 | **Client and server version skew.** An old cached shell can talk to a newer server, and the IndexedDB schema needs migrations. | API version header, a "reload to update" banner, and a migration test (mockup: settings). | S8, S9 |
| G19 | **Capture on iPhone.** PLAN names share-target as a candidate. `share_target` is not supported in iOS Safari or Home Screen apps (WebKit bug 194593, open since 2019). | Realistic options on iOS: a Shortcut that posts to `/api/ingest` (needs the per-service token), an Action Button shortcut that opens `/capture`, and plain keyboard dictation in the composer. | S6, S12 |
| G22 | **What is a note's title?** Filename, first heading, or frontmatter. Rename and move UX is not drawn anywhere. | Decide; the mockup uses the filename. | S4, S5 |

## C. Smaller things

| ID | Gap | Proposal |
|---|---|---|
| G15 | **Attachments vs a full replica.** The vault is 2.6 GB, mostly Journal and thumbnails. "Full offline replica" cannot include all blobs on a phone. The limits (8 MiB, four image types) will refuse real attachments such as PDFs and large images. Blobs are served with a one-year HTTP cache header, which PLAN line 129 says note content must never have. Imported attachments live in many folders, not just `attachments/`. | Notes fully offline, blobs on demand into IndexedDB (not the HTTP cache). Make the import dry run list files over the limit, by type. Decide the path layout for the second import pass. **Settled: D101** |
| G16 | **Path edge cases.** Case-insensitive collisions (the desktop replica is on macOS), NFC vs NFD names, characters that break URLs, notes over 1 MiB, bytes that are not valid UTF-8. | Normalise to NFC, refuse case collisions with a named rule, and report all of these in the dry run. **Settled: D62** |
| G17 | **Order of safety.** The real vault is imported at S3b, but backups arrive at S10 and the box at S9. The old vault keeps changing in Obsidian meanwhile and the import is one way. Backup key custody is not written down; the Potato's storage is a single device. | Do not treat Inky Letters as the only copy until one restore drill passes; write the cutover day plan (freeze Obsidian, final import, point devices); keep the backup encryption password somewhere that is not the Potato. |
| G20 | **Chained offline edits.** BUILD §5 says the local write carries a "placeholder hash". Hashes are content addresses, so the real sha256 of your own content can serve as the next op's `base_hash`; no placeholder is needed. A move also rewrites links in other notes, which can create spurious conflicts for a device holding offline edits to those notes. | Say so in §5; treat link-rewrite versions as mechanical so the merge accepts them without asking. |
| G21 | **Config surface.** Only `INK_PORT` is named. The allowed login, allowed hosts and ingest token names are not listed. | Add a short table to BUILD §8 S1 and to `doctor`. |

## Doc inconsistencies found (not fixed here, per CLAUDE.md "fix the doc that is wrong")

- `PLAN.md` line 13, `docs/BUILD.md` lines 5 and 310 still say D1 to D17; the log now runs to D26 (D21 to D26 came after this review).
- `PLAN.md` S0 row says `pi-review.json` and CI workflows are "to come"; the pi-review workflow landed
  (`de30fc1`).
- `PLAN.md` line 129 ("never note content into the HTTP cache") and `docs/BUILD.md` §4 (blobs cached for a
  year) disagree; see G15.
- `docs/STANDARDS.md` and `SECURITY.md` still say the identity lock is "the plan" and "lands at stage 1"; D9
  settled it.
- `PLAN.md` intake sheet says "Mockups: none yet"; update when the mockups are approved.
- The slice table has no S2 (the numbering goes S1, X1, S3).

## Next step

Walk the mockups with her, record her answers in `docs/qa-log.md` as round 5 (round 4 is the name), then append decisions for the
A items before X1 starts: G11 and G5 change the sync contract, and G12 changes what the server returns — all three settled as D56, D57 and D58 (2026-12-20).

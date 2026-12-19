# The shared markdown export shape

Status: proposed (D41). Every homelab app that wants its content in the notebook writes **markdown files in this
shape**. Harbor goes first (D35), Glimmer next. This is a contract for the apps, not notebook code: the notebook
only reads it. Where an app already has an export (Harbor's `docs/export.md`), the app adapts once to this shape.

## Guarantees every exporter keeps

These come from Harbor's export contract and apply to every app.

1. **No network.** Export reads the app's own data and writes files.
2. **Everything.** Soft-deleted items are included and say so (`deleted: true`).
3. **Deterministic.** Two exports of unchanged data are byte-identical: stable order, fixed timestamps from the
   data, no wall clock except `exported_at` in the manifest.
4. **Verified.** `manifest.json` lists each file's bytes and sha256.
5. **All or nothing.** Built in a staging directory and renamed into place.
6. **Synthetic in fixtures.** Test exports contain made-up content only; no real notes, keys or tokens.

## One file per item

Path in the vault: `Literature/<App>/<slug>.md` for things read or listened to (Harbor articles, Glimmer
books). Harbor items that are not reading (recipes, products) go to `Saved/<kind-slug>/`, where the slug is the `kind` lowercased, with every run of characters outside `a-z0-9` collapsed to one `-`, trimmed of leading and trailing `-`, at most 40 characters, and `other` when nothing is left (so `product reviews` becomes `product-reviews`, `a/b` becomes `a-b`, and `..` becomes `other`). The result is always a single safe path segment. Collisions on a file name inside the folder append the short id. The file name is a slug of the
title, with the item's short id appended when two collide. The id, not the file name, is the identity.

### Frontmatter

Keys are in this fixed order so files stay tidy and diffs stay small. Unknown keys are kept as they are.

```yaml
---
title: "Sourdough pancakes"
aliases: []
created: 2026-11-18T18:00:00Z
updated: 2026-11-20T18:00:00Z
tags: [baking, breakfast]
source_app: harbor
source_id: 0190-item-id
source_url: https://kitchen.example/pancakes
kind: recipe
deleted: false
export_version: 1
---
```

| Key | Meaning |
|---|---|
| `title` | The item's title |
| `aliases` | Other names, for link resolution; may be empty |
| `created`, `updated` | The item's own clocks, RFC 3339 UTC; never the export time |
| `tags` | Canonical tag names, sorted |
| `source_app` | `harbor`, `glimmer`, and so on |
| `source_id` | The app's stable id; the key an update matches on |
| `source_url` | Where it came from, when there is one |
| `kind` | The app's own category, free text |
| `deleted` | `true` only when the app has soft-deleted it |
| `export_version` | Contract version; adding keys keeps it, renaming bumps it |

An app may add its own keys after these, prefixed with the app name (`harbor_saved_at`, `glimmer_progress`).

## Managed sections

The app owns only the regions it marks. Everything else in the file is hers and is never rewritten by a re-send.

```markdown
<!-- app:harbor section=summary -->
Thin pancakes from starter discard.
<!-- /app -->

<!-- app:harbor section=highlights -->
> Rest, then cook.
<!-- hl id=0190-hl-1 color=amber -->

Fifteen minutes, not five.
<!-- /app -->
```

- A section starts with `<!-- app:<app> section=<name> -->` and ends with `<!-- /app -->`.
- A re-send replaces the content of marked sections only; text outside is untouched.
- If a marked section was edited by her since the last send, the re-send does not overwrite it: it surfaces a
  conflict (base, ours, theirs) like any other (D2). Nothing is lost.
- Section names the apps use: `summary`, `highlights`, `content`, `notes`, `bookmarks`.
- A highlight is a blockquote, her note on it as the paragraph after, and an `hl` comment carrying the id and
  colour. The id is stable across re-sends and across Glimmer's reparse; a stale mark is kept with a
  `stale=true` attribute, never dropped.

## Files and attachments

Version 1 is **text only**. Images, covers and audio are not exported; `source_url` stays so they can be fetched
again. When attachments arrive they are blobs by content hash next to the vault (the notebook's own rule), and the
shape adds an `attachments:` key. That is a later, additive change.

## Delivery

An app sends each item to the notebook's ingest API (S12) with its per-service token; the notebook writes the
file through its single write path (D2). Each app also keeps a standalone export command that writes the same
files to a new directory, so nothing depends on the notebook being up.

## Changing this contract

Adding a key or a section name keeps `export_version`. Renaming or removing one bumps it and needs an entry in
`docs/DECISIONS.md`. A test per app writes a fixture export and checks it against this file's rules, with happy,
bad and sad cases and a fuzz of the parser that reads managed sections.

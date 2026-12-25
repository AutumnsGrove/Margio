# Stack

Every dependency Inky Letters takes, with its licence, the reason it is here and what it costs. A dependency without
an entry here is a build failure once the `guard` target exists. Standard library first: if a sentence here
cannot explain why the standard library was not enough, the dependency does not belong.

The S0 and S1 frontend rows below are already in `web/package.json`; everything else is still planned.

## Go — standard library (no rows needed)

`net/http` with the pattern mux, `log/slog`, `database/sql`, `embed`, `crypto/sha256`, `encoding/json`,
`context`, `os/signal`. These cover the server, logging, JSON, hashing and embedding; they earn no row.

## Go — present (S3)

| Module | Slice | Licence | Why | Cost |
|---|---|---|---|---|
| `modernc.org/sqlite` v1.64.0 | S3 | BSD-3-Clause | The pure-Go SQLite driver. `CGO_ENABLED=0` holds and the potato needs no C toolchain. The same choice as Warbler, Sepia, AmberSync. **FTS5 is compiled in by default** in v1.64.0 (`-DSQLITE_ENABLE_FTS5` in the generated lib, checked by `internal/store`'s FTS5 test), so there is no `sqlite_fts5` build tag to pass in the Makefile or CI | About 5 MB of binary, no cgo, no C library to patch |
| `github.com/fsnotify/fsnotify` v1.10.1 | S3 | BSD-3-Clause | The filesystem watcher that picks up `.md` files written by other tools and becomes `fs` versions (D8) | Small, pure Go; one dependency for a hard-to-write watcher |
| `golang.org/x/text` v0.45.0 | S3 | BSD-3-Clause | Unicode NFC normalisation (`unicode/norm`) and case folding (`cases.Fold`) for vault paths (D62, G16). The standard library has no normalisation tables | A few hundred KB; the Go team's own extended library |

## Go — planned

| Module | Slice | Licence | Why | Cost |
|---|---|---|---|---|
| `github.com/sergi/go-diff` (or an in-tree Myers diff) | X1/S8a | MIT | Line-granularity diffs for the explicit three-way merge action and version-history diff stats. Decide at the spike: if only line diffs are needed, a small in-tree Myers implementation may beat the dependency | Small, pure Go |
| `github.com/AutumnsGrove/nova` (`embed`, `embed/openrouter`) v0.5.0 | S6b | MIT | The house contract for embeddings, pulled forward from S11 (D98): `embed` is the text-in-vectors-out door with batching and response validation, and `embed/openrouter` is the provider preset over OpenRouter's OpenAI-compatible endpoint. Hand-writing an embeddings client, its batching, dimension checks and key scrubbing would be a second implementation of rules Nova already tests | Pure Go for the packages imported (`embed`, `embed/openrouter`, `embed/openai`, `provider`, `message`, `roles`); pinned to a tag and moved only on purpose |
| `github.com/AutumnsGrove/nova` (`decide`) | S11 | MIT | The house contract for "ask a model, validate the response" that Sepia, Ivy and Polaris already share, if AI lands | Pure Go; pinned to a tag and moved only on purpose |

## Frontend — present (S0) and planned

| Package | Slice | Licence | Why | Cost |
|---|---|---|---|---|
| `svelte`, `@sveltejs/kit`, `@sveltejs/adapter-static`, `@sveltejs/vite-plugin-svelte`, `vite`, `typescript`, `svelte-check`, `vitest`, `@types/node` | S0 | MIT | The app shell, statically built and embedded. Svelte 5 runes | Build-time only; the output is a handful of small files |
| `eslint`, `eslint-plugin-svelte`, `prettier`, `prettier-plugin-svelte`, `typescript-eslint`, `globals` | S1 | MIT | The house web checks: lint and format the SvelteKit source in CI and locally | Build-time only; no runtime code |
| `@testing-library/svelte`, `@testing-library/jest-dom`, `jsdom` | S4 | MIT | Behaviour tests for components without reaching into implementation details; jest-dom matchers and the DOM environment for Vitest | Build-time only |
| `@playwright/test` | S4 | Apache-2.0 | Browser states against the real binary, WebKit + Chromium; the offline suite (S8b) and axe runs | Browser binaries in CI only; not in the image |
| `@axe-core/playwright` | S4 | MPL-2.0 | Accessibility checks on every state | Build-time only |
| `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`, `@codemirror/language`, `@codemirror/lang-markdown`, `@codemirror/language-data`, `@lezer/highlight` | S4 | MIT | The editor Obsidian itself uses. Live Preview is CM6 decorations over plain markdown: source stays byte-for-byte, markers reveal on the active line. The Lezer markdown tree is also the basis for wikilink/tag parsing inside the editor | The largest JS dependency by far, but modular (only what is imported is bundled) and MIT. No CodeMirror wrapper library — write the thin live-preview extensions ourselves, using `atomic-editor`/`silkdown` as references |
| `mermaid` | S4 | MIT | Renders Mermaid diagram fences to SVG in live preview and reading mode (D17). Open source, bundled — nothing loads from a CDN | Large-ish; lazy-loaded on the first Mermaid fence |
| `katex` (via the markdown renderer or `@codemirror` math widget) | S4 | MIT | Math `$...$` / `$$...$$` (D17). Bundled, no external fonts fetched at runtime | Font files are bundled assets; lazy-load if size hurts |
| `d3-force`, `d3-selection`, `d3-zoom` (+ `@types/d3-*`) | S7 | ISC (d3), MIT (types) | The force graph, exactly as Polaris's constellation uses it: deterministic node order, weaker/longer links across clusters, shared layout for the full and local graph | Small, tree-shakeable; already proven in Polaris |
| `markdown-it`, `markdown-it-footnote` | S4 | MIT | Reading mode's renderer (tables, nested lists, footnotes as D34's margin notes). `html: false` escapes raw HTML; chosen over `marked` for its safe defaults and the footnote plugin | Small, pure JS, no build step |
| `dompurify` | S4 | MPL-2.0 OR Apache-2.0 | The sanitiser for rendered Reading-mode HTML (G13); DOMPurify is the audited one, never a hand-rolled filter | Small; runs in the browser and under jsdom in tests |
| `@noble/hashes` | S4 | MIT | SHA-256 of note bytes in the browser, synchronously: the content address must be computed inside the same IndexedDB transaction as the edit, and `crypto.subtle` is async and would let the transaction auto-commit. Audited, tiny, no native code | A few KB of pure JS |
| `fake-indexeddb` | S4 | Apache-2.0 | An in-memory IndexedDB for Vitest, so the replica and sync client run their real transactions in unit tests | Build-time only |
| `@autumnsgrove/shell` | S8a | MIT | The house shell-caching service worker (homelab rule 2.16): policy, worker factory, build digest and conformance test-kit, pinned to a `shared-shell` commit and bundled into the worker at build time. One implementation for the estate instead of a copy per app; Ink keeps its own revalidating wiring for the reload banner on top of the shared policy | Build-time only, zero dependencies of its own; the worker carries it inlined |
| `@lucide/svelte` | S4 | ISC | The icon set the house uses (D26). Each icon is an imported component, tree-shaken into the build | Build-time only; no runtime fetch, no icon font |
| in-tree device index, search and zip writer (no package) | S8b | — | **Decision at S8b (G1, G8):** the device-side index is plain TS over the replica (no search library), and export-all is a store-only zip writer with CRC-32, both written in `web/src/lib/` rather than pulling `jszip`, `fflate`, `lunr` or `flexsearch`. At a few thousand notes the whole index fits in memory and a store-only zip of markdown is read by every unzipper | No packages, no supply chain; the code is ours to keep small |
| `indexedDB` (browser API, no package) | S4, S8a | — | The offline replica, outbox and blobs behind one small module, `web/src/lib/store/replica.ts`. **Decision at S8a:** raw `indexedDB` wrapped in that module rather than the `idb` package — the wrapper is about 150 lines, it owns the database name, version and migrations (version 2 adds `blobs`), and it keeps a local write and its outbox entry in one transaction with no new dependency | No package, no supply chain; the wrapper is ours to keep small |

## Deliberately not taken

- No Tailwind, no component library, no CSS-in-JS; plain CSS tokens.
- No plugin/extension system, no theme engine (non-goals).
- No CRDT library (Yjs/Automerge/Loro) — D2.
- No third-party font, icon or script at runtime; icons are Lucide components if any are needed, bundled.
- No ORM/query builder; plain `database/sql` with SQL in one package.

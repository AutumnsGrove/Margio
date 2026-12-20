# Stack

Every dependency Inky Letters takes, with its licence, the reason it is here and what it costs. A dependency without
an entry here is a build failure once the `guard` target exists. Standard library first: if a sentence here
cannot explain why the standard library was not enough, the dependency does not belong.

Nothing in the **Planned** tables is in `go.mod` or `web/package.json` yet — this file is written before the
first `go get`, so each row is a decision to argue with before it is a habit.

## Go — standard library (no rows needed)

`net/http` with the pattern mux, `log/slog`, `database/sql`, `embed`, `crypto/sha256`, `encoding/json`,
`context`, `os/signal`. These cover the server, logging, JSON, hashing and embedding; they earn no row.

## Go — planned

| Module | Slice | Licence | Why | Cost |
|---|---|---|---|---|
| `modernc.org/sqlite` | S3 | BSD-3-Clause | The pure-Go SQLite driver. `CGO_ENABLED=0` holds and the potato needs no C toolchain. The same choice as Warbler, Sepia, AmberSync. **Verify FTS5** (`sqlite_fts5` build tag) before designing search around it | About 5 MB of binary, no cgo, no C library to patch |
| `github.com/sergi/go-diff` (or an in-tree Myers diff) | X1/S8a | MIT | Line-granularity diffs for the explicit three-way merge action and version-history diff stats. Decide at the spike: if only line diffs are needed, a small in-tree Myers implementation may beat the dependency | Small, pure Go |
| `github.com/AutumnsGrove/nova` (`decide`) | S11 | MIT | The house contract for "ask a model, validate the response" that Sepia, Ivy and Polaris already share, if AI lands | Pure Go; pinned to a tag and moved only on purpose |

## Frontend — planned

| Package | Slice | Licence | Why | Cost |
|---|---|---|---|---|
| `svelte`, `@sveltejs/kit`, `@sveltejs/adapter-static`, `vite`, `typescript`, `svelte-check` | S0 | MIT | The app shell, statically built and embedded. Svelte 5 runes | Build-time only; the output is a handful of small files |
| `@codemirror/state`, `@codemirror/view`, `@codemirror/commands`, `@codemirror/language`, `@codemirror/lang-markdown`, `@lezer/highlight` | S4 | MIT | The editor Obsidian itself uses. Live Preview is CM6 decorations over plain markdown: source stays byte-for-byte, markers reveal on the active line. The Lezer markdown tree is also the basis for wikilink/tag parsing inside the editor | The largest JS dependency by far, but modular (only what is imported is bundled) and MIT. No CodeMirror wrapper library — write the thin live-preview extensions ourselves, using `atomic-editor`/`silkdown` as references |
| `mermaid` | S4 | MIT | Renders Mermaid diagram fences to SVG in live preview and reading mode (D17). Open source, bundled — nothing loads from a CDN | Large-ish; lazy-loaded on the first Mermaid fence |
| `katex` (via the markdown renderer or `@codemirror` math widget) | S4 | MIT | Math `$...$` / `$$...$$` (D17). Bundled, no external fonts fetched at runtime | Font files are bundled assets; lazy-load if size hurts |
| `d3-force`, `d3-selection`, `d3-zoom` (+ `@types/d3-*`) | S7 | ISC (d3), MIT (types) | The force graph, exactly as Polaris's constellation uses it: deterministic node order, weaker/longer links across clusters, shared layout for the full and local graph | Small, tree-shakeable; already proven in Polaris |
| markdown renderer for reading mode / preview (pending) | S4 | — | Reading mode needs a renderer for the markdown that Live Preview does not cover (tables, nested lists, code highlighting). Candidate: `markdown-it` (MIT) or `marked` (MIT) + sanitizer. **Decision at S4**, not pre-empted here | Not chosen yet |
| `lucide-svelte` (or `@lucide/svelte`; pick at S0b) | S4 | ISC | The icon set the house uses (D26). Each icon is an imported component, tree-shaken into the build | Build-time only; no runtime fetch, no icon font |
| IndexedDB layer (pending) | S8a | — | The offline replica + outbox. Candidate: raw `indexedDB` behind one small module, or `idb` (MIT, ~1 KB) for promise ergonomics. **Decision at S8a** | Not chosen yet |

## Deliberately not taken

- No Tailwind, no component library, no CSS-in-JS; plain CSS tokens.
- No plugin/extension system, no theme engine (non-goals).
- No CRDT library (Yjs/Automerge/Loro) — D2.
- No third-party font, icon or script at runtime; icons are Lucide components if any are needed, bundled.
- No ORM/query builder; plain `database/sql` with SQL in one package.

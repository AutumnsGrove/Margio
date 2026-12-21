# Standards

Inky Letters is built to the house standard in `../homelab/docs/project-start.md` §2. This file is the short
form, with the places this project's own shape changes the answer called out. If this file and the house sheet
disagree, this file wins here and the divergence belongs in `docs/DECISIONS.md`.

## Code

- Go, current stable pinned in `go.mod`. Pure Go; `CGO_ENABLED=0` for every build (`go test -race` is the
  only place cgo appears, because the race runtime needs it).
- `cmd/ink/main.go` is thin: parse flags, call `internal/cli`, exit with its code. Nothing outside `cmd/`
  calls `os.Exit`. Logic lives in `internal/`, in packages named for what they do (`config`, `server`,
  `vault`, `store`, `sync`, `cli`).
- Standard library first: `net/http` pattern mux, `log/slog`, `database/sql`, `embed`. A dependency earns a
  `STACK.md` row and a sentence saying why the standard library was not enough.
- `gofumpt`, `go vet`, `staticcheck`, `golangci-lint` (errcheck, gosec, errorlint, bodyclose, noctx,
  contextcheck, exhaustive, revive, ineffassign, misspell, unconvert, unparam, unused), `govulncheck`; zero
  warnings.
- Errors wrapped with `%w`; `errors.Is` / `errors.As` in tests; log **or** return, never both; log values,
  never note content; the server's own log may name a note path on the box (D65, G13), never in CI or test
  output.
- Context first, deadlines on every network call, one owner and a shutdown path per goroutine.
- Functional core, imperative shell: pure functions get the table tests and fuzz targets.
- An invariants/architecture test (`internal/archtest`) enforces the project's own rules mechanically
  (imports, no SQL outside `store`, no `os.Exit` outside `cmd/`, every fuzz target has seeds).
- Critical packages have statement-coverage floors in `tools/covercheck`; floors only go up (S9).

## Data

- **The vault directory is the truth** (`~/ink/data/vault`, `.md` files). SQLite (`ink.db`) is a
  rebuildable index plus version/sync history: deleting it and re-indexing the directory must lose nothing
  except history, and that is a test.
- SQLite via `modernc.org/sqlite`, WAL, file mode `0600`, migrations append-only and positional.
- **One writer.** Writes to the vault and its database are serialized through one store (a single writer
  connection / a serialized `IMMEDIATE` transaction) and a reader pool for reads. Never hold a transaction
  across network I/O, and never open a second writer path.
- **Confined filesystem access.** Every read, write, rename and remove under the vault directory goes
  through `os.OpenRoot` (`internal/vault`), so the OS refuses anything that would leave the vault, on top of
  the D62 path rules. No raw `os.Open`/`os.ReadFile`/`os.Remove` on a path derived from a request.
- Prefer the database enforcing a rule (constraints, triggers, unique indexes) over code remembering it.
- Snapshot via `VACUUM INTO`, never by copying a live database file. A snapshot is taken before every update
  by the app's own `snapshot` subcommand; the S1 subcommand is a tested no-op until the database exists (D49).
- The sync log is append-only and `seq` is the cursor. Tombstones, not hard deletes, for notes; version rows
  are immutable; restoring an old version writes a new version.
- Content addressing is SHA-256 of the exact bytes stored. Any hash change is a decision in `DECISIONS.md`.
- Irreplaceable data is backed up nightly, off the box, encrypted, pruned, and restored in a drill before it
  counts.

## Exposure and security

- Listen on `127.0.0.1:8902`. `tailscale serve` is the only way in. No Funnel, no `0.0.0.0`, no accounts.
- Refuse a request whose `Host` is not allowlisted (defeats DNS rebinding); refuse a state-changing request
  or WebSocket upgrade whose `Origin` does not match (defeats CSRF and cross-site socket hijacking). `/healthz`
  is exempt from Host, Origin and identity, and the loopback probe host is allowed so the container's own
  health check passes.
- Identity lock: enforce the `Tailscale-User-Login` header `tailscale serve` adds on every route except
  `/healthz` and `/api/ingest`. `/api/ingest` uses a per-service bearer token instead, still requires an
  allowlisted Host, accepts an absent Origin for server-to-server calls, and refuses a mismatched one; tokens
  are compared in constant time and never logged (D9, D49).
- Secrets live in `~/ink/.env`, mode `0600`, never in config, logs, errors, responses or fixtures. `doctor`
  reports present/empty/missing, never values.
- Container: non-root, `read_only: true`, `cap_drop: [ALL]`, `no-new-privileges`, tmpfs `/tmp`, no Docker
  socket, `user: 1000:1000`, `mem_limit`/`memswap_limit` declared (starting 256m/384m, baseline measured after
  deploy and recorded in `homelab/docs/ink.md`), and every writable path is a mount or tmpfs (house §2.17, D49).
- Public repo means public logs: synthetic notes only. No real note content or paths in a fixture, test, CI
  log or screenshot.
- `gitleaks` in CI on the diff, plus a `guard` job for the project's own invariants.
- Sync endpoints never return another device's note content to a caller that is not the operator; the push
  endpoint validates path shape (no `..`, no absolute paths, no NUL) before touching the filesystem.

## Frontend

- SvelteKit, Svelte 5 runes, `adapter-static`, TypeScript strict, pnpm with a committed lockfile and
  `--frozen-lockfile` in CI.
- Plain CSS with custom properties from a token file. No Tailwind, no component library, no CSS-in-JS.
- Built output is not committed; `internal/webui/dist/.gitkeep` keeps `go:embed` compiling before the first
  build, and `guard` fails on a committed build.
- One typed API client module; components never call `fetch` or open a socket directly. The sync engine
  client is a plain TS module with no DOM/Svelte dependency so a desktop app can reuse it (D4).
- The editor is CodeMirror 6 with live-preview decorations; raw markdown is the source of truth, copy/save
  round-trips byte-for-byte, and a fuzz/property test pins the round-trip.
- The `mockups/` directory is the UI spec; each frame becomes a named Playwright state.
- Accessibility is part of done: 44 px targets, focus rings, reduced motion, axe on every state, state never
  by colour alone.
- Every route is reachable at every layout, and responsive is proven at the breakpoint and one pixel under
  it.
- No third-party font, icon or script at runtime. No em dashes and no emojis in UI copy. Second person,
  present tense, plain words.
- CSP is a production header from the Go server: `default-src 'self'`; `script-src 'self'` plus the SvelteKit
  build hashes with no `'unsafe-inline'` script; `img-src 'self' blob: data:`; `connect-src 'self'` in
  production (dev-only ws); `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'`; `form-action
  'self'`; `style-src` settled by test at S4 (D49).
- Installable: manifest, master SVG → full icon set (`homelab/scripts/make_icons.sh`), opaque
  `apple-touch-icon.png` linked from `app.html`, maskable art in the safe zone as separate entries.
- Service worker precaches the shell only, is versioned with the build, and **never** caches `/api/*`,
  `/healthz`, a socket upgrade, note content or blobs. A test pins both halves. The shell is served `no-cache`
  with a validator; `/_app/immutable/*` is `max-age=31536000, immutable`; API responses including blobs are
  `Cache-Control: no-store` (D49).

## Git

- Conventional Commits, lowercase type and scope, present tense, imperative, subject under 50 characters, no
  full stop. Commit as Autumn Brown <autumn@grove.place>.
- Small commits, one logical change each, tests in the same commit. A refactor is its own commit.
- One branch per piece, cut from `main`, named after the slice (`feat/the-version-log`), one pull request;
  she merges in the UI.
- Never rewrite published history, never `--no-verify`, never commit generated output, secrets or the real
  config.
- Docs are updated in the same commit as the code that made them true. Design choices are appended to
  `docs/DECISIONS.md`; Q&A answers to `docs/qa-log.md`; neither file's existing entries are edited.

## Definition of done for a slice

- Tests written first, seen failing for the right reason, then green; `make check` passes.
- Docs in the same commit; `PLAN.md`'s status table matches reality.
- No new dependency without a `STACK.md` row.
- Nothing real (note, key, host) in a fixture, a log or a test.
- Tree clean: everything committed, nothing half-finished.

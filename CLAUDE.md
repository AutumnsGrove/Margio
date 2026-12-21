# Inky Letters — hard constraints

Read `PLAN.md` first; it is the source of truth for what and why. If two docs disagree, stop and fix the
doc that is wrong — never quietly pick one. Workflow and read order live in `AGENTS.md`. If this file and
`AGENTS.md` disagree, **this file wins**.

## The rules that do not bend

- **She/her** in every doc, comment, commit message and summary.
- **Autumn Brown <autumn@grove.place>** is the commit identity. Conventional Commits: `type(scope): subject`,
  lowercase type and scope, imperative, under 50 characters, no full stop. One branch per piece cut from
  `main`, one PR; she merges in the UI. Never rewrite published history, never `--no-verify`.
- **Everything is a markdown file.** The vault directory is the truth. If a feature would need the truth to
  live only in SQLite, the design is wrong.
- **The server is the single writer** of the vault (D2). Do not add a second writer path (a client writing
  files, a second connection, a background job) without a decision appended to `docs/DECISIONS.md`.
- **Never lose a word.** Conflicts are surfaced (base / ours / theirs), never silently merged. Deletes are
  tombstones. Destructive UI confirms.
- **Test first**: write the test, watch it fail for the right reason, least code, refactor. Every boundary
  gets **happy, bad and sad** routes named that way. Fuzz every parser and security-boundary validator. No
  sleeping, no wall clock, no network beyond `httptest`; inject clock and IDs; `-race -shuffle=on`.
- **Public repo = public logs.** Synthetic notes only in fixtures, tests, CI logs, screenshots; no real note
  content anywhere, no secrets, no keys, no `.env` in the repo, a log, an error or a fixture. The server's own
  log on the box may name a note path (D65, G13); logs carry no note content, and test/CI logs stay
  synthetic-only.
- **Secrets** live in `~/ink/.env` (mode 0600), names only in docs.
- **No dependency without a `STACK.md` row.** Standard library first.
- **Go**: pure Go, `CGO_ENABLED=0` except `go test -race`; `modernc.org/sqlite`, never `mattn/go-sqlite3`;
  `cmd/ink` thin, logic in `internal/`; nothing outside `cmd/` calls `os.Exit`; errors wrapped with `%w`;
  `errors.Is`/`errors.As` in tests; log **or** return, never both; context first, deadlines on every network
  call, one owner and a shutdown path per goroutine.
- **Frontend**: SvelteKit + Svelte 5 runes, `adapter-static`, TS strict, pnpm with a committed lockfile,
  plain CSS with tokens (no Tailwind, no component library, no CSS-in-JS), one typed client module
  (components never `fetch` or open a socket directly), no third-party font, icon or script at runtime, no
  em dashes and no emojis in UI copy. Built output is not committed (`web/build/.gitkeep` stays).
- **Service worker**: precaches the shell only; **never** caches `/api/*`, `/healthz`, a socket upgrade, note
  content or blobs. API responses including blobs are `Cache-Control: no-store`. A test pins both halves.
- **Exposure**: listen on `127.0.0.1:8902`; `tailscale serve` is the only way in. No Funnel, no `0.0.0.0`,
  no accounts. Refuse requests whose `Host` is not allowlisted; refuse state-changing requests and socket
  upgrades whose `Origin` does not match. `/healthz` is exempt from Host, Origin and identity, and the loopback
  probe host must be allowed. Enforce `Tailscale-User-Login` on every other route except `/api/ingest`, which
  uses a per-service bearer token, still requires an allowlisted Host, accepts an absent Origin for
  server-to-server calls and refuses a mismatched one (D9, D49); tokens are constant-time compared and never
  logged.
- **`/healthz`** returns exactly `{"status":"ok","version":"<v>"}` (two fields), touches nothing, never waits
  on the database, a model or a lock.
- **Docs in the same commit** as the code that made them true. A design choice is appended to
  `docs/DECISIONS.md`; a Q&A answer to `docs/qa-log.md` — never edit an existing entry.
- **Never** commit generated output, build directories, secrets, or the real config; never push while
  `pi-review` is reading a PR.

## The house sheet

`../homelab/docs/project-start.md` is the standard this project is built to. Where Inky Letters deliberately
diverges from it, record the divergence in `docs/DECISIONS.md` rather than silently departing.

# Inky Letters — workflow notes

The hard constraints live in `CLAUDE.md`; if the two files disagree, `CLAUDE.md` wins.

## Read order

1. `PLAN.md` — what and why, scope, build order, open questions.
2. `docs/DECISIONS.md` — settled calls (append-only; never edit an entry, supersede it).
3. `docs/qa-log.md` — what Autumn actually said, in her words.
4. `CLAUDE.md` — the rules that do not bend.
5. `docs/RESEARCH.md` — the survey behind the architecture (why D2/D3/D4 look like they do).
6. `docs/BUILD.md` — the build brief: invariants, concrete data model and HTTP API, limits, gates, and the
   acceptance criteria for each slice.
7. `docs/STANDARDS.md`, `docs/TESTING.md`, `docs/CI.md`, `STACK.md` — code, tests, CI, dependencies.

## Commands

```bash
make check          # the only command anyone needs to remember: fmt-check, vet, lint, test, guard
make test           # go test -race -shuffle=on ./...
make web            # build SvelteKit into the embed directory
make build          # bin/ink
make clean
```

## Workflow

- TDD: a test first, seen failing for the right reason. Every bug gets a regression test.
- One branch per slice, named after the slice and its own words (`feat/the-version-log`, not
  `feat/sync-engine-code`). One PR; she merges in the UI. Never push while `pi-review` is reading.
- Small conventional commits, tests and docs in the same commit, subject under 50 characters.
- When a call is not settled by the spec: choose the simplest option consistent with the project, do the
  work, and append what you chose and why to `docs/DECISIONS.md`.
- Judge calls about taste by asking her (multiple-choice with a preview when a visual helps); never invent
  her taste. Teach the trade-off as you build.
- Leave the tree clean: everything committed, no half-finished work.
- Never commit secrets, keys, `.env` files or generated build output.
- Home Screen icons come from the homelab's `make_icons.sh` (one master SVG per app, the family construction).

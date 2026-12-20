<div align="center">

<img width="180" height="180" src="web/static/icon-512.png" alt="Inky Letters' icon: a dark page lit by one amber point, the dot of a lowercase i, with rings spreading out like lamplight and an amber bookmark at the corner">

# Inky Letters

</div>

A personal markdown notebook with only the good parts: live-preview writing, wikilinks and backlinks, tags,
full-text search, daily notes, and a force-directed graph — offline-first, with its own sync engine, as one
Go binary with an embedded SvelteKit PWA.

The display name is **Inky Letters**; the repo, module, binary and service names are `ink` (D47).

- **What and why:** [`PLAN.md`](PLAN.md) (source of truth)
- **Settled calls:** [`docs/DECISIONS.md`](docs/DECISIONS.md)
- **The survey behind the design:** [`docs/RESEARCH.md`](docs/RESEARCH.md)
- **Q&A log:** [`docs/qa-log.md`](docs/qa-log.md)
- **Rules for agents:** [`CLAUDE.md`](CLAUDE.md) (constraints) and [`AGENTS.md`](AGENTS.md) (workflow)
- **Build brief (invariants, data model, API, limits, gates, slice acceptance):** [`docs/BUILD.md`](docs/BUILD.md)
- **Standards, testing, CI:** [`docs/STANDARDS.md`](docs/STANDARDS.md), [`docs/TESTING.md`](docs/TESTING.md),
  [`docs/CI.md`](docs/CI.md)
- **Dependencies:** [`STACK.md`](STACK.md)

Status: planning complete through Q&A round 7, the build brief, the buildout phases and the house-sheet alignment pass (2026-12-20); stage-0 skeleton landed 2026-12-18 and S1 (a way in) landed 2026-12-20. S9 repo side is in progress; the box install, Meridian issue/tile and homelab edits are her gates. Port **8902** is reserved in the homelab (`homelab/docs/ink.md`); pi-review is installed on the repo.

## How to run it

Nothing to run yet beyond the skeleton:

```bash
make check        # fmt, vet, lint, tests, guard — the only command to remember
make web          # build the PWA into the embed directory
make build        # build bin/ink
```

## Layout

```
cmd/ink/             thin entry point (serve, version; healthcheck and snapshot land with S1)
internal/            all logic: server, (later) vault, store, sync, cli
web/                 SvelteKit PWA, built into internal/webui/dist and embedded
docs/                build brief, research, decisions, qa log, standards, testing, CI
```

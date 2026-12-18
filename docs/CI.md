# CI

The house CI is in `../homelab/docs/project-start.md` §2.11–2.12 and Sepia's `.github/workflows/ci.yml` is
the reference to copy when the repo gets a remote. This file records what Margio's CI will run and the
public-repo rules that apply from the first push.

## Jobs (to be copied from Sepia, renamed)

One `ci.yml` on push to `main` and every PR, path-filtered, `concurrency` cancelling superseded runs,
`permissions: contents: read`, actions pinned by full commit SHA.

| Job | What it runs |
|---|---|
| `go` | build, `gofumpt -l`, vet, staticcheck, golangci-lint, `go test -race -shuffle=on`, `govulncheck`, arm64 compile |
| `nocgo` | fail if any dependency has cgo files |
| `drift` | regenerate contracts/generated code, fail on a diff |
| `web` | frozen install, `svelte-check`, ESLint, Prettier, Vitest, build with size budgets |
| `e2e` | Playwright (WebKit + Chromium) against the real binary and the fake world, axe everywhere |
| `guard` | gitleaks, embed placeholder, no committed build output, no live provider reachable, every fuzz target has seeds, every import in `STACK.md` |
| `coverage` | per-package statement floors |
| `deps` | `dependency-review-action` (advisory unless PRs are required) |
| `codeql` | Go and TypeScript, weekly too |

`.github/pi-review.json` is copied from `pixelsort-go/.github/pi-review.json` unchanged except
`paths.exclude` if needed, and the workflow is generated from the JSON. Do not push while `pi-review` is
reading.

## Repository settings (from Sepia's REPO-SETTINGS.md)

Force-push and deletion blocked, linear history, required checks on push, secret scanning and push
protection on, Dependabot on, default workflow permissions read, no self-hosted runner, no
`pull_request_target`. Pull requests are the preferred route; she pushes to `main` occasionally.

## Public-repo rules that apply to every run

- No real note content in a fixture, a test, a log, a job summary or a screenshot. Synthetic notes only
  ("Synthetic note 1: the quick brown fox…").
- No secrets in the repo or in CI output; `gitleaks` on the diff is the backstop.
- No test or CI step reaches a live model provider or the internet beyond module/package downloads.
- Action versions pinned by full commit SHA; Docker base images pinned by digest and kept fresh by
  Dependabot.
- `:latest` is moved **after** the Trivy scan passes, so the watcher cannot resolve an unscanned digest.

# CI

The house CI is in `../homelab/docs/project-start.md` §2.11–2.12 and Sepia's `.github/workflows/ci.yml` is
the reference to copy; the pi-review workflow is already installed. This file records what the CI for Inky
Letters will run and the public-repo rules that apply to every push.

## Jobs (to be copied from Sepia, renamed)

One `ci.yml` on push to `main` and every PR, path-filtered, `concurrency` cancelling superseded runs,
`permissions: contents: read`, actions pinned by full commit SHA.

| Job | What it runs |
|---|---|
| `go` | build, `gofumpt -l`, vet, staticcheck, golangci-lint, `go test -race -shuffle=on`, `govulncheck`, arm64 compile; `fuzz-smoke` (S1: header validators) |
| `nocgo` | fail if any dependency has cgo files |
| `drift` | regenerate contracts/generated code, fail on a diff |
| `web` | frozen install, `svelte-check`, ESLint, Prettier, Vitest, build with size budgets |
| `e2e` | Playwright (WebKit + Chromium) against the real binary and the fake world, axe everywhere |
| `guard` | gitleaks, embed placeholder, no committed build output, no live provider reachable, every fuzz target has seeds, every import in `STACK.md` |
| `coverage` | per-package statement floors (`cmd/covercheck` / `internal/covercheck`) |
| `deps` | `dependency-review-action` (advisory unless PRs are required) |
| `codeql` | Go and TypeScript, weekly too |

S1 adds the `go`, `web` and `guard` jobs, trimmed to what exists (the frontend gains ESLint/Prettier/Vitest
tooling and `STACK.md` rows in the same slice; the `guard` job runs the gitleaks action and the script covers
embed placeholder, no committed build output, exit only under `cmd/`, STACK/import checks, fuzz seeds, no live
provider in tests and action pinning). S9 brings the rest of the table as each job has a target (`nocgo`,
`coverage` with `cmd/covercheck`/`internal/covercheck`, `deps`, `codeql`) and adds the watcher and backup shell tests (`make test-watcher`, `make test-backup`) to
the `go` job; a publish whose tested commit is followed only by docs-only merges still publishes that
commit (a docs-only push never runs `ci`, so nothing else would ever publish it); `e2e` arrived with the Playwright suite at S4 (builds the shell and the binary, installs Chromium
and WebKit, runs `playwright test` against the real binary; the web size budget was raised to 10 MB for the
editor bundle), and `drift` arrives when there is generated code.

`.github/pi-review.json` is written by `/pi-review install` with the current schema defaults (the same
shape `pixelsort-go` started from; `paths.exclude` is the only per-repo knob today), and the workflow is
rendered from the JSON — edit the settings file, never the YAML. Do not push while `pi-review` is reading.

The rendered caller runs the job from `AutumnsGrove/pi-extensions/.github/workflows/pi-review-reusable.yml`
at `@main` with `secrets: inherit`, which is a deliberate exception to the pin-by-SHA rule below. Be exact
about what that exposes: `inherit` hands **every** repository secret to whatever that ref contains today —
the provider key and the App's id and private key — because the generator has no explicit secret mapping.
The reusable workflow is the reviewer itself, and the point of the exception is that a fix there reaches
every installed repository without a commit here. What actually bounds the risk: `@main` is pushable only
from the owner's account; the `pull_request` condition requires a non-draft PR whose head is a branch in
this repository, so fork PRs never reach the job; `issue_comment` triggers accept only
OWNER/MEMBER/COLLABORATOR comments, never a bot's; and the installation token minted for the review
carries `contents: read`. The job token is not read-only, though: `contents: read` plus
`pull-requests: write` and `issues: write` is what lets it post the review and comment. Do not count on
bot-authored PRs being safe — the `pull_request` condition has no author check and the settings leave
`triggers.skipBots` false, so a bot's PR from a same-repo branch does reach the job with every secret
(only a GitHub-token- or Dependabot-triggered run has secrets withheld by GitHub itself); turn `skipBots`
on if that ever stops being theoretical. `pi.version` (left unset) decides which pi CLI the job installs. Every *other* action in this
repository is pinned by full commit SHA. If the reviewer is ever pointed at untrusted fork code, or the
App gains any push permission, this exception goes and the generator pins a release and maps secrets
explicitly instead.

## Repository settings (from Sepia's REPO-SETTINGS.md)

Force-push and deletion blocked, linear history, required checks on push, secret scanning and push
protection on, Dependabot on, default workflow permissions read, no self-hosted runner, no
`pull_request_target`. Pull requests are the preferred route; she pushes to `main` occasionally.
**Never squash** — squash merging is turned off on the repository, and with required linear
history that leaves rebase as the only PR merge method.

## Public-repo rules that apply to every run

- No real note content or note paths in a fixture, a test, CI output, a job summary or a screenshot.
  Synthetic notes only ("Synthetic note 1: the quick brown fox…"). The server's own log on the box may name
  a note path (D65, G13).
- No secrets in the repo or in CI output; `gitleaks` on the diff is the backstop.
- No test or CI step reaches a live model provider or the internet beyond module/package downloads.
- Action versions pinned by full commit SHA (the one exception is the pi-review caller, documented under
  Jobs); Docker base images pinned by digest and kept fresh by Dependabot.
- `:latest` is moved **after** the Trivy scan passes, so the watcher cannot resolve an unscanned digest.

## Publish (the release cycle)

`.github/workflows/docker-publish.yml` lands in Phase 1 (S9) and is copied from Sepia's shape, not written
fresh: it is triggered by `workflow_run` after the `ci` workflow completes successfully on `main`, only for a
same-repository push whose tested `head_sha` is still `origin/main`'s tip (so a failing commit, a fork branch
or a re-run of an old commit never publishes or moves `:latest` backward), stamps the version as `r<commit count>.<short sha>` into the ldflag, the
image label and the index annotation the watcher reads, builds `linux/amd64,linux/arm64` with SBOM and
provenance, scans the arm64 image with Trivy, and only then moves `:latest` to the scanned digest. The potato
never builds; `deploy/watcher/update.sh` (Warbler's shape) resolves `:latest`, pins the digest, recreates and
rolls back on a failed health poll. See `docs/UPDATE.md` (written in S9) and `docs/BUILD.md` S1 and S9.

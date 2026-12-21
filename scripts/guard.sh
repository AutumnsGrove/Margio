#!/usr/bin/env bash
# Guard: the checks that keep a public, CI-gated repository honest.
#
#   scripts/guard.sh embed    only the placeholder may be committed under the embed directory
#   scripts/guard.sh build    no built frontend may be committed
#   scripts/guard.sh exit     os.Exit is only allowed under cmd/
#   scripts/guard.sh seeds    every fuzz target has a seed corpus
#   scripts/guard.sh stack    every dependency in package.json/go.mod has a STACK.md row
#   scripts/guard.sh live     no test can reach a live provider
#   scripts/guard.sh actions  every action is pinned by full commit SHA with a version comment
#   scripts/guard.sh all      all of the above
#
# The secret scan is not here: CI runs the gitleaks action on the pushed range and `make gitleaks` runs it
# locally. One scanner in one place, so the two can never disagree about the version or the rules.
#
# Run from the repository root. Exits non-zero on the first failure, with the name of the rule that broke.

set -euo pipefail

EMBED_DIR="internal/webui/dist"
fail() { printf 'guard: FAIL %s\n' "$*" >&2; exit 1; }

check_embed() {
  # The embed directory is built into the binary. Committing a build there would hide a stale bundle in the
  # repo and let a build artifact drift from its source, so only the placeholder may be tracked.
  local tracked extra
  tracked="$(git ls-files -- "$EMBED_DIR")"
  extra="$(printf '%s\n' "$tracked" | grep -v -x -e "$EMBED_DIR/.gitkeep" -e "" || true)"
  if [ -n "$extra" ]; then
    printf 'tracked files that must not be committed under %s:\n%s\n' "$EMBED_DIR" "$extra" >&2
    fail "embed placeholder"
  fi
  if [ ! -f "$EMBED_DIR/.gitkeep" ]; then
    fail "embed placeholder: $EMBED_DIR/.gitkeep is missing"
  fi
  echo "guard: embed placeholder ok"
}

check_build() {
  # A built frontend is generated output: committing web/build or web/.svelte-kit makes a binary lie about
  # its source. The embed dir is checked separately above.
  local hits
  hits="$(git ls-files -- web/build web/.svelte-kit)"
  if [ -n "$hits" ]; then
    printf 'tracked build output:\n%s\n' "$hits" >&2
    fail "committed build output"
  fi
  echo "guard: no committed build output ok"
}

check_exit() {
  # Nothing outside cmd/ may call os.Exit or syscall.Exit: logic lives in internal/ and returns errors.
  # git grep reads tracked files only, so a local worktree under .claude/ cannot trip the guard.
  local hits
  hits="$(git grep --untracked -nE '(os|syscall)\.Exit\(' -- '*.go' ':(exclude)cmd/' || true)"
  if [ -n "$hits" ]; then
    printf 'os.Exit outside cmd/:\n%s\n' "$hits" >&2
    fail "exit outside cmd"
  fi
  echo "guard: exit only under cmd ok"
}

check_seeds() {
  # A brand-new fuzz target without a corpus spends its first minutes rediscovering the obvious. Every target
  # must ship seeds, either as f.Add calls in the test or as files under testdata/fuzz/<Name>.
  local missing=0
  while IFS= read -r target; do
    [ -n "$target" ] || continue
    local file pkg dir
    file="$(git grep --untracked -lE "^func ${target}\(" -- '*_test.go' | head -1)"
    [ -n "$file" ] || { echo "guard: cannot find ${target}" >&2; missing=1; continue; }
    pkg="$(dirname "$file")"
    dir="$pkg/testdata/fuzz/$target"
    if grep -qE '^[[:space:]]*f\.Add\(' "$file" || { [ -d "$dir" ] && [ -n "$(ls -A "$dir")" ]; }; then
      echo "guard: seed corpus ok for $target"
    else
      echo "guard: no seed corpus for $target ($file)" >&2
      missing=1
    fi
  done < <(git grep --untracked -hoE '^func (Fuzz[A-Za-z0-9_]+)' -- '*_test.go' | awk '{print $2}' | sort -u)
  [ "$missing" -eq 0 ] || fail "fuzz seed corpora"
}

check_stack() {
  # A dependency without a STACK.md row is a build failure. This is the mechanical half for npm package names
  # and Go module paths; the human half is the reason column in STACK.md. Direct Go requirements are checked;
  # an `// indirect` requirement is a transitive dependency of one of those rows (modernc.org/sqlite pulls
  # nine of them) and is not listed separately. Parser failures are not masked: a broken extraction must fail
  # the guard, never silently report success with no dependencies.
  local missing=0 pkg web_deps go_deps
  if [ -f web/package.json ]; then
    web_deps="$(sed -n '/"dependencies"[[:space:]]*:/,/}/p; /"devDependencies"[[:space:]]*:/,/}/p' web/package.json |
      sed -n 's/^[[:space:]]*"\([^"]*\)"[[:space:]]*:[[:space:]]*"\(.*\)/\1/p')"
    while IFS= read -r pkg; do
      [ -n "$pkg" ] || continue
      if ! grep -qF -- "$pkg" STACK.md; then
        echo "guard: web dependency $pkg has no STACK.md row" >&2
        missing=1
      fi
    done <<< "$web_deps"
  fi
  if [ -f go.mod ]; then
    go_deps="$(awk '
      /^require[[:space:]]*\(/ { in_require=1; next }
      in_require && /^\)/ { in_require=0; next }
      in_require && NF>=2 && $1 !~ /^\/\// && $0 !~ /\/\/ indirect/ { print $1; next }
      /^require [^(]/ { print $2 }
    ' go.mod)"
    while IFS= read -r pkg; do
      [ -n "$pkg" ] || continue
      if ! grep -qF -- "$pkg" STACK.md; then
        echo "guard: Go dependency $pkg has no STACK.md row" >&2
        missing=1
      fi
    done <<< "$go_deps"
  fi
  [ "$missing" -eq 0 ] || fail "STACK.md rows"
  echo "guard: every manifest dependency has a STACK.md row ok"
}

check_live() {
  # Nothing in a test may reach a live provider: httptest and the fakes are the only allowed peer. This looks
  # for the shapes a real dial takes, not the words, so a fixture may still name a host.
  local hits
  hits="$(git grep --untracked -nE \
      -e '\bhttp\.(Get|Post|Head)\(' \
      -e 'http\.DefaultClient' \
      -e 'net\.Dial\(|net\.DialTimeout\(' \
      -- '*_test.go' || true)"
  if [ -n "$hits" ]; then
    printf 'tests that dial the network directly:\n%s\n' "$hits" >&2
    fail "live provider in tests"
  fi
  echo "guard: no live provider in tests ok"
}

check_actions() {
  # CI.md: a third-party action is pinned by full commit SHA with its version beside it, because a moved tag
  # hands whatever it points at a job's token. The one exception is pi-review's reusable workflow, which runs
  # from @main on purpose (D18/D19).
  local bad
  bad="$(grep -rnE '^[[:space:]]*(-[[:space:]]+)?uses:[[:space:]]' --include='*.yml' --include='*.yaml' .github/workflows/ \
    | grep -v 'AutumnsGrove/pi-extensions/.github/workflows/pi-review-reusable.yml@main' \
    | grep -vE '@[0-9a-f]{40}[[:space:]]+#[[:space:]]*v?[0-9]' || true)"
  if [ -n "$bad" ]; then
    printf 'actions that are not pinned by full commit SHA with a version comment:\n%s\n' "$bad" >&2
    fail "actions pinned by SHA"
  fi
  echo "guard: every action is pinned by SHA ok"
}

case "${1:-all}" in
  embed)   check_embed ;;
  build)   check_build ;;
  exit)    check_exit ;;
  seeds)   check_seeds ;;
  stack)   check_stack ;;
  live)    check_live ;;
  actions) check_actions ;;
  all)     check_embed; check_build; check_exit; check_seeds; check_stack; check_live; check_actions ;;
  *) echo "usage: scripts/guard.sh [embed|build|exit|seeds|stack|live|actions|all]" >&2; exit 2 ;;
esac

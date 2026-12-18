#!/usr/bin/env bash
# Guard: the checks that keep a public, CI-gated repository honest.
#
#   scripts/guard.sh embed    only the placeholder may be committed under the embed directory
#   scripts/guard.sh exit     os.Exit is only allowed under cmd/
#   scripts/guard.sh all      all of the above
#
# More rules arrive with the slices that need them (fuzz seeds, no live provider in tests, pinned actions).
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

check_exit() {
  # Nothing outside cmd/ may call os.Exit or syscall.Exit: logic lives in internal/ and returns errors.
  local hits
  hits="$(grep -rnE '(os|syscall)\.Exit\(' --include='*.go' . | grep -v '^\./cmd/' || true)"
  if [ -n "$hits" ]; then
    printf 'os.Exit outside cmd/:\n%s\n' "$hits" >&2
    fail "exit outside cmd"
  fi
  echo "guard: exit only under cmd ok"
}

case "${1:-all}" in
  embed) check_embed ;;
  exit) check_exit ;;
  all) check_embed; check_exit ;;
  *) echo "usage: scripts/guard.sh [embed|exit|all]" >&2; exit 2 ;;
esac

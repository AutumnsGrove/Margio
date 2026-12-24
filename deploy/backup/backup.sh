#!/usr/bin/env bash
# Inky Letters' nightly backup (docs/INSTALL.md): the vault and a consistent database snapshot, bundled,
# encrypted by rclone's crypt remote, uploaded to the project's own R2 bucket, verified by read-back and
# pruned to 30 nights. Writes data/backups/heartbeat only after a run succeeds; doctor and the Meridian
# tile read that file.
#
#   bash deploy/backup/backup.sh
#
# What it does, in order:
#
#   1. A database snapshot through the container's own `/ink snapshot -out backups/nightly.db` (VACUUM
#      INTO, then read back as a database). The file name is deliberately not the watcher's
#      `pre-update.db`: the watcher reads "that file exists" as proof its own snapshot ran, and a backup
#      must never satisfy that check.
#   2. One bundle: `ink-<date>.tar.gz` holding `ink.db` (the snapshot), `vault/` (every note, paths
#      verbatim) and `blobs/` (attachment bytes by hash, D63). Checked with tar before it is trusted.
#   3. `rclone copyto` the bundle to the remote. The remote is a `crypt` remote over the bucket (default
#      `r2inkcrypt:`), so the bucket never sees a plaintext note; the credentials live in the deploy
#      user's rclone config, never in this repository, the container or `.env`.
#   4. Read the object back and compare SHA-256 with the local bundle.
#   5. Retention: keep the newest 30 `ink-YYYY-MM-DD.tar.gz` objects, delete the rest.
#   6. Write `data/backups/heartbeat` (UTC timestamp) so a backup that stopped is visible.
#
# Exits non-zero on any failure and prints one summary line on success. Copy, never sync. The restore
# runbook and the drill are in docs/INSTALL.md.
set -euo pipefail

DIR="${INK_INSTALL_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
DATA="${INK_DATA_DIR:-$DIR/data}"
KEEP="${INK_BACKUP_KEEP:-30}"
SERVICE="${INK_SERVICE:-ink}"

# The remote comes from INK_BACKUP_REMOTE in .env (no secret in it: the credentials live in rclone's own
# config). The default is the crypt remote over the ink-backups bucket this project owns.
REMOTE="${INK_BACKUP_REMOTE:-}"
if [ -z "$REMOTE" ] && [ -f "$DIR/.env" ]; then
	REMOTE="$(sed -n 's/^INK_BACKUP_REMOTE=//p' "$DIR/.env" | tail -n 1)"
fi
REMOTE="${REMOTE:-r2inkcrypt:}"
REMOTE="${REMOTE%/}"

cd "$DIR"
mkdir -p "$DATA/backups"

fail() { # <detail>
	echo "backup: $*" >&2
	exit 1
}

command -v rclone >/dev/null || fail "rclone is not installed on this host; the nightly job needs it (docs/INSTALL.md)"
command -v tar >/dev/null || fail "tar is not installed on this host"
command -v sha256sum >/dev/null || command -v shasum >/dev/null || fail "neither sha256sum nor shasum is installed on this host"

remote_name="${REMOTE%%:*}"
if ! rclone listremotes 2>/dev/null | grep -qx "${remote_name}:"; then
	fail "rclone remote ${remote_name}: is not configured; the bucket, token and crypt remote are in docs/INSTALL.md"
fi

remote_path() { # <name> -> remote:name (no double slash when the remote has no path)
	case "$REMOTE" in
	*:) printf '%s%s' "$REMOTE" "$1" ;;
	*) printf '%s/%s' "$REMOTE" "$1" ;;
	esac
}

sha256() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print $1}'
	else
		shasum -a 256 "$1" | awk '{print $1}'
	fi
}

# 1. A fresh snapshot through the running container. Delete last night's file first: a snapshot command
#    that exits 0 without writing must not leave yesterday's database to be uploaded under today's name.
snap="$DATA/backups/nightly.db"
snap_log="$(mktemp)"
trap 'rm -f "$snap_log"' EXIT
rm -f "$snap"
if ! timeout 120 docker compose exec -T "$SERVICE" /ink snapshot -data /data -out backups/nightly.db \
	>"$snap_log" 2>&1; then
	cat "$snap_log" >&2
	fail "the snapshot command failed, nothing was uploaded"
fi
[ -s "$snap" ] || fail "the snapshot command reported success but backups/nightly.db is empty or missing, nothing was uploaded"

# 2. One bundle: ink.db at the root with vault/ and blobs/ beside it, so restoring is extracting into an
#    empty data directory. Built in a temp dir that is removed on exit.
stage="$(mktemp -d)"
trap 'rm -rf "$stage" "$snap_log"' EXIT
cp "$snap" "$stage/ink.db"
stamp="$(date -u +%Y-%m-%d)"
name="ink-$stamp.tar.gz"
bundle="$stage/$name"
if ! tar -czf "$bundle" -C "$stage" ink.db -C "$DATA" vault blobs; then
	fail "could not build the bundle, nothing was uploaded"
fi
# Integrity check: the whole archive must open, and carry both halves.
if ! listing="$(tar -tzf "$bundle" 2>&1)"; then
	fail "the bundle failed its integrity check: $(printf '%s' "$listing" | tr '\n' ' ')"
fi
# grep reads the listing from a here-string rather than a pipe: grep -q exits on the first match, and a
# producer still writing to a pipe would die of SIGPIPE, failing the pipefail pipeline on a large vault.
grep -qx 'ink.db' <<<"$listing" || fail "the bundle is missing ink.db"
grep -q '^vault/' <<<"$listing" || fail "the bundle is missing vault/"
grep -q '^blobs/' <<<"$listing" || fail "the bundle is missing blobs/"
local_sum="$(sha256 "$bundle")"
notes="$(find "$DATA/vault" -type f -name '*.md' 2>/dev/null | wc -l | tr -d ' ')"

# 3. Upload to the encrypted remote. copyto, never sync: this script never deletes an object except by
#    the retention step below.
if ! timeout 600 rclone copyto "$bundle" "$(remote_path "$name")"; then
	fail "upload to $(remote_path "$name") failed"
fi

# 4. Read it back and compare: an upload that reported success is not a backup until the object is the
#    same bytes.
if ! timeout 120 rclone copyto "$(remote_path "$name")" "$stage/readback.tar.gz"; then
	fail "read-back of $(remote_path "$name") failed; the upload was not verified"
fi
remote_sum="$(sha256 "$stage/readback.tar.gz")"
if [ "$local_sum" != "$remote_sum" ]; then
	fail "read-back of $(remote_path "$name") does not match the bundle (sha256 $remote_sum, want $local_sum)"
fi

# 5. Retention: keep the newest $KEEP backups. Only objects named like ours are counted or deleted; the
#    listing's failure is fatal, never a silent skip.
removed=0
if ! remote_listing="$(timeout 60 rclone lsf "$REMOTE")"; then
	fail "could not list $REMOTE, so retention did not run"
fi
ours="$(printf '%s\n' "$remote_listing" | grep -E '^ink-[0-9]{4}-[0-9]{2}-[0-9]{2}\.tar\.gz$' | sort || true)"
total=0
if [ -n "$ours" ]; then
	total="$(printf '%s\n' "$ours" | wc -l | tr -d ' ')"
fi
excess=$((total - KEEP))
if [ "$excess" -gt 0 ]; then
	oldest="$(sed -n "1,${excess}p" <<<"$ours")"
	while IFS= read -r old; do
		[ -n "$old" ] || continue
		timeout 60 rclone deletefile "$(remote_path "$old")" || fail "could not delete old backup $(remote_path "$old")"
		removed=$((removed + 1))
	done <<<"$oldest"
fi

# 6. The heartbeat: a timestamp on success only, written atomically for doctor and the tile.
heartbeat="$DATA/backups/heartbeat"
printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$heartbeat.tmp"
mv "$heartbeat.tmp" "$heartbeat"

echo "backup ok: $name ($(du -h "$bundle" | cut -f1)), $notes note(s), $removed old backup(s) removed, remote $REMOTE"

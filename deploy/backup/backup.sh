#!/usr/bin/env bash
# Inky Letters' nightly backup (docs/INSTALL.md, D102): the vault and a consistent database snapshot,
# bundled and rolled 30 nights on the potato, with the latest bundle and every attachment blob by content
# hash kept in the project's R2 bucket through rclone's crypt remote. Writes data/backups/heartbeat only
# after a run succeeds; doctor and the Meridian tile read that file.
#
#   bash deploy/backup/backup.sh
#
# What it does, in order:
#
#   1. A database snapshot through the container's own `/ink snapshot -out backups/nightly.db` (VACUUM
#      INTO, then read back as a database). The file name is deliberately not the watcher's
#      `pre-update.db`: the watcher reads "that file exists" as proof its own snapshot ran, and a backup
#      must never satisfy that check.
#   2. One bundle: `ink-<date>.tar.gz` holding `ink.db` (the snapshot) and `vault/` (every note, paths
#      verbatim). No blobs: attachment bytes are content-addressed and never deleted, so the one live
#      `blobs/` directory serves every one of the 30 local bundles. Built in a staging directory and
#      moved into place atomically; checked with tar before it is trusted.
#   3. Local retention: keep the newest `$KEEP` (30) bundles in `data/backups/` on the potato. It runs
#      right after the bundle is in place, independent of the remote, so a multi-night R2 outage or an
#      expired token never lets local bundles pile up past $KEEP.
#   4. Attachment blobs: `rclone copy` the blobs directory to `<remote>:blobs/` (copy, never sync and
#      never delete). A hash uploads once and stays. Uploaded before the bundle, so a bundle never lands
#      before the bytes its `blobs` table names; then every local blob name must be in the remote listing.
#   5. `rclone copyto` the bundle to the remote. The remote is a `crypt` remote over the bucket (default
#      `r2inkcrypt:`), so the bucket never sees a plaintext note; the credentials live in the deploy
#      user's rclone config, never in this repository, the container or `.env`.
#   6. Read the bundle back and compare SHA-256 with the local bundle.
#   7. Remote retention: keep only the newest bundle object, deleting the rest after this one is verified
#      (always one complete copy offsite).
#   8. Write `data/backups/heartbeat` (UTC timestamp) so a backup that stopped is visible.
#
# Exits non-zero on any failure and prints one summary line on success. Copy, never sync. The restore
# runbook and the drill are in docs/INSTALL.md.
set -euo pipefail

DIR="${INK_INSTALL_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
DATA="${INK_DATA_DIR:-$DIR/data}"
KEEP="${INK_BACKUP_KEEP:-30}"
SERVICE="${INK_SERVICE:-ink}"
LOCAL_DIR="$DATA/backups"

# The remote comes from INK_BACKUP_REMOTE in .env (no secret in it: the credentials live in rclone's own
# config). The default is the crypt remote over the ink-backups bucket this project owns.
REMOTE="${INK_BACKUP_REMOTE:-}"
if [ -z "$REMOTE" ] && [ -f "$DIR/.env" ]; then
	REMOTE="$(sed -n 's/^INK_BACKUP_REMOTE=//p' "$DIR/.env" | tail -n 1)"
fi
REMOTE="${REMOTE:-r2inkcrypt:}"
REMOTE="${REMOTE%/}"

cd "$DIR"
mkdir -p "$LOCAL_DIR"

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
snap="$LOCAL_DIR/nightly.db"
snap_log="$(mktemp)"
trap 'rm -f "$snap_log"' EXIT
rm -f "$snap"
if ! timeout 120 docker compose exec -T "$SERVICE" /ink snapshot -data /data -out backups/nightly.db \
	>"$snap_log" 2>&1; then
	cat "$snap_log" >&2
	fail "the snapshot command failed, nothing was uploaded"
fi
[ -s "$snap" ] || fail "the snapshot command reported success but backups/nightly.db is empty or missing, nothing was uploaded"

# 2. The daily bundle: ink.db at the root with vault/ beside it, no blobs (D102). Built in a staging
#    directory on the same filesystem and moved into place, so a reader never sees a half-written bundle.
stage="$(mktemp -d "$LOCAL_DIR/.stage.XXXXXX")"
trap 'rm -rf "$stage" "$snap_log"' EXIT
cp "$snap" "$stage/ink.db"
stamp="$(date -u +%Y-%m-%d)"
name="ink-$stamp.tar.gz"
bundle="$LOCAL_DIR/$name"
if ! tar -czf "$stage/bundle.tar.gz" -C "$stage" ink.db -C "$DATA" vault; then
	fail "could not build the bundle, nothing was uploaded"
fi
# Integrity check: the whole archive must open, and carry both halves.
if ! listing="$(tar -tzf "$stage/bundle.tar.gz" 2>&1)"; then
	fail "the bundle failed its integrity check: $(printf '%s' "$listing" | tr '\n' ' ')"
fi
# grep reads the listing from a here-string rather than a pipe: grep -q exits on the first match, and a
# producer still writing to a pipe would die of SIGPIPE, failing the pipefail pipeline on a large vault.
grep -qx 'ink.db' <<<"$listing" || fail "the bundle is missing ink.db"
grep -q '^vault/' <<<"$listing" || fail "the bundle is missing vault/"
mv "$stage/bundle.tar.gz" "$bundle"
local_sum="$(sha256 "$bundle")"
notes="$(find "$DATA/vault" -type f -name '*.md' 2>/dev/null | wc -l | tr -d ' ')"

# 3. Local retention: the newest $KEEP daily bundles stay on the potato. This runs before anything
#    remote: local pruning does not depend on R2, so an unreachable bucket or an expired token for
#    several nights cannot let the bundles pile up past $KEEP. Only files named like ours are counted
#    or deleted, so nightly.db, the heartbeat, the pre-* snapshots and foreign files are safe.
local_removed=0
local_listing="$(ls -1 "$LOCAL_DIR" | grep -E '^ink-[0-9]{4}-[0-9]{2}-[0-9]{2}\.tar\.gz$' | LC_ALL=C sort || true)"
local_total=0
if [ -n "$local_listing" ]; then
	local_total="$(printf '%s\n' "$local_listing" | wc -l | tr -d ' ')"
fi
excess=$((local_total - KEEP))
if [ "$excess" -gt 0 ]; then
	oldest="$(sed -n "1,${excess}p" <<<"$local_listing")"
	while IFS= read -r old; do
		[ -n "$old" ] || continue
		rm -f "$LOCAL_DIR/$old" || fail "could not delete old local backup $old"
		local_removed=$((local_removed + 1))
	done <<<"$oldest"
fi

# 4. Attachment bytes, content-addressed and copied once (never synced or deleted). Before the bundle:
#    the bundle's blobs table names hashes that must already be offsite the moment the bundle lands.
blob_count=0
local_blobs="$(ls -1 "$DATA/blobs" 2>/dev/null | LC_ALL=C sort || true)"
if [ -n "$local_blobs" ]; then
	blob_count="$(printf '%s\n' "$local_blobs" | wc -l | tr -d ' ')"
	if ! timeout 3600 rclone copy "$DATA/blobs" "$(remote_path blobs)"; then
		fail "blob upload to $(remote_path blobs) failed"
	fi
	if ! remote_blobs="$(timeout 60 rclone lsf "$(remote_path blobs)" | LC_ALL=C sort)"; then
		fail "could not list $(remote_path blobs) to verify the blobs"
	fi
	missing="$(comm -23 <(printf '%s\n' "$local_blobs") <(printf '%s\n' "$remote_blobs") || true)"
	if [ -n "$missing" ]; then
		fail "blob verification failed, not in $(remote_path blobs): $(printf '%s' "$missing" | tr '\n' ' ')"
	fi
fi

# 5. Upload the bundle to the encrypted remote. copyto, never sync: this script deletes an object only
#    in the retention steps, and never a blob.
if ! timeout 600 rclone copyto "$bundle" "$(remote_path "$name")"; then
	fail "upload to $(remote_path "$name") failed"
fi

# 6. Read it back and compare: an upload that reported success is not a backup until the object is the
#    same bytes.
if ! timeout 120 rclone copyto "$(remote_path "$name")" "$stage/readback.tar.gz"; then
	fail "read-back of $(remote_path "$name") failed; the upload was not verified"
fi
remote_sum="$(sha256 "$stage/readback.tar.gz")"
if [ "$local_sum" != "$remote_sum" ]; then
	fail "read-back of $(remote_path "$name") does not match the bundle (sha256 $remote_sum, want $local_sum)"
fi

# 7. Remote retention: one complete copy offsite, so keep only the newest bundle object. Only objects
#     named like ours are counted or deleted; the listing's failure is fatal, never a silent skip. This
#     runs only after the new bundle verified above, so there is never a moment with nothing offsite.
remote_removed=0
if ! remote_listing="$(timeout 60 rclone lsf "$REMOTE")"; then
	fail "could not list $REMOTE, so retention did not run"
fi
ours="$(printf '%s\n' "$remote_listing" | grep -E '^ink-[0-9]{4}-[0-9]{2}-[0-9]{2}\.tar\.gz$' | grep -v -x -F "$name" | LC_ALL=C sort || true)"
if [ -n "$ours" ]; then
	while IFS= read -r old; do
		[ -n "$old" ] || continue
		timeout 60 rclone deletefile "$(remote_path "$old")" || fail "could not delete old backup $(remote_path "$old")"
		remote_removed=$((remote_removed + 1))
	done <<<"$ours"
fi

# 8. The heartbeat: a timestamp on success only, written atomically for doctor and the tile.
heartbeat="$LOCAL_DIR/heartbeat"
printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >"$heartbeat.tmp"
mv "$heartbeat.tmp" "$heartbeat"

echo "backup ok: $name ($(du -h "$bundle" | cut -f1)), $notes note(s), $blob_count blob(s), $remote_removed old remote backup(s) removed, $local_removed old local backup(s) removed, remote $REMOTE"

#!/usr/bin/env bash
# Tests for deploy/backup/backup.sh. They run the real script against a fake docker, rclone and timeout
# first on PATH, with a real tar and sha256, so every success and failure path is exercised without a
# box, a bucket or a live container.
#
#   bash deploy/backup/test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/backup.sh"
PATH_ORIG="$PATH"
REAL_TAR="$(command -v tar)"
STAMP="$(date -u +%F)"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "  ok   $1"; }
bad() { FAIL=$((FAIL + 1)); echo "  FAIL $1 ${2:-}"; }
check() { # <description> <command...>
	local desc="$1"
	shift
	if "$@"; then ok "$desc"; else bad "$desc"; fi
}
contains() { grep -q -- "$2" "$1" 2>/dev/null; }
not_contains() { ! grep -q -- "$2" "$1" 2>/dev/null; }

setup() {
	SB="$(mktemp -d)"
	INST="$SB/install"
	DATA="$INST/data"
	REMOTE_ROOT="$SB/remote"
	mkdir -p "$INST/deploy/backup" "$DATA/vault/Inbox" "$DATA/blobs" "$DATA/backups" "$REMOTE_ROOT" "$SB/bin"
	printf '# one\n\nSynthetic note one.\n' >"$DATA/vault/Inbox/one.md"
	printf '# two\n\nSynthetic note two.\n' >"$DATA/vault/Inbox/two.md"
	printf 'SYNTHETIC-BLOB-BYTES' >"$DATA/blobs/abc123"
	cp "$SCRIPT" "$INST/deploy/backup/backup.sh"
	chmod +x "$INST/deploy/backup/backup.sh"
	: >"$SB/calls.log"
	: >"$SB/out.log"
	export SB INST DATA REMOTE_ROOT
	export INK_INSTALL_DIR="$INST" INK_DATA_DIR="$DATA"
	export INK_BACKUP_REMOTE="r2test:"
	unset INK_BACKUP_KEEP INK_SERVICE
	unset FAKE_SNAPSHOT_FAIL FAKE_SNAPSHOT_EMPTY FAKE_RCLONE_FAIL_UPLOAD FAKE_RCLONE_FAIL_LSF
	unset FAKE_RCLONE_CORRUPT_READBACK FAKE_RCLONE_NO_REMOTE

	cat >"$SB/bin/timeout" <<'T'
#!/usr/bin/env bash
shift
exec "$@"
T
	cat >"$SB/bin/docker" <<'T'
#!/usr/bin/env bash
echo "docker $*" >>"$SB/calls.log"
case "$*" in
*" /ink snapshot "*)
	[ "${FAKE_SNAPSHOT_FAIL:-0}" = 1 ] && { echo "database is locked" >&2; exit 1; }
	[ "${FAKE_SNAPSHOT_EMPTY:-0}" = 1 ] && exit 0
	printf 'SQLITE-FAKE-DB-\001\002\003' >"$INK_DATA_DIR/backups/nightly.db"
	exit 0 ;;
esac
echo "docker: unexpected call: $*" >&2
exit 2
T
	cat >"$SB/bin/rclone" <<'T'
#!/usr/bin/env bash
echo "rclone $*" >>"$SB/calls.log"
local_path() { printf '%s/%s' "$REMOTE_ROOT" "${1#*:}"; }
case "$1" in
listremotes)
	[ "${FAKE_RCLONE_NO_REMOTE:-0}" = 1 ] || printf 'r2test:\n'
	exit 0 ;;
copyto)
	src="$2"
	dst="$3"
	case "$src" in
	*:*)
		# Remote → local: the read-back.
		p="$(local_path "$src")"
		[ "${FAKE_RCLONE_CORRUPT_READBACK:-0}" = 1 ] && { printf 'corrupted' >"$dst"; exit 0; }
		[ -f "$p" ] || { echo "object not found: $src" >&2; exit 3; }
		cp "$p" "$dst" ;;
	*)
		[ "${FAKE_RCLONE_FAIL_UPLOAD:-0}" = 1 ] && { echo "network is unreachable" >&2; exit 1; }
		p="$(local_path "$dst")"
		mkdir -p "$(dirname "$p")"
		cp "$src" "$p" ;;
esac
exit 0 ;;
lsf)
	[ "${FAKE_RCLONE_FAIL_LSF:-0}" = 1 ] && { echo "error listing" >&2; exit 1; }
	ls -1 "$(local_path "$2")" 2>/dev/null || true
	exit 0 ;;
deletefile)
	p="$(local_path "$2")"
	rm -f "$p" ;;
sync)
	echo "rclone sync must never be called" >&2
	exit 9 ;;
esac
T
	chmod +x "$SB/bin/"*
	export PATH="$SB/bin:$PATH_ORIG"
}

teardown() {
	export PATH="$PATH_ORIG"
	rm -rf "$SB"
}

run_backup() {
	( cd "$INST" && "$INST/deploy/backup/backup.sh" "$@" ) >"$SB/out.log" 2>&1
	RC=$?
}

remote_file() { printf '%s/%s' "$REMOTE_ROOT" "$1"; }

# ---------------------------------------------------------------------------
echo "the script itself"
check "bash -n" bash -n "$SCRIPT"
check "set -euo pipefail" grep -q '^set -euo pipefail' "$SCRIPT"

echo "a normal night"
setup
old_heartbeat="$DATA/backups/heartbeat"
printf '2020-01-01T00:00:00Z\n' >"$old_heartbeat"
run_backup
check "exits 0" test "$RC" -eq 0
check "one summary line" test "$(grep -c '^backup ok:' "$SB/out.log")" -eq 1
check "snapshot went through the container's own command" contains "$SB/calls.log" "compose exec -T ink /ink snapshot -data /data -out backups/nightly.db"
check "the snapshot was taken before the upload" test "$(grep -n 'snapshot' "$SB/calls.log" | head -1 | cut -d: -f1)" -lt "$(grep -n 'rclone copyto' "$SB/calls.log" | head -1 | cut -d: -f1)"
check "sync was never used" not_contains "$SB/calls.log" "rclone sync"
check "the bundle landed in the remote" test -s "$(remote_file "ink-$STAMP.tar.gz")"
hlist="$SB/tar-list"
"$REAL_TAR" -tzf "$(remote_file "ink-$STAMP.tar.gz")" >"$hlist" 2>/dev/null
check "the bundle carries the database" contains "$hlist" "^ink.db$"
check "the bundle carries the vault" contains "$hlist" "^vault/Inbox/one.md$"
check "the bundle carries every note" contains "$hlist" "^vault/Inbox/two.md$"
check "the bundle carries attachment bytes" contains "$hlist" "^blobs/abc123$"
check "the heartbeat is fresh" contains "$old_heartbeat" "^[0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}T"
check "the read-back was compared" contains "$SB/calls.log" "rclone copyto r2test:ink-$STAMP.tar.gz"
extract="$SB/extract"
mkdir -p "$extract"
"$REAL_TAR" -xzf "$(remote_file "ink-$STAMP.tar.gz")" -C "$extract" 2>/dev/null
check "the bundled database is the snapshot bytes" bash -c "printf 'SQLITE-FAKE-DB-\001\002\003' | cmp -s - '$extract/ink.db'"
check "the bundled attachment bytes survived" bash -c "printf 'SYNTHETIC-BLOB-BYTES' | cmp -s - '$extract/blobs/abc123'"
check "the summary names the object" contains "$SB/out.log" "backup ok: ink-$STAMP.tar.gz"
check "the summary counts notes" contains "$SB/out.log" "2 note(s)"
check "the bundle names today (UTC)" test -e "$(remote_file "ink-$STAMP.tar.gz")"
teardown

echo "a large vault passes the integrity check"
setup
# More tar entries than a pipe buffer holds: a producer piped into grep -q would die of SIGPIPE under
# pipefail and the script would wrongly say the bundle is missing vault/ (2026-12-24, after the import).
mkdir -p "$DATA/vault/Journal/2026"
for i in $(seq 1 3000); do
	printf '# entry %s\n' "$i" >"$DATA/vault/Journal/2026/2026-01-01-entry-$i.md"
done
run_backup
check "exits 0 with a listing larger than a pipe buffer" test "$RC" -eq 0
check "summary counts every note" contains "$SB/out.log" "3002 note(s)"
check "the bundle landed in the remote" test -s "$(remote_file "ink-$STAMP.tar.gz")"
teardown

echo "the remote can come from .env"
setup
unset INK_BACKUP_REMOTE
printf 'INK_BACKUP_REMOTE=r2test:\n' >"$INST/.env"
run_backup
check "exit 0 from .env remote" test "$RC" -eq 0
check "the object landed" test -s "$(remote_file "ink-$STAMP.tar.gz")"
teardown

echo "retention keeps the newest 30"
setup
for d in $(seq -w 1 34); do
	printf 'old-%s' "$d" >"$(remote_file "ink-2020-01-$d.tar.gz")"
done
printf 'not-ours' >"$(remote_file "probe.txt")"
run_backup
check "exits 0" test "$RC" -eq 0
check "kept 30 objects plus the foreign probe" test "$(ls "$REMOTE_ROOT" | grep -c '^ink-')" -eq 30
check "today's object is kept" test -e "$(remote_file "ink-$STAMP.tar.gz")"
check "the five oldest were deleted" bash -c "[ ! -e '$(remote_file "ink-2020-01-01.tar.gz")' ] && [ ! -e '$(remote_file "ink-2020-01-05.tar.gz")' ]"
check "a newer old object was kept" test -e "$(remote_file "ink-2020-01-06.tar.gz")"
check "the foreign object was not touched" test -e "$(remote_file "probe.txt")"
check "five deletefile calls" test "$(grep -c 'rclone deletefile' "$SB/calls.log")" -eq 5
check "the summary counts removals" contains "$SB/out.log" "5 old backup(s) removed"
teardown

echo "fewer than 30 keeps everything"
setup
printf 'old' >"$(remote_file "ink-2020-01-01.tar.gz")"
run_backup
check "exits 0" test "$RC" -eq 0
check "no deletefile call" not_contains "$SB/calls.log" "rclone deletefile"
check "the old object stays" test -e "$(remote_file "ink-2020-01-01.tar.gz")"
teardown

echo "the snapshot fails"
setup
printf '2020-01-01T00:00:00Z\n' >"$DATA/backups/heartbeat"
touch -t 202001010000 "$DATA/backups/heartbeat"
before="$(cat "$DATA/backups/heartbeat")"
before_mtime="$(stat -c %Y "$DATA/backups/heartbeat" 2>/dev/null || stat -f %m "$DATA/backups/heartbeat")"
FAKE_SNAPSHOT_FAIL=1 run_backup
check "exits non-zero" test "$RC" -ne 0
check "nothing was uploaded" not_contains "$SB/calls.log" "rclone copyto"
check "no heartbeat was written" test "$(cat "$DATA/backups/heartbeat")" = "$before"
check "the heartbeat mtime did not move" test "$(stat -c %Y "$DATA/backups/heartbeat" 2>/dev/null || stat -f %m "$DATA/backups/heartbeat")" = "$before_mtime"
check "says nothing was uploaded" contains "$SB/out.log" "nothing was uploaded"
teardown

echo "the snapshot command reports success but writes nothing"
setup
FAKE_SNAPSHOT_EMPTY=1 run_backup
check "exits non-zero" test "$RC" -ne 0
check "nothing was uploaded" not_contains "$SB/calls.log" "rclone copyto"
check "no heartbeat" test ! -e "$DATA/backups/heartbeat"
teardown

echo "the upload fails"
setup
FAKE_RCLONE_FAIL_UPLOAD=1 run_backup
check "exits non-zero" test "$RC" -ne 0
check "no heartbeat" test ! -e "$DATA/backups/heartbeat"
check "no read-back was attempted" not_contains "$SB/calls.log" "rclone copyto r2test:ink-$STAMP.tar.gz"
teardown

echo "the read-back does not match"
setup
FAKE_RCLONE_CORRUPT_READBACK=1 run_backup
check "exits non-zero" test "$RC" -ne 0
check "no heartbeat" test ! -e "$DATA/backups/heartbeat"
check "says the read-back mismatched" contains "$SB/out.log" "read-back"
teardown

echo "the retention listing fails"
setup
FAKE_RCLONE_FAIL_LSF=1 run_backup
check "exits non-zero rather than quietly skipping prune" test "$RC" -ne 0
check "no heartbeat" test ! -e "$DATA/backups/heartbeat"
teardown

echo "the remote is not configured"
setup
FAKE_RCLONE_NO_REMOTE=1 run_backup
check "exits non-zero" test "$RC" -ne 0
check "nothing ran in docker" not_contains "$SB/calls.log" "docker "
check "names the missing remote" contains "$SB/out.log" "r2test:"
teardown

echo "$PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]

#!/usr/bin/env bash
# Install Inky Letters on a host. Idempotent: run it again after a git pull and it leaves the data alone.
#
#   cd ~/ink && sudo deploy/install.sh
#
# It does not build anything and it does not expose the tailnet. The image comes from GHCR, and
# `tailscale serve` is printed at the end as a one-time command (docs/INSTALL.md).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"

log() { printf 'install: %s\n' "$*"; }
die() {
	printf 'install: error: %s\n' "$*" >&2
	exit 1
}
warn() { printf 'install: warning: %s\n' "$*" >&2; }

[ "$(id -u)" -eq 0 ] || die "run with sudo: sudo $0"
DEPLOY_USER="${SUDO_USER:-}"
if [ -z "$DEPLOY_USER" ] || [ "$DEPLOY_USER" = "root" ]; then
	die "run with sudo from your normal user (SUDO_USER is not set)"
fi
for tool in docker curl sed install systemctl flock; do
	command -v "$tool" >/dev/null 2>&1 || die "$tool is required"
done

read_env() {
	local key=$1 line
	while IFS= read -r line; do
		case "$line" in
		"$key="*) printf '%s' "${line#*=}" && return 0 ;;
		esac
	done <"$ENV_FILE"
	return 1
}

# ── 1. the environment file ─────────────────────────────────────────────────

if [ ! -f "$ENV_FILE" ]; then
	install -m 600 "$ROOT/.env.example" "$ENV_FILE"
	log "created .env from .env.example (mode 600); edit it and run again"
fi
chmod 600 "$ENV_FILE"

login="$(read_env INK_OWNER_LOGIN || true)"
case "$login" in
"" | "you@example.com")
	die ".env still has the placeholder INK_OWNER_LOGIN; set your Tailscale login first"
	;;
esac

hosts="$(read_env INK_ALLOWED_HOSTS || true)"
case "$hosts" in
"" | *"<"*) die ".env INK_ALLOWED_HOSTS is empty or still a placeholder" ;;
esac

origins="$(read_env INK_ALLOWED_ORIGINS || true)"
case "$origins" in
"" | *"<"*) die ".env INK_ALLOWED_ORIGINS is empty or still a placeholder" ;;
esac

image="$(read_env INK_IMAGE || true)"
[ -n "$image" ] || die ".env INK_IMAGE is empty"
case "$image" in
*"@"sha256:*) : ;;
*) warn "INK_IMAGE is a tag; the first update in S9 will pin a digest" ;;
esac

uid="$(read_env INK_UID || true)"
gid="$(read_env INK_GID || true)"
uid="${uid:-1000}"
gid="${gid:-1000}"

# The backup target line is this script's to add, never to rewrite, so changing the bucket is an edit to
# the line rather than a code change (docs/INSTALL.md).
if ! grep -q '^INK_BACKUP_REMOTE=' "$ENV_FILE"; then
	printf 'INK_BACKUP_REMOTE=r2inkcrypt:\n' >>"$ENV_FILE"
	log "added INK_BACKUP_REMOTE=r2inkcrypt: to .env"
fi

# ── 2. directories ──────────────────────────────────────────────────────────

install -d -m 755 "$ROOT/data" "$ROOT/update-signal"
chown -R "$uid:$gid" "$ROOT/data"
chown "$uid:$gid" "$ROOT/update-signal"
chown "$uid:$gid" "$ENV_FILE"
chmod 600 "$ENV_FILE"
log "data, update-signal and .env are owned by $uid:$gid"

# ── 3. the port is free ─────────────────────────────────────────────────────

port="$(read_env INK_PORT || true)"
port="${port:-8902}"
in_use=0
if command -v ss >/dev/null 2>&1; then
	if ss -ltn "sport = :$port" 2>/dev/null | grep -q LISTEN; then in_use=1; fi
elif command -v lsof >/dev/null 2>&1; then
	if lsof -nP -iTCP:"$port" -sTCP:LISTEN -t >/dev/null 2>&1; then in_use=1; fi
fi
if [ "$in_use" -eq 1 ]; then
	owner="$(docker ps --filter "publish=$port" --format '{{.Names}}' 2>/dev/null | head -1 || true)"
	case "$owner" in
	ink) log "port $port is already Inky Letters' own container" ;;
	*) die "port $port is in use${owner:+ by $owner}; pick a free INK_PORT" ;;
	esac
fi

# ── 4. systemd units ───────────────────────────────────────────────────────

units=(ink-update.path ink-update.service ink-update-signal.service ink-tick.service ink-tick.timer)
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
for unit in "${units[@]}"; do
	sed -e "s|@INSTALL_DIR@|$ROOT|g" -e "s|@USER@|$DEPLOY_USER|g" \
		"$ROOT/deploy/watcher/$unit" >"$tmp/$unit"
	install -m 644 "$tmp/$unit" "/etc/systemd/system/$unit"
	log "installed /etc/systemd/system/$unit"
done
backup_units=(ink-backup.service ink-backup.timer)
for unit in "${backup_units[@]}"; do
	sed -e "s|@INSTALL_DIR@|$ROOT|g" -e "s|@USER@|$DEPLOY_USER|g" \
		"$ROOT/deploy/backup/$unit" >"$tmp/$unit"
	install -m 644 "$tmp/$unit" "/etc/systemd/system/$unit"
	log "installed /etc/systemd/system/$unit"
done
chmod +x "$ROOT/deploy/watcher/update.sh" "$ROOT/deploy/backup/backup.sh"
systemctl daemon-reload
systemctl enable --now ink-update.path ink-tick.timer ink-backup.timer >/dev/null
log "enabled ink-update.path, ink-tick.timer and ink-backup.timer"

# ── 5. first run ────────────────────────────────────────────────────────────

log "pulling $image"
docker compose --project-directory "$ROOT" --env-file "$ENV_FILE" pull

log "starting"
docker compose --project-directory "$ROOT" --env-file "$ENV_FILE" up -d

log "waiting for /healthz up to 120s"
healthy=0
for _ in $(seq 1 240); do
	if curl -fsS --max-time 2 "http://127.0.0.1:$port/healthz" >/dev/null 2>&1; then
		healthy=1
		break
	fi
	sleep 0.5
done
if [ "$healthy" -ne 1 ]; then
	docker compose --project-directory "$ROOT" --env-file "$ENV_FILE" logs --tail 40 ink >&2 || true
	die "Inky Letters did not become healthy; see the logs above and docs/INSTALL.md"
fi

version="$(curl -fsS "http://127.0.0.1:$port/healthz" || true)"
log "healthy: $version"
cat <<EOF

Inky Letters is running on 127.0.0.1:$port. Expose it on the tailnet, once:

  sudo tailscale serve --bg --https=$port http://127.0.0.1:$port

Updates: sudo systemctl start ink-update.service (or Meridian's Update button).
Add the Meridian tile, target and observed unit from deploy/meridian/ and homelab/docs/ink.md.
The watcher and docs/UPDATE.md explain signals, result and manual recovery.
EOF

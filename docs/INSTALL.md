# Install

How to install Inky Letters on the potato (or a laptop for a check). It is a static Go binary with the
SvelteKit PWA embedded, served on loopback behind `tailscale serve`. The potato never builds; CI publishes a
digest-pinned multi-arch image to `ghcr.io/autumnsgrove/ink`.

## Configuration

Copy `.env.example` to `.env` and edit it. `.env` is mode `0600`, is never committed, and holds the host-side
values; the container receives only the runtime subset.

| Key | Used by | Meaning |
|---|---|---|
| `INK_IMAGE` | compose / watcher | Image reference (`ghcr.io/autumnsgrove/ink`, pinned by digest; a local build can use `ink:dev`) |
| `INK_UID`, `INK_GID` | compose | Host uid/gid for `data/`, `update-signal/` and `.env` (default `1000`) |
| `INK_PORT` | compose / probes | Host loopback port (default `8902`) |
| `INK_ADDR` | container | Listen address inside the container; compose sets `0.0.0.0:8080`, published only on `127.0.0.1:${INK_PORT}` |
| `INK_DATA_DIR`, `INK_UPDATE_DIR` | container | Data and watcher signal paths (compose sets `/data`, `/update-signal`) |
| `INK_OWNER_LOGIN` | container / watcher | The exact `Tailscale-User-Login` header `tailscale serve` injects for the operator; the watcher also uses it for the authenticated `/api/busy` check |
| `INK_ALLOWED_HOSTS` | container | Comma-separated `Host` allowlist; include the tailnet host:port and the loopback probe host (`127.0.0.1:${INK_PORT}`) |
| `INK_ALLOWED_ORIGINS` | container | Comma-separated origins allowed on state-changing requests and socket upgrades |
| `INK_UPDATE_TAG` | watcher | Optional tag for the watcher to follow; default `latest` (only the host `.env` decides this; the app cannot) |

Secrets (ingest tokens, and `OPENROUTER_KEY` if the AI slice lands) live in `.env` too, mode `0600`, names only
in docs. The core app needs none.

## Local check on a laptop

```bash
make check
docker build -t ink:dev .
INK_IMAGE=ink:dev INK_OWNER_LOGIN=owner@example.test \
  INK_ALLOWED_HOSTS=localhost:8902,127.0.0.1:8902 \
  INK_ALLOWED_ORIGINS=http://localhost:8902 \
  docker compose up -d
curl -s http://127.0.0.1:8902/healthz
curl -sI http://127.0.0.1:8902/ | grep -iE 'content-security|cache-control|etag'
docker compose config | grep -E 'mem_limit|memswap_limit|build'
docker compose down
```

`/healthz` answers with two fields and is exempt from Host, Origin and identity. Everything else needs an
allowlisted `Host` and `Tailscale-User-Login`; `/api/ingest` is the service-token route (built in S12).

## First install on the potato

The host needs Docker with Compose, systemd, `flock` (util-linux), `curl` and `sudo`.

```bash
cd ~/ink
# Fill in .env: INK_OWNER_LOGIN, INK_ALLOWED_HOSTS, INK_ALLOWED_ORIGINS, and a published INK_IMAGE digest.
sudo deploy/install.sh
sudo tailscale serve --bg --https=8902 http://127.0.0.1:8902
```

The installer is idempotent: it creates `data/` and `update-signal/`, writes `.env` from `.env.example` with
mode `0600` only when missing (then stops so you can fill it in), refuses a port owned by something else,
installs and enables `ink-update.path` and `ink-tick.timer`, pulls the image, starts the container, and waits
for `/healthz`.

`--https=8902` is deliberate: bare `tailscale serve --bg 8902` serves 443, not 8902 (house trap 7). The
tailnet URL is `https://lepotato.taild95077.ts.net:8902`; only `tailscale serve` reaches loopback.

The container is non-root, read-only, drops all capabilities, has no Docker socket and declares
`mem_limit: 256m` / `memswap_limit: 384m`.

## Checks and baseline

```bash
curl -s http://127.0.0.1:8902/healthz
systemctl is-active ink-update.path ink-tick.timer
docker inspect --format '{{.State.Health.Status}}' ink
docker stats --no-stream ink
```

Record the measured memory baseline and the two caps in `homelab/docs/ink.md` (house §2.17).

## The data layer (S3)

The container keeps everything under `/data`, which is the host's `~/ink/data`:

| Path | What it is |
|---|---|
| `vault/` | The vault directory: the `.md` files in their folders. **This is the truth** — deleting `ink.db` and running `ink reindex` rebuilds the index and heads from it (history is the only thing lost) |
| `ink.db` (+ `-wal`, `-shm`) | SQLite (WAL, mode `0600`): the index (FTS5, links, tags) plus the version and sync history |
| `blobs/` | Attachment bytes by content hash until S3c decides the vault layout (D63) |
| `backups/` | `pre-update.db` (written by `ink snapshot`, the file the watcher restores on a failed update) and, from S10, the backup heartbeat |

```bash
docker compose -f ~/ink/docker-compose.yml exec ink /ink doctor     # config, data dir, .env, db, heartbeat
docker compose -f ~/ink/docker-compose.yml exec ink /ink snapshot   # VACUUM INTO /data/backups/pre-update.db
docker compose -f ~/ink/docker-compose.yml exec ink /ink reindex    # rebuild from /data/vault (no-op if unchanged)
```

`ink doctor` names each check and prints an actionable sentence for every failure; it never prints an `.env`
value, only key names. A missing backup heartbeat is a warning until S10 lands the nightly job; a stale one
is a failure. `ink snapshot` is a successful no-op while no database exists, which is what lets the S9
watcher call it.

The server writes a note's bytes to `vault/` inside the same transaction that records its version and log
row, and the filesystem watcher turns outside edits (a `.md` dropped into `vault/`) into `fs` versions
within a second. The app's own writes do not echo back as `fs` versions: the watcher compares the file's
hash with the recorded head.

## Meridian and the homelab

Add the snippets in `deploy/meridian/` to `~/Meridian/config.yaml`, `/etc/meridian/targets.json` and
`/etc/meridian/observe.json` (the tile probes `http://localhost:8902/healthz`, the vital is the build stamp,
and the update action calls `ink-update.service`). The service page is `homelab/docs/ink.md`; the post-boot
check adds `check_docker_health ink` and `check_http "Inky Letters" "http://localhost:8902/healthz"` to
`maintenance-setup/service-healthcheck.sh`.

## Updating

See [`docs/UPDATE.md`](UPDATE.md). The short version: `sudo systemctl start ink-update.service` (or Meridian's
Update button) asks the watcher to resolve `:latest`, pin the digest, recreate, health poll and roll back on
failure; the app's own update screen arrives with the editor shell in S4.

## Restore and uninstall

Backups, the restore drill and the runbook land in S10, before the real vault is imported. Until then do not
treat Inky Letters as the only copy and never delete `data/` to fix an update.

To uninstall without touching data:

```bash
sudo systemctl disable --now ink-update.path ink-tick.timer
sudo rm -f /etc/systemd/system/ink-{update.path,update.service,update-signal.service,tick.service,tick.timer}
sudo systemctl daemon-reload
cd ~/ink && docker compose down
```

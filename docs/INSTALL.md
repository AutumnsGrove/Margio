# Install

How to run Inky Letters. It is a static Go binary with the SvelteKit PWA embedded, served on loopback behind
`tailscale serve`. The potato never builds; the image comes from `ghcr.io/autumnsgrove/ink`.

This page is the S1 skeleton: the container, the config surface and the local/production commands. The update
watcher, systemd units, backups and the cutover runbook land in S9, S10 and S3b.

## Configuration

Copy `.env.example` to `.env` and edit it. `.env` is mode `0600`, is never committed, and holds the host-side
values; the container receives only the runtime subset.

| Key | Used by | Meaning |
|---|---|---|
| `INK_IMAGE` | compose / watcher | Image reference (`ghcr.io/autumnsgrove/ink`, pinned by digest from S9; a local build can use `ink:dev`) |
| `INK_UID`, `INK_GID` | compose | Host uid/gid for `data/`, `update-signal/` and `.env` (default `1000`) |
| `INK_PORT` | compose / probes | Host loopback port (default `8901`) |
| `INK_ADDR` | container | Listen address inside the container; compose sets `0.0.0.0:8080`, published only on `127.0.0.1:${INK_PORT}` |
| `INK_DATA_DIR`, `INK_UPDATE_DIR` | container | Data and watcher signal paths (compose sets `/data`, `/update-signal`) |
| `INK_OWNER_LOGIN` | container | The exact `Tailscale-User-Login` header `tailscale serve` injects for the operator |
| `INK_ALLOWED_HOSTS` | container | Comma-separated `Host` allowlist; include the tailnet host:port and the loopback probe host |
| `INK_ALLOWED_ORIGINS` | container | Comma-separated origins allowed on state-changing requests and socket upgrades |

Secrets (ingest tokens, and `OPENROUTER_KEY` if the AI slice lands) live in `.env` too, mode `0600`, names only
in docs. The core app needs none.

## Local check on a laptop

```bash
make check
docker build -t ink:dev .
INK_IMAGE=ink:dev INK_OWNER_LOGIN=owner@example.test \
  INK_ALLOWED_HOSTS=localhost:8901,127.0.0.1:8901 \
  INK_ALLOWED_ORIGINS=http://localhost:8901 \
  docker compose up -d
curl -s http://127.0.0.1:8901/healthz
curl -sI http://127.0.0.1:8901/ | grep -iE 'content-security|cache-control|etag'
docker compose config | grep -E 'mem_limit|memswap_limit|build'
docker compose down
```

`/healthz` answers with two fields and is exempt from Host, Origin and identity. Everything else needs an
allowlisted `Host` and `Tailscale-User-Login`; `/api/ingest` is the service-token route (built in S12).

## On the potato

Once the image is published in S9:

```bash
cd ~/ink
sudo deploy/install.sh
sudo tailscale serve --bg --https=8901 http://127.0.0.1:8901
```

`--https=8901` is deliberate: bare `tailscale serve --bg 8901` serves 443, not 8901 (house trap 7). The
installer is idempotent: it creates `data/` and `update-signal/`, writes `.env` with mode `0600` only when
missing, refuses a port owned by something else, pulls, starts, and waits for `/healthz`.

The container is non-root, read-only, drops all capabilities, has no Docker socket and declares
`mem_limit: 256m` / `memswap_limit: 384m`. Measure the baseline after deploy with
`docker stats --no-stream ink` and record it in `homelab/docs/ink.md` (house §2.17).

## Not in this slice yet

- The update watcher and its systemd units (`ink-update.path/.service`, `ink-tick.timer`) arrive in S9.
- Backups and the restore drill arrive in S10, before the real vault is imported.
- The app's own settings/update screen arrives with the editor shell in S4.

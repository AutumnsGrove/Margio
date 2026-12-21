# Update

Inky Letters updates the way every service on the potato does: the app never updates itself. It asks for an
update by writing a small file, and a host-side systemd oneshot pulls the published image by digest,
recreates the container, checks health and rolls back on failure (house §2.8). The app-side screen that
writes those files lands with the shell in S4; until then Meridian's Update action or `systemctl start
ink-update.service` is the way to update.

## Signal files

The mailbox is `~/ink/update-signal/`. The watcher writes every file atomically (temp + rename), so neither
side ever reads half of one.

| File | Writer | Meaning |
|---|---|---|
| `requested` | app / S4 UI | Contains the word `latest`; asks for the newest image |
| `check` | app / S4 UI | Asks what the newest digest is, changing nothing |
| `available` (`available.json`) | watcher | Current and latest digest, `checked_at`, `update_available` |
| `result` | watcher | `{"status":"ok|failed|skipped","detail":"…","target":"…","finished_at":"…"}` on every exit path |
| `heartbeat` | watcher | UTC timestamp, refreshed by the 10-minute tick timer |

A bare `systemctl start ink-update.service` (Meridian's Update button or the CLI) means "update to the
newest". The watcher only accepts `ghcr.io/autumnsgrove/ink@sha256:<64 hex>`; the app can only ask for
`latest`, never name an image.

## What an update does

1. Resolves `:latest` on GHCR to a digest and refuses anything not in the exact image/digest shape.
2. If the running digest already matches, writes `available` and `result: skipped` and stops.
3. Waits up to 60 s for `GET /api/busy` to report `{"busy":false}`. The route is behind the identity lock,
   so the watcher sends `Tailscale-User-Login` from `.env`; it is not an exempt route (D49).
4. Takes a pre-update database snapshot through the running container: `docker compose exec -T ink /ink
   snapshot`, which writes `data/backups/pre-update.db` with `VACUUM INTO` (it is a successful no-op while
   no database exists yet); S3 makes it a real `VACUUM INTO`.
5. Pins the new digest in `.env` (`INK_IMAGE=…`), pulls only that service, and recreates it.
6. Polls `docker inspect` health up to 120 s. On failure it restores the previous pin, restores the database
   snapshot (when one exists) and recreates the previous image.
7. Writes `result` on every path and removes `requested`/`check`.

If the watcher is not installed, the app's update screen (S4) shows "the updater is not installed" when
`heartbeat` is absent.

## Files

- `deploy/watcher/update.sh` — the watcher script; `deploy/watcher/test.sh` runs it against fake `docker`,
  `curl`, `timeout` and `sleep` binaries (`make test-watcher`).
- `deploy/watcher/ink-update.path`, `ink-update.service`, `ink-update-signal.service`, `ink-tick.service`,
  `ink-tick.timer` — unit templates installed by `deploy/install.sh`. The path unit triggers the signal service
  (`--signals`, a no-op without a signal file); bare `systemctl start ink-update.service` means update to newest.
- `deploy/meridian/*` — tile, target and observed-unit snippets for Meridian.
- `.github/workflows/docker-publish.yml` — triggered by `workflow_run` after the `ci` workflow succeeds for a
  same-repository push to `main`, and only while the tested `head_sha` is still `origin/main`'s tip; publishes
  `linux/amd64,linux/arm64` images, version `r<commit count>.<short sha>`, SBOM + provenance, Trivy scan, and
  moves `:latest` only after the scan passes.

## Safety details

- **Path unit is edge-based and signal-run nerfed.** `ink-update.path` uses `PathChanged=` and triggers
  `ink-update-signal.service`, which runs `update.sh --signals`. That mode is a no-op when no signal file is
  present, including the deletion event `PathChanged=` also fires, so only an explicit bare
  `systemctl start ink-update.service` means "update to newest". When another run holds the lock and exits
  leaving a signal in place, systemd does not restart the oneshot in a loop; the tick timer and active run
  still handle the signal.
- **Rollback refuses to touch a live database.** `rollback_container` only copies the snapshot and removes
  `ink.db-wal`/`ink.db-shm` after `docker compose stop` succeeds; if the stop fails, it reports the rollback
  as failed and leaves the database files untouched.
- **Publish is gated to a same-repo push on the current tip.** `docker-publish.yml` runs via `workflow_run`
  only when `ci` succeeded, the triggering run was a `push`, the head repository is this repository, the
  branch is `main`, and the tested `head_sha` is still `origin/main`'s tip before anything is built or
  `:latest` moves.

## Manual recovery

If the watcher is wedged or a rollback failed, from `~/ink`:

```bash
# What is pinned and what is running?
grep '^INK_IMAGE=' .env
docker compose ps
curl -s http://127.0.0.1:8902/healthz

# Latest watcher state
cat update-signal/result update-signal/available.json update-signal/heartbeat 2>/dev/null

# Put the previous digest back (replace with the known-good line from the image history)
# and recreate:
docker compose up -d --force-recreate

# If the database snapshot must be restored (only after S3 creates it):
docker compose stop ink
cp data/backups/pre-update.db data/ink.db
rm -f data/ink.db-wal data/ink.db-shm
docker compose up -d
```

Never delete `data/` to fix an update; the vault is the truth (docs/STANDARDS.md). Backups and the restore
drill land in S10, before the real vault is imported.

## Rollback does not move `:latest`

A bad image published to GHCR is still what `:latest` points at until a newer publish passes; deleting the
tag or fixing the publish is the cure, not only rolling back the container (house trap 9).

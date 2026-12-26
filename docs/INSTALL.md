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
in docs. The core app needs none. The nightly backup's R2 token and crypt passphrase live only in the deploy
user's `~/.config/rclone/rclone.conf` (mode `0600`) — never in the repo, the container or `.env` — and the
passphrase's recovery copy is kept off the potato (see Backups below).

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
| `backups/` | `ink-YYYY-MM-DD.tar.gz` (the 30 rolling nightly bundles: `ink.db` + `vault/`, D102), `pre-update.db` (written by `ink snapshot`, the file the watcher restores on a failed update), `nightly.db` (the nightly backup's staging snapshot) and `heartbeat` (written by the nightly backup; doctor and the tile read it) |

```bash
docker compose -f ~/ink/docker-compose.yml exec ink /ink doctor     # config, data dir, .env, db, heartbeat
docker compose -f ~/ink/docker-compose.yml exec ink /ink snapshot   # VACUUM INTO /data/backups/pre-update.db
docker compose -f ~/ink/docker-compose.yml exec ink /ink snapshot -out backups/nightly.db  # elsewhere inside /data
docker compose -f ~/ink/docker-compose.yml exec ink /ink reindex    # rebuild from /data/vault (no-op if unchanged)
```

`ink doctor` names each check and prints an actionable sentence for every failure; it never prints an `.env`
value, only key names. A missing backup heartbeat is a warning (a fresh install has not had its first night
yet); a heartbeat older than 48 hours is a failure. `ink snapshot` writes the copy by `VACUUM INTO`, opens it
again as a database before reporting success, refuses a `-out` path outside the data directory, and is a
successful no-op while no database exists, which is what lets the watcher call it.

The server writes a note's bytes to `vault/` inside the same transaction that records its version and log
row, and the filesystem watcher turns outside edits (a `.md` dropped into `vault/`) into `fs` versions
within a second. The app's own writes do not echo back as `fs` versions: the watcher compares the file's
hash with the recorded head.

## Backups (S10)

Nightly at **04:10** local time with up to 20 minutes of jitter (`ink-backup.timer`, `Persistent=true`),
`ink-backup.service` runs `deploy/backup/backup.sh` as the deploy user — never root, because the credentials
live in that user's rclone config. The job:

1. takes a fresh database snapshot through the running container:
   `docker compose exec -T ink /ink snapshot -data /data -out backups/nightly.db` (a separate file from the
   watcher's `pre-update.db` so the two never collide);
2. builds one bundle `ink-YYYY-MM-DD.tar.gz` holding `ink.db` (the snapshot) and `vault/` (every note,
   paths verbatim) — no blobs (D102): build in a staging directory, check that the archive opens and carries
   both halves, then move it into `data/backups/` atomically;
3. keeps the newest 30 bundles in `data/backups/` on the potato and deletes the rest — before anything
   remote, so an unreachable bucket or an expired token for several nights cannot let local bundles pile
   up past 30;
4. copies the attachment bytes with `rclone copy` (never `sync`, never delete) to `blobs/` on the crypt
   remote — content-addressed, so a hash uploads once and stays — and checks that the remote listing
   contains every local blob name; this runs before the bundle so a bundle never lands naming a hash that
   is not offsite yet;
5. uploads the bundle with `rclone copyto` (never `sync`) through the crypt remote to the `ink-backups`
   bucket;
6. reads the bundle back and compares SHA-256 with the local copy;
7. keeps only the newest `ink-*.tar.gz` bundle on the remote, deleting the older ones only after the new
   one verified, so there is always one complete copy offsite;
8. writes `data/backups/heartbeat` (UTC timestamp) only on success.

The crypt layer means the bucket never sees plaintext notes. The R2 token and the crypt passphrase live in
`~/.config/rclone/rclone.conf` on the potato (mode `0600`); the passphrase's **recovery copy is kept off the
potato** (her password manager) so losing the box never loses the ability to decrypt what it uploaded.

### The bucket, token and rclone remote (one-time)

Created with Cloudflare's own CLI (`cf`, as for Glimmer and Harbor):

```bash
cf r2 buckets create --name ink-backups --location-hint enam
cf accounts tokens permission-groups list | jq -r '.[] | select(.name|test("R2 Storage Bucket Item")) | "\(.id)\t\(.name)"'
# Workers R2 Storage Bucket Item Write (2efd5506f9c8494dacb1fa10a3e7d5b6)
cf accounts tokens create --body '{
  "name": "ink-backups",
  "policies": [{
    "effect": "allow",
    "resources": {"com.cloudflare.edge.r2.bucket.<ACCOUNT_ID>_default_ink-backups": "*"},
    "permission_groups": [{"id": "2efd5506f9c8494dacb1fa10a3e7d5b6",
                           "name": "Workers R2 Storage Bucket Item Write"}]
  }]
}'
```

The token's `value` is shown once. R2's S3 pair is the token's `id` as the access key and `sha256(value)` in
hex as the secret. Both go in the deploy user's `~/.config/rclone/rclone.conf` (mode `0600`) as two remotes:
`r2ink` (type `s3`, provider `Cloudflare`, endpoint `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, bucket
`ink-backups`) and `r2inkcrypt` (type `crypt`, `remote = r2ink:ink-backups`, the two `rclone obscure`d
passwords). A bucket-scoped token cannot list buckets (`rclone lsf r2ink:` is 403 by design); every path is
checked with the bucket name: `rclone lsf r2inkcrypt:` and
`rclone copyto /tmp/probe r2inkcrypt:probe && rclone deletefile r2inkcrypt:probe`. The backup target is
`INK_BACKUP_REMOTE=r2inkcrypt:` in `.env` (written by `install.sh` if missing); `INK_BACKUP_KEEP` overrides the 30
local bundles kept on the potato.

### Running and checking it

```bash
sudo systemctl list-timers ink-backup.timer
sudo systemctl start ink-backup.service                    # run one now
journalctl -u ink-backup.service -n 12 --no-pager          # one "backup ok: …" line
docker compose -f ~/ink/docker-compose.yml exec ink /ink doctor   # backup heartbeat ok
rclone lsf r2inkcrypt:                                     # the latest ink-YYYY-MM-DD.tar.gz and blobs/
rclone lsf r2inkcrypt:blobs | wc -l                       # every attachment by hash, copied once
ls ~/ink/data/backups/ink-*.tar.gz | wc -l                 # the 30 rolling local bundles
```

`GET /api/status` carries `backup_age` (e.g. `"2h ago"`, `"none yet"`, `"unknown"`), derived from the
heartbeat file; the Meridian tile shows it as its `backup` vital (the tile's snippet is in
`deploy/meridian/config-snippet.yaml`; `/api/status` is inside the identity lock, so that one probe sends
`Tailscale-User-Login` in Meridian's auth header).

### Restoring

The latest bundle holds `ink.db` and `vault/` at its root, and the attachment bytes sit beside it under
`r2inkcrypt:blobs/` (content-addressed by hash, D102), so a restore is: get the latest bundle and the
blobs, extract into an empty data directory, start the container, run `doctor`.

```bash
cd ~/ink
NEWEST=$(rclone lsf r2inkcrypt: | grep '^ink-[0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\.tar\.gz$' | sort | tail -n 1)
rclone copyto "r2inkcrypt:$NEWEST" /tmp/ink-restore.tar.gz
rclone copy r2inkcrypt:blobs /tmp/ink-restore-blobs      # every attachment by hash, once

# Rehearse into an empty directory first (the drill), or replace data/ for a real restore:
sudo systemctl stop ink-backup.timer                       # keep a restore from racing a backup
docker compose stop ink
mv data "data.broken-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p data && chmod 750 data
tar -xzf /tmp/ink-restore.tar.gz -C data                   # ink.db and vault/
mkdir -p data/blobs && cp -a /tmp/ink-restore-blobs/. data/blobs/
sudo chown -R 1000:1000 data
docker compose start ink
docker compose exec ink /ink doctor                        # db readable; backup heartbeat warns until the next run
sudo systemctl start ink-backup.timer
```

The restored `ink.db` is a whole database: never copy a `-wal` or `-shm` beside it. The heartbeat is not in
the bundle, so `doctor` warns `none yet` until the next nightly backup runs; that is not an error. To roll
back to an older day on a box whose disk survived, extract that day's `data/backups/ink-*.tar.gz` beside the
existing `data/blobs/` instead (blobs are never deleted, so it already holds every hash any day names).

**The G12 epoch check.** Clients keep a cursor (`head_seq`). A restore from a backup is the same database —
the same `X-Ink-Epoch` — with a *lower* `head_seq` than a device that has synced since. When a device sees
its cursor above the server's head (or a different epoch), it does **not** wipe its replica: it diffs its
replica against the server's snapshot and re-pushes anything newer as ordinary operations (D58, D59). So the
words written after the backup are not lost by the restore; they come back as new versions. The engine tests
pin both halves (`TestG12RestoreFromBackupDiffsInsteadOfWiping`, `TestG12NewDatabaseGetsNewEpoch`); repeat
the restored-server push in the drill whenever the restore path is exercised.

**The restore drill (done once before the real vault is imported).** Pull the newest bundle into a fresh
empty directory, confirm the restored vault's file count and SHA-256 manifest match the live
`data/vault/`, and confirm the restored database's note count and head hashes match the live
`/api/sync/snapshot` — then start the restored server on a scratch port, push a newer note from a fictional
device whose cursor is ahead of the restored head, and see the push accepted instead of the device being
wiped. Record the date and the two numbers in `homelab/docs/ink.md`.

The bundle shape changed 2026-12-25 (D102): the bundle is `ink.db` + `vault/` only and `blobs/` comes from
`r2inkcrypt:blobs` beside it, so the next drill restores the two together. The record below predates that
split and its bundle carried a (then empty) `blobs/` inside.

**Last drilled: 2026-12-23**, on the potato, `r170.c50a4c3`, from `ink-2026-12-23.tar.gz` (8.0K): the
`vault/` + `blobs/` SHA-256 manifest matched live (3 files, 3 `.md` notes); the restored server's
`/api/sync/snapshot` matched live (head_seq 4, 3 files, same head hashes and epoch); the G12 check saw a
device at cursor 5 preflight `head_seq` 4, take `next_mutation_id` 1 and re-push its two newer notes
(`ok, ok`, both present). The scratch restore directory was discarded; the live vault kept its three trial
notes.

## Import and cutover (S3b)

`ink import -from DIR [-data DIR] [-mode notes] [-apply]` walks a folder of markdown and plans a one-way
import into the vault (D97). Without `-apply` it is a dry run and writes nothing. It skips every hidden
directory and `thumbnails/`, maps names to NFC, leaves bytes untouched, and reports unresolved links and
dataview blocks. Collisions (a case-fold/NFC duplicate or an existing vault path with different bytes)
block `-apply`; invalid paths and notes over 1 MiB are reported and skipped. Each imported note is an
ordinary version and log row attributed to `import`, so a second run of the same folder adds no versions.

Run it through a one-off container with the source mounted read-only and the live data directory mounted,
so the same binary and data layer are used without changing the running service:

```bash
IMAGE=$(grep '^INK_IMAGE=' ~/ink/.env | cut -d= -f2-)

# Dry run first; read the report before writing anything.
docker run --rm --user 1000:1000 --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges \
  -v "$HOME/AutumnsGarden:/import:ro" -v "$HOME/ink/data:/data" \
  --entrypoint /ink "$IMAGE" import -data /data -from /import

# Snapshot, then apply the same plan.
docker compose -f ~/ink/docker-compose.yml exec ink /ink snapshot -out backups/pre-import.db
docker run --rm --user 1000:1000 --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges \
  -v "$HOME/AutumnsGarden:/import:ro" -v "$HOME/ink/data:/data" \
  --entrypoint /ink "$IMAGE" import -data /data -from /import -apply
```

The apply is safe while the service runs: each note is written through the same store and the fs watcher
sees identical head hashes, so it is a no-op. The container path is `~/AutumnsGarden` on the box; adjust
`-v` for another folder. A blocked apply exits 1 and writes nothing.

**Attachments (S3c, D101).** `-mode attachments` walks the same folder for everything that is not
markdown: images (`.png`, `.jpg`/`.jpeg`, `.gif`, `.webp`) and `.m4a` voice memos, up to the 64 MiB blob
cap. Each file maps to the mirrored vault path the notes took (`Journal/…/x.png` sits beside its note),
its bytes go into the content store by hash, and its path is registered through the same log as device
`import`; a second run is a no-op. The dry run opens the live index read-only and writes nothing; it
reports by type what it would import, what is already identical, what is over the cap or an unsupported
type (reported and left behind, never imported), collisions and invalid names. Run it with the same
`-from` root the notes used — a staging folder holding only `Journal/`, not the whole `~/AutumnsGarden`,
whose other folders carry attachments no imported note references:

```bash
docker run --rm --user 1000:1000 --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges \
  -v "$HOME/ink-import-stage:/import:ro" -v "$HOME/ink/data:/data" \
  --entrypoint /ink "$IMAGE" import -data /data -from /import -mode attachments
# then, with -apply (after a snapshot) once the report is read
```

**Test folder first.** The Desktop `AmberSync Test Vault` (with a few synthetic notes of varied kinds) is
imported and its report checked with her before any real folder; then a small real folder copy; then the
real `AutumnsGarden` pass. Done when a dry run writes nothing, a second run adds no versions, imported
bytes are identical, and no `.obsidian/` or `thumbnails/` path is in the index.

**The cutover runbook (G17, the cutover day is hers).**

1. Snapshot (`docker compose exec ink /ink snapshot -out backups/pre-import.db`) and run the final dry
   run; reconcile its `found`/`to import` counts against the folder (`find ~/AutumnsGarden -name '*.md'`
   excluding hidden dirs and `thumbnails/`). Read the collisions and unresolved links.
2. Apply (`-apply`), then check a few sample notes are byte-identical (`cmp` against the source) and the
   index holds no `.obsidian/` or `thumbnails/` paths.
3. Point the Mac and the phone at Inky Letters (`https://lepotato.taild95077.ts.net:8902`), let the first
   sync finish, and spot-check links, backlinks and tags in the app.
4. Run the first backup after cutover (`sudo systemctl start ink-backup.service`) and confirm the
   heartbeat and the new bundle exist; **keep Obsidian read-only until that backup has passed**, then
   retire it.
5. Tag `v0.1.0` on a green `main` with release notes that say what it does not do yet (search, graph,
   attachments).

## The meaning index (S6b, D98, D100)

Search shows "Related by meaning" under its word results from a small embedding index kept in `ink.db`
(table `embeddings`, schema 3). It is the one place Inky Letters calls a model, and it is **operator-run**:
the server never calls out; only `ink embed -apply` does, when you run it on the box. The outbound
boundary (what leaves the box, what never does, where the key lives) is in `homelab/docs/ink.md`.

The model is `perplexity/pplx-embed-v1-0.6b` through OpenRouter via Nova's `embed` contract. The key is
`OPENROUTER_KEY` in `~/ink/.env` (mode 0600), read by the command from that file (`-env`, default
`/run/ink/env` inside the container or `-env ~/ink/.env` from the box); it is not in the server's runtime
environment and is never printed.

A dry run is the default and sends nothing: it prints how many notes and chunks there are, how many are
already embedded, how many a real run would send and a token estimate.

```bash
# Dry run: no key needed, no network, nothing written but the migration check.
docker compose -f ~/ink/docker-compose.yml run --rm --entrypoint /ink \
  -v ~/ink/.env:/run/ink/env:ro ink embed -data /data

# The real backfill: embeds the pending chunks in batches of up to 128, reuses every unchanged chunk,
# prints tokens and cost, and drops rows for notes that are gone.
docker compose -f ~/ink/docker-compose.yml run --rm --entrypoint /ink \
  -v ~/ink/.env:/run/ink/env:ro ink embed -data /data -apply
```

- **A second run is a no-op** (and costs nothing): a chunk's sha256 is its identity, so unchanged text is
  never embedded twice, and a note whose head moved without its text changing just has its rows re-stamped.
- **After edits, re-run it** whenever Related by meaning matters: a note that changed since it was
  embedded is left out of `GET /api/related` (never compared by a stale vector) until the next run.
- **Deleting the rows loses nothing but the bill**: `DELETE FROM embeddings;` (or dropping the table and
  running `ink reindex` for everything else) leaves the vault, history and search untouched; the Related
  section simply hides until the next backfill.
- **`ink reindex` does not touch embeddings** (they cannot be rebuilt for free).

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

The backup restore runbook and the drill are under [Backups](#backups-s10) above. Never delete `data/` to fix
an update without a restore at hand.

To uninstall without touching data:

```bash
sudo systemctl disable --now ink-update.path ink-tick.timer
sudo rm -f /etc/systemd/system/ink-{update.path,update.service,update-signal.service,tick.service,tick.timer}
sudo systemctl daemon-reload
cd ~/ink && docker compose down
```

## The Mac mirror (until the desktop app)

The temporary way to get ink notes onto the Mac as a real folder, so other tools (such as CameraSync's
journal transcriptions) can write `.md` files into the vault and have them upload themselves. It is the
early desktop sync agent (D104): a Go agent (`cmd/inkagent`) and a menu bar wrapper (`mac/InkySync`).

```bash
mac/InkySync/install.sh
```

- **Mirror folder:** `~/InkVault` (configurable in `~/.config/ink-agent/config.json`; the installer accepts
  `INK_FOLDER` / `INK_SERVER` overrides). CameraSync's `transcription.journal_base_dir` points at
  `~/InkVault/Journal`.
- **What syncs:** notes only (`.md`), two ways — local creates/edits/deletes upload through the sync API,
  server changes pull down. Hidden and non-`.md` files are skipped; attachments stay on the server for now.
- **Conflicts:** nothing is overwritten silently. The server head lands at the path and the local words are
  saved beside it as `<name> (conflict YYYY-MM-DD HHMMSS).md` and uploaded as a new note; the menu bar shows
  a conflict count until dismissed.
- **Menu bar:** `InkySync` shows the live status ("Uploading 3", "Downloading 2", "Synced", "1 conflict",
  "Paused", "Retrying") and has Sync now, Open folder, Pause/Resume, Dismiss conflict notice, Start at login
  and Quit. The installer copies the app to `~/Applications/InkySync.app` and writes the
  `com.autumnsgrove.inkysync` LaunchAgent.
- **Files:** config in `~/.config/ink-agent/config.json`, state/outbox in `state.json` (0600), live status in
  `status.json`, control commands in `control`, agent log in `agent.log`. Run one pass by hand with
  `inkagent -config ~/.config/ink-agent/config.json -once`.

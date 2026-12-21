-- 0001_init — the whole S3 schema (docs/BUILD.md §3, D61, D62). Append-only: never edit this file after it
-- has shipped; a change is a new migration.

CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Every file in the vault: notes (.md) and attachments.
CREATE TABLE files (
  id         INTEGER PRIMARY KEY,
  path       TEXT NOT NULL UNIQUE,           -- vault-relative, '/'-separated, NFC (D62)
  path_fold  TEXT NOT NULL,                  -- case-folded path: the collision key (D62)
  kind       TEXT NOT NULL CHECK (kind IN ('note','attachment')),
  head_hash  TEXT NOT NULL,                  -- sha256 hex of the exact bytes at head
  size       INTEGER NOT NULL CHECK (size >= 0),
  created_at INTEGER NOT NULL,               -- unix ms, server clock
  updated_at INTEGER NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1))
);

-- Two live files may never share a case-folded path; a tombstone does not collide (D62).
CREATE UNIQUE INDEX files_live_fold ON files(path_fold) WHERE deleted = 0;

-- Note bytes by hash: every accepted version, deduplicated.
CREATE TABLE note_contents (
  hash  TEXT PRIMARY KEY,
  size  INTEGER NOT NULL,
  bytes BLOB NOT NULL
);

-- Append-only history for every file. The one exception is D61: a coalesced update window replaces its
-- last row's hash/size/ts in place.
CREATE TABLE versions (
  id          INTEGER PRIMARY KEY,
  file_id     INTEGER NOT NULL REFERENCES files(id),
  hash        TEXT NOT NULL,
  size        INTEGER NOT NULL,
  ts          INTEGER NOT NULL,
  device      TEXT NOT NULL,                 -- device id, 'fs', 'import', 'reindex', 'ingest:<service>'
  parent_hash TEXT,                          -- base_hash the mutation declared; NULL for creation; the head an append was applied to (D56)
  kind        TEXT NOT NULL CHECK (kind IN ('create','update','delete','move','restore')),
  coalesce    INTEGER NOT NULL DEFAULT 0 CHECK (coalesce IN (0,1)) -- 1: a plain update a later one may replace in place (D61)
);
CREATE INDEX versions_by_file ON versions(file_id, id);

-- Attachment bytes live in the blob store; the hash is identity for sync and dedupe.
CREATE TABLE blobs (
  hash       TEXT PRIMARY KEY,
  size       INTEGER NOT NULL,
  media_type TEXT NOT NULL,
  path       TEXT NOT NULL                   -- canonical on-disk path, relative to the data dir
);

-- Markdown index: rebuildable, derived from note content, never the truth.
CREATE TABLE links (
  src_path TEXT NOT NULL,
  dst_raw  TEXT NOT NULL,                    -- as written: 'Note', 'projects/x/sync', 'image.png'
  dst_path TEXT,                             -- resolved vault path, NULL while unresolved
  kind     TEXT NOT NULL CHECK (kind IN ('wikilink','embed','mdlink')),
  UNIQUE (src_path, dst_raw, kind)
);
CREATE INDEX links_by_dst ON links(dst_path);

CREATE TABLE tags (
  path TEXT NOT NULL,
  tag  TEXT NOT NULL,                        -- normalised lowercase, nested 'a/b' kept
  PRIMARY KEY (path, tag)
);
CREATE INDEX tags_by_tag ON tags(tag);

-- Full-text index; rowid is files.id. FTS5 is compiled into modernc.org/sqlite by default (STACK.md).
CREATE VIRTUAL TABLE notes_fts USING fts5(
  path UNINDEXED, title, body, tokenize = 'unicode61 remove_diacritics 2'
);

-- The sync cursor: one row per accepted change, monotonic seq.
CREATE TABLE sync_log (
  seq       INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        INTEGER NOT NULL,
  device    TEXT NOT NULL,
  path      TEXT NOT NULL,
  from_path TEXT,                            -- old path for moves, else NULL
  kind      TEXT NOT NULL CHECK (kind IN ('create','update','delete','move','restore','blob')),
  head_hash TEXT,                            -- NULL for delete
  deleted   INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0,1))
);
CREATE INDEX sync_log_by_path ON sync_log(path);

CREATE TABLE devices (
  id               TEXT PRIMARY KEY,         -- stable client-generated UUID v4, persisted per device
  name             TEXT NOT NULL,
  last_seen_at     INTEGER,
  last_mutation_id INTEGER NOT NULL DEFAULT 0 -- contiguous per device; a gap is refused
);

CREATE TABLE mutations (                     -- idempotency: a retried mutation returns the stored result
  device      TEXT NOT NULL,
  mutation_id INTEGER NOT NULL,
  result_json TEXT NOT NULL,
  ts          INTEGER NOT NULL,
  PRIMARY KEY (device, mutation_id)
);

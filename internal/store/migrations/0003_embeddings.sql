-- 0003_embeddings — S6b (D98, D99): the meaning index. Derived from note content like links and tags,
-- rebuilt by `ink embed`, never the truth: dropping this table and re-running the job loses nothing but
-- the API bill. One row per chunk of a note, keyed by the chunk's own hash so an unchanged chunk is
-- never embedded (or paid for) twice, and stamped with the note's head hash so a stale vector is never
-- used after the note changed.

CREATE TABLE embeddings (
  path       TEXT NOT NULL,                  -- vault path of the note the chunk came from
  chunk      INTEGER NOT NULL CHECK (chunk >= 0), -- 0-based chunk index within the note
  chunk_hash TEXT NOT NULL,                  -- sha256 hex of the chunk text (meaning.Hash)
  head_hash  TEXT NOT NULL,                  -- the note's head hash when this chunk was embedded
  model      TEXT NOT NULL,                  -- the embedding model id
  dims       INTEGER NOT NULL CHECK (dims > 0), -- components in vector
  vector     BLOB NOT NULL,                  -- dims little-endian float32 (meaning.Encode)
  PRIMARY KEY (path, chunk)
);
CREATE INDEX embeddings_by_chunk ON embeddings(chunk_hash);
CREATE INDEX embeddings_by_model ON embeddings(model);

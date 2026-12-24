-- 0002_aliases — S5 (D89): frontmatter aliases resolve as link targets. Append-only; a change is a new
-- migration. Derived from note content like links/tags, rebuilt by reindex, and backfilled for existing
-- vaults when this migration lands.

CREATE TABLE note_aliases (
  path       TEXT NOT NULL,
  alias      TEXT NOT NULL,                  -- as written in frontmatter (trimmed)
  alias_fold TEXT NOT NULL,                  -- case-folded, NFC alias (the matching key)
  PRIMARY KEY (path, alias_fold)
);
CREATE INDEX note_aliases_by_alias ON note_aliases(alias_fold);

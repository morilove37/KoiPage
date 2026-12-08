-- ============================================================================
-- Library extras: manual ordering, tag aliases, route progress, media resume,
-- and the indexes the new filters need.
--
-- Only UP statements belong in this file. tauri-plugin-sql hands the whole
-- body to sqlx as a single `MigrationType::ReversibleUp` script, so a
-- `-- migrate:down` marker would be executed as part of the up migration.
-- See the header of `0001_init.sql` for the full explanation.
-- ============================================================================

-- Manual ordering. 0 means "not placed by hand"; the list falls back to the
-- previous sort key for every row that still sits at the default, so a user who
-- never drags anything sees exactly the ordering they had before.
ALTER TABLE games ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

-- Tag aliases: the library realistically accumulates 纯爱 / 純愛 / ピュア for one
-- concept, and a merge is destructive unless the old spelling can still resolve
-- to the surviving tag on import and on metadata refresh.
CREATE TABLE IF NOT EXISTS tag_alias (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    tag_id INTEGER NOT NULL,
    alias  TEXT    NOT NULL UNIQUE,
    FOREIGN KEY (tag_id) REFERENCES tags (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_tag_alias_tag_id ON tag_alias (tag_id);

-- Per-game route / ending checklist. This is what "多周目进度" means for a
-- galgame: which heroine routes are done and which endings were reached.
CREATE TABLE IF NOT EXISTS route_progress (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id     INTEGER NOT NULL,
    route       TEXT    NOT NULL,
    ending      TEXT    NOT NULL DEFAULT '',
    achieved_at TEXT,
    notes       TEXT,
    position    INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (game_id) REFERENCES games (id) ON DELETE CASCADE,
    UNIQUE (game_id, route, ending)
);

CREATE INDEX IF NOT EXISTS idx_route_progress_game ON route_progress (game_id, position, id);

-- Resume point for the soundtrack / PV player. Keyed by media row so two
-- different tracks never share a position, and the row disappears with the
-- media through the cascade.
CREATE TABLE IF NOT EXISTS media_progress (
    media_id         INTEGER PRIMARY KEY,
    position_seconds REAL    NOT NULL DEFAULT 0,
    duration_seconds REAL,
    updated_at       TEXT    NOT NULL,
    FOREIGN KEY (media_id) REFERENCES game_media (id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- Indexes
--
-- 0007 covered the two ORDER BY clauses that ran on every launch. The filters
-- below are the ones the library sidebar, the home statistics card and the
-- friends library snapshot all evaluate per row: none of them had an index, so
-- every one was a full table scan that only stayed invisible because libraries
-- were small.
--
-- `game_tags` already has PRIMARY KEY (game_id, tag_id), which SQLite
-- implements as an index, so no composite index is added there — `tag_id` alone
-- (from 0001) covers the reverse lookup.
-- ---------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_games_status ON games (status);
CREATE INDEX IF NOT EXISTS idx_games_favorite ON games (favorite);
CREATE INDEX IF NOT EXISTS idx_games_developer_nocase ON games (developer COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_games_release_date ON games (release_date);
-- Manual ordering reads `ORDER BY sort_order, title`; the second column keeps
-- the sort satisfied by the index for the rows still at the default 0.
CREATE INDEX IF NOT EXISTS idx_games_sort_order ON games (sort_order, title COLLATE NOCASE);

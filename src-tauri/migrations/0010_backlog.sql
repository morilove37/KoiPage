-- ============================================================================
-- Backlog queue: an explicit "play this next" order that is independent of the
-- library sort order.
--
-- Only UP statements belong in this file. tauri-plugin-sql hands the whole body
-- to sqlx as a single `MigrationType::ReversibleUp` script, so a
-- `-- migrate:down` marker would be executed as part of the up migration. See
-- the header of `0001_init.sql` for the full explanation.
-- ============================================================================

-- One row per queued game. `game_id` is the primary key, so the queue cannot
-- hold the same game twice no matter how many times the user clicks "加入待玩";
-- `ON DELETE CASCADE` keeps the queue clean when a game is removed from the
-- library, which saves the frontend from having to prune stale ids.
--
-- `position` is a plain 1-based integer rather than a fractional / gap index:
-- the queue is short (tens of rows), so `backlog_move` rewrites the whole
-- ordering inside one transaction instead of doing O(1) fractional inserts that
-- eventually need a rebalance pass anyway.
CREATE TABLE IF NOT EXISTS backlog_queue (
    game_id  INTEGER PRIMARY KEY REFERENCES games (id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    added_at TEXT    NOT NULL
);

-- Every read is `ORDER BY position`, and every reorder rewrites all positions.
CREATE INDEX IF NOT EXISTS idx_backlog_position ON backlog_queue (position);

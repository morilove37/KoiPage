-- G3: query-performance indexes for the library list and play calendar.
--
-- 1) `games_list` / `games_list_page` order by three expressions:
--      CASE WHEN sort_order = 0 THEN 1 ELSE 0 END, sort_order, title COLLATE NOCASE, id
--    `idx_games_sort_order` only covers (sort_order, title COLLATE NOCASE), so
--    SQLite still sorts the whole table for the CASE prefix. The expression
--    index below matches the ORDER BY term-for-term (including the `id` tie
--    breaker), which lets the planner walk the index in order instead of
--    running a temp B-tree over every game on each keystroke-insensitive load.
-- 2) `play_sessions` queries for the calendar/streak/recap all constrain
--    `started_at` by a UTC range first. A partial index excluding the rare NULL
--    rows keeps that range scan on a covering-ish, compact index.
CREATE INDEX IF NOT EXISTS idx_games_list_order
    ON games (
        (CASE WHEN sort_order = 0 THEN 1 ELSE 0 END),
        sort_order,
        title COLLATE NOCASE,
        id
    );

CREATE INDEX IF NOT EXISTS idx_play_sessions_started_day_totals
    ON play_sessions (started_at, duration_seconds)
    WHERE started_at IS NOT NULL;

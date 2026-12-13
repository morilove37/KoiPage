CREATE TABLE IF NOT EXISTS game_screenshots (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    file_path  TEXT    NOT NULL,
    caption    TEXT    NOT NULL DEFAULT '',
    spoiler    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_game_screenshots_game
    ON game_screenshots (game_id, created_at DESC, id DESC);

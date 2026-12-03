CREATE TABLE game_media (
    id INTEGER PRIMARY KEY,
    game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('pv', 'ost')),
    source TEXT NOT NULL CHECK (source IN ('file', 'direct', 'youtube', 'bilibili', 'audius', 'steam', 'link')),
    title TEXT NOT NULL,
    album TEXT,
    value TEXT NOT NULL,
    web_url TEXT,
    disc INTEGER,
    track INTEGER,
    position INTEGER NOT NULL,
    UNIQUE (game_id, kind, source, value)
);

CREATE INDEX game_media_game_order ON game_media (game_id, position, id);

-- ============================================================================
-- Game patches: installed patch tracking, file-level diff/backup manifests,
-- and cached external patch search results.
--
-- Only UP statements belong in this file. See `0001_init.sql` for details.
-- ============================================================================

CREATE TABLE IF NOT EXISTS game_patches (
    id               TEXT    PRIMARY KEY,
    game_id          INTEGER NOT NULL REFERENCES games (id) ON DELETE CASCADE,
    name             TEXT    NOT NULL,
    category         TEXT    NOT NULL DEFAULT 'other',
    version          TEXT,
    source           TEXT    NOT NULL DEFAULT 'local',
    source_url       TEXT,
    install_mode     TEXT    NOT NULL DEFAULT 'overlay',
    status           TEXT    NOT NULL DEFAULT 'enabled',
    keep_toggle_copy INTEGER NOT NULL DEFAULT 0,
    backup_rel_dir   TEXT,
    snapshot_rel_dir TEXT,
    backup_bytes     INTEGER NOT NULL DEFAULT 0,
    snapshot_bytes   INTEGER NOT NULL DEFAULT 0,
    added_count      INTEGER NOT NULL DEFAULT 0,
    overwritten_count INTEGER NOT NULL DEFAULT 0,
    notes            TEXT,
    installed_at     TEXT    NOT NULL,
    updated_at       TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS game_patch_files (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    patch_id          TEXT    NOT NULL REFERENCES game_patches (id) ON DELETE CASCADE,
    rel_path          TEXT    NOT NULL,
    action            TEXT    NOT NULL,
    orig_sha256       TEXT,
    orig_size         INTEGER,
    patch_sha256      TEXT    NOT NULL,
    patch_size        INTEGER NOT NULL,
    backup_rel_path   TEXT,
    snapshot_rel_path TEXT,
    UNIQUE (patch_id, rel_path)
);

CREATE TABLE IF NOT EXISTS patch_search_cache (
    game_id      INTEGER NOT NULL REFERENCES games (id) ON DELETE CASCADE,
    provider     TEXT    NOT NULL,
    payload_json TEXT    NOT NULL,
    fetched_at   TEXT    NOT NULL,
    PRIMARY KEY (game_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_game_patches_game_id ON game_patches (game_id, installed_at DESC);
CREATE INDEX IF NOT EXISTS idx_game_patch_files_patch_id ON game_patch_files (patch_id);
CREATE INDEX IF NOT EXISTS idx_game_patch_files_rel_path ON game_patch_files (rel_path);

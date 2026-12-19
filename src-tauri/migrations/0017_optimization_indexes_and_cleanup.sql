-- Optimization indexes, redundant index cleanup, and automatic per-game settings cleanup.
--
-- Only UP statements belong in this file. See `0001_init.sql` for details.

-- Missing indexes for play sessions, external ID lookups, sort/filter, tags, and enabled patches.
CREATE INDEX IF NOT EXISTS idx_play_sessions_game_started
    ON play_sessions (game_id, started_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_play_sessions_open
    ON play_sessions (id)
    WHERE ended_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_games_vndb_id
    ON games (vndb_id)
    WHERE vndb_id IS NOT NULL AND vndb_id <> '';

CREATE INDEX IF NOT EXISTS idx_games_bangumi_id
    ON games (bangumi_id)
    WHERE bangumi_id IS NOT NULL AND bangumi_id <> '';

CREATE INDEX IF NOT EXISTS idx_games_created_at
    ON games (created_at);

CREATE INDEX IF NOT EXISTS idx_tags_name_nocase
    ON tags (name COLLATE NOCASE, id);

CREATE INDEX IF NOT EXISTS idx_tag_alias_alias_nocase
    ON tag_alias (alias COLLATE NOCASE);

CREATE INDEX IF NOT EXISTS idx_game_patches_game_enabled
    ON game_patches (game_id, installed_at DESC)
    WHERE status = 'enabled';

-- Drop redundant/obsolete indexes superseded by UNIQUE constraints or newer indexes.
DROP INDEX IF EXISTS idx_game_patch_files_patch_id;
DROP INDEX IF EXISTS idx_game_patch_files_rel_path;
DROP INDEX IF EXISTS game_staff_person;
DROP INDEX IF EXISTS idx_games_sort_order;

-- Automatically purge per-game settings rows whenever a game is deleted via any path.
CREATE TRIGGER IF NOT EXISTS cleanup_game_settings_after_delete
AFTER DELETE ON games
BEGIN
    DELETE FROM settings WHERE key IN (
        'game_archived:' || OLD.id,
        'game_cover:' || OLD.id,
        'game_disk_bytes:' || OLD.id,
        'game_launch_presets_' || OLD.id,
        'game_launch_profile_' || OLD.id,
        'game_nsfw:' || OLD.id,
        'game_nsfw_source:' || OLD.id,
        'game_save_backup:' || OLD.id,
        'game_save_backup_last:' || OLD.id,
        'twodfan_autobind:' || OLD.id
    );
END;

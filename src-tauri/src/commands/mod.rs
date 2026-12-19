//! SQLite data layer: schema migrations plus the Tauri command surface.
//!
//! Migrations live in `src-tauri/migrations/`. Database bootstrap opens the
//! selected physical file, applies [`migrations`] with plugin-compatible
//! checksums, and registers its pool under the stable [`DB_URL`] logical key.

pub mod error;
pub mod auto_backup;
pub mod backlog;
pub mod backup;
pub mod boss_key;
pub mod webdav;
pub mod collection_import;
pub mod disk_usage;
pub mod installation;
pub mod overlay;
pub mod save_backups;
pub mod save_detect;
pub mod launch_profiles;
pub mod launch_presets;
pub mod launch_preflight;
pub mod hotkey;
pub mod relocation;
pub mod library_batch;
pub mod library_dedupe;
pub mod covers;
pub mod resource_storage;
pub mod data_storage;
pub mod downloader;
pub mod games;
pub mod game_media;
pub mod game_media_search;
pub mod library_health;
pub mod insights;
pub mod library_order;
pub mod maintenance;
pub mod media_progress;
pub mod metadata;
pub mod metadata_refresh;
pub mod model;
pub mod network;
pub mod play_sessions;
pub mod credits;
pub mod route_progress;
pub mod scan_roots;
pub mod screenshot_toast;
pub mod screenshots;
pub mod settings;
pub mod tags;
pub mod util;
pub mod updater;
pub mod share;
pub mod twodfan_topics;
pub mod window;

// `CmdError` / `CmdResult` are used by the sibling modules via `super::error`;
// nothing outside this module needs them, so they are not re-exported here.

/// Connection string shared by the Rust plugin registration and the frontend.
///
/// This key stays constant while `data_storage` selects the actual file. The
/// default is `<app_config_dir>/galgame.db`; a custom directory is located from
/// the small boot marker retained in the original app config directory.
pub const DB_URL: &str = "sqlite:galgame.db";

/// Migrations applied to [`DB_URL`].
///
/// `tauri_plugin_sql::Migration` is a plain struct — the plugin does **not**
/// accept a `sqlx::migrate!()` macro here. Each entry's `sql` is the literal
/// migration body, so it is inlined via `include_str!` at compile time.
///
/// # The `sql` body must contain ONLY up statements
///
/// The whole `sql` string is handed to sqlx as one
/// `MigrationType::ReversibleUp` script. **sqlx does not parse `-- migrate:up`
/// / `-- migrate:down` markers** — that is `sqlx-cli` behaviour, not
/// `SqlxMigration::new`. A down block left in this string would therefore run
/// as part of the up migration.
///
/// This is not hypothetical: the first version of `0001_init.sql` had its down
/// block inline, so sqlx created all six tables and then immediately dropped
/// them, recording version 1 as `success = 1`. The database was left empty and
/// **permanently un-migratable**, because sqlx never retries a succeeded
/// migration. Down statements live in `0001_init.down.sql`, which is not
/// referenced by any Rust code and exists only for manual rollback.
pub fn migrations() -> Vec<tauri_plugin_sql::Migration> {
    use tauri_plugin_sql::MigrationKind;

    vec![tauri_plugin_sql::Migration {
        version: 1,
        description: "init",
        sql: include_str!("../../migrations/0001_init.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 2,
        description: "localization cache",
        sql: include_str!("../../migrations/0002_localization.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 3,
        description: "character birthdays",
        sql: include_str!("../../migrations/0003_birthdays.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 4,
        description: "Bangumi collection sync",
        sql: include_str!("../../migrations/0004_bangumi_sync.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 5,
        description: "2DFan guide cache",
        sql: include_str!("../../migrations/0005_twodfan_topics.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 6,
        description: "VNDB related works cache",
        sql: include_str!("../../migrations/0006_vndb_relations.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 7,
        description: "list ordering indexes",
        sql: include_str!("../../migrations/0007_indexes.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 8,
        description: "game media",
        sql: include_str!("../../migrations/0008_game_media.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 9,
        description: "library extras: manual order, tag aliases, route progress, media resume",
        sql: include_str!("../../migrations/0009_library_extras.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 10,
        description: "backlog queue",
        sql: include_str!("../../migrations/0010_backlog.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 11,
        description: "game patches",
        sql: include_str!("../../migrations/0011_patches.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 12,
        description: "allow empty install_path for archived games",
        sql: include_str!("../../migrations/0012_archived_no_install_path.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 13,
        description: "game screenshots gallery",
        sql: include_str!("../../migrations/0013_game_screenshots.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 14,
        description: "game staff and character voices",
        sql: include_str!("../../migrations/0014_game_credits.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 15,
        description: "credits localization cache and sync state",
        sql: include_str!("../../migrations/0015_credits_localization_and_sync.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 16,
        description: "query performance indexes",
        sql: include_str!("../../migrations/0016_query_indexes.sql"),
        kind: MigrationKind::Up,
    }, tauri_plugin_sql::Migration {
        version: 17,
        description: "optimization indexes and game settings cleanup trigger",
        sql: include_str!("../../migrations/0017_optimization_indexes_and_cleanup.sql"),
        kind: MigrationKind::Up,
    }]
}

/// Migration 8 shipped with LF internally and a final CRLF. Match only
/// byte-for-byte line-ending variants, without rewriting the user's history.
fn media_sql_for_checksum(checksum: &[u8]) -> Option<String> {
    use sha2::{Digest, Sha384};
    let lf = include_str!("../../migrations/0008_game_media.sql").replace("\r\n", "\n");
    let mixed = format!("{}\r\n", lf.strip_suffix('\n')?);
    [mixed, lf.replace('\n', "\r\n"), lf]
        .into_iter()
        .find(|sql| Sha384::digest(sql.as_bytes()).as_slice() == checksum)
}

/// Escape a user-supplied string for a SQL `LIKE` pattern.
pub(crate) fn escape_like(input: &str) -> String {
    input
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub mod society_logos;

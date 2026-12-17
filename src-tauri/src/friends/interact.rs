//! Friend-to-friend interactions: fixed-phrase messages and game-share cards.
//! Zero free text: only the fixed phrase codes below are ever accepted.
use super::library::{self, Source};
use super::{model::*, runtime};
use crate::commands::error::{CmdError, CmdResult};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use tauri::{AppHandle, Manager};

/// Phrases that travel as `kind = "phrase"` (ask / reply / ping).
pub const PHRASE_CODES: [&str; 14] = [
    "ask_moe",
    "ask_folklore",
    "ask_nakige",
    "ask_mystery",
    "ask_scifi",
    "ask_plot",
    "ask_daily",
    "ask_short",
    "ask_classic",
    "reply_thanks",
    "reply_wishlisted",
    "reply_played",
    "reply_next",
    "ping_what_playing",
];

/// Optional recommendation notes that may accompany `kind = "game_share"`.
pub const REC_CODES: [&str; 8] = [
    "rec_must_play",
    "rec_moe",
    "rec_folklore",
    "rec_story",
    "rec_cry",
    "rec_music",
    "rec_casual",
    "rec_for_you",
];

/// Strict `(kind, phrase_code)` allowlist shared with the SQL constraints.
pub fn valid_phrase_code(kind: &str, code: Option<&str>) -> bool {
    match kind {
        "phrase" => code.is_some_and(|code| PHRASE_CODES.contains(&code)),
        "game_share" => code.is_none_or(|code| REC_CODES.contains(&code)),
        _ => false,
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareableGame {
    pub id: i64,
    pub title: String,
    pub original_title: Option<String>,
    pub developer: Option<String>,
    pub status: String,
    pub rating: Option<f64>,
    pub vndb_id: Option<String>,
    pub bangumi_id: Option<String>,
    pub cover_path: Option<String>,
    pub shareable: bool,
    pub block_reason: Option<String>,
}

/// Build the picker list from the local SQLite library. Works that cannot be
/// shared stay in the list with an explicit reason so the UI can explain why.
pub(super) fn shareable_games(
    sources: Vec<Source>,
    hidden: &HashSet<i64>,
) -> Vec<ShareableGame> {
    sources
        .into_iter()
        .filter_map(|source| {
            let reason = library::share_block_reason(&source, hidden.contains(&source.id));
            let entry = library::project(&source, None)?;
            Some(ShareableGame {
                id: source.id,
                title: entry.title,
                original_title: entry.original_title,
                developer: entry.developer,
                status: entry.status,
                rating: entry.rating,
                vndb_id: entry.vndb_id,
                bangumi_id: entry.bangumi_id,
                cover_path: source.cover_path.clone(),
                shareable: reason.is_none(),
                block_reason: reason.map(str::to_string),
            })
        })
        .collect()
}

async fn require_login(app: &AppHandle) -> CmdResult<()> {
    runtime::ensure(app).await;
    let state = app.state::<runtime::FriendsState>();
    let inner = state.inner.lock().await;
    if inner.account.is_none()
        || !inner.config.enabled
        || state
            .stopping
            .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err(CmdError("FRIENDS_SESSION: 请先登录".into()));
    }
    Ok(())
}

#[tauri::command]
pub async fn friends_shareable_games(app: AppHandle) -> CmdResult<Vec<ShareableGame>> {
    require_login(&app).await?;
    let hidden: HashSet<i64> = {
        let state = app.state::<runtime::FriendsState>();
        let inner = state.inner.lock().await;
        inner.config.hidden_game_ids.iter().copied().collect()
    };
    let db = crate::commands::games::pool(&app).await?;
    let sources = library::load_sources(&db).await?;
    Ok(shareable_games(sources, &hidden))
}

/// Validate renderer arguments, then rebuild the card payload exclusively from
/// the local database. Title, IDs and cover supplied by the renderer are never
/// forwarded; local paths, notes and save data never leave the device.
#[tauri::command]
pub async fn friends_interact_send(
    app: AppHandle,
    target: String,
    kind: String,
    phrase_code: Option<String>,
    game_id: Option<i64>,
) -> CmdResult<Value> {
    if !valid_uuid(&target) {
        return Err(CmdError("FRIENDS_INPUT: 互动对象无效".into()));
    }
    if !valid_phrase_code(&kind, phrase_code.as_deref()) {
        return Err(CmdError("FRIENDS_INPUT: 不支持的互动内容".into()));
    }
    if kind == "phrase" && game_id.is_some() {
        return Err(CmdError("FRIENDS_INPUT: 短句互动不能携带游戏".into()));
    }
    runtime::ensure(&app).await;
    if kind == "phrase" {
        let state = app.state::<runtime::FriendsState>();
        let mut inner = state.inner.lock().await;
        return runtime::rpc(
            &mut inner,
            "koipage_friend_interact_send",
            json!({
                "p_target": target,
                "p_kind": "phrase",
                "p_phrase_code": phrase_code,
                "p_game": Value::Null,
            }),
        )
        .await;
    }

    let id = game_id
        .filter(|id| *id > 0)
        .ok_or_else(|| CmdError("FRIENDS_INPUT: 请选择要分享的游戏".into()))?;
    let hidden: HashSet<i64> = {
        let state = app.state::<runtime::FriendsState>();
        let inner = state.inner.lock().await;
        inner.config.hidden_game_ids.iter().copied().collect()
    };
    let db = crate::commands::games::pool(&app).await?;
    let source = library::load_source(&db, id)
        .await?
        .ok_or_else(|| CmdError("FRIENDS_INPUT: 本地游戏不存在".into()))?;
    match library::share_block_reason(&source, hidden.contains(&source.id)) {
        Some("custom_cover") | Some("custom_game") => {
            return Err(CmdError(
                "FRIENDS_CUSTOM_GAME: 自定义游戏或自定义封面作品不支持分享给好友".into(),
            ));
        }
        Some("hidden") => {
            return Err(CmdError(
                "FRIENDS_GAME_HIDDEN: 该作品已在好友隐私设置中隐藏，请先取消隐藏后再分享".into(),
            ));
        }
        _ => {}
    }
    let directory = crate::commands::resource_storage::root(&app)?;
    let roots = vec![directory.join("covers"), directory.join("custom-covers")];
    let payload = tauri::async_runtime::spawn_blocking(move || {
        let cover = library::share_cover(&source, &roots);
        library::share_payload(&source, cover)
    })
    .await
    .map_err(|_| CmdError("FRIENDS_LIBRARY: 无法准备分享卡片".into()))??;

    let state = app.state::<runtime::FriendsState>();
    let mut inner = state.inner.lock().await;
    runtime::rpc(
        &mut inner,
        "koipage_friend_interact_send",
        json!({
            "p_target": target,
            "p_kind": "game_share",
            "p_phrase_code": phrase_code,
            "p_game": payload,
        }),
    )
    .await
}

/// Validate inbox arguments locally and forward to `koipage_friend_interact`.
#[tauri::command]
pub async fn friends_interact(
    app: AppHandle,
    action: String,
    id: Option<String>,
    friend: Option<String>,
    filter: Option<String>,
    offset: Option<i64>,
) -> CmdResult<Value> {
    let id = id.filter(|value| !value.trim().is_empty());
    let friend = friend.filter(|value| !value.trim().is_empty());
    if !matches!(action.as_str(), "list" | "read" | "read_friend" | "read_all") {
        return Err(CmdError("FRIENDS_INPUT: 互动操作无效".into()));
    }
    if id.as_deref().is_some_and(|value| !valid_uuid(value))
        || friend.as_deref().is_some_and(|value| !valid_uuid(value))
    {
        return Err(CmdError("FRIENDS_INPUT: 互动记录无效".into()));
    }
    if action == "read" && id.is_none() {
        return Err(CmdError("FRIENDS_INPUT: 缺少互动记录".into()));
    }
    if action == "read_friend" && friend.is_none() {
        return Err(CmdError("FRIENDS_INPUT: 缺少好友信息".into()));
    }
    let filter = filter.unwrap_or_else(|| "all".into());
    if !matches!(filter.as_str(), "all" | "unread" | "received" | "sent") {
        return Err(CmdError("FRIENDS_INPUT: 筛选条件无效".into()));
    }
    let offset = offset.unwrap_or(0);
    if !(0..=10000).contains(&offset) {
        return Err(CmdError("FRIENDS_INPUT: 分页参数无效".into()));
    }
    runtime::ensure(&app).await;
    let state = app.state::<runtime::FriendsState>();
    let mut inner = state.inner.lock().await;
    runtime::rpc(
        &mut inner,
        "koipage_friend_interact",
        json!({
            "p_action": action,
            "p_id": if action == "read" { id } else { None },
            "p_friend": if matches!(action.as_str(), "read" | "read_friend") { friend } else { None },
            "p_filter": filter,
            "p_offset": offset,
        }),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(id: i64, vndb: Option<&str>, bangumi: Option<&str>, cover: Option<&str>) -> Source {
        Source {
            id,
            title: "千恋＊万花".into(),
            original_title: Some("千恋＊万花".into()),
            developer: Some("柚子社".into()),
            status: "completed".into(),
            rating: Some(8.5),
            play_time_seconds: 3600,
            vndb_id: vndb.map(str::to_string),
            bangumi_id: bangumi.map(str::to_string),
            cover_path: Some("C:/private/secret-cover.png".into()),
            cover_preferences: cover.map(str::to_string),
            nsfw: false,
        }
    }

    #[test]
    fn phrase_whitelist_is_fixed_and_kind_bound() {
        assert_eq!(PHRASE_CODES.len() + REC_CODES.len(), 22);
        for code in PHRASE_CODES {
            assert!(valid_phrase_code("phrase", Some(code)), "{code}");
            assert!(!valid_phrase_code("game_share", Some(code)), "{code}");
        }
        for code in REC_CODES {
            assert!(valid_phrase_code("game_share", Some(code)), "{code}");
            assert!(valid_phrase_code("game_share", None));
            assert!(!valid_phrase_code("phrase", Some(code)), "{code}");
        }
        assert!(!valid_phrase_code("phrase", None));
        assert!(!valid_phrase_code("phrase", Some("")));
        assert!(!valid_phrase_code("phrase", Some("你好呀")));
        assert!(!valid_phrase_code("phrase", Some("ASK_MOE")));
        assert!(!valid_phrase_code("game_share", Some("ask_moe")));
        assert!(!valid_phrase_code("text", Some("ask_moe")));
        assert!(!valid_phrase_code("phrase", Some("ask_moe ")));
    }

    #[test]
    fn receive_interactions_defaults_to_true_for_old_configs_and_preferences() {
        assert!(Config::default().receive_interactions);
        let old: Config = serde_json::from_value(json!({
            "serverUrl": "https://example.invalid",
            "publicKey": "sb_publishable_test",
            "enabled": true,
            "shareGame": false,
            "shareLibrary": false,
            "shareHistory": false,
            "invisible": false,
            "hiddenGameIds": []
        }))
        .unwrap();
        assert!(old.receive_interactions);
        let off: Config =
            serde_json::from_value(json!({"receiveInteractions": false})).unwrap();
        assert!(!off.receive_interactions);
        let saved: runtime::SavedPreferences = serde_json::from_value(json!({
            "accountId": "id",
            "shareGame": false,
            "shareLibrary": false,
            "shareHistory": false,
            "invisible": false,
            "hiddenGameIds": []
        }))
        .unwrap();
        assert!(saved.receive_interactions);
        let serialized = serde_json::to_value(Config::default()).unwrap();
        assert_eq!(serialized["receiveInteractions"], json!(true));
    }

    #[test]
    fn plan_b_rejects_custom_cover_whole_work_and_works_without_public_ids() {
        // Custom cover wins even when a valid vndbId is present.
        let custom_cover = source(
            1,
            Some("v12345"),
            Some("123"),
            Some(r#"{"customPath":"C:/covers/mine.jpg"}"#),
        );
        assert_eq!(
            library::share_block_reason(&custom_cover, false),
            Some("custom_cover")
        );
        assert!(library::share_payload(&custom_cover, None).is_err());
        assert!(library::share_cover(&custom_cover, &[]).is_none());
        // Blank customPath is not a custom cover.
        let blank = source(2, Some("v12345"), None, Some(r#"{"customPath":"   "}"#));
        assert_eq!(library::share_block_reason(&blank, false), None);
        // No public ID at all (e.g. twodfan-only / manual game).
        let none = source(3, None, None, None);
        assert_eq!(library::share_block_reason(&none, false), Some("custom_game"));
        let err = library::share_payload(&none, None).unwrap_err();
        assert!(err.0.starts_with("FRIENDS_CUSTOM_GAME"));
        // Malformed IDs are treated as missing.
        for (v, b) in [
            (Some("12345"), None),
            (Some("v"), None),
            (Some("v1234567890123"), None),
            (None, Some("abc")),
            (None, Some("")),
            (None, Some("1234567890123")),
            (Some("v12345 "), Some("12a")),
        ] {
            let bad = source(4, v, b, None);
            assert_eq!(
                library::share_block_reason(&bad, false),
                Some("custom_game"),
                "{v:?} {b:?}"
            );
        }
        // Either valid ID alone is enough.
        assert_eq!(
            library::share_block_reason(&source(5, Some("v19073"), None, None), false),
            None
        );
        assert_eq!(
            library::share_block_reason(&source(6, None, Some("123456"), None), false),
            None
        );
        // Hidden works stay listed but are not shareable.
        let good = source(7, Some("v19073"), None, None);
        assert_eq!(library::share_block_reason(&good, true), Some("hidden"));
        assert_eq!(library::share_block_reason(&good, false), None);
    }

    #[test]
    fn share_payload_is_a_strict_allowlist_without_local_data() {
        let mut s = source(9, Some("v19073"), Some("123"), None);
        s.title = "  标题  ".into();
        let payload = library::share_payload(&s, None).unwrap();
        let keys: Vec<&str> = payload
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        let mut keys = keys;
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec![
                "bangumiId",
                "coverKind",
                "coverUrl",
                "developer",
                "key",
                "originalTitle",
                "rating",
                "status",
                "title",
                "vndbId"
            ]
        );
        assert_eq!(payload["title"], json!("标题"));
        assert_eq!(payload["coverKind"], json!("source"));
        assert_eq!(payload["key"], json!(library::library_key(9)));
        let text = payload.to_string();
        for forbidden in [
            "secret-cover",
            "C:/",
            "private",
            "installPath",
            "exePath",
            "notes",
            "savePath",
            "playTime",
            "twodfan",
        ] {
            assert!(!text.contains(forbidden), "{forbidden} leaked: {text}");
        }
        // Normalises an unknown status instead of forwarding it.
        let mut odd = source(10, Some("v19073"), None, None);
        odd.status = "custom-status".into();
        odd.rating = Some(99.0);
        let payload = library::share_payload(&odd, None).unwrap();
        assert_eq!(payload["status"], json!("unplayed"));
        assert!(payload["rating"].is_null());
    }

    #[test]
    fn picker_lists_blocked_works_with_reasons_and_hides_local_paths() {
        let hidden: HashSet<i64> = [2].into_iter().collect();
        let list = shareable_games(
            vec![
                source(1, Some("v19073"), None, None),
                source(2, Some("v19073"), None, None),
                source(3, None, None, None),
                source(4, Some("v19073"), None, Some(r#"{"customPath":"C:/x.jpg"}"#)),
            ],
            &hidden,
        );
        let reasons: Vec<(i64, bool, Option<String>)> = list
            .iter()
            .map(|g| (g.id, g.shareable, g.block_reason.clone()))
            .collect();
        assert_eq!(
            reasons,
            vec![
                (1, true, None),
                (2, false, Some("hidden".into())),
                (3, false, Some("custom_game".into())),
                (4, false, Some("custom_cover".into())),
            ]
        );
        let value = serde_json::to_value(&list[0]).unwrap();
        assert_eq!(value["shareable"], json!(true));
        assert!(value.get("blockReason").is_some());
        assert!(value.get("installPath").is_none());
    }

    #[test]
    fn business_errors_are_mapped_and_never_drop_the_connection() {
        let mut inner = runtime::Inner {
            config: Config {
                enabled: true,
                ..Config::default()
            },
            connected: true,
            ..runtime::Inner::default()
        };
        for (code, expected) in [
            ("FRIENDS_GAME_BLOCKED", "FRIENDS_GAME_BLOCKED: 该作品已被服务端限制公开"),
            ("FRIENDS_CUSTOM_GAME", "FRIENDS_CUSTOM_GAME: 自定义游戏或自定义封面作品不支持分享给好友"),
            ("FRIENDS_INTERACT_DISABLED", "FRIENDS_INTERACT_DISABLED: 对方已关闭接收好友推游与短句提醒"),
            ("FRIENDS_RATE_LIMIT", "FRIENDS_RATE"),
            ("FRIENDS_INPUT", "FRIENDS_INPUT"),
        ] {
            inner.failed(&CmdError(format!("{code}: detail")));
            assert!(inner.connected, "{code} must not mark the service disconnected");
            let mapped = super::super::client::map_error_for_test(400, &json!({"message": code}));
            assert!(
                mapped.0.starts_with(expected),
                "{code} mapped to {}",
                mapped.0
            );
        }
    }
}

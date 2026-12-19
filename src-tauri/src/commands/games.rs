//! `games_*` commands.

use base64::Engine;
use serde::{Deserialize, Serialize};
use sqlx::{Pool, Sqlite};
use tauri::{AppHandle, Manager};
use tauri_plugin_sql::{DbInstances, DbPool};

use super::error::{CmdError, CmdResult};
use super::model::{Game, GameDetail, GameInput, GamePage, GamePatch};
use super::util::*;
use super::DB_URL;

/// Fetch the sqlite connection pool for our database.
///
/// `DbPool` is an enum over the enabled drivers with public variants (it has
/// no public accessor methods), so the sqlite pool is extracted by matching.
/// The inner `sqlx::Pool` is cheap to clone — it is an `Arc` handle — so it is
/// returned by value rather than held under the `RwLock` read guard.
/// A `None` here means the database has not been connected yet.
pub async fn pool(app: &AppHandle) -> CmdResult<Pool<Sqlite>> {
    super::data_storage::ensure_available()?;
    let instances = app.state::<DbInstances>();
    let instances = instances.0.read().await;
    match instances.get(DB_URL) {
        Some(DbPool::Sqlite(pool)) => {
            super::resource_storage::initialize(pool).await?;
            Ok(pool.clone())
        },
        // Only reachable if the mysql/postgres features are ever enabled.
        #[allow(unreachable_patterns)]
        Some(_) => Err(CmdError(format!("{DB_URL} is not a sqlite database"))),
        None => Err(CmdError(format!("database {DB_URL} is not loaded yet"))),
    }
}

// CAST also accepts ratings saved as INTEGER by older releases (and whole
// numbers saved with SQLite's INTEGER affinity), while preserving NULL.
// The tiny tolerance matches round_rating for legacy half-way floats (8.725).
const SELECT_GAME: &str = "SELECT id, title, original_title, developer, release_date, status, \
     ROUND(CAST(rating AS REAL) + 1e-12, 2) AS rating, favorite, cover_path, description, install_path, exe_path, launch_args, workdir, \
     save_path, play_time_seconds, last_played_at, notes, vndb_id, bangumi_id, twodfan_id, sort_order, \
     created_at, updated_at FROM games";

/// Columns for `games_list`.
///
/// The library, home page, tag page and AI search all work from list rows, and
/// none of them needs the long free-text columns. Shipping them for every game
/// makes opening the library the heaviest query in the app: a few hundred
/// multi-kilobyte descriptions travel over IPC on every reload, filter change
/// and play-time tick.
///
/// So the list payload drops `notes` outright (it comes back as NULL) and keeps
/// only a short `description` preview, which is all the home hero renders (it is
/// line-clamped to two lines). Anything that needs the real text — the detail
/// page, the metadata dialog, the AI agent's `get_game` — loads a single row
/// through `game_get`, which still uses the full `SELECT_GAME`.
///
/// `launch_args` and `workdir` stay: the launch dialog is opened from list rows
/// and prints them as-is, and they are short by nature.
const SELECT_GAME_LIST: &str = "SELECT id, title, original_title, developer, release_date, status, \
     ROUND(CAST(rating AS REAL) + 1e-12, 2) AS rating, favorite, cover_path, \
     SUBSTR(description, 1, 300) AS description, install_path, exe_path, launch_args, workdir, \
     save_path, play_time_seconds, last_played_at, \
     NULL AS notes, vndb_id, bangumi_id, twodfan_id, sort_order, created_at, updated_at FROM games";

async fn fetch_game(pool: &Pool<Sqlite>, id: i64) -> CmdResult<Game> {
    let game = sqlx::query_as::<_, Game>(&format!("{SELECT_GAME} WHERE id = ?"))
        .bind(id)
        .fetch_optional(pool)
        .await?;
    game.ok_or_else(|| not_found("game", id))
}

/// Write one game's bound 2DFan subject id.
///
/// Kept next to the schema it touches so the auto-bind path does not have to go
/// through `game_update` (which would also bump `updated_at` semantics and fire
/// the sync bookkeeping meant for user edits).
pub(crate) async fn write_twodfan_id(pool: &Pool<Sqlite>, id: i64, subject_id: &str) -> CmdResult<()> {
    let affected = sqlx::query("UPDATE games SET twodfan_id = ?, updated_at = ? WHERE id = ?")
        .bind(optional_string(Some(subject_id.to_string())))
        .bind(now_iso8601())
        .bind(id)
        .execute(pool)
        .await?
        .rows_affected();
    if affected == 0 {
        return Err(not_found("game", id));
    }
    Ok(())
}

/// `games_list` — all games, newest first, optionally filtered.
#[tauri::command]
pub async fn games_list(
    app: AppHandle,
    search: Option<String>,
    status: Option<String>,
    favorite_only: Option<bool>,
) -> CmdResult<Vec<Game>> {
    let pool = pool(&app).await?;
    query_games(
        &pool,
        search.as_deref(),
        status.as_deref(),
        favorite_only.unwrap_or(false),
    )
    .await
}

/// The query behind `games_list`, split out so tests can run it against an
/// in-memory pool without an `AppHandle`.
pub(crate) async fn query_games(
    pool: &Pool<Sqlite>,
    search: Option<&str>,
    status: Option<&str>,
    favorite_only: bool,
) -> CmdResult<Vec<Game>> {
    let (conditions, binds) = game_filters(search, status, favorite_only)?;

    // Conditions and their binds are built together so positional `?`
    // placeholders always line up with `.bind()` call order.
    let mut sql = String::from(SELECT_GAME_LIST);
    if !conditions.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&conditions.join(" AND "));
    }
    // Games the user has dragged carry a positive `sort_order` and come first in
    // that order; everything still at 0 keeps the alphabetical order it had
    // before manual ordering existed, so an untouched library looks unchanged.
    sql.push_str(GAME_LIST_ORDER_BY);

    let mut query = sqlx::query_as::<_, Game>(&sql);
    for bind in binds {
        query = query.bind(bind);
    }

    let games = query.fetch_all(pool).await?;
    Ok(games)
}

/// `games_list` 的排序子句，单独抽成常量。
///
/// 分页游标必须与它逐项对齐（见 `GAME_CURSOR_AFTER`），否则翻页会跳行或重复，
/// 所以两者放在一起、改一处就能看到另一处。
const GAME_LIST_ORDER_BY: &str =
    " ORDER BY CASE WHEN sort_order = 0 THEN 1 ELSE 0 END, sort_order, title COLLATE NOCASE ASC, id ASC";

/// 行值比较版的「游标之后」条件。
///
/// 四个比较项与 `GAME_LIST_ORDER_BY` 一一对应，SQLite 的行值比较正好等价于
/// 字典序逐项比较，所以 `WHERE <这里> ORDER BY <上面>` 拿到的就是「上一页最后
/// 一行之后」的全部数据，不会因为 `sort_order` 相同或标题同名而跳行。
///
/// 不用 `id > ?` 是因为 `id` 只是排序的最后一项：手动排序过的游戏排在前面，
/// 光比 id 会把它们整批跳过。
const GAME_CURSOR_AFTER: &str = "(CASE WHEN sort_order = 0 THEN 1 ELSE 0 END, \
     sort_order, title COLLATE NOCASE, id) > (?, ?, ?, ?)";

/// 列表过滤条件 + 对应的绑定值。
///
/// 抽出来是因为分页查询要多跑一次 `COUNT(*)`（用于「已显示 x / y」），
/// 两边必须用完全相同的条件，否则总数和页数会对不上。
fn game_filters(
    search: Option<&str>,
    status: Option<&str>,
    favorite_only: bool,
) -> CmdResult<(Vec<&'static str>, Vec<String>)> {
    let search = search.map(str::trim).filter(|s| !s.is_empty());
    let status = status
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(validate_status)
        .transpose()?;

    let mut conditions: Vec<&'static str> = Vec::new();
    let mut binds: Vec<String> = Vec::new();

    // LIKE ... ESCAPE '\' keeps user-typed % and _ from acting as wildcards.
    //
    // Tags and private notes are part of the search surface on purpose: users
    // tag a game 纯爱 and then type 纯爱 into the library box. Leaving tags out
    // made that query return nothing, which reads as a bug, not as a filter.
    // `notes` is NULL in the projected list row but the column is real, so the
    // predicate works without shipping the text over IPC.
    if let Some(search) = search {
        conditions.push(
            "(title LIKE ? ESCAPE '\\' OR original_title LIKE ? ESCAPE '\\' \
             OR developer LIKE ? ESCAPE '\\' OR notes LIKE ? ESCAPE '\\' \
             OR EXISTS (SELECT 1 FROM game_tags \
                        JOIN tags ON tags.id = game_tags.tag_id \
                        WHERE game_tags.game_id = games.id \
                        AND tags.name LIKE ? ESCAPE '\\'))",
        );
        let pattern = format!("%{}%", super::escape_like(search));
        binds.push(pattern.clone());
        binds.push(pattern.clone());
        binds.push(pattern.clone());
        binds.push(pattern.clone());
        binds.push(pattern);
    }
    if let Some(status) = status {
        conditions.push("status = ?");
        binds.push(status);
    }
    if favorite_only {
        conditions.push("favorite = 1");
    }
    Ok((conditions, binds))
}

/// 游标四元组：`(手动排序标记, sort_order, 标题, id)`。
///
/// `manual` 是 `CASE WHEN sort_order = 0 THEN 1 ELSE 0 END` 的结果，直接存进游标
/// 是为了让编码后的值能原样喂回行值比较，不必在解码时再推导一次。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct CursorKey {
    pub(crate) manual: i64,
    pub(crate) sort_order: i64,
    pub(crate) title: String,
    pub(crate) id: i64,
}

impl CursorKey {
    /// 由一行游戏推出它自己的游标位置。
    fn of(game: &Game) -> Self {
        Self {
            manual: i64::from(game.sort_order == 0),
            sort_order: game.sort_order,
            title: game.title.clone(),
            id: game.id,
        }
    }
}

/// 把游标编码成前端可以原样回传的字符串。
///
/// 用 base64(JSON) 而不是 `|` 分隔：标题里出现 `|`、换行或任意 Unicode 都很常见，
/// 手写转义迟早会漏掉一种情况；JSON 负责转义，base64 保证结果只含 URL 安全字符，
/// 可以直接塞进 query string 或日志而不需要再编码。
pub(crate) fn encode_cursor(key: &CursorKey) -> String {
    let json = serde_json::to_vec(key).unwrap_or_default();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(json)
}

/// 解析前端回传的游标；任何畸形输入都报错而不是静默从头开始。
///
/// 静默回退会让「翻到第 3 页突然跳回第 1 页」看起来像数据错乱，
/// 明确报错至少能在界面上说清是游标失效（例如前端存了旧版本的游标）。
pub(crate) fn decode_cursor(raw: &str) -> CmdResult<CursorKey> {
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(raw.trim())
        .map_err(|_| CmdError("分页游标格式无效（base64 解码失败）".into()))?;
    serde_json::from_slice(&bytes).map_err(|_| CmdError("分页游标内容无效（字段缺失或类型不符）".into()))
}

/// 分页上限。1000 已经是一次 IPC 能舒服传完的量；再大就退化成「一次拉全库」，
/// 分页本身失去意义。
const GAME_PAGE_MAX_LIMIT: i64 = 1000;
/// 默认页大小。200 大约是 4K 屏幕一屏半的网格量，首屏之外再拉一页就能覆盖滚动。
const GAME_PAGE_DEFAULT_LIMIT: i64 = 200;

fn clamp_limit(limit: Option<i64>) -> i64 {
    limit
        .filter(|value| *value > 0)
        .unwrap_or(GAME_PAGE_DEFAULT_LIMIT)
        .min(GAME_PAGE_MAX_LIMIT)
}

/// `games_list_page` — 按 `games_list` 的排序游标分页。
///
/// 保留 `games_list` 不动：标签页、`data-store` 首屏和 AI 搜索都还在用它，
/// 换掉它们会同时改变三处的加载时序；分页只服务「库大到一次拉不动」的场景。
#[tauri::command]
pub async fn games_list_page(
    app: AppHandle,
    cursor: Option<String>,
    limit: Option<i64>,
    search: Option<String>,
    status: Option<String>,
    favorite_only: Option<bool>,
    // G3: 翻页时前端已经持有筛选结果总数（首屏 `games_stats.total` 或上一页的
    // `total`），可以把它回传，省掉游标页上重复的 `COUNT(*)`。只接受正整数；
    // 缺省或非法时照旧返回真实 COUNT，所以旧调用方与既有测试的行为不变。
    known_total: Option<i64>,
) -> CmdResult<GamePage> {
    let pool = pool(&app).await?;
    let filters = GamePageFilters {
        search: search.as_deref(),
        status: status.as_deref(),
        favorite_only: favorite_only.unwrap_or(false),
    };
    let cursor = cursor
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    let known_total = known_total.filter(|value| *value >= 0);
    // 只有「带游标 + 已有可信总数 + 没有任何筛选」同时成立时才跳过 COUNT。
    // 筛选条件与总数都掌握在前端 store 手里（它读的是同一组不带筛选的参数），
    // 而带筛选的搜索/筛选页首屏总是一页到位，不需要翻页。
    if cursor.is_some() && known_total.is_some() && filters.is_empty() {
        if let Some(mut page) = query_games_page_inner(
            &pool,
            cursor,
            limit,
            filters,
            known_total,
            false,
        )
        .await?
        {
            if page.total < 0 {
                page.total = known_total.unwrap_or(0);
            }
            return Ok(page);
        }
    }
    query_games_page(
        &pool,
        cursor,
        limit,
        filters.search,
        filters.status,
        filters.favorite_only,
    )
    .await
}

/// `games_list_page` 的过滤参数打包，新增的可选 `known_total` 走另一条入口时
/// 不必再展开成六个位置参数。
#[derive(Clone, Copy)]
struct GamePageFilters<'a> {
    search: Option<&'a str>,
    status: Option<&'a str>,
    favorite_only: bool,
}

impl GamePageFilters<'_> {
    fn is_empty(&self) -> bool {
        self.search.map(str::trim).filter(|s| !s.is_empty()).is_none()
            && self.status.map(str::trim).filter(|s| !s.is_empty()).is_none()
            && !self.favorite_only
    }
}

/// `games_list_page` 的实现，测试直接调它（不需要 `AppHandle`）。
pub(crate) async fn query_games_page(
    pool: &Pool<Sqlite>,
    cursor: Option<&str>,
    limit: Option<i64>,
    search: Option<&str>,
    status: Option<&str>,
    favorite_only: bool,
) -> CmdResult<GamePage> {
    let filters = GamePageFilters {
        search,
        status,
        favorite_only,
    };
    query_games_page_inner(pool, cursor, limit, filters, None, true)
        .await?
        .ok_or_else(|| CmdError("分页查询未产生结果".into()))
}

/// 分页查询本体。
///
/// - `known_total = Some(n)`：调用方已经知道筛选结果总数，跳过 `COUNT(*)`，
///   返回的 `total` 就是 `n`（不随游标变化，语义与真实 COUNT 一致）。
/// - `known_total = None` 且 `count_when_filtered == false`：带筛选时返回
///   `Ok(None)`，由调用方退回完整查询，绝不返回一个猜出来的总数。
async fn query_games_page_inner(
    pool: &Pool<Sqlite>,
    cursor: Option<&str>,
    limit: Option<i64>,
    filters: GamePageFilters<'_>,
    known_total: Option<i64>,
    count_when_filtered: bool,
) -> CmdResult<Option<GamePage>> {
    let limit = clamp_limit(limit);
    let (conditions, binds) = game_filters(filters.search, filters.status, filters.favorite_only)?;
    let cursor_key = cursor
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(decode_cursor)
        .transpose()?;

    // 总数用「不含游标」的条件，这样它一直是整个筛选结果的大小，
    // 而不是「本页之后还剩多少」——界面要显示的是 200 / 3412。
    //
    // G3：只有「有游标 + 无筛选 + 已知总数」才跳过 COUNT。游标页是翻页链路
    // 里最常发生的一次查询，而总行数在这种情形下与首屏完全相同。
    let total = match known_total {
        Some(known) if cursor_key.is_some() && filters.is_empty() => known,
        _ => {
            if !count_when_filtered && !conditions.is_empty() {
                return Ok(None);
            }
            let mut count_sql = String::from("SELECT COUNT(*) FROM games");
            if !conditions.is_empty() {
                count_sql.push_str(" WHERE ");
                count_sql.push_str(&conditions.join(" AND "));
            }
            let mut count_query = sqlx::query_scalar::<_, i64>(&count_sql);
            for bind in &binds {
                count_query = count_query.bind(bind);
            }
            count_query.fetch_one(pool).await?
        }
    };

    let mut page_conditions = conditions.clone();
    if cursor_key.is_some() {
        page_conditions.push(GAME_CURSOR_AFTER);
    }
    let mut sql = String::from(SELECT_GAME_LIST);
    if !page_conditions.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&page_conditions.join(" AND "));
    }
    sql.push_str(GAME_LIST_ORDER_BY);
    // 多取一行只为了判断「还有没有下一页」，比再跑一次 COUNT 便宜，
    // 也避免 limit 与 total 恰好相等时误判成有下一页。
    sql.push_str(" LIMIT ?");

    let mut query = sqlx::query_as::<_, Game>(&sql);
    for bind in binds {
        query = query.bind(bind);
    }
    if let Some(key) = &cursor_key {
        query = query
            .bind(key.manual)
            .bind(key.sort_order)
            .bind(key.title.clone())
            .bind(key.id);
    }
    query = query.bind(limit + 1);

    let mut rows = query.fetch_all(pool).await?;
    let has_more = rows.len() as i64 > limit;
    if has_more {
        rows.truncate(limit as usize);
    }
    let next_cursor = if has_more {
        rows.last().map(|game| encode_cursor(&CursorKey::of(game)))
    } else {
        None
    };

    Ok(Some(GamePage {
        rows,
        next_cursor,
        total,
    }))
}

/// `game_get` — one game plus its tag ids.
#[tauri::command]
pub async fn game_get(app: AppHandle, id: i64) -> CmdResult<GameDetail> {
    let pool = pool(&app).await?;
    let game = fetch_game(&pool, id).await?;
    let tags: Vec<(i64,)> = sqlx::query_as("SELECT tag_id FROM game_tags WHERE game_id = ? ORDER BY tag_id")
        .bind(id)
        .fetch_all(&pool)
        .await?;
    Ok(GameDetail {
        game,
        tags: tags.into_iter().map(|(t,)| t).collect(),
    })
}

/// `game_create` — insert a game and optionally attach tags.
#[tauri::command]
pub async fn game_create(app: AppHandle, input: GameInput) -> CmdResult<Game> {
    let _resources = super::resource_storage::operation_guard()?;
    let mut input = input;
    let pool = pool(&app).await?;
    if let Some(path) = input.cover_path.take() {
        input.cover_path = Some(super::covers::retain_or_original(&app, path).await);
    }
    let game = create_game(&pool, input).await?;
    if game.bangumi_id.is_some() { crate::bangumi_sync::mark_dirty(&app); }
    if game.bangumi_id.is_some() || game.vndb_id.is_some() {
        super::credits::trigger_background_sweep(&app);
    }
    if let Some(path) = &game.cover_path {
        crate::allow_asset_file(&app, path);
    }
    Ok(game)
}

fn install_path_key(path: &str) -> String {
    path.trim()
        .trim_end_matches(['\\', '/'])
        .replace('/', "\\")
        .to_lowercase()
}

async fn create_game(pool: &Pool<Sqlite>, input: GameInput) -> CmdResult<Game> {
    let title = required_string(&input.title, "title")?;
    let install_path = if input.archived {
        input.install_path.trim().to_string()
    } else {
        required_string(&input.install_path, "installPath")?
    };
    let status = match input.status.as_deref() {
        Some(s) => validate_status(s)?,
        None => super::model::STATUS_UNPLAYED.to_string(),
    };
    let rating = validate_rating(input.rating)?;
    let now = now_iso8601();

    let mut tx = begin_write(pool).await?;

    // Windows treats spelling and separator variations as the same folder.
    // Match the scanner's deduplication inside the write transaction too.
    if !install_path.is_empty() {
        let target_key = install_path_key(&install_path);
        if install_path_taken(&mut *tx, None, &install_path, &target_key).await? {
            return Err(CmdError(
                "该游戏目录已导入，请到游戏详情中修改启动程序。".to_string(),
            ));
        }
    }

    let id: i64 = sqlx::query_scalar(
        "INSERT INTO games (title, original_title, developer, release_date, status, rating, \
         favorite, cover_path, description, install_path, exe_path, launch_args, workdir, \
         save_path, play_time_seconds, last_played_at, notes, vndb_id, bangumi_id, twodfan_id, \
         created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, \
         ?16, ?17, ?18, ?19, ?20, ?21, ?21) RETURNING id",
    )
    .bind(&title)
    .bind(optional_string(input.original_title.clone()))
    .bind(optional_string(input.developer.clone()))
    .bind(optional_string(input.release_date.clone()))
    .bind(&status)
    .bind(rating)
    .bind(input.favorite.unwrap_or(0))
    .bind(optional_string(input.cover_path.clone()))
    .bind(optional_string(input.description.clone()))
    .bind(&install_path)
    .bind(optional_string(input.exe_path.clone()))
    .bind(optional_string(input.launch_args.clone()))
    .bind(optional_string(input.workdir.clone()))
    .bind(optional_string(input.save_path.clone()))
    .bind(input.play_time_seconds.unwrap_or(0))
    .bind(optional_string(input.last_played_at.clone()))
    .bind(optional_string(input.notes.clone()))
    .bind(optional_string(input.vndb_id.clone()))
    .bind(optional_string(input.bangumi_id.clone()))
    .bind(optional_string(input.twodfan_id.clone()))
    .bind(&now)
    .fetch_one(&mut *tx)
    .await?;

    for tag_id in &input.tags {
        sqlx::query("INSERT OR IGNORE INTO game_tags (game_id, tag_id) VALUES (?, ?)")
            .bind(id)
            .bind(tag_id)
            .execute(&mut *tx)
            .await?;
    }

    attach_tag_names(&mut tx, id, &input.tag_names).await?;

    if input.archived {
        sqlx::query(
            "INSERT INTO settings (key, value) VALUES (?, 'true') \
             ON CONFLICT(key) DO UPDATE SET value = 'true'",
        )
        .bind(format!("game_archived:{id}"))
        .execute(&mut *tx)
        .await?;
    }

    tx.commit().await?;
    fetch_game(pool, id).await
}

async fn attach_tag_names(
    tx: &mut sqlx::Transaction<'_, Sqlite>,
    game_id: i64,
    names: &[String],
) -> CmdResult<()> {
    for name in names {
        let name = name.trim();
        if name.is_empty() {
            continue;
        }
        // Aliases are resolved before creating anything: 纯爱 typed by the import
        // wizard must land on the tag 純愛 already owns instead of starting a
        // second tag that splits the library's filtering.
        let tag_id = match super::library_order::resolve_tag_id(tx, name).await? {
            Some(id) => id,
            None => sqlx::query_scalar("INSERT INTO tags (name) VALUES (?) RETURNING id")
                .bind(name)
                .fetch_one(&mut **tx)
                .await?,
        };
        sqlx::query("INSERT OR IGNORE INTO game_tags (game_id, tag_id) VALUES (?, ?)")
            .bind(game_id)
            .bind(tag_id)
            .execute(&mut **tx)
            .await?;
    }

    Ok(())
}

/// `game_update` — partial update; omitted fields are left untouched.
#[tauri::command]
pub async fn game_update(app: AppHandle, id: i64, patch: GamePatch) -> CmdResult<Game> {
    let _resources = super::resource_storage::operation_guard()?;
    let affects_sync=patch.status.is_some()||patch.bangumi_id.is_some();
    let affects_credits=patch.vndb_id.is_some()||patch.bangumi_id.is_some();
    let mut patch = patch;
    let pool = pool(&app).await?;
    patch.cover_path = match patch.cover_path {
        Some(Some(path)) => Some(Some(super::covers::retain_or_original(&app, path).await)),
        unchanged => unchanged,
    };
    let game = update_game(&pool, id, patch).await?;
    if affects_sync { crate::bangumi_sync::mark_dirty(&app); }
    if affects_credits && (game.vndb_id.is_some() || game.bangumi_id.is_some()) {
        super::credits::trigger_background_sweep(&app);
    }
    if let Some(path) = &game.cover_path {
        crate::allow_asset_file(&app, path);
    }
    Ok(game)
}

/// SQL-side prefilter for the `install_path` uniqueness check.
///
/// The authoritative comparison is still [`install_path_key`] in Rust (exact
/// same normalisation as before: trim, drop trailing separators, unify to `\`,
/// lowercase). The SQL predicate only narrows the candidate rows and is a
/// guaranteed *superset* of the rows that could match:
/// - printable-ASCII paths are normalised identically by SQLite's ASCII-only
///   `lower()` / `trim()` / `replace()` / `rtrim()`;
/// - any row containing a non-ASCII character is returned as well (byte length
///   differs from character length), and so is every row when the target itself
///   is non-ASCII; those candidates are re-checked in Rust, which covers Unicode
///   whitespace and non-ASCII case folding that SQLite does not do.
///
/// So instead of pulling every stored path into a `Vec<String>` and folding it
/// in Rust, only rows that can possibly collide are materialised.
fn needs_unicode_fallback(s: &str) -> bool {
    s.chars().any(|c| {
        !c.is_ascii()
            && (c.is_whitespace()
                || c.is_uppercase()
                || c.is_lowercase()
                || c.to_lowercase().ne(std::iter::once(c)))
    })
}

async fn install_path_taken(
    conn: &mut sqlx::SqliteConnection,
    exclude_id: Option<i64>,
    target: &str,
    target_key: &str,
) -> CmdResult<bool> {
    let excluded = exclude_id.unwrap_or(i64::MIN);
    // Fast path: exact match uses the UNIQUE index `idx_games_install_path`.
    let exact: Option<i64> = sqlx::query_scalar(
        "SELECT 1 FROM games WHERE install_path = ?1 AND id <> ?2 LIMIT 1",
    )
    .bind(target)
    .bind(excluded)
    .fetch_optional(&mut *conn)
    .await?;
    if exact.is_some() {
        return Ok(true);
    }
    // Only fall back to scanning non-ASCII stored rows when the target itself
    // contains non-ASCII whitespace or cased characters (CJK ideographs/kana
    // have no case folding and are handled accurately by the normalized query).
    let rows: Vec<String> = if needs_unicode_fallback(target) {
        sqlx::query_scalar(
            "SELECT install_path FROM games \
             WHERE id <> ?1 AND install_path <> '' AND ( \
               lower(rtrim(replace(trim(install_path, ' ' || char(9) || char(10) || char(11) || char(12) || char(13)), '/', '\\'), '\\')) \
                 = lower(rtrim(replace(trim(?2, ' ' || char(9) || char(10) || char(11) || char(12) || char(13)), '/', '\\'), '\\')) \
               OR length(CAST(install_path AS BLOB)) <> length(install_path) \
             )",
        )
        .bind(excluded)
        .bind(target)
        .fetch_all(conn)
        .await?
    } else {
        sqlx::query_scalar(
            "SELECT install_path FROM games \
             WHERE id <> ?1 AND install_path <> '' AND \
               lower(rtrim(replace(trim(install_path, ' ' || char(9) || char(10) || char(11) || char(12) || char(13)), '/', '\\'), '\\')) \
                 = lower(rtrim(replace(trim(?2, ' ' || char(9) || char(10) || char(11) || char(12) || char(13)), '/', '\\'), '\\'))",
        )
        .bind(excluded)
        .bind(target)
        .fetch_all(conn)
        .await?
    };
    Ok(rows.iter().any(|path| install_path_key(path) == target_key))
}

async fn update_game(pool: &Pool<Sqlite>, id: i64, patch: GamePatch) -> CmdResult<Game> {
    // Ensure the row exists so we can report a clean "not found".
    fetch_game(pool, id).await?;

    if patch.is_empty() {
        return fetch_game(pool, id).await;
    }

    // --- Fields that need validation are resolved first, in the same order and
    // with the same error messages as the original per-column UPDATEs. ---
    let title: Option<String> = match patch.title.as_deref() {
        Some(title) => Some(required_string(title, "title")?),
        None => None,
    };

    let mut tx = begin_write(pool).await?;

    let install_path: Option<String> = match patch.install_path.as_deref() {
        Some(install_path) => {
            let trimmed = install_path.trim();
            if trimmed.is_empty() {
                let archived: Option<String> =
                    sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
                        .bind(format!("game_archived:{id}"))
                        .fetch_optional(&mut *tx)
                        .await?
                        .flatten();
                if archived.as_deref() != Some("true") {
                    return Err(CmdError("installPath 不能为空".to_string()));
                }
                Some(String::new())
            } else {
                let target_key = install_path_key(trimmed);
                if install_path_taken(&mut *tx, Some(id), trimmed, &target_key).await? {
                    return Err(CmdError("该游戏目录已被另一条游戏记录占用。".to_string()));
                }
                Some(trimmed.to_string())
            }
        }
        None => None,
    };

    let status: Option<String> = match patch.status.as_deref() {
        Some(status) => Some(validate_status(status)?),
        None => None,
    };
    let rating: Option<Option<f64>> = match patch.rating {
        Some(rating) => Some(validate_rating(rating)?),
        None => None,
    };
    if let Some(Some(value)) = patch.last_played_at.as_ref() {
        validate_iso8601(value, "lastPlayedAt")?;
    }

    // G3: all patched columns land in ONE dynamic, fully parameterised UPDATE
    // (previously up to twenty separate `UPDATE games SET col = ? WHERE id = ?`
    // round trips). Column names come from the static literals below; values are
    // always bound through `push_bind`.
    //
    // `Separated::push` inserts the separator between EVERY call, so an
    // assignment must not be split into `push("col = ")` + `push_bind(v)` —
    // that renders `col = , ?` and SQLite rejects it with `near ",": syntax
    // error`. Build the list by hand: `push_column!` writes the comma, the
    // column name and its single bound value together.
    let mut qb: sqlx::QueryBuilder<'_, Sqlite> = sqlx::QueryBuilder::new("UPDATE games SET ");
    let mut first_column = true;
    macro_rules! push_column {
        ($column:literal, $value:expr) => {{
            if !first_column {
                qb.push(", ");
            }
            first_column = false;
            qb.push(concat!($column, " = "));
            qb.push_bind($value);
        }};
    }
    if let Some(value) = title.as_deref() {
        push_column!("title", value.to_string());
    }
    if let Some(value) = install_path.as_deref() {
        push_column!("install_path", value.to_string());
    }
    if let Some(value) = status.as_deref() {
        push_column!("status", value.to_string());
    }
    if let Some(value) = patch.favorite {
        push_column!("favorite", value);
    }
    if let Some(value) = patch.play_time_seconds {
        push_column!("play_time_seconds", value);
    }
    if let Some(value) = rating {
        push_column!("rating", value);
    }

    // Simple nullable columns: Option<Option<T>> distinguishes "absent" from "null".
    macro_rules! push_nullable {
        ($field:expr, $column:literal) => {
            if let Some(value) = $field.as_ref() {
                push_column!($column, value.clone());
            }
        };
    }

    push_nullable!(patch.original_title, "original_title");
    push_nullable!(patch.developer, "developer");
    push_nullable!(patch.release_date, "release_date");
    push_nullable!(patch.cover_path, "cover_path");
    push_nullable!(patch.description, "description");
    push_nullable!(patch.exe_path, "exe_path");
    push_nullable!(patch.launch_args, "launch_args");
    push_nullable!(patch.workdir, "workdir");
    push_nullable!(patch.save_path, "save_path");
    push_nullable!(patch.notes, "notes");
    push_nullable!(patch.vndb_id, "vndb_id");
    push_nullable!(patch.bangumi_id, "bangumi_id");
    push_nullable!(patch.twodfan_id, "twodfan_id");
    push_nullable!(patch.last_played_at, "last_played_at");

    push_column!("updated_at", now_iso8601());
    let _ = first_column;
    qb.push(" WHERE id = ");
    qb.push_bind(id);
    qb.build().execute(&mut *tx).await?;

    if let Some(tags) = patch.tags.as_ref() {
        sqlx::query("DELETE FROM game_tags WHERE game_id = ?")
            .bind(id)
            .execute(&mut *tx)
            .await?;
        for tag_id in tags {
            sqlx::query("INSERT OR IGNORE INTO game_tags (game_id, tag_id) VALUES (?, ?)")
                .bind(id)
                .bind(tag_id)
                .execute(&mut *tx)
                .await?;
        }
    }

    attach_tag_names(&mut tx, id, &patch.tag_names).await?;

    tx.commit().await?;
    fetch_game(pool, id).await
}
fn cleanup_deleted_game_dirs(app: &AppHandle, deleted_ids: &[i64]) {
    if deleted_ids.is_empty() {
        return;
    }
    let Ok(resource_root) = super::resource_storage::root(app) else {
        return;
    };
    let ids = deleted_ids.to_vec();
    tauri::async_runtime::spawn_blocking(move || {
        for id in ids {
            let _ = std::fs::remove_dir_all(resource_root.join("screenshots").join(id.to_string()));
            let _ = std::fs::remove_dir_all(
                resource_root.join("patches").join("backups").join(format!("game_{id}")),
            );
            let _ = std::fs::remove_dir_all(
                resource_root.join("patches").join("snapshots").join(format!("game_{id}")),
            );
        }
    });
}

/// `game_delete` — removes the game; tags/sessions cascade away.
#[tauri::command]
pub async fn game_delete(app: AppHandle, id: i64) -> CmdResult<()> {
    let pool = pool(&app).await?;
    delete_game_by_id(&pool, id).await?;
    cleanup_deleted_game_dirs(&app, &[id]);
    Ok(())
}

async fn delete_game_by_id(pool: &Pool<Sqlite>, id: i64) -> CmdResult<()> {
    let mut tx = begin_write(pool).await?;
    let result = sqlx::query("DELETE FROM games WHERE id = ?")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    if result.rows_affected() == 0 {
        return Err(not_found("game", id));
    }
    sqlx::query("DELETE FROM settings WHERE key = ?")
        .bind(format!("game_archived:{id}"))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// `games_delete` — remove many games in one transaction.
///
/// Exists because the library's multi-select would otherwise issue one IPC call
/// per selected game: a selection of a few hundred becomes a few hundred round
/// trips, and a failure part-way through would leave the library half-deleted
/// with no way to tell where it stopped. One statement inside a transaction is
/// all-or-nothing.
///
/// Unknown ids are reported rather than failing the whole call — the selection
/// can legitimately contain a row another window just removed.
#[tauri::command]
pub async fn games_delete(app: AppHandle, ids: Vec<i64>) -> CmdResult<DeleteGamesResult> {
    let pool = pool(&app).await?;

    let requested = ids.len();
    // De-duplicate so the same id twice cannot inflate the reported count.
    let mut unique: Vec<i64> = ids;
    unique.sort_unstable();
    unique.dedup();

    if unique.is_empty() {
        return Ok(DeleteGamesResult {
            requested,
            deleted: 0,
            missing: Vec::new(),
        });
    }

    let ids_json = serde_json::to_string(&unique)
        .map_err(|e| CmdError(format!("ID 列表序列化失败：{e}")))?;

    let mut tx = begin_write(&pool).await?;
    let deleted_ids: Vec<i64> = sqlx::query_scalar(
        "DELETE FROM games WHERE id IN (SELECT CAST(value AS INTEGER) FROM json_each(?)) RETURNING id",
    )
    .bind(&ids_json)
    .fetch_all(&mut *tx)
    .await?;
    let deleted_set: std::collections::HashSet<i64> = deleted_ids.iter().copied().collect();
    // Keep explicit archived-key cleanup for DBs opened before migration 17 trigger or tests.
    for id in &deleted_ids {
        sqlx::query("DELETE FROM settings WHERE key = ?")
            .bind(format!("game_archived:{id}"))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;

    cleanup_deleted_game_dirs(&app, &deleted_ids);

    let missing: Vec<i64> = unique
        .into_iter()
        .filter(|id| !deleted_set.contains(id))
        .collect();

    Ok(DeleteGamesResult {
        requested,
        deleted: deleted_ids.len(),
        missing,
    })
}

/// `archived_game_ids` — return all game IDs marked as archived.
#[tauri::command]
pub async fn archived_game_ids(app: AppHandle) -> CmdResult<Vec<i64>> {
    let pool = pool(&app).await?;
    let keys: Vec<String> = sqlx::query_scalar(
        "SELECT key FROM settings WHERE key LIKE 'game_archived:%' AND value = 'true'",
    )
    .fetch_all(&pool)
    .await?;
    let mut ids: Vec<i64> = keys
        .into_iter()
        .filter_map(|k| k.strip_prefix("game_archived:")?.parse::<i64>().ok())
        .collect();
    ids.sort_unstable();
    Ok(ids)
}

/// `games_search_note_ids` — return game IDs whose notes match `query`.
#[tauri::command]
pub async fn games_search_note_ids(app: AppHandle, query: String) -> CmdResult<Vec<i64>> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let pool = pool(&app).await?;
    let pattern = format!("%{}%", super::escape_like(trimmed));
    let ids: Vec<i64> = sqlx::query_scalar(
        "SELECT id FROM games WHERE notes IS NOT NULL AND notes LIKE ? ESCAPE '\\' ORDER BY id",
    )
    .bind(pattern)
    .fetch_all(&pool)
    .await?;
    Ok(ids)
}

/// Fast tab badge counts for a single game detail view.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameTabCounts {
    pub patches: i64,
    pub saves: i64,
    pub media: i64,
    pub routes_total: i64,
    pub routes_done: i64,
    pub screenshots: i64,
}

/// `game_tab_counts` — aggregate tab badge counts using SQL counts and metadata-only save check.
#[tauri::command]
pub async fn game_tab_counts(app: AppHandle, game_id: i64) -> CmdResult<GameTabCounts> {
    let pool = pool(&app).await?;
    let row: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT \
           (SELECT COUNT(*) FROM game_patches WHERE game_id = ?1), \
           (SELECT COUNT(*) FROM game_media WHERE game_id = ?1), \
           (SELECT COUNT(*) FROM route_progress WHERE game_id = ?1), \
           (SELECT COUNT(*) FROM route_progress WHERE game_id = ?1 AND achieved_at IS NOT NULL AND achieved_at <> ''), \
           (SELECT COUNT(*) FROM game_screenshots WHERE game_id = ?1)",
    )
    .bind(game_id)
    .fetch_one(&pool)
    .await?;
    let save_dir = super::save_backups::storage_root(&app)
        .await?
        .join(game_id.to_string());
    let saves = tauri::async_runtime::spawn_blocking(move || {
        super::save_backups::count_snapshots(&save_dir)
    })
    .await
    .map_err(|e| CmdError(format!("统计存档数量失败：{e}")))?;
    Ok(GameTabCounts {
        patches: row.0,
        saves,
        media: row.1,
        routes_total: row.2,
        routes_done: row.3,
        screenshots: row.4,
    })
}

/// Outcome of [`games_delete`].
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteGamesResult {
    /// How many ids the caller supplied, before de-duplication.
    pub requested: usize,
    pub deleted: usize,
    /// Ids that matched no row.
    pub missing: Vec<i64>,
}

/// `games_tags_get` — all `game_id -> tag_ids` links in one round trip, so the
/// list view can render tag chips without an N+1 query per game.
#[tauri::command]
pub async fn games_tags_get(app: AppHandle) -> CmdResult<Vec<(i64, i64)>> {
    let pool = pool(&app).await?;
    let rows: Vec<(i64, i64)> =
        sqlx::query_as("SELECT game_id, tag_id FROM game_tags ORDER BY game_id, tag_id")
            .fetch_all(&pool)
            .await?;
    Ok(rows)
}

/// `games_stats` — aggregate counters for the dashboard.
#[tauri::command]
pub async fn games_stats(app: AppHandle) -> CmdResult<GameStats> {
    let pool = pool(&app).await?;
    Ok(collect_game_stats(&pool).await?)
}

/// Aggregate the dashboard counters from ONE `GROUP BY status` scan.
///
/// Previously this was four separate aggregate queries (COUNT(*), COUNT of
/// favourites, SUM of play time, GROUP BY status). `total`, `favorite` and
/// `play_time_seconds` are simple additive sums over the status groups, so one
/// scan produces everything. `by_status` keeps the old shape: only statuses
/// that actually occur, ordered by status (SQLite's BINARY collation, i.e.
/// `ORDER BY status`).
async fn collect_game_stats(pool: &Pool<Sqlite>) -> CmdResult<GameStats> {
    let rows: Vec<(String, i64, i64, i64)> = sqlx::query_as(
        "SELECT status, COUNT(*), \
                COALESCE(SUM(CASE WHEN favorite = 1 THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(play_time_seconds), 0) \
         FROM games GROUP BY status ORDER BY status",
    )
    .fetch_all(pool)
    .await?;

    let mut total: i64 = 0;
    let mut favorite: i64 = 0;
    let mut play_time_seconds: i64 = 0;
    let mut by_status: Vec<(String, i64)> = Vec::with_capacity(rows.len());
    for (status, count, favorites, seconds) in rows {
        total += count;
        favorite += favorites;
        play_time_seconds += seconds;
        by_status.push((status, count));
    }

    Ok(GameStats {
        total,
        favorite,
        play_time_seconds,
        by_status,
    })
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameStats {
    pub total: i64,
    pub favorite: i64,
    pub play_time_seconds: i64,
    pub by_status: Vec<(String, i64)>,
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_pool() -> Pool<Sqlite> {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await.unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&pool).await.unwrap();
        // `SELECT_GAME` reads `twodfan_id`, which migration 5 adds.
        sqlx::raw_sql(include_str!("../../migrations/0005_twodfan_topics.sql"))
            .execute(&pool).await.unwrap();
        // `SELECT_GAME` also reads `sort_order`, which migration 9 adds.
        sqlx::raw_sql(include_str!("../../migrations/0009_library_extras.sql"))
            .execute(&pool).await.unwrap();
        // Archived fileless games rely on the partial unique index from migration 12.
        sqlx::raw_sql(include_str!("../../migrations/0012_archived_no_install_path.sql"))
            .execute(&pool).await.unwrap();
        pool
    }

    fn input(path: &str, tags: Vec<&str>) -> GameInput {
        serde_json::from_value(serde_json::json!({
            "title": "测试游戏", "installPath": path,
            "exePath": format!("{path}\\game.exe"), "tagNames": tags,
        })).unwrap()
    }

    #[tokio::test]
    async fn import_creates_only_accepted_tags_and_reuses_existing_names() {
        let pool = test_pool().await;
        sqlx::query("INSERT INTO tags (name) VALUES ('Story')").execute(&pool).await.unwrap();
        let game = create_game(&pool, input(r"E:\Games\Demo", vec!["Story", "story", "纯爱", "纯爱", " "])).await.unwrap();
        let tags: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM tags JOIN game_tags ON tags.id = game_tags.tag_id WHERE game_id = ? ORDER BY name",
        ).bind(game.id).fetch_all(&pool).await.unwrap();
        assert_eq!(tags, vec!["Story", "纯爱"]);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tags").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 2);
    }

    #[tokio::test]
    async fn import_rejects_same_windows_folder_with_another_exe() {
        let pool = test_pool().await;
        create_game(&pool, input(r"E:\Games\Demo", vec![])).await.unwrap();
        assert!(create_game(&pool, input("e:/games/demo/", vec!["must not be created"])).await.is_err());
        let games: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games").fetch_one(&pool).await.unwrap();
        let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tags").fetch_one(&pool).await.unwrap();
        assert_eq!((games, tags), (1, 0));
    }

    #[tokio::test]
    async fn failed_import_rolls_back_game_and_tags() {
        let pool = test_pool().await;
        let mut draft = input(r"E:\Games\Demo", vec!["new tag"]);
        draft.tags = vec![999];
        assert!(create_game(&pool, draft).await.is_err());
        let games: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games").fetch_one(&pool).await.unwrap();
        let tags: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tags").fetch_one(&pool).await.unwrap();
        assert_eq!((games, tags), (0, 0));
    }

    #[tokio::test]
    async fn ratings_round_to_hundredths_and_read_legacy_integer_rows() {
        let pool = test_pool().await;
        let mut draft = input(r"E:\Games\Decimal", vec![]);
        draft.rating = Some(8.725);
        let game = create_game(&pool, draft).await.unwrap();
        assert_eq!(game.rating, Some(8.73));
        // The existing INTEGER-affinity SQLite column stores fractional values
        // as REAL without rebuilding the table or disturbing foreign keys.
        let storage: String = sqlx::query_scalar("SELECT typeof(rating) FROM games WHERE id = ?")
            .bind(game.id).fetch_one(&pool).await.unwrap();
        assert_eq!(storage, "real");
        sqlx::query("UPDATE games SET rating = 8 WHERE id = ?")
            .bind(game.id).execute(&pool).await.unwrap();
        assert_eq!(fetch_game(&pool, game.id).await.unwrap().rating, Some(8.0));
        sqlx::query("UPDATE games SET rating = 8.725 WHERE id = ?")
            .bind(game.id).execute(&pool).await.unwrap();
        assert_eq!(fetch_game(&pool, game.id).await.unwrap().rating, Some(8.73));
        let patch: GamePatch = serde_json::from_str(r#"{"rating":7.865}"#).unwrap();
        assert_eq!(update_game(&pool, game.id, patch).await.unwrap().rating, Some(7.87));
        for invalid in [f64::NAN, f64::INFINITY, -0.1, 10.01] {
            let patch = GamePatch { rating: Some(Some(invalid)), title: Some("must roll back".into()), ..Default::default() };
            assert!(update_game(&pool, game.id, patch).await.is_err());
            assert_eq!(fetch_game(&pool, game.id).await.unwrap().title, game.title);
        }
        let patch: GamePatch = serde_json::from_str(r#"{"rating":null}"#).unwrap();
        assert_eq!(update_game(&pool, game.id, patch).await.unwrap().rating, None);
    }

    #[tokio::test]
    async fn update_adds_new_tags_and_reuses_names_without_replacing_existing_links() {
        let pool = test_pool().await;
        let game = create_game(&pool, input(r"E:\Games\Demo", vec!["Story"])).await.unwrap();
        let patch: GamePatch = serde_json::from_value(serde_json::json!({
            "tagNames": ["story", " 新标签 ", "新标签", " "]
        })).unwrap();
        assert!(!patch.is_empty());
        update_game(&pool, game.id, patch).await.unwrap();
        let names: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM tags JOIN game_tags ON tags.id = game_tags.tag_id WHERE game_id = ? ORDER BY name",
        ).bind(game.id).fetch_all(&pool).await.unwrap();
        assert_eq!(names, vec!["Story", "新标签"]);
        let patch: GamePatch = serde_json::from_value(serde_json::json!({
            "tags": [], "tagNames": ["新的分类"]
        })).unwrap();
        update_game(&pool, game.id, patch).await.unwrap();
        let names: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM tags JOIN game_tags ON tags.id = game_tags.tag_id WHERE game_id = ?",
        ).bind(game.id).fetch_all(&pool).await.unwrap();
        assert_eq!(names, vec!["新的分类"]);
    }

    #[tokio::test]
    async fn failed_update_rolls_back_new_tags_links_and_game_edits() {
        let pool = test_pool().await;
        let game = create_game(&pool, input(r"E:\Games\Demo", vec!["Story"])).await.unwrap();
        sqlx::raw_sql("CREATE TRIGGER reject_tag BEFORE INSERT ON tags WHEN NEW.name = 'blocked' BEGIN SELECT RAISE(ABORT, 'test failure'); END;")
            .execute(&pool).await.unwrap();
        let patch: GamePatch = serde_json::from_value(serde_json::json!({
            "title": "must roll back", "tags": [], "tagNames": ["new tag", "blocked"]
        })).unwrap();
        assert!(update_game(&pool, game.id, patch).await.is_err());
        assert_eq!(fetch_game(&pool, game.id).await.unwrap().title, game.title);
        let names: Vec<String> = sqlx::query_scalar(
            "SELECT name FROM tags JOIN game_tags ON tags.id = game_tags.tag_id WHERE game_id = ?",
        ).bind(game.id).fetch_all(&pool).await.unwrap();
        assert_eq!(names, vec!["Story"]);
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM tags").fetch_one(&pool).await.unwrap();
        assert_eq!(count, 1);
    }

    #[tokio::test]
    async fn search_matches_tags_and_private_notes() {
        let pool = test_pool().await;
        let mut tagged = input(r"E:\Games\Tagged", vec!["纯爱"]);
        tagged.title = "Alpha".into();
        let tagged = create_game(&pool, tagged).await.unwrap();
        let mut noted = input(r"E:\Games\Noted", vec![]);
        noted.title = "Beta".into();
        let noted = create_game(&pool, noted).await.unwrap();
        let mut plain = input(r"E:\Games\Plain", vec!["NTR"]);
        plain.title = "Gamma".into();
        create_game(&pool, plain).await.unwrap();
        sqlx::query("UPDATE games SET notes = ? WHERE id = ?")
            .bind("纯爱向，朋友推荐")
            .bind(noted.id)
            .execute(&pool).await.unwrap();

        // A word that only exists in a tag and a word that only exists in the
        // private note both hit, and results keep the title ordering.
        let hits = query_games(&pool, Some("纯爱"), None, false).await.unwrap();
        let ids: Vec<i64> = hits.iter().map(|game| game.id).collect();
        assert_eq!(ids, vec![tagged.id, noted.id]);
        // The list projection still omits the note text itself.
        assert!(hits.iter().all(|game| game.notes.is_none()));

        let notes_only = query_games(&pool, Some("朋友推荐"), None, false).await.unwrap();
        let ids: Vec<i64> = notes_only.iter().map(|game| game.id).collect();
        assert_eq!(ids, vec![noted.id]);

        assert!(query_games(&pool, Some("不存在的关键词"), None, false).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn search_escapes_like_wildcards_for_tag_and_note_columns() {
        let pool = test_pool().await;
        let mut draft = input(r"E:\Games\Percent", vec!["100% 达成"]);
        draft.title = "Percent".into();
        let game = create_game(&pool, draft).await.unwrap();
        let mut other = input(r"E:\Games\Other", vec!["plain"]);
        other.title = "Other".into();
        create_game(&pool, other).await.unwrap();

        // `%` is escaped, so it only matches the tag that literally contains one
        // instead of turning every tag into a wildcard match.
        let hits = query_games(&pool, Some("%"), None, false).await.unwrap();
        let ids: Vec<i64> = hits.iter().map(|game| game.id).collect();
        assert_eq!(ids, vec![game.id]);
    }

    #[test]
    fn cursor_round_trips_titles_with_separators_and_unicode() {
        // 标题里出现 `|`、换行和中文都是真实数据，游标必须原样带回。
        for key in [
            CursorKey { manual: 0, sort_order: 0, title: "a|b".into(), id: 7 },
            CursorKey { manual: 1, sort_order: 3, title: "多行\n标题".into(), id: 42 },
            CursorKey { manual: 0, sort_order: 0, title: String::new(), id: 0 },
        ] {
            let encoded = encode_cursor(&key);
            assert_eq!(decode_cursor(&encoded).unwrap(), key);
        }
    }

    #[test]
    fn cursor_rejects_malformed_input_instead_of_restarting() {
        assert!(decode_cursor("not-base64!!").is_err());
        assert!(decode_cursor("").is_err());
        // 合法 base64 但不是游标 JSON。
        let bogus = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b"{\"id\":1}");
        assert!(decode_cursor(&bogus).is_err());
    }

    async fn seed_paged_library(pool: &Pool<Sqlite>) -> Vec<i64> {
        // 混合三种排序来源：手动排序（sort_order>0）、大小写不同的同名标题、
        // 以及纯字母序，覆盖游标最容易出错的地方。
        let mut ids = Vec::new();
        for (index, (title, sort_order)) in [
            ("zeta", 0),
            ("Alpha", 0),
            ("alpha", 0),
            ("Éclair", 0),
            ("beta", 0),
            ("Manual-A", 2),
            ("Manual-B", 1),
            ("gamma", 0),
            ("Delta", 0),
        ]
        .into_iter()
        .enumerate()
        {
            let mut draft = input(&format!(r"E:\Games\Paged{index}"), vec![]);
            draft.title = title.into();
            let game = create_game(pool, draft).await.unwrap();
            sqlx::query("UPDATE games SET sort_order = ? WHERE id = ?")
                .bind(sort_order)
                .bind(game.id)
                .execute(pool)
                .await
                .unwrap();
            ids.push(game.id);
        }
        ids
    }

    #[tokio::test]
    async fn paged_query_matches_full_query_order_across_page_boundaries() {
        let pool = test_pool().await;
        seed_paged_library(&pool).await;

        let full: Vec<i64> = query_games(&pool, None, None, false)
            .await
            .unwrap()
            .iter()
            .map(|game| game.id)
            .collect();

        // 逐页翻完，拼起来必须和全量顺序逐项相等；任何跳行/重复都会在这里露出来。
        for limit in [1_i64, 2, 3, 4, 9, 50] {
            let mut paged = Vec::new();
            let mut cursor: Option<String> = None;
            loop {
                let page = query_games_page(&pool, cursor.as_deref(), Some(limit), None, None, false)
                    .await
                    .unwrap();
                assert_eq!(page.total, full.len() as i64);
                assert!(page.rows.len() as i64 <= limit);
                paged.extend(page.rows.iter().map(|game| game.id));
                match page.next_cursor {
                    Some(next) => cursor = Some(next),
                    None => break,
                }
            }
            assert_eq!(paged, full, "limit={limit} 时翻页顺序与全量不一致");
        }
    }

    #[tokio::test]
    async fn paged_query_reports_last_page_without_cursor() {
        let pool = test_pool().await;
        let ids = seed_paged_library(&pool).await;
        assert_eq!(ids.len(), 9);

        let first = query_games_page(&pool, None, Some(5), None, None, false).await.unwrap();
        assert_eq!(first.rows.len(), 5);
        assert_eq!(first.total, 9);
        assert!(first.next_cursor.is_some());

        let second = query_games_page(&pool, first.next_cursor.as_deref(), Some(5), None, None, false)
            .await
            .unwrap();
        assert_eq!(second.rows.len(), 4);
        // 总数不随游标变化：界面显示的是整个筛选结果的大小。
        assert_eq!(second.total, 9);
        assert!(second.next_cursor.is_none());
    }

    #[tokio::test]
    async fn paged_query_keeps_filters_and_limits_in_range() {
        let pool = test_pool().await;
        seed_paged_library(&pool).await;
        let mut favorite = input(r"E:\Games\Fav", vec![]);
        favorite.title = "Fav".into();
        favorite.favorite = Some(1);
        create_game(&pool, favorite).await.unwrap();

        let page = query_games_page(&pool, None, Some(5000), None, None, true).await.unwrap();
        assert_eq!(page.total, 1);
        // limit 被夹到上限 1000，不会因为前端传了巨大值而退化成全库拉取。
        assert_eq!(page.rows.len(), 1);

        let searched = query_games_page(&pool, None, Some(2), Some("alpha"), None, false).await.unwrap();
        assert_eq!(searched.total, 2);
        assert_eq!(searched.rows.len(), 2);
        assert!(searched.next_cursor.is_none());

        assert!(query_games_page(&pool, None, Some(2), None, Some("not-a-status"), false)
            .await
            .is_err());
    }

    #[tokio::test]
    async fn archived_games_allow_multiple_empty_install_paths_and_mark_archived_atomically() {
        let pool = test_pool().await;
        let first_input: GameInput = serde_json::from_value(serde_json::json!({
            "title": "已通关作品A",
            "installPath": "",
            "exePath": null,
            "status": "completed",
            "archived": true
        }))
        .unwrap();
        let second_input: GameInput = serde_json::from_value(serde_json::json!({
            "title": "已通关作品B",
            "installPath": "   ",
            "exePath": null,
            "archived": true
        }))
        .unwrap();

        let first = create_game(&pool, first_input).await.unwrap();
        let second = create_game(&pool, second_input).await.unwrap();
        assert_eq!(first.install_path, "");
        assert_eq!(first.exe_path, None);
        assert_eq!(first.status, "completed");
        assert_eq!(second.install_path, "");
        assert_eq!(second.exe_path, None);

        for id in [first.id, second.id] {
            let flag: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
                .bind(format!("game_archived:{id}"))
                .fetch_optional(&pool)
                .await
                .unwrap();
            assert_eq!(flag.as_deref(), Some("true"));
        }

        let non_archived: GameInput = serde_json::from_value(serde_json::json!({
            "title": "本地游戏",
            "installPath": ""
        }))
        .unwrap();
        assert!(create_game(&pool, non_archived).await.is_err());
    }

    #[tokio::test]
    async fn failed_archived_import_rolls_back_game_and_archive_flag() {
        let pool = test_pool().await;
        let bad_input: GameInput = serde_json::from_value(serde_json::json!({
            "title": "回滚测试",
            "installPath": "",
            "archived": true,
            "tags": [999]
        }))
        .unwrap();
        assert!(create_game(&pool, bad_input).await.is_err());
        let games: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM games")
            .fetch_one(&pool)
            .await
            .unwrap();
        let archived_settings: i64 =
            sqlx::query_scalar("SELECT COUNT(*) FROM settings WHERE key LIKE 'game_archived:%'")
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!((games, archived_settings), (0, 0));
    }

    #[tokio::test]
    async fn archived_game_update_allows_empty_or_unique_install_path_and_delete_cleans_flag() {
        let pool = test_pool().await;
        let archived_input: GameInput = serde_json::from_value(serde_json::json!({
            "title": "归档作品",
            "installPath": "",
            "archived": true
        }))
        .unwrap();
        let archived = create_game(&pool, archived_input).await.unwrap();
        let local = create_game(&pool, input(r"E:\Games\Occupied", vec![])).await.unwrap();

        // Archived game can keep installPath empty when saving other fields (e.g. savePath).
        let save_only_patch: GamePatch = serde_json::from_value(serde_json::json!({
            "installPath": "",
            "savePath": r"C:\Users\Demo\Savedata"
        }))
        .unwrap();
        let updated = update_game(&pool, archived.id, save_only_patch).await.unwrap();
        assert_eq!(updated.install_path, "");
        assert_eq!(updated.save_path.as_deref(), Some(r"C:\Users\Demo\Savedata"));

        // Non-archived game must still reject empty installPath.
        let non_archived_empty: GamePatch = serde_json::from_value(serde_json::json!({
            "installPath": "   "
        }))
        .unwrap();
        assert!(update_game(&pool, local.id, non_archived_empty).await.is_err());

        // Archived game cannot collide with another game's path, but can claim a free path.
        let collide: GamePatch = serde_json::from_value(serde_json::json!({
            "installPath": "e:/games/occupied/"
        }))
        .unwrap();
        assert!(update_game(&pool, archived.id, collide).await.is_err());

        let free_path: GamePatch = serde_json::from_value(serde_json::json!({
            "installPath": r"E:\Games\Reinstalled"
        }))
        .unwrap();
        let updated = update_game(&pool, archived.id, free_path).await.unwrap();
        assert_eq!(updated.install_path, r"E:\Games\Reinstalled");

        delete_game_by_id(&pool, archived.id).await.unwrap();
        let flag: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE key = ?")
            .bind(format!("game_archived:{}", archived.id))
            .fetch_optional(&pool)
            .await
            .unwrap();
        assert!(flag.is_none());
    }
}

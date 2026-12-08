//! 待玩队列：一份与库排序无关的「接下来玩什么」清单。
//!
//! 为什么单独建表而不是复用 `games.sort_order`：库里的排序是浏览视图（按名称、
//! 按评分…），用户随时会换；待玩顺序是「我打算按这个次序通关」的独立意图，两者
//! 混在一列里会互相覆盖。放在 `backlog_queue` 里，清空队列也不会动到库排序。
//!
//! `position` 是连续的 1..n，每次增删移动都在事务里重排。队列只有几十行，重排
//! 的成本可以忽略，换来的是前端拿到的顺序永远没有空洞，上下移动只需要比较相邻
//! 两个 position。

use super::error::{CmdError, CmdResult};
use super::games::pool;
use serde::Serialize;
use sqlx::{Pool, Sqlite};
use tauri::AppHandle;

/// 队列长度上限。正常使用不会接近这个数，设上限只是防止某个循环调用把表写爆。
const MAX_QUEUE: i64 = 5000;

/// 队列里的一行。
///
/// 刻意不复用 `commands::games::Game`：那个结构体带着安装路径、启动参数、存档
/// 路径等几十个字段，队列列表一个都用不上，整包序列化既慢又会把本机路径泄漏到
/// 不需要它的视图里。这里只给列表渲染真正需要的五个字段。
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct BacklogEntry {
    pub id: i64,
    pub title: String,
    pub cover_path: Option<String>,
    pub status: String,
    pub play_time_seconds: i64,
    pub position: i64,
}

/// 统一的读取语句：队列行 join 回 games 取展示字段，按 position 排序。
const SELECT_QUEUE: &str = "SELECT g.id AS id, g.title AS title, g.cover_path AS cover_path, \
                            g.status AS status, g.play_time_seconds AS play_time_seconds, \
                            b.position AS position \
     FROM backlog_queue b JOIN games g ON g.id = b.game_id \
     ORDER BY b.position ASC, g.id ASC";

async fn read_queue(db: &Pool<Sqlite>) -> CmdResult<Vec<BacklogEntry>> {
    let rows = sqlx::query_as::<_, BacklogEntry>(SELECT_QUEUE)
        .fetch_all(db)
        .await?;
    Ok(rows)
}

/// 把 position 压实成 1..n。
///
/// 必须在同一个事务里和调用方的写入一起提交：中途失败留下重复或空洞的 position
/// 会让下一次 `backlog_move` 的相邻交换算错位置。
async fn renumber(tx: &mut sqlx::Transaction<'_, Sqlite>) -> CmdResult<()> {
    let ids: Vec<i64> = sqlx::query_scalar("SELECT game_id FROM backlog_queue ORDER BY position ASC, game_id ASC")
        .fetch_all(&mut **tx)
        .await?;
    for (index, id) in ids.iter().enumerate() {
        sqlx::query("UPDATE backlog_queue SET position = ? WHERE game_id = ?")
            .bind((index as i64) + 1)
            .bind(id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

/// `backlog_list` — 整个队列，按待玩顺序。
#[tauri::command]
pub async fn backlog_list(app: AppHandle) -> CmdResult<Vec<BacklogEntry>> {
    let db = pool(&app).await?;
    read_queue(&db).await
}

/// 游戏是否存在。
///
/// 抽成函数是为了能被测试直接覆盖：`backlog_add` 需要 `AppHandle`，整条命令测不
/// 了，但这句查询写错（比如误用 `SELECT game_id FROM games`）会让「加入待玩」在
/// 真实库上永远报 `no such column: game_id`，而只写库不读 `games` 的测试完全发
/// 现不了。
async fn game_exists(db: &Pool<Sqlite>, game_id: i64) -> CmdResult<bool> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT id FROM games WHERE id = ?")
        .bind(game_id)
        .fetch_optional(db)
        .await?;
    Ok(exists.is_some())
}

/// `backlog_add` — 把一部游戏排到队尾。
///
/// 幂等：已经在队列里时直接返回当前队列，不报错也不改位置。按钮在列表里可能被
/// 连点，报错会让界面闪一下红字，而「已经在队列里」本来就是用户想要的结果。
#[tauri::command]
pub async fn backlog_add(app: AppHandle, game_id: i64) -> CmdResult<Vec<BacklogEntry>> {
    let db = pool(&app).await?;
    if !game_exists(&db, game_id).await? {
        return Err(super::util::not_found("game", game_id));
    }

    let mut tx = super::util::begin_write(&db).await?;
    let already: Option<i64> = sqlx::query_scalar("SELECT game_id FROM backlog_queue WHERE game_id = ?")
        .bind(game_id)
        .fetch_optional(&mut *tx)
        .await?;
    if already.is_some() {
        tx.rollback().await?;
        return read_queue(&db).await;
    }

    let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM backlog_queue")
        .fetch_one(&mut *tx)
        .await?;
    if count >= MAX_QUEUE {
        return Err(CmdError("待玩队列已满".into()));
    }

    // Renumber before inserting, not just after removals. Deleting a queued game
    // goes through `ON DELETE CASCADE` and never reaches `backlog_remove`, so the
    // table can hold positions like 1, 3 and `COUNT(*) + 1` would then insert a
    // second 3 — two rows sharing a position, ordered only by the id fallback.
    renumber(&mut tx).await?;
    sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, ?, ?)")
        .bind(game_id)
        .bind(count + 1)
        .bind(super::util::now_iso8601())
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    read_queue(&db).await
}

/// `backlog_remove` — 从队列里移除一部游戏。
///
/// 移除后立刻重排，否则下次插入会用 `COUNT(*) + 1` 撞上已有的 position。
/// 不在队列里时同样返回当前队列（幂等），只有游戏 id 根本不存在才报错。
#[tauri::command]
pub async fn backlog_remove(app: AppHandle, game_id: i64) -> CmdResult<Vec<BacklogEntry>> {
    let db = pool(&app).await?;
    let mut tx = super::util::begin_write(&db).await?;
    sqlx::query("DELETE FROM backlog_queue WHERE game_id = ?")
        .bind(game_id)
        .execute(&mut *tx)
        .await?;
    renumber(&mut tx).await?;
    tx.commit().await?;
    read_queue(&db).await
}

/// `backlog_move` — 把一部游戏上移或下移 `delta` 位。
///
/// `delta` 只接受 -1 / 1：队列是逐格移动的列表，一次跳多格和连点几次没有区别，
/// 限制成 ±1 可以省掉「目标越界时到底夹到边界还是不动」的歧义。越界时原地不动，
/// 仍然返回最新队列，前端不必区分「成功」和「已经在顶部」。
#[tauri::command]
pub async fn backlog_move(app: AppHandle, game_id: i64, delta: i64) -> CmdResult<Vec<BacklogEntry>> {
    if delta != 1 && delta != -1 {
        return Err(CmdError("每次只能上移或下移一位".into()));
    }
    let db = pool(&app).await?;
    let mut tx = super::util::begin_write(&db).await?;
    let ids: Vec<i64> = sqlx::query_scalar("SELECT game_id FROM backlog_queue ORDER BY position ASC, game_id ASC")
        .fetch_all(&mut *tx)
        .await?;
    let Some(index) = ids.iter().position(|id| *id == game_id) else {
        tx.rollback().await?;
        return Err(super::util::not_found("backlog entry", game_id));
    };
    let target = index as i64 + delta;
    if target < 0 || target >= ids.len() as i64 {
        tx.rollback().await?;
        return read_queue(&db).await;
    }
    let target = target as usize;
    // 交换后再整体重排，比直接改两个 position 更稳：历史数据里如果有重复
    // position（早期版本或手工改库），只交换两行会交换出一个新的重复。
    let mut order = ids;
    order.swap(index, target);
    for (position, id) in order.iter().enumerate() {
        sqlx::query("UPDATE backlog_queue SET position = ? WHERE game_id = ?")
            .bind((position as i64) + 1)
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    read_queue(&db).await
}

/// `backlog_clear` — 清空队列。
///
/// 返回空数组而不是 `()`：前端拿到结果就能直接替换本地状态，不必再拉一次。
#[tauri::command]
pub async fn backlog_clear(app: AppHandle) -> CmdResult<Vec<BacklogEntry>> {
    let db = pool(&app).await?;
    sqlx::query("DELETE FROM backlog_queue").execute(&db).await?;
    Ok(Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn test_pool() -> Pool<Sqlite> {
        let pool = sqlx::sqlite::SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0001_init.sql"))
            .execute(&pool)
            .await
            .unwrap();
        sqlx::raw_sql(include_str!("../../migrations/0010_backlog.sql"))
            .execute(&pool)
            .await
            .unwrap();
        pool
    }

    async fn add_game(pool: &Pool<Sqlite>, title: &str, path: &str) -> i64 {
        sqlx::query_scalar(
            "INSERT INTO games (title, install_path, created_at, updated_at) \
             VALUES (?, ?, 'now', 'now') RETURNING id",
        )
        .bind(title)
        .bind(path)
        .fetch_one(pool)
        .await
        .unwrap()
    }

    async fn queue_ids(pool: &Pool<Sqlite>) -> Vec<i64> {
        sqlx::query_scalar("SELECT game_id FROM backlog_queue ORDER BY position ASC")
            .fetch_all(pool)
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn game_exists_checks_the_games_table_not_the_queue() {
        // 这条守护的是「列名写错」而不是「逻辑写错」：`games` 表里没有 `game_id`
        // 列（那是 `backlog_queue` 的），写错时 sqlite 报 `no such column:
        // game_id`，命令在真实库上永远失败。只往 `backlog_queue` 里插数据、不读
        // `games` 的测试发现不了这种错误。
        let pool = test_pool().await;
        let a = add_game(&pool, "A", "E:\\A").await;
        assert!(game_exists(&pool, a).await.unwrap());
        assert!(!game_exists(&pool, a + 1).await.unwrap());
        pool.close().await;
    }

    #[tokio::test]
    async fn queue_rejects_duplicate_game_ids() {
        let pool = test_pool().await;
        let game = add_game(&pool, "A", "E:\\A").await;
        sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, 1, 'now')")
            .bind(game)
            .execute(&pool)
            .await
            .unwrap();
        let again = sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, 2, 'now')")
            .bind(game)
            .execute(&pool)
            .await;
        assert!(again.is_err());
        pool.close().await;
    }

    #[tokio::test]
    async fn deleting_a_game_cascades_out_of_the_queue() {
        let pool = test_pool().await;
        let game = add_game(&pool, "A", "E:\\A").await;
        sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, 1, 'now')")
            .bind(game)
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query("DELETE FROM games WHERE id = ?")
            .bind(game)
            .execute(&pool)
            .await
            .unwrap();
        assert!(queue_ids(&pool).await.is_empty());
        pool.close().await;
    }

    #[tokio::test]
    async fn renumber_compacts_gaps_into_one_based_positions() {
        let pool = test_pool().await;
        let a = add_game(&pool, "A", "E:\\A").await;
        let b = add_game(&pool, "B", "E:\\B").await;
        let c = add_game(&pool, "C", "E:\\C").await;
        for (game, position) in [(a, 1), (b, 7), (c, 12)] {
            sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, ?, 'now')")
                .bind(game)
                .bind(position)
                .execute(&pool)
                .await
                .unwrap();
        }
        let mut tx = pool.begin().await.unwrap();
        renumber(&mut tx).await.unwrap();
        tx.commit().await.unwrap();
        let positions: Vec<i64> = sqlx::query_scalar("SELECT position FROM backlog_queue ORDER BY position")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(positions, vec![1, 2, 3]);
        pool.close().await;
    }

    #[tokio::test]
    async fn appending_after_a_cascade_does_not_reuse_a_position() {
        let pool = test_pool().await;
        let a = add_game(&pool, "A", "E:\\A").await;
        let b = add_game(&pool, "B", "E:\\B").await;
        let c = add_game(&pool, "C", "E:\\C").await;
        let d = add_game(&pool, "D", "E:\\D").await;
        for (game, position) in [(a, 1), (b, 2), (c, 3)] {
            sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, ?, 'now')")
                .bind(game)
                .bind(position)
                .execute(&pool)
                .await
                .unwrap();
        }
        // Deleting a queued game goes through the cascade, leaving a gap at 2.
        sqlx::query("DELETE FROM games WHERE id = ?")
            .bind(b)
            .execute(&pool)
            .await
            .unwrap();

        // The same sequence `backlog_add` runs: count, renumber, insert count+1.
        let mut tx = pool.begin().await.unwrap();
        let count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM backlog_queue")
            .fetch_one(&mut *tx)
            .await
            .unwrap();
        renumber(&mut tx).await.unwrap();
        sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, ?, 'now')")
            .bind(d)
            .bind(count + 1)
            .execute(&mut *tx)
            .await
            .unwrap();
        tx.commit().await.unwrap();

        let positions: Vec<i64> = sqlx::query_scalar("SELECT position FROM backlog_queue ORDER BY position")
            .fetch_all(&pool)
            .await
            .unwrap();
        assert_eq!(positions, vec![1, 2, 3], "no duplicate position after the gap");
        assert_eq!(queue_ids(&pool).await, vec![a, c, d]);
        pool.close().await;
    }

    #[tokio::test]
    async fn read_queue_joins_game_fields_in_position_order() {
        let pool = test_pool().await;
        let a = add_game(&pool, "A", "E:\\A").await;
        let b = add_game(&pool, "B", "E:\\B").await;
        sqlx::query("UPDATE games SET status = 'playing', play_time_seconds = 90 WHERE id = ?")
            .bind(b)
            .execute(&pool)
            .await
            .unwrap();
        for (game, position) in [(b, 1), (a, 2)] {
            sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, ?, 'now')")
                .bind(game)
                .bind(position)
                .execute(&pool)
                .await
                .unwrap();
        }
        let rows = read_queue(&pool).await.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].title, "B");
        assert_eq!(rows[0].position, 1);
        assert_eq!(rows[0].status, "playing");
        assert_eq!(rows[0].play_time_seconds, 90);
        assert_eq!(rows[1].title, "A");
        pool.close().await;
    }

    #[tokio::test]
    async fn swapping_neighbours_rewrites_positions_but_keeps_membership() {
        let pool = test_pool().await;
        let a = add_game(&pool, "A", "E:\\A").await;
        let b = add_game(&pool, "B", "E:\\B").await;
        for (game, position) in [(a, 1), (b, 2)] {
            sqlx::query("INSERT INTO backlog_queue (game_id, position, added_at) VALUES (?, ?, 'now')")
                .bind(game)
                .bind(position)
                .execute(&pool)
                .await
                .unwrap();
        }
        let mut ids = queue_ids(&pool).await;
        ids.swap(0, 1);
        let mut tx = pool.begin().await.unwrap();
        for (position, id) in ids.iter().enumerate() {
            sqlx::query("UPDATE backlog_queue SET position = ? WHERE game_id = ?")
                .bind((position as i64) + 1)
                .bind(id)
                .execute(&mut *tx)
                .await
                .unwrap();
        }
        tx.commit().await.unwrap();
        assert_eq!(queue_ids(&pool).await, vec![b, a]);
        pool.close().await;
    }
}

//! 「设置 → 反馈」的服务端提交链路。
//!
//! 与举报（`friends_report`）的区别在于**没有举报对象**：这里上报的是客户端
//! 自己的问题，所以身份完全来自会话（服务端 `friends_private.actor()`），
//! 客户端不上报账号信息。附带的环境快照由本模块生成，前端只能决定「带不带
//! 日志」，避免把任意 JSON 塞进服务端的 `context` 列。
//!
//! 日志片段走 `logging::export_text()`：那份文本在写入和渲染时都已经过
//! `redact()`，token、密码、URL 内嵌账号不会离开本机。这里只做长度截断——
//! 保留**最新的**若干字符，因为排查问题时最近的记录才有意义。

use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use super::runtime::{self, FriendsState};
use crate::commands::error::{CmdError, CmdResult};

/// 服务端 `koipage_submit_feedback` 的校验上限，这里先挡一遍，
/// 免得几千字的描述白跑一趟网络。
const MAX_DETAIL_CHARS: usize = 4000;
/// 迁移里 `char_length(ctx->>'logExcerpt') > 60000` 即判为非法。
const MAX_LOG_CHARS: usize = 60_000;
const MAX_LOCALE_CHARS: usize = 32;

/// 只保留字符串末尾 `limit` 个字符（按字符而不是字节切，中文不会被截成乱码）。
fn tail(text: &str, limit: usize) -> String {
    let count = text.chars().count();
    if count <= limit {
        return text.to_string();
    }
    text.chars().skip(count - limit).collect()
}

pub async fn submit(
    app: &AppHandle,
    category: String,
    detail: String,
    include_logs: bool,
    locale: Option<String>,
) -> CmdResult<Value> {
    if !["bug", "idea", "other"].contains(&category.as_str()) {
        return Err(CmdError("FRIENDS_INPUT: 反馈类别无效".into()));
    }
    let detail = detail.trim();
    let length = detail.chars().count();
    if length == 0 {
        return Err(CmdError("FRIENDS_INPUT: 请填写问题描述".into()));
    }
    if length > MAX_DETAIL_CHARS {
        return Err(CmdError(format!(
            "FRIENDS_INPUT: 问题描述最多 {MAX_DETAIL_CHARS} 字，当前 {length} 字"
        )));
    }

    let log_excerpt = if include_logs {
        // 读日志失败不该让整条反馈发不出去：附不上就当作没有日志。
        crate::logging::export_text()
            .map(|text| tail(&text, MAX_LOG_CHARS))
            .unwrap_or_default()
    } else {
        String::new()
    };
    let locale = locale
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_LOCALE_CHARS)
        .collect::<String>();

    let context = json!({
        "appVersion": env!("CARGO_PKG_VERSION"),
        "platform": format!("{} {}", std::env::consts::OS, std::env::consts::ARCH),
        "locale": locale,
        "logExcerpt": log_excerpt,
        "submittedAt": crate::commands::util::now_iso8601(),
    });

    // 没有登录会话时 `rpc` 直接返回 FRIENDS_SESSION，前端据此提示先登录。
    runtime::ensure(app).await;
    let state = app.state::<FriendsState>();
    let mut inner = state.inner.lock().await;
    runtime::rpc(
        &mut inner,
        "koipage_submit_feedback",
        json!({
            "p_category": category,
            "p_detail": detail,
            "p_context": context,
        }),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_keeps_the_newest_characters_without_splitting_one() {
        let text = "日志一\n日志二\n日志三";
        assert_eq!(tail(text, 3), "日志三");
        assert_eq!(tail(text, 100), text);
        // 截断点落在多字节字符中间时也必须切在字符边界上。
        assert_eq!(tail("中文日志", 2), "日志");
    }
}

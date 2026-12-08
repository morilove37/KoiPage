//! Incremental parsing for `stream: true` chat completions.
//!
//! The panel shows text as it arrives instead of waiting for the whole reply.
//! Everything here is pure so the framing rules can be tested without a server:
//! the caller feeds raw SSE `data:` payloads in, and gets text deltas out.

use serde_json::{json, Value};
use std::collections::BTreeMap;

use super::err;
use crate::commands::error::{CmdError, CmdResult};

/// One tool call being assembled across chunks.
#[derive(Default, Debug)]
struct CallPart {
    id: String,
    name: String,
    arguments: String,
}

/// Everything a stream has produced so far.
#[derive(Default, Debug)]
pub(super) struct StreamState {
    content: String,
    calls: BTreeMap<u64, CallPart>,
    usage: Option<Value>,
    finish: Option<String>,
}

impl StreamState {
    #[cfg(test)]
    pub(super) fn content(&self) -> &str {
        &self.content
    }
}

/// Apply one SSE `data:` payload; returns the text it added.
///
/// `[DONE]` is the caller's business — it never reaches this function.
pub(super) fn apply_chunk(state: &mut StreamState, data: &str) -> CmdResult<Option<String>> {
    let value: Value = serde_json::from_str(data).map_err(|_| err("AI 流式回复格式不兼容"))?;
    if let Some(error) = value.get("error") {
        let detail = error
            .get("message")
            .and_then(Value::as_str)
            .or_else(|| error.as_str())
            .unwrap_or("未知错误");
        return Err(CmdError(format!("AI 接口返回错误：{detail}")));
    }
    if let Some(usage) = value.get("usage").filter(|usage| usage.is_object()) {
        state.usage = Some(usage.clone());
    }
    let Some(choice) = value
        .get("choices")
        .and_then(Value::as_array)
        .and_then(|choices| choices.first())
    else {
        return Ok(None);
    };
    if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
        state.finish = Some(reason.to_owned());
    }
    let Some(delta) = choice.get("delta") else {
        return Ok(None);
    };
    if let Some(calls) = delta.get("tool_calls").and_then(Value::as_array) {
        for call in calls {
            let index = call.get("index").and_then(Value::as_u64).unwrap_or(0);
            let part = state.calls.entry(index).or_default();
            // `id` and `name` arrive whole in the first chunk that carries them,
            // while `arguments` is genuinely streamed piece by piece. Appending
            // all three would turn a server that repeats the full id on every
            // chunk into `call_1call_1`, which the next request then sends back
            // as an unknown tool call id and gets a 400 for.
            if let Some(id) = call.get("id").and_then(Value::as_str) {
                if part.id.is_empty() && !id.is_empty() {
                    part.id.push_str(id);
                }
            }
            if let Some(function) = call.get("function") {
                if let Some(name) = function.get("name").and_then(Value::as_str) {
                    if part.name.is_empty() && !name.is_empty() {
                        part.name.push_str(name);
                    }
                }
                if let Some(arguments) = function.get("arguments").and_then(Value::as_str) {
                    part.arguments.push_str(arguments);
                }
            }
        }
    }
    match delta.get("content").and_then(Value::as_str) {
        Some(text) if !text.is_empty() => {
            state.content.push_str(text);
            Ok(Some(text.to_owned()))
        }
        _ => Ok(None),
    }
}

/// The finished assistant message, in the same shape the non-streaming path returns.
pub(super) fn finish(state: StreamState) -> CmdResult<Value> {
    if matches!(state.finish.as_deref(), Some("length" | "content_filter")) {
        return Err(err("模型回复被截断或拦截，已停止操作"));
    }
    let mut message = json!({
        "role": "assistant",
        "content": if state.content.is_empty() { Value::Null } else { json!(state.content) },
    });
    if !state.calls.is_empty() {
        let mut calls = Vec::with_capacity(state.calls.len());
        for (_, part) in state.calls {
            if part.id.is_empty() || part.name.is_empty() {
                return Err(err("工具调用格式无效或 ID 重复"));
            }
            calls.push(json!({
                "id": part.id,
                "type": "function",
                "function": { "name": part.name, "arguments": part.arguments },
            }));
        }
        message["tool_calls"] = json!(calls);
    }
    if let Some(usage) = state.usage {
        // Reuse the non-streaming normaliser so the panel sees one shape.
        if let Some(usage) = super::normalize_usage(&json!({ "usage": usage })) {
            message["usage"] = usage;
        }
    }
    Ok(message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn chunk(data: &str) -> CmdResult<Option<String>> {
        let mut state = StreamState::default();
        apply_chunk(&mut state, data)
    }

    #[test]
    fn text_deltas_accumulate_in_order() {
        let mut state = StreamState::default();
        apply_chunk(
            &mut state,
            r#"{"choices":[{"delta":{"content":"你"}}]}"#,
        )
        .unwrap();
        apply_chunk(
            &mut state,
            r#"{"choices":[{"delta":{"content":"好"}}]}"#,
        )
        .unwrap();
        assert_eq!(state.content(), "你好");
        let message = finish(state).unwrap();
        assert_eq!(message["content"], "你好");
        assert!(message.get("tool_calls").is_none());
    }

    #[test]
    fn tool_call_fragments_are_joined_by_index() {
        let mut state = StreamState::default();
        apply_chunk(&mut state, r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"list_games","arguments":"{\"sea"}}]}}]}"#).unwrap();
        apply_chunk(&mut state, r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"rch\":\"cl\"}"}}]}}]}"#).unwrap();
        let message = finish(state).unwrap();
        assert_eq!(message["tool_calls"][0]["id"], "call_1");
        assert_eq!(message["tool_calls"][0]["function"]["name"], "list_games");
        assert_eq!(
            message["tool_calls"][0]["function"]["arguments"],
            r#"{"search":"cl"}"#
        );
        assert_eq!(message["content"], Value::Null);
    }

    #[test]
    fn a_truncated_reply_is_an_error() {
        let mut state = StreamState::default();
        apply_chunk(&mut state, r#"{"choices":[{"delta":{"content":"a"},"finish_reason":"length"}]}"#).unwrap();
        assert!(finish(state).is_err());
    }

    #[test]
    fn provider_errors_surface_instead_of_a_silent_empty_reply() {
        let result = chunk(r#"{"error":{"message":"model not found"}}"#);
        assert!(result.is_err());
    }

    #[test]
    fn usage_only_frames_do_not_add_text() {
        let mut state = StreamState::default();
        let delta = apply_chunk(&mut state, r#"{"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}"#).unwrap();
        assert_eq!(delta, None);
        let message = finish(state).unwrap();
        assert_eq!(message["usage"]["totalTokens"], 7);
    }
}

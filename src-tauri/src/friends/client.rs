use super::model::{Config, Tokens, now};
use crate::commands::error::{CmdError, CmdResult};
use reqwest::{Client, Method};
use serde_json::{Value, json};
use std::time::Duration;

pub struct Api {
    http: Client,
    config: Config,
}
fn retryable_query(method: &Method, path: &str) -> bool {
    (*method == Method::GET && path == "/auth/v1/user")
        || (*method == Method::POST && matches!(path,
            "/rest/v1/rpc/koipage_snapshot" | "/rest/v1/rpc/koipage_search_users"
            | "/rest/v1/rpc/koipage_friend_profile" | "/rest/v1/rpc/koipage_friend_history"
            | "/rest/v1/rpc/koipage_friend_history_covers"))
}
impl Api {
    pub fn new(config: &Config) -> CmdResult<Self> {
        // The default server is contacted directly (no proxy); a custom server
        // keeps reqwest's standard environment proxy behaviour. Both share one
        // pooled client that is rebuilt when the app proxy changes.
        let profile = if config.server_url.trim_end_matches('/') == Config::default().server_url {
            crate::net::proxy::Profile::FriendsDirect
        } else {
            crate::net::proxy::Profile::FriendsCustom
        };
        let http = crate::net::proxy::shared(profile)
            .map_err(|_| CmdError("FRIENDS_NETWORK: 无法建立连接".into()))?;
        Ok(Self {
            config: config.clone(),
            http,
        })
    }
    pub async fn request(
        &self,
        method: Method,
        path: &str,
        token: Option<&str>,
        body: Value,
    ) -> CmdResult<Value> {
        let may_retry = retryable_query(&method, path);
        let mut request = self
            .http
            .request(method, format!("{}{path}", self.config.server_url))
            .header("apikey", &self.config.public_key)
            .header("Content-Type", "application/json")
            .header("X-Koipage-Policy", super::consent::version());
        if let Some(token) = token {
            request = request.bearer_auth(token);
        }
        let request = request.json(&body);
        let retry = if may_retry { request.try_clone() } else { None };
        let result = request.send().await;
        let mut response = match (result, retry) {
            (Err(error), Some(retry)) if error.is_connect() || error.is_timeout() => {
                tokio::time::sleep(Duration::from_millis(350)).await;
                retry.send().await
            }
            (Ok(response), Some(retry)) if matches!(response.status().as_u16(), 502 | 503 | 504) => {
                drop(response);
                tokio::time::sleep(Duration::from_millis(350)).await;
                retry.send().await
            }
            (result, _) => result,
        }
            .map_err(|_| CmdError("FRIENDS_NETWORK: 无法连接好友服务，请稍后重试".into()))?;
        let status = response.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| CmdError("FRIENDS_NETWORK: 服务响应中断".into()))?
        {
            if bytes.len() + chunk.len() > 524288 {
                return Err(CmdError("FRIENDS_PROTOCOL: 服务响应过大".into()));
            }
            bytes.extend_from_slice(&chunk);
        }
        let value = serde_json::from_slice::<Value>(&bytes).unwrap_or(Value::Null);
        if status.as_u16() == 428
            && path == "/functions/v1/friends-email-send-code"
            && value["code"] == "FRIENDS_TURNSTILE_REQUIRED"
        {
            return Ok(json!({"verificationRequired": true}));
        }
        if !status.is_success() {
            return Err(response_error(status.as_u16(), &value));
        }
        if value.is_null() && status.as_u16() != 204 {
            return Err(CmdError("FRIENDS_PROTOCOL: 服务响应格式无效".into()));
        }
        Ok(value)
    }
    pub async fn rpc(&self, name: &str, token: &str, body: Value) -> CmdResult<Value> {
        let value = self
            .request(
                Method::POST,
                &format!("/rest/v1/rpc/{name}"),
                Some(token),
                body,
            )
            .await?;
        if let Some(code) = value["error"].as_str() {
            return Err(response_error(400, &json!({"message":code})));
        }
        Ok(value)
    }
    pub async fn password_login(&self, identifier: &str, password: &str) -> CmdResult<Tokens> {
        let email = if identifier.contains('@') {
            identifier.to_string()
        } else {
            format!("{identifier}@accounts.koipage.invalid")
        };
        let value = self
            .request(
                Method::POST,
                "/auth/v1/token?grant_type=password",
                None,
                json!({"email":email,"password":password}),
            )
            .await?;
        parse_tokens(value)
    }
    pub async fn refresh(&self, refresh: &str) -> CmdResult<Tokens> {
        parse_tokens(
            self.request(
                Method::POST,
                "/auth/v1/token?grant_type=refresh_token",
                None,
                json!({"refresh_token":refresh}),
            )
            .await?,
        )
    }
    /// Delete the Auth user through the Edge Function, which holds the service key.
    pub async fn delete_account(&self, token: &str, receipt: &str, email_code: Option<&str>) -> CmdResult<Value> {
        let value = self.request(
            Method::POST,
            "/functions/v1/friends-delete-account",
            Some(token),
            json!({"receipt":receipt,"emailCode":email_code}),
        )
        .await?;
        if value["ok"] != true || value["authDeleted"] != true {
            return Err(CmdError("FRIENDS_DELETION_PENDING: 注销结果尚未确认，请重试。".into()));
        }
        Ok(value)
    }
}
pub fn parse_tokens(value: Value) -> CmdResult<Tokens> {
    let access = value["access_token"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() < 4096);
    let refresh = value["refresh_token"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() < 512);
    match (access, refresh) {
        (Some(a), Some(r)) => Ok(Tokens {
            access_token: a.into(),
            refresh_token: r.into(),
            expires_at: now()
                + value["expires_in"]
                    .as_i64()
                    .unwrap_or(3600)
                    .clamp(60, 86400),
        }),
        _ => Err(CmdError(
            "FRIENDS_PROTOCOL: 未取得有效登录会话，请确认已关闭邮箱验证".into(),
        )),
    }
}
fn response_error(status: u16, value: &Value) -> CmdError {
    let message = value["message"].as_str().unwrap_or("");
    let auth_code = value["error_code"]
        .as_str()
        .or_else(|| value["code"].as_str())
        .unwrap_or("");
    let terminal = matches!(
        auth_code,
        "refresh_token_not_found"
            | "refresh_token_already_used"
            | "session_not_found"
            | "session_expired"
            | "user_banned"
            | "bad_jwt"
    );
    let (kind, summary) = if terminal || message.contains("FRIENDS_SESSION") {
        ("SESSION", "登录已失效或账号已在另一端登录，请重新登录")
    } else if auth_code == "FRIENDS_IP_BANNED" || message.contains("FRIENDS_IP_BANNED") {
        ("IP_BANNED", "当前网络已被禁止注册或使用好友服务，请联系管理员")
    } else if auth_code == "FRIENDS_LIBRARY_BANNED" || message.contains("FRIENDS_LIBRARY_BANNED") {
        ("LIBRARY_BANNED", "该账号的游戏库已被管理员关闭或封禁")
    } else if auth_code == "FRIENDS_LIBRARY_CLOSED" || message.contains("FRIENDS_LIBRARY_CLOSED") {
        ("LIBRARY_CLOSED", "该账号的公开游戏库已被管理员强制关闭，请联系管理员处理")
    } else if message.contains("FRIENDS_GAME_BLOCKED") {
        ("GAME_BLOCKED", "该作品已被服务端限制公开，无法分享给好友")
    } else if message.contains("FRIENDS_CUSTOM_GAME") {
        ("CUSTOM_GAME", "自定义游戏或自定义封面作品不支持分享给好友")
    } else if message.contains("FRIENDS_INTERACT_DISABLED") {
        ("INTERACT_DISABLED", "对方已关闭接收好友推游与短句提醒")
    } else if message.contains("FRIENDS_UPGRADE_REQUIRED") {
        ("UPGRADE_REQUIRED", "请更新客户端后使用账号注销服务")
    } else if auth_code == "FRIENDS_UPDATE_REQUIRED" {
        ("UPDATE_REQUIRED", "客户端与服务端版本尚未同步，请重新编译开发版；已安装版请更新后重试")
    } else if auth_code == "FRIENDS_CONSENT_REQUIRED" {
        ("CONSENT_REQUIRED", "请先阅读并同意当前版本的服务协议、隐私政策和出境告知；旧版客户端请更新后注册")
    } else if auth_code == "FRIENDS_EMAIL_REQUIRED" {
        ("EMAIL_REQUIRED", "请填写邮箱并完成验证码校验后再继续")
    } else if auth_code == "FRIENDS_EMAIL_TAKEN" {
        ("EMAIL_TAKEN", "该邮箱已被其他账号绑定")
    } else if auth_code == "FRIENDS_EMAIL_ALREADY_BOUND" {
        ("EMAIL_ALREADY_BOUND", "当前账号已绑定邮箱，请使用换绑功能")
    } else if auth_code == "FRIENDS_EMAIL_SAME" {
        ("EMAIL_SAME", "新邮箱不能与当前绑定邮箱相同")
    } else if auth_code == "FRIENDS_EMAIL_CODE_INVALID" {
        ("EMAIL_CODE_INVALID", "邮箱验证码无效或已过期，请重新获取")
    } else if auth_code == "FRIENDS_EMAIL_UNAVAILABLE" {
        ("EMAIL_UNAVAILABLE", "邮件验证码服务暂时不可用，请稍后重试")
    } else if auth_code == "FRIENDS_PASSWORD_INVALID" {
        ("PASSWORD_INVALID", "当前密码不正确，请检查后重试")
    } else if auth_code == "FRIENDS_USERNAME_TAKEN" {
        ("USERNAME_TAKEN", "该用户名已被注册，请更换用户名")
    } else if auth_code == "FRIENDS_IP_LIMIT" {
        ("IP_LIMIT", "当前公网 IP 注册数量已达上限（最多 5 个账号）")
    } else if auth_code == "FRIENDS_IP_REGISTERED" {
        ("IP_REGISTERED", "当前公网 IP 已注册过账号，同一网络可能共用名额，请使用已有账号登录")
    } else if message.contains("FRIENDS_INVITE") {
        ("INVITE", "注册证明无效或已过期，请返回注册页重新提交")
    } else if message.contains("FRIENDS_CAPACITY") {
        ("CAPACITY", "服务容量已满，请稍后重试")
    } else if message.contains("FRIENDS_RATE") || status == 429 {
        ("RATE", "操作过于频繁，请稍后重试")
    } else if message.contains("FRIENDS_UNAVAILABLE") {
        ("UNAVAILABLE", "无法添加该用户，请检查好友码")
    } else if message.contains("FRIENDS_REQUEST") {
        ("REQUEST", "好友申请已变化，请刷新后重试")
    } else if status == 401 || status == 403 {
        ("SESSION", "登录信息无效，请重新登录")
    } else if status == 404 {
        ("UNAVAILABLE", "当前服务版本未开放此接口 (404)")
    } else if (400..500).contains(&status) {
        ("INPUT", "请求未被接受，请检查账号、密码或服务配置")
    } else {
        ("NETWORK", "好友服务暂时不可用，请稍后重试")
    };
    CmdError(format!("FRIENDS_{kind}: {summary}"))
}

#[cfg(test)]
pub(super) fn map_error_for_test(status: u16, value: &Value) -> CmdError {
    response_error(status, value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_version_rejection_does_not_look_like_an_invalid_password() {
        let error = response_error(426, &json!({"code":"FRIENDS_UPDATE_REQUIRED","message":"untrusted-provider-body"}));
        assert!(error.0.starts_with("FRIENDS_UPDATE_REQUIRED:"));
        assert!(error.0.contains("开发版"));
        assert!(!error.0.contains("untrusted-provider-body"));
    }
    #[test]
    fn consent_rejection_is_actionable_and_does_not_echo_provider_content() {
        let error = response_error(400, &json!({"code":"FRIENDS_CONSENT_REQUIRED","message":"untrusted-provider-body"}));
        assert!(error.0.starts_with("FRIENDS_CONSENT_REQUIRED:"));
        assert!(error.0.contains("更新"));
        assert!(!error.0.contains("untrusted-provider-body"));
    }
    #[test]
    fn registered_ip_is_a_permanent_registration_rule_not_a_temporary_rate_limit() {
        let error = response_error(429, &json!({"code":"FRIENDS_IP_REGISTERED","message":"untrusted-provider-body"}));
        assert!(error.0.starts_with("FRIENDS_IP_REGISTERED:"));
        assert!(error.0.contains("已注册"));
        assert!(!error.0.contains("untrusted-provider-body"));
    }
    #[test]
    fn errors_never_echo_passwords_tokens_or_response_bodies() {
        let error = response_error(
            400,
            &json!({"message":"password=hunter2 token=private-key"}),
        );
        assert!(!error.0.contains("hunter2") && !error.0.contains("private-key"));
        assert!(
            response_error(400, &json!({"message":"FRIENDS_SESSION_REPLACED"}))
                .0
                .starts_with("FRIENDS_SESSION")
        );
    }
    #[test]
    fn terminal_auth_refresh_errors_require_a_new_login() {
        for code in [
            "refresh_token_not_found",
            "refresh_token_already_used",
            "session_not_found",
            "session_expired",
            "user_banned",
        ] {
            assert!(
                response_error(400, &json!({"error_code":code}))
                    .0
                    .starts_with("FRIENDS_SESSION"),
                "{code}"
            );
        }
    }
    #[test]
    fn banned_network_and_library_are_permanent_rule_errors() {
        let ip = response_error(400, &json!({"message":"FRIENDS_IP_BANNED"}));
        assert!(ip.0.starts_with("FRIENDS_IP_BANNED:"));
        assert!(ip.0.contains("禁止"));
        let library = response_error(400, &json!({"message":"FRIENDS_LIBRARY_BANNED"}));
        assert!(library.0.starts_with("FRIENDS_LIBRARY_BANNED:"));
        assert!(library.0.contains("游戏库"));
    }

    #[test]
    fn email_and_rate_errors_are_mapped_without_leaking_provider_bodies() {
        for (code, expected) in [
            ("FRIENDS_EMAIL_REQUIRED", "FRIENDS_EMAIL_REQUIRED:"),
            ("FRIENDS_EMAIL_TAKEN", "FRIENDS_EMAIL_TAKEN:"),
            ("FRIENDS_EMAIL_ALREADY_BOUND", "FRIENDS_EMAIL_ALREADY_BOUND:"),
            ("FRIENDS_EMAIL_SAME", "FRIENDS_EMAIL_SAME:"),
            ("FRIENDS_EMAIL_CODE_INVALID", "FRIENDS_EMAIL_CODE_INVALID:"),
            ("FRIENDS_EMAIL_UNAVAILABLE", "FRIENDS_EMAIL_UNAVAILABLE:"),
            ("FRIENDS_PASSWORD_INVALID", "FRIENDS_PASSWORD_INVALID:"),
            ("FRIENDS_USERNAME_TAKEN", "FRIENDS_USERNAME_TAKEN:"),
            ("FRIENDS_IP_LIMIT", "FRIENDS_IP_LIMIT:"),
        ] {
            let error = response_error(400, &json!({"code":code,"message":"secret-upstream-detail"}));
            assert!(error.0.starts_with(expected), "{code} -> {}", error.0);
            assert!(!error.0.contains("secret-upstream-detail"));
        }
    }

    #[test]
    fn http_404_maps_to_unavailable_for_older_servers() {
        let error = response_error(404, &json!({"message":"Not found"}));
        assert!(error.0.starts_with("FRIENDS_UNAVAILABLE:"), "{}", error.0);
        assert!(error.0.contains("404"), "{}", error.0);
    }

    #[tokio::test]
    async fn deletion_needs_an_explicit_auth_completion_receipt() {
        use std::io::{Read, Write};
        for reply in [json!({"ok":true,"authDeleted":false}),json!({"ok":true}),json!({"ok":false,"authDeleted":true})] {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let body = reply.to_string();
            let worker = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buffer = [0; 4096];
                let _ = stream.read(&mut buffer);
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",body.len(),body).unwrap();
            });
            let api = Api::new(&Config {server_url:format!("http://{address}"),public_key:"sb_publishable_test".into(),..Config::default()}).unwrap();
            assert!(api.delete_account("test-token", &"a".repeat(64), None).await.is_err(),"incomplete deletion must keep the login usable");
            worker.join().unwrap();
        }
    }

    #[tokio::test]
    async fn redirect_does_not_forward_bearer_credentials() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buffer = [0; 4096];
            let _ = stream.read(&mut buffer);
            stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: https://should-not-be-requested.invalid/\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let api = Api::new(&Config {
            server_url: format!("http://{address}"),
            public_key: "sb_publishable_test".into(),
            ..Config::default()
        })
        .unwrap();
        let error = api
            .rpc("koipage_snapshot", "test-token", json!({}))
            .await
            .unwrap_err();
        assert!(!error.0.contains("test-token"));
        worker.join().unwrap();
    }
}

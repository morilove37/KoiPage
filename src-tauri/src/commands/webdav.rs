use super::{
    backup,
    error::{CmdError, CmdResult},
    games::pool,
    save_backups, settings,
};
#[cfg(windows)]
use crate::bangumi_sync::credentials::{read_secret, write_secret};
use reqwest::{Client, Method, Url};
use ring::{
    aead, pbkdf2,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, num::NonZeroU32, time::Duration};
use tauri::{AppHandle, Manager};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

const KEY: &str = "webdav_v1";
const MAGIC: &[u8] = b"KOIDAV01";
const LIMIT: usize = 1024 * 1024 * 1024 + 5 * 1024 * 1024;
static BUSY: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
fn err(s: impl std::fmt::Display) -> CmdError {
    CmdError(format!("WebDAV · {s}"))
}
fn hash(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
#[cfg(not(windows))]
fn read_secret(_: &str) -> CmdResult<Option<String>> {
    Ok(None)
}
#[cfg(not(windows))]
fn write_secret(_: &str, _: &str, _: &str) -> CmdResult<()> {
    Err(err("需要 Windows 凭据管理器"))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    url: String,
    directory: String,
    username: String,
    encrypted: bool,
}
impl Config {
    fn endpoint(&self) -> CmdResult<Url> {
        let bad = || err("请填写有效的 HTTPS 地址、账号和远端目录（本机可用 HTTP）");
        let u = Url::parse(&self.url).map_err(|_| bad())?;
        if !(u.scheme() == "https"
            || (u.scheme() == "http"
                && matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"))))
            || u.host().is_none()
            || !u.username().is_empty()
            || u.password().is_some()
            || u.query().is_some()
            || u.fragment().is_some()
            || self.username.trim().is_empty()
            || self.username.contains(':')
            || self.directory.trim_matches('/').split('/').any(|p| {
                p.trim().is_empty()
                    || matches!(p.trim(), "." | "..")
                    || p.contains(['\\', '%', '?', '#', ':'])
                    || p.chars().any(char::is_control)
            })
        {
            return Err(bad());
        }
        Ok(u)
    }
    fn target(&self, kind: &str) -> CmdResult<String> {
        Ok(format!(
            "KoiPage/WebDAV/{kind}/{}",
            hash(format!("{}\n{}", self.endpoint()?, self.username).as_bytes())
        ))
    }
}
async fn config(app: &AppHandle) -> CmdResult<Config> {
    webdav_config_get(app.clone())
        .await?
        .ok_or_else(|| err("请先保存配置"))
}
#[tauri::command]
pub async fn webdav_config_get(app: AppHandle) -> CmdResult<Option<Config>> {
    settings::settings_get_impl(&pool(&app).await?, KEY)
        .await?
        .map(|s| serde_json::from_str(&s).map_err(|_| err("配置无效")))
        .transpose()
}
#[tauri::command]
pub async fn webdav_config_save(
    app: AppHandle,
    config: Config,
    password: String,
    passphrase: String,
) -> CmdResult<()> {
    let _lock = BUSY.try_lock().map_err(|_| err("同步操作进行中"))?;
    let pw = config.target("password")?;
    let key = config.target("key")?;
    if password.is_empty() && read_secret(&pw)?.is_none() {
        return Err(err("首次配置此地址和账号时请填写密码"));
    }
    if config.encrypted && passphrase.is_empty() && read_secret(&key)?.is_none() {
        return Err(err("请设置加密口令"));
    }
    if !password.is_empty() {
        write_secret(&pw, "KoiPage WebDAV", &password)?
    }
    if config.encrypted && !passphrase.is_empty() {
        write_secret(&key, "KoiPage WebDAV encryption", &passphrase)?
    }
    settings::settings_set_impl(
        &pool(&app).await?,
        KEY,
        Some(serde_json::to_string(&config).map_err(err)?),
    )
    .await
}

// Header = version marker, random 128-bit salt, random 96-bit nonce.
// Authenticate the remote object name too, including game, date and digest.
fn crypt(data: Vec<u8>, secret: &str, name: &str, seal: bool) -> CmdResult<Vec<u8>> {
    let bad = || err("加密口令错误或备份损坏");
    let mut header = [0u8; 36];
    if seal {
        header[..8].copy_from_slice(MAGIC);
        SystemRandom::new()
            .fill(&mut header[8..])
            .map_err(|_| bad())?;
    } else {
        if !data.starts_with(MAGIC) || data.len() < 52 {
            return Err(bad());
        }
        header.copy_from_slice(&data[..36]);
    }
    let mut raw = [0; 32];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        NonZeroU32::new(600_000).unwrap(),
        &header[8..24],
        secret.as_bytes(),
        &mut raw,
    );
    let key =
        aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_256_GCM, &raw).map_err(|_| bad())?);
    let nonce = aead::Nonce::try_assume_unique_for_key(&header[24..]).map_err(|_| bad())?;
    let aad = aead::Aad::from(name.as_bytes());
    if seal {
        let mut out = Vec::with_capacity(36 + data.len() + aead::AES_256_GCM.tag_len());
        out.extend_from_slice(&header);
        out.extend_from_slice(&data);
        let tag = key
            .seal_in_place_separate_tag(nonce, aad, &mut out[36..])
            .map_err(|_| bad())?;
        out.extend_from_slice(tag.as_ref());
        Ok(out)
    } else {
        let mut buf = data;
        let len = key
            .open_in_place(nonce, aad, &mut buf[36..])
            .map_err(|_| bad())?
            .len();
        buf.copy_within(36..36 + len, 0);
        buf.truncate(len);
        Ok(buf)
    }
}

fn parse_list(xml: &[u8]) -> CmdResult<Vec<String>> {
    use quick_xml::{events::Event, Reader};
    let mut r = Reader::from_reader(xml);
    let mut files = vec![];
    let mut root = false;
    let mut path = Vec::new();
    let bad = || err("服务器未返回有效的 WebDAV 清单");
    loop {
        match r.read_event().map_err(|_| bad())? {
            Event::Start(e) => {
                if path.is_empty() {
                    if root || e.local_name().as_ref() != "multistatus" {
                        return Err(bad());
                    }
                    root = true
                }
                if path.len() > 64 {
                    return Err(bad());
                }
                path.push(e.local_name().as_ref().to_owned());
            }
            Event::End(_) => {
                path.pop();
            }
            Event::Text(e) if path.len() == 3 && path[1] == "response" && path[2] == "href" => {
                let href = e.as_ref();
                let name = href.trim().rsplit('/').next().unwrap_or_default();
                if name.len() <= 200
                    && !name.is_empty()
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                {
                    files.push(name.to_owned())
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    if !root || !path.is_empty() {
        return Err(bad());
    }
    files.sort_unstable();
    files.dedup();
    files.reverse();
    Ok(files)
}

struct Dav {
    client: Client,
    base: Url,
    c: Config,
    password: String,
}
impl Dav {
    fn request(&self, method: &'static [u8], url: Url) -> reqwest::RequestBuilder {
        self.client
            .request(Method::from_bytes(method).unwrap(), url)
            .timeout(Duration::from_secs(600))
            .basic_auth(&self.c.username, Some(&self.password))
    }
    async fn send(req: reqwest::RequestBuilder) -> CmdResult<reqwest::Response> {
        req.send().await.map_err(|e| {
            err(if e.is_timeout() {
                "请求超时"
            } else {
                "连接失败，请检查地址、证书和代理"
            })
        })
    }
    async fn checked(req: reqwest::RequestBuilder) -> CmdResult<reqwest::Response> {
        let res = Self::send(req).await?;
        if !res.status().is_success() {
            return Err(err(format!(
                "服务器返回 {}，请检查地址、凭据与权限",
                res.status()
            )));
        }
        Ok(res)
    }
    async fn read(req: reqwest::RequestBuilder, max: usize) -> CmdResult<Vec<u8>> {
        let mut res = Self::checked(req).await?;
        let mut out = vec![];
        while let Some(chunk) = res.chunk().await.map_err(|_| err("下载中断"))? {
            if out.len() + chunk.len() > max {
                return Err(err("远端数据超过大小限制"));
            }
            out.extend_from_slice(&chunk);
        }
        Ok(out)
    }
    async fn connect(app: &AppHandle) -> CmdResult<Self> {
        let c = config(app).await?;
        let password =
            read_secret(&c.target("password")?)?.ok_or_else(|| err("请在本机重新保存密码"))?;
        let client = crate::net::proxy::shared(crate::net::proxy::Profile::WebDav)
            .map_err(|_| err("初始化失败"))?;
        let mut d = Self {
            client,
            base: c.endpoint()?,
            password,
            c,
        };
        for part in d.c.directory.trim_matches('/').split('/') {
            d.base
                .path_segments_mut()
                .unwrap()
                .pop_if_empty()
                .push(part)
                .push("");
            let res = Self::send(d.request(b"MKCOL", d.base.clone())).await?;
            if !res.status().is_success() && res.status().as_u16() != 405 {
                return Err(err(format!("创建目录失败 {}", res.status())));
            }
        }
        Ok(d)
    }
    async fn list(&self) -> CmdResult<Vec<String>> {
        let req = self
            .request(b"PROPFIND", self.base.clone())
            .header("Depth", "1")
            .header("Content-Type", "application/xml")
            .body(r#"<propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>"#);
        parse_list(&Self::read(req, 8 * 1024 * 1024).await?)
    }
    fn object(&self, name: &str) -> CmdResult<Url> {
        if !valid_name(name) {
            return Err(err("远端文件名无效"));
        }
        self.base.join(name).map_err(err)
    }
    async fn transform(&self, data: Vec<u8>, name: &str, seal: bool) -> CmdResult<Vec<u8>> {
        if name.ends_with(".enc") {
            let pass =
                read_secret(&self.c.target("key")?)?.ok_or_else(|| err("请先保存加密口令"))?;
            let name = name.to_string();
            tauri::async_runtime::spawn_blocking(move || crypt(data, &pass, &name, seal))
                .await
                .map_err(|e| err(format!("加解密线程异常：{e}")))?
        } else {
            Ok(data)
        }
    }
    async fn put(&self, name: &str, data: Vec<u8>) -> CmdResult<()> {
        let url = self.object(name)?;
        let body = self.transform(data, name, true).await?;
        Self::checked(
            self.request(b"PUT", url)
                .header("If-None-Match", "*")
                .body(body),
        )
        .await?;
        Ok(())
    }
    async fn get(&self, name: &str) -> CmdResult<Vec<u8>> {
        let bytes = Self::read(self.request(b"GET", self.object(name)?), LIMIT).await?;
        let data = self.transform(bytes, name, false).await?;
        if name.split('.').nth(2) != Some(hash(&data).as_str()) {
            return Err(err("下载校验失败"));
        }
        Ok(data)
    }
    fn name(&self, key: &str, stamp: i64, data: &[u8]) -> String {
        format!(
            "{key}.{stamp}.{}.{}{}",
            hash(data),
            if key == "library" { "koibak" } else { "save" },
            if self.c.encrypted { ".enc" } else { "" }
        )
    }
}
fn valid_name(name: &str) -> bool {
    let hex = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    let parts: Vec<_> = name
        .strip_suffix(".enc")
        .unwrap_or(name)
        .split('.')
        .collect();
    matches!(parts.as_slice(),[key,t,h,ext] if ((*key=="library"&&*ext=="koibak")||(hex(key)&&*ext=="save")) && t.len()==10 && t.bytes().all(|b|b.is_ascii_digit()) && hex(h))
}
#[tauri::command]
pub async fn webdav_test_connection(app: AppHandle) -> CmdResult<()> {
    let d = Dav::connect(&app).await?;
    d.list().await?;
    let url = d
        .base
        .join(&format!(
            "probe-{}.tmp",
            OffsetDateTime::now_utc().unix_timestamp_nanos()
        ))
        .map_err(err)?;
    Dav::checked(
        d.request(b"PUT", url.clone())
            .header("If-None-Match", "*")
            .body("KoiPage"),
    )
    .await?;
    Dav::checked(d.request(b"DELETE", url)).await?;
    Ok(())
}

#[tauri::command]
pub async fn webdav_sync_library_backup(
    app: AppHandle,
    action: String,
    name: Option<String>,
    confirmed: Option<bool>,
) -> CmdResult<Vec<String>> {
    let _lock = BUSY.try_lock().map_err(|_| err("同步操作进行中"))?;
    let d = Dav::connect(&app).await?;
    let mut files = d.list().await?;
    files.retain(|n| n.starts_with("library.") && valid_name(n));
    if action == "list" {
        return Ok(files);
    }
    let temp = tempfile::tempdir().map_err(err)?;
    let file = temp.path().join("library.koibak");
    let path = file.to_string_lossy().into_owned();
    match action.as_str() {
        "upload" => {
            backup::backup_create(app, path, Some(false)).await?;
            let data = tauri::async_runtime::spawn_blocking(move || fs::read(file).map_err(err))
                .await
                .map_err(|e| err(format!("读取备份文件线程异常：{e}")))??;
            let name = d.name("library", OffsetDateTime::now_utc().unix_timestamp(), &data);
            d.put(&name, data).await?;
            files.insert(0, name);
        }
        "restore" if confirmed == Some(true) => {
            let name = name
                .filter(|n| files.contains(n))
                .ok_or_else(|| err("远端备份不存在"))?;
            let data = d.get(&name).await?;
            let digest = tauri::async_runtime::spawn_blocking(move || -> CmdResult<String> {
                let digest = hash(&data);
                fs::write(file, data).map_err(err)?;
                Ok(digest)
            })
            .await
            .map_err(|e| err(format!("写入备份文件线程异常：{e}")))??;
            backup::backup_restore_prepare(app, path, true, digest).await?;
        }
        _ => return Err(err("请确认恢复操作")),
    }
    Ok(files)
}

fn stamp(date: &str) -> CmdResult<i64> {
    Ok(OffsetDateTime::parse(date, &Rfc3339)
        .map_err(err)?
        .unix_timestamp())
}

#[tauri::command]
pub async fn webdav_sync_game_saves(app: AppHandle, game_id: Option<i64>) -> CmdResult<String> {
    let _lock = BUSY.try_lock().map_err(|_| err("同步操作进行中"))?;
    let games: Vec<(i64, String)> =
        sqlx::query_as("SELECT id,title FROM games WHERE trim(save_path)<>''")
            .fetch_all(&pool(&app).await?)
            .await?;
    let d = Dav::connect(&app).await?;
    let files = d.list().await?;
    let running = app.state::<crate::launcher::RunningGames>();
    let root = save_backups::storage_root(&app).await?;
    let mut title_counts: std::collections::HashMap<&str, usize> =
        std::collections::HashMap::with_capacity(games.len());
    for (_, title) in &games {
        *title_counts.entry(title.trim()).or_insert(0) += 1;
    }
    let (mut up, mut down, mut same) = (0, 0, 0);
    for (id, title) in &games {
        if game_id.is_some_and(|g| g != *id) {
            continue;
        }
        let trimmed_title = title.trim();
        if trimmed_title.is_empty() || title_counts.get(trimmed_title).copied().unwrap_or(0) > 1 {
            return Err(err(format!("游戏标题为空或重复，请先区分「{title}」")));
        }
        let key = hash(trimmed_title.as_bytes());
        let prefix = format!("{key}.");
        let mut remote = files
            .iter()
            .filter(|n| n.starts_with(&prefix) && valid_name(n));
        let latest = remote.next();
        let dir = root.join(id.to_string());
        // Check metadata-only local timestamp before exporting/hashing payloads.
        let local_date = {
            let _guard = running.1.lock().await;
            let dir_for_check = dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                save_backups::latest_snapshot_created_at(&dir_for_check)
            })
            .await
            .map_err(|e| err(format!("读取本地快照信息失败：{e}")))??
        };
        let local_time = local_date
            .as_deref()
            .map(stamp)
            .transpose()?
            .unwrap_or(0);
        let remote_time = latest
            .and_then(|n| n.split('.').nth(1)?.parse::<i64>().ok())
            .unwrap_or(0);
        if let Some(name) = latest {
            if remote.next().is_some_and(|other| {
                other.split('.').nth(1) == name.split('.').nth(1)
                    && other.split('.').nth(2) != name.split('.').nth(2)
            }) {
                return Err(err(format!(
                    "「{title}」有多个同时生成的云端版本，请先核对"
                )));
            }
            if remote_time > local_time {
                let date = OffsetDateTime::from_unix_timestamp(remote_time)
                    .map_err(err)?
                    .format(&Rfc3339)
                    .map_err(err)?;
                let data = d.get(name).await?;
                let _guard = running.1.lock().await;
                let dir_for_import = dir.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    save_backups::import_cloud(&dir_for_import, &date, &data)
                })
                .await
                .map_err(|e| err(format!("导入云端存档线程异常：{e}")))??;
                down += 1;
                continue;
            }
        }
        let local = if local_date.is_some() {
            let _guard = running.1.lock().await;
            let dir_for_export = dir.clone();
            tauri::async_runtime::spawn_blocking(move || {
                save_backups::export_latest(&dir_for_export)
            })
            .await
            .map_err(|e| err(format!("导出本地存档线程异常：{e}")))??
        } else {
            None
        };
        if let Some((_, data)) = local {
            let name = d.name(&key, local_time, &data);
            if remote_time == local_time {
                if latest.and_then(|n| n.split('.').nth(2)) != name.split('.').nth(2) {
                    return Err(err(format!(
                        "「{title}」快照时间相同但内容不同，请核对后重新创建快照"
                    )));
                }
                if !d.c.encrypted || files.contains(&name) {
                    same += 1;
                    continue;
                }
            }
            d.put(&name, data).await?;
            up += 1;
        } else {
            same += 1
        }
    }
    if up + down + same == 0 {
        return Err(err("没有已设置存档路径的游戏"));
    }
    Ok(format!(
        "上传 {up} 个，拉取 {down} 个，已一致或无快照 {same} 个"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths() {
        for directory in ["../x", "/a/../b", "//", "a\\b", "%2e%2e", "C:/a"] {
            assert!(Config {
                url: "https://example.org".into(),
                directory: directory.into(),
                username: "user".into(),
                encrypted: false
            }
            .endpoint()
            .is_err())
        }
        let name = format!("library.1700000000.{}.koibak.enc", hash(b"x"));
        assert!(valid_name(&name));
        assert!(!valid_name(&format!("../{name}")));
        assert!(!valid_name(&format!("{name}/x")));
    }
    #[test]
    fn encryption() {
        let bytes = crypt(b"hello".to_vec(), "口令", "file", true).unwrap();
        assert!(crypt(bytes.clone(), "wrong", "file", false).is_err());
        assert_eq!(
            crypt(bytes.clone(), "口令", "file", false).unwrap(),
            b"hello"
        );
        let mut bad = bytes;
        bad[0] ^= 1;
        assert!(crypt(bad, "口令", "file", false).is_err());
    }
    #[test]
    fn multistatus() {
        assert_eq!(parse_list(br#"<D:multistatus xmlns:D="DAV:"><D:response><D:href>/dir/</D:href></D:response><D:response><D:href>https://host/dir/test.koibak</D:href></D:response></D:multistatus>"#).unwrap(),["test.koibak"]);
        assert!(parse_list(b"<html/>").is_err());
    }
    #[test]
    fn snapshot_round_trip() {
        let t = tempfile::tempdir().unwrap();
        let src = t.path().join("save.dat");
        fs::write(&src, b"data").unwrap();
        let a = t.path().join("a");
        let b = t.path().join("b");
        save_backups::create_snapshot(&src, &a, save_backups::BackupReason::Manual).unwrap();
        let (date, bytes) = save_backups::export_latest(&a).unwrap().unwrap();
        save_backups::import_cloud(&b, &date, &bytes).unwrap();
        assert_eq!(save_backups::export_latest(&b).unwrap().unwrap().1, bytes);
    }
}

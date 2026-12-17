mod oauth;

use serde::{Deserialize, Serialize};
use std::{fs, io, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct PendingLogin(Mutex<Option<(String, oneshot::Sender<()>)>>);

#[derive(Serialize)]
pub struct Access {
    token: String,
    expires_in: u32,
}

#[derive(Clone, Deserialize, Serialize)]
struct Credentials {
    client_id: String,
    client_secret: Option<String>,
    refresh_token: Option<String>,
}

fn parse_client(json: &str) -> Result<Credentials, String> {
    #[derive(Deserialize)]
    struct File {
        installed: Client,
    }
    #[derive(Deserialize)]
    struct Client {
        client_id: String,
        client_secret: Option<String>,
    }
    const INVALID: &str = "请选择 Google Cloud 下载的「桌面应用」OAuth 客户端 JSON 文件。";
    let client = serde_json::from_str::<File>(json)
        .map_err(|_| INVALID)?
        .installed;
    let id = client.client_id.trim();
    if !id
        .strip_suffix(".apps.googleusercontent.com")
        .is_some_and(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))
    {
        return Err(INVALID.into());
    }
    // Never import endpoint URLs or tokens from the client file.
    Ok(Credentials {
        client_id: id.to_string(),
        client_secret: client.client_secret.filter(|s| !s.is_empty()),
        refresh_token: None,
    })
}

#[cfg(windows)]
mod store {
    use super::Credentials;
    use keyring::{Entry, Error};

    const ERROR: &str = "无法访问 Windows 凭据管理器中的 Google 云盘授权。";
    fn entry() -> Result<Entry, String> {
        Entry::new("com.zhiyue.reader.google-drive", "oauth").map_err(|_| ERROR.into())
    }

    pub fn load() -> Result<Option<Credentials>, String> {
        match entry()?.get_secret() {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map(Some)
                .map_err(|_| "本机授权已损坏，请清除后重试。".into()),
            Err(Error::NoEntry) => Ok(None),
            Err(_) => Err(ERROR.into()),
        }
    }

    pub fn save(credentials: &Credentials) -> Result<(), String> {
        let bytes = serde_json::to_vec(credentials).map_err(|_| ERROR)?;
        entry()?.set_secret(&bytes).map_err(|_| ERROR.into())
    }

    pub fn clear() -> Result<(), String> {
        match entry()?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(ERROR.into()),
        }
    }
}

// Keep credentials in memory on platforms without a configured native keychain.
#[cfg(not(windows))]
mod store {
    use super::{Credentials, Mutex};
    static CURRENT: Mutex<Option<Credentials>> = Mutex::new(None);
    pub fn load() -> Result<Option<Credentials>, String> {
        Ok(CURRENT.lock().unwrap().clone())
    }
    pub fn save(credentials: &Credentials) -> Result<(), String> {
        *CURRENT.lock().unwrap() = Some(credentials.clone());
        Ok(())
    }
    pub fn clear() -> Result<(), String> {
        *CURRENT.lock().unwrap() = None;
        Ok(())
    }
}

#[tauri::command]
pub fn drive_configured() -> Result<bool, String> {
    Ok(store::load()?.is_some())
}

async fn connect(client_json: Option<String>, interactive: bool) -> Result<Access, String> {
    let mut credentials = match client_json {
        Some(json) if interactive => parse_client(&json)?,
        _ => store::load()?.ok_or("login_required")?,
    };
    let access = oauth::connect(&mut credentials, interactive).await?;
    store::save(&credentials)?;
    Ok(access)
}

#[tauri::command]
pub async fn login_to_drive(
    pending: State<'_, PendingLogin>,
    request_id: String,
    client_json: Option<String>,
    interactive: bool,
) -> Result<Access, String> {
    let (cancel, cancelled) = oneshot::channel();
    {
        let mut slot = pending.0.lock().unwrap();
        if slot.is_some() {
            return Err("已有授权正在进行。".into());
        }
        *slot = Some((request_id, cancel));
    }
    let result = tokio::select! {
        _ = cancelled => Err("授权已取消。".into()),
        result = tokio::time::timeout(Duration::from_secs(300), connect(client_json, interactive)) =>
            result.unwrap_or_else(|_| Err("授权超时，请重试。".into())),
    };
    pending.0.lock().unwrap().take();
    result
}

#[tauri::command]
pub fn cancel_drive_login(pending: State<'_, PendingLogin>, request_id: String) {
    let mut slot = pending.0.lock().unwrap();
    if slot.as_ref().is_some_and(|(id, _)| id == &request_id) {
        // Keep the slot occupied until the listener and token request have stopped.
        let (placeholder, _) = oneshot::channel();
        let (_, sender) = slot.replace((request_id, placeholder)).unwrap();
        let _ = sender.send(());
    }
}

#[tauri::command]
pub fn forget_drive_login(app: AppHandle, pending: State<'_, PendingLogin>) -> Result<(), String> {
    let slot = pending.0.lock().unwrap();
    if slot.is_some() {
        return Err("请等待授权结束。".into());
    }
    // Also clear the previous desktop helper's local authorization on disconnect.
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("google-drive");
    for name in ["drive.conf.old", "drive.conf"] {
        match fs::remove_file(dir.join(name)) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e.to_string()),
            _ => {}
        }
    }
    store::clear()
}

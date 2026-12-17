use super::{Access, Credentials};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Url};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, TcpStream},
    time::timeout,
};

const SCOPE: &str = "https://www.googleapis.com/auth/drive.readonly";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const NETWORK_ERROR: &str = "无法连接 Google 授权服务，请检查网络后重试。";

fn nonce() -> Result<String, String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成 OAuth 随机数。")?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn authorization_url(id: &str, redirect: &str, state: &str, verifier: &str) -> Url {
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = Url::parse("https://accounts.google.com/o/oauth2/v2/auth").unwrap();
    url.query_pairs_mut().extend_pairs([
        ("client_id", id),
        ("redirect_uri", redirect),
        ("response_type", "code"),
        ("scope", SCOPE),
        ("state", state),
        ("code_challenge", &challenge),
        ("code_challenge_method", "S256"),
        ("access_type", "offline"),
        ("prompt", "select_account consent"),
    ]);
    url
}

// Ignore unrelated local requests (including favicon and stale callbacks).
async fn callback(stream: &mut TcpStream, state: &str) -> Option<Result<String, String>> {
    let mut line = String::new();
    BufReader::new((&mut *stream).take(8192))
        .read_line(&mut line)
        .await
        .ok()?;
    let target = line.strip_prefix("GET /?")?.split_once(" HTTP/1.")?.0;
    let mut code = None;
    let mut denied = false;
    let mut matched = false;
    for (key, value) in Url::parse(&format!("http://127.0.0.1/?{target}"))
        .ok()?
        .query_pairs()
    {
        match &*key {
            "state" if value == state && !matched => matched = true,
            "state" => return None,
            "error" => denied = true,
            "code" if !value.is_empty() => code = Some(value.into_owned()),
            _ => {}
        }
    }
    if !matched {
        return None;
    }
    let result = if denied {
        Err("Google 授权已取消或被拒绝。".into())
    } else {
        code.ok_or_else(|| "Google 未返回授权码，请重试。".into())
    };
    let message = if result.is_ok() {
        "已收到 Google 授权码，请关闭此页并返回知阅查看连接结果。"
    } else {
        "未完成 Google 授权，请返回知阅重试。"
    };
    let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{message}");
    let _ = stream.write_all(reply.as_bytes()).await;
    Some(result)
}

async fn authorize(id: &str) -> Result<Vec<(&'static str, String)>, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "无法启动本机 OAuth 回调。")?;
    let redirect = format!(
        "http://{}/",
        listener.local_addr().map_err(|e| e.to_string())?
    );
    let state = nonce()?;
    let verifier = nonce()?;
    let url = authorization_url(id, &redirect, &state, &verifier);
    open::that_detached(url.as_str()).map_err(|_| "无法打开系统浏览器，请检查默认浏览器。")?;
    loop {
        let (mut stream, _) = listener
            .accept()
            .await
            .map_err(|_| "本机 OAuth 回调失败。")?;
        if let Ok(Some(code)) = timeout(Duration::from_secs(2), callback(&mut stream, &state)).await
        {
            return Ok(vec![
                ("grant_type", "authorization_code".into()),
                ("redirect_uri", redirect),
                ("code_verifier", verifier),
                ("code", code?),
            ]);
        }
    }
}

#[derive(Deserialize)]
struct Token {
    access_token: String,
    expires_in: u32,
    scope: Option<String>,
    refresh_token: Option<String>,
}

impl Token {
    fn apply(self, credentials: &mut Credentials) -> Result<Access, String> {
        if self.access_token.is_empty() || self.expires_in == 0 {
            return Err("Google 返回了无效的访问令牌。".into());
        }
        // A refresh response may omit scope when it is unchanged.
        let granted = match self.scope {
            Some(scope) => scope.split_whitespace().any(|s| s == SCOPE),
            None => credentials.refresh_token.is_some(),
        };
        if !granted {
            return Err("需要允许只读访问 Google 云盘才能打开图书。".into());
        }
        if let Some(token) = self.refresh_token.filter(|t| !t.is_empty()) {
            credentials.refresh_token = Some(token);
        }
        Ok(Access {
            token: self.access_token,
            expires_in: self.expires_in,
        })
    }
}

pub async fn connect(credentials: &mut Credentials, interactive: bool) -> Result<Access, String> {
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|_| NETWORK_ERROR)?;
    loop {
        let mut form = if let Some(refresh) = &credentials.refresh_token {
            vec![
                ("grant_type", "refresh_token".to_owned()),
                ("refresh_token", refresh.clone()),
            ]
        } else if interactive {
            authorize(&credentials.client_id).await?
        } else {
            return Err("login_required".into());
        };
        form.push(("client_id", credentials.client_id.clone()));
        if let Some(secret) = &credentials.client_secret {
            form.push(("client_secret", secret.clone()));
        }
        let response = client
            .post(TOKEN_URL)
            .form(&form)
            .send()
            .await
            .map_err(|_| NETWORK_ERROR)?;
        if response.status().is_success() {
            return response
                .json::<Token>()
                .await
                .map_err(|_| "无法解析 Google 授权结果。")?
                .apply(credentials);
        }
        #[derive(Deserialize)]
        struct Failure {
            error: String,
        }
        let error = response.json::<Failure>().await.ok().map(|f| f.error);
        match error.as_deref() {
            Some("invalid_grant") if credentials.refresh_token.is_some() => {
                credentials.refresh_token = None;
            }
            Some("invalid_client" | "unauthorized_client" | "invalid_request") => {
                return Err(
                    "请检查 Google OAuth 桌面应用客户端配置，或重新选择客户端 JSON 文件。".into(),
                )
            }
            _ => return Err("Google 授权失败，请重新登录。".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn only_import_installed_clients_and_never_import_tokens() {
        assert!(super::super::parse_client(r#"{"web":{"client_id":"bad"}}"#).is_err());
        let client = super::super::parse_client(
            r#"{"installed":{
            "client_id":"123-abc.apps.googleusercontent.com",
            "refresh_token":"ignore", "client_secret":"test"
        }}"#,
        )
        .unwrap();
        assert!(client.refresh_token.is_none());
        assert_eq!(client.client_secret.as_deref(), Some("test"));
    }

    #[test]
    fn authorization_uses_pkce_and_read_only_scope() {
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let url = authorization_url("test", "http://127.0.0.1:1234/", "random", verifier);
        let query: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(query["scope"], SCOPE);
        assert_eq!(query["state"], "random");
        assert_eq!(query["code_challenge_method"], "S256");
        assert_eq!(
            query["code_challenge"],
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        assert!(!url.as_str().contains(verifier));
        assert_ne!(nonce().unwrap(), nonce().unwrap());
    }

    #[tokio::test]
    async fn loopback_rejects_stale_or_duplicate_state_and_handles_denial() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        for (query, expected) in [
            ("state=old&code=123", None),
            ("state=valid&state=valid&code=123", None),
            ("state=valid&error=access_denied", Some(Err(()))),
            ("state=valid&code=4%2Ftest", Some(Ok("4/test".to_owned()))),
        ] {
            let mut browser = TcpStream::connect(listener.local_addr().unwrap())
                .await
                .unwrap();
            let (mut stream, _) = listener.accept().await.unwrap();
            let request = format!("GET /?{query} HTTP/1.1\r\nHost: localhost\r\n\r\n");
            browser.write_all(request.as_bytes()).await.unwrap();
            let result = callback(&mut stream, "valid").await;
            assert_eq!(result.map(|r| r.map_err(|_| ())), expected);
        }
    }

    #[test]
    fn refresh_keeps_credentials_out_of_webview() {
        let mut client = Credentials {
            client_id: "test".into(),
            client_secret: None,
            refresh_token: None,
        };
        let token = |scope: Option<&str>, refresh: Option<&str>| Token {
            access_token: "access".into(),
            expires_in: 3600,
            scope: scope.map(String::from),
            refresh_token: refresh.map(String::from),
        };
        assert!(token(Some("email"), Some("bad"))
            .apply(&mut client)
            .is_err());
        assert!(token(None, None).apply(&mut client).is_err());
        token(Some(SCOPE), Some("refresh"))
            .apply(&mut client)
            .unwrap();
        let access = token(None, None).apply(&mut client).unwrap();
        assert_eq!(client.refresh_token.as_deref(), Some("refresh"));
        assert_eq!(
            serde_json::to_value(access).unwrap(),
            serde_json::json!({"token":"access","expires_in":3600})
        );
    }
}

use super::{auth_browser_url, AppError, Result, BASE};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

struct Pending {
    id: String,
    state: String,
    verifier: String,
    generation: String,
    started: Instant,
    listener: Option<TcpListener>,
    cancelled: CancellationToken,
}
impl Drop for Pending {
    fn drop(&mut self) {
        self.cancelled.cancel();
    }
}
// Only the main workspace may invoke these commands. The pending verifier
// belongs to this process and never reaches the renderer or browser.
static PENDING: Mutex<Option<Pending>> = Mutex::new(None);
const TTL: Duration = Duration::from_secs(120);
fn expired() -> AppError {
    AppError::new(
        "AUTH_RETURN_EXPIRED",
        "Browser sign-in ended. Start again from this window.",
    )
}
pub fn cancel() {
    if let Ok(mut slot) = PENDING.lock() {
        *slot = None;
    }
}
fn active(p: &Pending, attempt: &str, generation: &str) -> bool {
    p.id == attempt && p.generation == generation && p.started.elapsed() < TTL
}
pub fn verifier(attempt: &str, generation: &str) -> Result<String> {
    PENDING
        .lock()
        .map_err(|_| expired())?
        .as_ref()
        .filter(|p| active(p, attempt, generation))
        .map(|p| p.verifier.clone())
        .ok_or_else(expired)
}

#[tauri::command]
pub async fn auth_browser_begin(
    state: tauri::State<'_, crate::core::state::AppState>,
) -> Result<serde_json::Value> {
    let generation = state.db.transition_generation()?;
    if state.db.has_access() {
        return Err(expired());
    }
    let compatible = super::client()?
        .get(format!("{BASE}/desktop-return"))
        .timeout(Duration::from_secs(3))
        .send()
        .await
        .map_err(|_| expired())?;
    if !compatible.status().is_success()
        || compatible.content_length().is_some_and(|bytes| bytes > 512)
    {
        return Err(expired());
    }
    let bytes = compatible.bytes().await.map_err(|_| expired())?;
    if serde_json::from_slice::<serde_json::Value>(&bytes)
        .ok()
        .and_then(|value| value["version"].as_u64())
        != Some(1)
    {
        return Err(expired());
    }
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| expired())?;
    let port = listener.local_addr().map_err(|_| expired())?.port();
    let nonce = Uuid::new_v4().simple().to_string();
    let id = Uuid::new_v4().to_string();
    let verifier =
        URL_SAFE_NO_PAD.encode([Uuid::new_v4().into_bytes(), Uuid::new_v4().into_bytes()].concat());
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let url = format!(
        "{}#desktop={port}.{nonce}.{challenge}",
        auth_browser_url("google".into())?
    );
    let mut slot = PENDING.lock().map_err(|_| expired())?;
    if generation != state.db.transition_generation()? {
        return Err(expired());
    }
    *slot = Some(Pending {
        id: id.clone(),
        state: nonce,
        generation,
        verifier,
        started: Instant::now(),
        listener: Some(listener),
        cancelled: CancellationToken::new(),
    });
    let attempt = id.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(TTL).await;
        auth_browser_cancel(attempt);
    });
    Ok(serde_json::json!({"url":url,"attempt":id}))
}

#[tauri::command]
pub fn auth_browser_cancel(attempt: String) {
    if let Ok(mut slot) = PENDING.lock() {
        if slot.as_ref().is_some_and(|p| p.id == attempt) {
            *slot = None;
        }
    }
}

#[tauri::command]
pub async fn auth_browser_wait(
    state: tauri::State<'_, crate::core::state::AppState>,
    attempt: String,
) -> Result<String> {
    let generation = state.db.transition_generation()?;
    let (listener, nonce, cancel) = {
        let mut slot = PENDING.lock().map_err(|_| expired())?;
        let p = slot
            .as_mut()
            .filter(|p| active(p, &attempt, &generation))
            .ok_or_else(expired)?;
        (
            p.listener.take().ok_or_else(expired)?,
            p.state.clone(),
            p.cancelled.clone(),
        )
    };
    let code = tokio::select! {
        _ = cancel.cancelled() => return Err(expired()),
        value = receive(listener, &nonce) => value?,
    };
    verifier(&attempt, &state.db.transition_generation()?)?;
    Ok(code)
}

async fn receive(listener: TcpListener, nonce: &str) -> Result<String> {
    let origin = url::Url::parse(BASE)
        .map_err(|_| expired())?
        .origin()
        .ascii_serialization();
    let host = listener.local_addr().map_err(|_| expired())?.to_string();
    loop {
        let (socket, _) = listener.accept().await.map_err(|_| expired())?;
        if let Ok(Some(code)) = timeout(
            Duration::from_secs(2),
            callback(socket, &host, &origin, nonce),
        )
        .await
        {
            return Ok(code);
        }
    }
}

async fn callback(mut stream: TcpStream, host: &str, origin: &str, nonce: &str) -> Option<String> {
    let mut buf = [0; 8192];
    let mut n = 0;
    let end = loop {
        let count = stream.read(&mut buf[n..]).await.ok()?;
        if count == 0 {
            return None;
        }
        n += count;
        if let Some(end) = buf[..n].windows(4).position(|w| w == b"\r\n\r\n") {
            break end + 4;
        }
    };
    let headers = std::str::from_utf8(&buf[..end]).ok()?;
    let mut lines = headers.lines();
    let method = lines.next()?;
    let fields = lines
        .filter_map(|line| line.split_once(':'))
        .collect::<Vec<_>>();
    let one = |name: &str| {
        let mut matching = fields.iter().filter(|(k, _)| k.eq_ignore_ascii_case(name));
        let value = matching.next()?.1.trim();
        matching.next().is_none().then_some(value)
    };
    if one("Host")? != host
        || one("Origin")? != origin
        || fields
            .iter()
            .any(|(k, _)| k.eq_ignore_ascii_case("Transfer-Encoding"))
    {
        return None;
    }
    let response = format!("HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: POST\r\nAccess-Control-Allow-Private-Network: true\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
    if method == "OPTIONS /desktop HTTP/1.1" && one("Access-Control-Request-Method")? == "POST" {
        stream.write_all(response.as_bytes()).await.ok()?;
        return None;
    }
    if method != "POST /desktop HTTP/1.1"
        || one("Content-Type")? != "text/plain"
        || one("Content-Length")? != "76"
        || end + 76 > buf.len()
        || n > end + 76
    {
        return None;
    }
    stream.read_exact(&mut buf[n..end + 76]).await.ok()?;
    let (state, code) = std::str::from_utf8(&buf[end..end + 76])
        .ok()?
        .split_once('.')?;
    if state != nonce
        || code.len() != 43
        || !code
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }
    stream.write_all(response.as_bytes()).await.ok()?;
    Some(code.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn loopback_only_accepts_the_correct_origin_state_and_one_code() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/desktop", listener.local_addr().unwrap());
        let origin = url::Url::parse(BASE)
            .unwrap()
            .origin()
            .ascii_serialization();
        let nonce = "a".repeat(32);
        let body = format!("{}.{}", nonce, "b".repeat(43));
        let task = tokio::spawn(async move { receive(listener, &nonce).await });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(3))
            .build()
            .unwrap();
        for (site, message) in [
            ("https://invalid.example", body.clone()),
            (
                origin.as_str(),
                format!("{}.{}", "c".repeat(32), "b".repeat(43)),
            ),
            (origin.as_str(), "invalid".into()),
        ] {
            assert!(client
                .post(&endpoint)
                .header("Origin", site)
                .header("Content-Type", "text/plain")
                .body(message)
                .send()
                .await
                .is_err());
        }
        let send = || {
            client
                .post(&endpoint)
                .header("Origin", &origin)
                .header("Content-Type", "text/plain")
                .body(body.clone())
                .send()
        };
        assert_eq!(send().await.unwrap().status(), 204);
        assert_eq!(task.await.unwrap().unwrap(), "b".repeat(43));
        assert!(send().await.is_err());
    }

    #[test]
    fn cancellation_is_scoped_and_expired_attempts_do_not_reopen() {
        let mut p = Pending {
            id: "second".into(),
            state: "nonce".into(),
            generation: "A".into(),
            verifier: "private".into(),
            started: Instant::now(),
            listener: None,
            cancelled: CancellationToken::new(),
        };
        assert!(!active(&p, "first", "A"));
        assert!(!active(&p, "second", "B"));
        assert!(active(&p, "second", "A"));
        p.started -= TTL;
        assert!(!active(&p, "second", "A"));
        let token = p.cancelled.clone();
        drop(p);
        assert!(token.is_cancelled());
    }
}

//! Development-only, no-inference check that a fresh private Google profile
//! cannot adopt a standalone CLI/IDE login. Never copies or prints credentials.
use prompt_router_core::{
    execution::{
        runtime,
        sign_in::{self, BrowserSignIn},
    },
    transport::acp::AcpClient,
};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args_os().skip(1);
    let root = PathBuf::from(args.next().ok_or("Pass the app-owned runtime root")?);
    let data = PathBuf::from(args.next().ok_or("Pass an empty app-owned probe profile")?);
    let browser_helper = args.next().map(PathBuf::from);
    let provider = args
        .next()
        .and_then(|value| value.into_string().ok())
        .unwrap_or_else(|| "google".into());
    let tls_probe = provider == "google-tls";
    let provider = if tls_probe {
        "google".to_string()
    } else {
        provider
    };
    if !matches!(provider.as_str(), "google" | "openai" | "claude") {
        return Err("Unknown provider".into());
    }
    if data.exists() {
        return Err("Probe profile must be new".into());
    }
    runtime::initialize(root, data)?;
    if provider != "google" {
        let binary = runtime::binary(&provider).ok_or("App-owned provider is not installed")?;
        let workspace = runtime::workspace(&provider)?;
        let opened = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let signal = opened.clone();
        let cancel = CancellationToken::new();
        let stop = cancel.clone();
        let browser = BrowserSignIn::with_helper(
            &provider,
            Arc::new(move |_| {
                signal.store(true, std::sync::atomic::Ordering::SeqCst);
                stop.cancel();
                Ok(())
            }),
            browser_helper.ok_or("Pass the browser helper")?,
        )?;
        let result = tokio::time::timeout(Duration::from_secs(25), async {
            if provider == "openai" {
                sign_in::codex(&binary, workspace.path(), cancel, browser).await
            } else {
                sign_in::claude(&binary, workspace.path(), cancel, browser).await
            }
        })
        .await?;
        if !opened.load(std::sync::atomic::Ordering::SeqCst)
            || !result.is_err_and(|error| error.code == "CANCELLED")
        {
            return Err(
                "The official provider did not hand browser authorization to the parent".into(),
            );
        }
        println!(
            "{}",
            serde_json::json!({"provider":provider,"freshPrivateProfile":true,"browserHandedToParent":true,"inferenceRequests":0})
        );
        return Ok(());
    }
    let binary = runtime::binary("google").ok_or("App-owned Antigravity is not installed")?;
    let workspace = runtime::workspace("google")?;
    let mut client =
        AcpClient::spawn(&binary, &runtime::antigravity_arguments(), workspace.path())?;
    client.initialize(CancellationToken::new()).await?;
    let result = client
        .request(
            "session/new",
            serde_json::json!({"cwd":workspace.path(),"mcpServers":[]}),
            Arc::new(|_| {}),
            Arc::default(),
            CancellationToken::new(),
            Duration::from_secs(30),
        )
        .await;
    match result {
        Err(error) if error.code == "AUTH_REQUIRED" => {
            drop(client);
            let mut browser_started = false;
            if let Some(helper) = browser_helper {
                let opened = Arc::new(std::sync::atomic::AtomicBool::new(false));
                let signal = opened.clone();
                let cancel = CancellationToken::new();
                let browser = BrowserSignIn::with_helper(
                    "google",
                    Arc::new(move |url| {
                        if tls_probe {
                            let url = url.to_string();
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_millis(200));
                                let _ = tls_callback(&url);
                            });
                        }
                        signal.store(true, std::sync::atomic::Ordering::SeqCst);
                        Ok(())
                    }),
                    helper,
                )?;
                // Require the real CLI to hand the URL to the parent. A log
                // saying it opened a browser would not prove profile isolation.
                let native_opened = opened.clone();
                let native_stop = cancel.clone();
                let watcher = tokio::spawn(async move {
                    for _ in 0..300 {
                        if !tls_probe && native_opened.load(std::sync::atomic::Ordering::SeqCst) {
                            tokio::time::sleep(Duration::from_millis(500)).await;
                            native_stop.cancel();
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(100)).await;
                    }
                    native_stop.cancel();
                });
                let outcome = sign_in::antigravity(
                    &binary,
                    &runtime::antigravity_arguments(),
                    workspace.path(),
                    cancel,
                    browser,
                )
                .await;
                watcher.abort();
                browser_started = opened.load(std::sync::atomic::Ordering::SeqCst);
                let expected = if tls_probe {
                    "AUTH_CODE_REJECTED"
                } else {
                    "CANCELLED"
                };
                if !browser_started || !outcome.as_ref().is_err_and(|error| error.code == expected)
                {
                    return Err(format!(
                        "Browser/TLS probe failed: {}",
                        outcome
                            .err()
                            .map(|error| error.code)
                            .unwrap_or_else(|| "UNEXPECTED_SUCCESS".into())
                    )
                    .into());
                }
            }
            println!(
                "{}",
                serde_json::json!({"freshPrivateGoogleProfile":true,"adoptedExistingLogin":false,"browserHandedToParent":browser_started,"verifiedTokenEndpointTls":tls_probe,"realAuthorizationCodeUsed":false,"inferenceRequests":0})
            );
            Ok(())
        }
        Err(error) => Err(format!("Fresh-profile check was inconclusive: {}", error.code).into()),
        Ok(_) => Err(
            "Fresh profile unexpectedly accepted a session; isolation needs investigation".into(),
        ),
    }
}

// Developer-only TLS check: send one deliberately invalid code to a fresh
// loopback listener. Google must reject it with invalid_grant over verified TLS.
// No real browser/account grant or usable credential is involved.
fn tls_callback(authorization: &str) -> Result<(), Box<dyn std::error::Error>> {
    use std::io::{Read, Write};
    let authorization = url::Url::parse(authorization)?;
    let state = authorization
        .query_pairs()
        .find(|(key, _)| key == "state")
        .ok_or("No state")?
        .1
        .into_owned();
    let redirect = authorization
        .query_pairs()
        .find(|(key, _)| key == "redirect_uri")
        .ok_or("No callback")?
        .1
        .into_owned();
    let mut redirect = url::Url::parse(&redirect)?;
    if redirect.scheme() != "http"
        || !matches!(redirect.host_str(), Some("localhost" | "127.0.0.1"))
    {
        return Err("Expected local callback".into());
    }
    redirect
        .query_pairs_mut()
        .append_pair("state", &state)
        .append_pair("code", "prompt-router-deliberately-invalid-tls-probe");
    let host = redirect.host_str().ok_or("No host")?;
    let port = redirect.port().ok_or("No port")?;
    let mut stream = std::net::TcpStream::connect((host, port))?;
    stream.set_read_timeout(Some(Duration::from_secs(3)))?;
    stream.set_write_timeout(Some(Duration::from_secs(3)))?;
    write!(
        stream,
        "GET {}?{} HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n",
        redirect.path(),
        redirect.query().unwrap_or_default()
    )?;
    let mut reply = [0u8; 1024];
    let _ = stream.read(&mut reply)?;
    Ok(())
}

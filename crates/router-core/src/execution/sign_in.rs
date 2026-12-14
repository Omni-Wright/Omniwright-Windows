//! Official browser sign-in only. Temporary OAuth URLs stay in native memory.
use crate::{
    core::errors::{AppError, Result},
    transport::acp::AcpClient,
};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;

pub type OpenBrowser = Arc<dyn Fn(&str) -> Result<()> + Send + Sync>;
pub struct BrowserSignIn {
    provider: String,
    open: OpenBrowser,
    opened: Mutex<bool>,
    helper: PathBuf,
    pub(crate) failed: CancellationToken,
}
impl BrowserSignIn {
    pub fn new(provider: &str, open: OpenBrowser) -> Result<Arc<Self>> {
        Self::with_helper(provider, open, std::env::current_exe()?)
    }
    pub fn with_helper(provider: &str, open: OpenBrowser, helper: PathBuf) -> Result<Arc<Self>> {
        if !matches!(provider, "google" | "claude" | "openai") {
            return Err(AppError::new(
                "UNSUPPORTED",
                "Choose a browser sign-in provider.",
            ));
        }
        Ok(Arc::new(Self {
            provider: provider.into(),
            open,
            opened: Mutex::new(false),
            helper,
            failed: CancellationToken::new(),
        }))
    }
    pub fn observe(&self, line: &str) -> Result<bool> {
        static LINKS: OnceLock<regex::Regex> = OnceLock::new();
        let links = LINKS.get_or_init(|| regex::Regex::new(r#"https://[^\s\x1b<>\"']+"#).unwrap());
        for candidate in links.find_iter(line) {
            let candidate = candidate.as_str().trim_end_matches([',', '.', ')', ']']);
            let Ok(url) = url::Url::parse(candidate) else {
                continue;
            };
            if !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
                continue;
            }
            let allowed = match self.provider.as_str() {
                "openai" => {
                    url.host_str() == Some("auth.openai.com") && url.path() == "/oauth/authorize"
                }
                "google" => {
                    url.host_str() == Some("accounts.google.com")
                        && url.path().starts_with("/o/oauth2/")
                }
                "claude" => {
                    let official = (url.host_str() == Some("claude.com")
                        && url.path() == "/cai/oauth/authorize")
                        || (url.host_str() == Some("claude.ai")
                            && url.path() == "/oauth/authorize");
                    // The CLI prints a manual-code URL as its fallback. Opening
                    // that URL would strand a GUI user at a paste-code prompt.
                    // Its browser hook supplies the actual loopback callback URL.
                    official
                        && url
                            .query_pairs()
                            .find(|(key, _)| key == "redirect_uri")
                            .and_then(|(_, value)| url::Url::parse(&value).ok())
                            .is_some_and(|redirect| {
                                redirect.scheme() == "http"
                                    && matches!(
                                        redirect.host_str(),
                                        Some("localhost" | "127.0.0.1" | "[::1]")
                                    )
                                    && redirect.port().is_some_and(|port| port > 0)
                                    && redirect.path() == "/callback"
                                    && redirect.username().is_empty()
                                    && redirect.password().is_none()
                            })
                }
                _ => false,
            };
            if !allowed {
                continue;
            }
            let mut opened = self.opened.lock().map_err(|_| Self::browser_error())?;
            if !*opened {
                if (self.open)(candidate).is_err() {
                    self.failed.cancel();
                    return Err(Self::browser_error());
                }
                *opened = true;
            }
            return Ok(true);
        }
        Ok(false)
    }
    pub(crate) fn browser_error() -> AppError {
        AppError::new(
            "BROWSER",
            "The sign-in page could not open. Check your default browser and try signing in again.",
        )
    }
}

const BRIDGE_ADDRESS: &str = "PROMPT_ROUTER_AUTH_BRIDGE";
const BRIDGE_KEY: &str = "PROMPT_ROUTER_AUTH_BRIDGE_KEY";

struct BrowserBridge {
    address: std::net::SocketAddr,
    key: String,
    task: tokio::task::JoinHandle<()>,
    commands: Option<tempfile::TempDir>,
}
impl BrowserBridge {
    fn environment(
        &self,
        browser: &BrowserSignIn,
    ) -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
        let mut environment = vec![
            ("BROWSER".into(), browser.helper.as_os_str().into()),
            (BRIDGE_ADDRESS.into(), self.address.to_string().into()),
            (BRIDGE_KEY.into(), self.key.clone().into()),
        ];
        if let Some(commands) = &self.commands {
            environment.push((
                "SSL_CERT_FILE".into(),
                commands.path().join("trusted-roots.pem").into_os_string(),
            ));
        }
        environment
    }
    async fn start(browser: Arc<BrowserSignIn>, cwd: &Path) -> Result<Self> {
        // Native Antigravity uses %SYSTEMROOT%/System32/rundll32.exe, ignoring
        // BROWSER and PATH. Relay only this child's URL launch to the desktop
        // parent; never give the provider the user's real profile directories.
        let commands = if cfg!(windows) && browser.provider == "google" {
            let commands = tempfile::Builder::new()
                .prefix("browser-")
                .tempdir_in(cwd)?;
            std::fs::create_dir(commands.path().join("System32"))?;
            let helper = commands.path().join("System32/rundll32.exe");
            if std::fs::hard_link(&browser.helper, &helper).is_err() {
                std::fs::copy(&browser.helper, &helper)?;
            }
            // Winsock expands its registered provider DLL paths using this
            // child's SystemRoot. Keep the Windows providers available in the
            // private launch root without changing the machine or its files.
            let system = PathBuf::from(
                std::env::var_os("SystemRoot").ok_or_else(BrowserSignIn::browser_error)?,
            )
            .join("System32");
            for name in [
                "mswsock.dll",
                "winrnr.dll",
                "pnrpnsp.dll",
                "NLAapi.dll",
                "wshbth.dll",
                "napinsp.dll",
                "nlansp_c.dll",
                "fwpuclnt.dll",
            ] {
                if system.join(name).is_file() {
                    std::fs::copy(
                        system.join(name),
                        commands.path().join("System32").join(name),
                    )?;
                }
            }
            #[cfg(windows)]
            super::tls_roots::snapshot(&commands.path().join("trusted-roots.pem"))?;
            Some(commands)
        } else {
            None
        };
        let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).await?;
        let address = listener.local_addr()?;
        let key = uuid::Uuid::new_v4().to_string();
        let expected = key.clone();
        let task = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let work = async {
                    let mut reader = BufReader::new(stream);
                    let mut bytes = Vec::new();
                    (&mut reader)
                        .take(32_769)
                        .read_until(b'\n', &mut bytes)
                        .await?;
                    if bytes.len() > 32_768 {
                        return Ok::<_, AppError>(());
                    }
                    let Ok(message) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
                        return Ok(());
                    };
                    if message["key"].as_str() != Some(expected.as_str()) {
                        return Ok(());
                    }
                    let accepted = match message["url"].as_str() {
                        Some(url) => browser.observe(url).unwrap_or(false),
                        None => false,
                    };
                    if !accepted {
                        browser.failed.cancel();
                    }
                    reader
                        .get_mut()
                        .write_all(if accepted { b"1" } else { b"0" })
                        .await?;
                    Ok(())
                };
                let _ = tokio::time::timeout(Duration::from_secs(3), work).await;
            }
        });
        Ok(Self {
            address,
            key,
            task,
            commands,
        })
    }
}
impl Drop for BrowserBridge {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Metadata must never initiate an interactive login. Reuse the browser relay
/// so even the native Windows launcher fails closed when credentials expire.
pub async fn antigravity_metadata(
    binary: &Path,
    args: &[String],
    cwd: &Path,
) -> Result<super::runner::ProcessOutput> {
    let browser = BrowserSignIn::new("google", Arc::new(|_| Err(BrowserSignIn::browser_error())))?;
    let bridge = BrowserBridge::start(browser.clone(), cwd).await?;
    let environment = bridge.environment(&browser);
    let auth_required = || {
        AppError::new(
            "AUTH_REQUIRED",
            "Antigravity needs sign-in before quota can be checked. Sign in with Google and retry.",
        )
    };
    tokio::select! {
        biased;
        _ = browser.failed.cancelled() => Err(auth_required()),
        result = super::runner::run_with_environment(
            binary, args, cwd, "", Duration::from_secs(20), CancellationToken::new(),
            |line| {
                if browser.observe(&line)? { return Err(auth_required()); }
                Ok(())
            },
            &environment,
        ) => {
            if browser.failed.is_cancelled() { Err(auth_required()) } else { result }
        },
    }
}

/// Browser-hook mode runs before the desktop app initializes. It relays the
/// official CLI's automatic URL to the waiting parent, outside the CLI's job.
/// No authorization URL or credential is written to disk or printed.
pub fn forward_browser_request() -> Option<Result<()>> {
    let address = std::env::var(BRIDGE_ADDRESS).ok()?;
    let key = std::env::var(BRIDGE_KEY).ok()?;
    let url = std::env::args()
        .skip(1)
        .find(|arg| arg.starts_with("https://"))?;
    Some((|| {
        use std::io::{Read, Write};
        let address: std::net::SocketAddr = address
            .parse()
            .map_err(|_| BrowserSignIn::browser_error())?;
        if !address.ip().is_loopback()
            || address.port() == 0
            || key.len() != 36
            || url.len() > 16_384
        {
            return Err(BrowserSignIn::browser_error());
        }
        let mut stream = std::net::TcpStream::connect_timeout(&address, Duration::from_secs(2))?;
        stream.set_write_timeout(Some(Duration::from_secs(3)))?;
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        let mut bytes = serde_json::to_vec(&serde_json::json!({"key":key,"url":url}))?;
        bytes.push(b'\n');
        stream.write_all(&bytes)?;
        let mut accepted = [0];
        stream.read_exact(&mut accepted)?;
        if accepted != *b"1" {
            return Err(BrowserSignIn::browser_error());
        }
        Ok(())
    })())
}

pub(crate) async fn read_links(
    reader: impl AsyncRead + Unpin,
    browser: &BrowserSignIn,
) -> Result<()> {
    let mut reader = BufReader::new(reader);
    let mut total = 0;
    loop {
        let mut line = Vec::new();
        let n = (&mut reader)
            .take(65_537)
            .read_until(b'\n', &mut line)
            .await?;
        if n == 0 {
            return Ok(());
        }
        total += n;
        if n > 65_536 || total > 2_000_000 {
            return Err(AppError::new(
                "AUTH_OUTPUT_LIMIT",
                "The sign-in provider returned too much output. Try again.",
            ));
        }
        browser.observe(&String::from_utf8_lossy(&line))?;
    }
}

pub async fn antigravity(
    binary: &Path,
    args: &[String],
    cwd: &Path,
    cancel: CancellationToken,
    browser: Arc<BrowserSignIn>,
) -> Result<AcpClient> {
    super::runtime::validate_binary(binary)?;
    let mut bridge = BrowserBridge::start(browser.clone(), cwd).await?;
    let mut agent = AcpClient::spawn_for_sign_in(
        binary,
        args,
        cwd,
        browser.clone(),
        &bridge.environment(&browser),
        bridge.commands.take(),
    )?;
    let initialized = agent.initialize(cancel.clone()).await?;
    if !initialized["authMethods"]
        .as_array()
        .is_some_and(|rows| rows.iter().any(|row| row["id"] == "oauth-personal"))
        || !initialized["agentCapabilities"]["auth"]["logout"].is_object()
    {
        return Err(AppError::new(
            "UNSUPPORTED",
            "Update Antigravity to a version with browser sign-in.",
        ));
    }
    // Explicit Sign in clears only this app-owned profile before asking the
    // user to authorize. Native keyring access is disabled by its environment.
    agent
        .request(
            "logout",
            serde_json::json!({}),
            Arc::new(|_| {}),
            Arc::default(),
            cancel.clone(),
            Duration::from_secs(20),
        )
        .await?;
    agent
        .request(
            "authenticate",
            serde_json::json!({"methodId":"oauth-personal"}),
            Arc::new(|_| {}),
            Arc::default(),
            cancel,
            Duration::from_secs(300),
        )
        .await?;
    Ok(agent)
}

pub async fn codex(
    binary: &Path,
    cwd: &Path,
    cancel: CancellationToken,
    browser: Arc<BrowserSignIn>,
) -> Result<()> {
    let args = [
        "app-server",
        "-c",
        "forced_login_method=\"chatgpt\"",
        "-c",
        "analytics.enabled=false",
    ]
    .map(str::to_owned);
    let mut client = AcpClient::spawn_codex(binary, &args, cwd)?;
    let emit = Arc::new(|_| {});
    let broker = Arc::new(crate::transport::acp::PermissionBroker::default());
    client.request("initialize", serde_json::json!({"clientInfo":{"name":"omniwright","title":"Omniwright","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":false}}), emit.clone(), broker.clone(), cancel.clone(), Duration::from_secs(20)).await?;
    client.notify_initialized().await?;
    // app-server deliberately does not open a browser. Its callback and token
    // writes stay in the isolated CLI while the host opens its returned URL.
    let login = client
        .request(
            "account/login/start",
            serde_json::json!({"type":"chatgpt"}),
            emit.clone(),
            broker.clone(),
            cancel.clone(),
            Duration::from_secs(30),
        )
        .await?;
    let id = login["loginId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .ok_or_else(|| AppError::new("AUTH_REQUIRED", "Codex did not start browser sign-in."))?;
    let result = async {
        let url = login["authUrl"]
            .as_str()
            .ok_or_else(BrowserSignIn::browser_error)?;
        if !browser.observe(url)? {
            return Err(BrowserSignIn::browser_error());
        }
        let completed = client.wait_for_login(id, cancel.clone()).await?;
        if completed["success"] != true {
            return Err(AppError::new(
                "AUTH_REQUIRED",
                "Codex sign-in did not finish. Try signing in again.",
            ));
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = client
            .request(
                "account/login/cancel",
                serde_json::json!({"loginId":id}),
                emit,
                broker,
                CancellationToken::new(),
                Duration::from_secs(1),
            )
            .await;
    }
    result
}

pub async fn claude(
    binary: &Path,
    cwd: &Path,
    cancel: CancellationToken,
    browser: Arc<BrowserSignIn>,
) -> Result<()> {
    if !binary.is_absolute() || !binary.is_file() {
        return Err(AppError::new(
            "CLI_MISSING",
            "Install Claude Code from Providers first.",
        ));
    }
    super::runtime::validate_binary(binary)?;
    let bridge = BrowserBridge::start(browser.clone(), cwd).await?;
    let mut command = Command::new(binary);
    command
        .args(["auth", "login", "--claudeai"])
        .current_dir(cwd)
        .env_clear()
        .envs(super::runtime::environment(
            binary,
            super::runner::environment(),
        ))
        .env("NO_COLOR", "1")
        .env("BROWSER", &browser.helper)
        .env(BRIDGE_ADDRESS, bridge.address.to_string())
        .env(BRIDGE_KEY, &bridge.key)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    if cancel.is_cancelled() {
        return Err(AppError::new("CANCELLED", "Sign-in cancelled."));
    }
    let mut child = command.spawn()?;
    #[cfg(windows)]
    let _job = super::job::ProcessJob::assign(
        child
            .id()
            .ok_or_else(|| AppError::new("PROCESS", "The sign-in process is unavailable."))?,
    )?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::new("PROCESS", "Sign-in output is unavailable."))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| AppError::new("PROCESS", "Sign-in output is unavailable."))?;
    let work = async {
        let (_, _, status) = tokio::try_join!(
            read_links(stdout, &browser),
            read_links(stderr, &browser),
            async { child.wait().await.map_err(AppError::from) }
        )?;
        if !status.success() {
            return Err(AppError::new(
                "AUTH_REQUIRED",
                "Claude sign-in did not finish. Complete the browser sign-in and try again.",
            ));
        }
        Ok(())
    };
    let result = tokio::select! {
        _ = browser.failed.cancelled() => Err(BrowserSignIn::browser_error()),
        result = work => result,
        _ = cancel.cancelled() => Err(AppError::new("CANCELLED", "Sign-in cancelled.")),
        _ = tokio::time::sleep(Duration::from_secs(300)) => Err(AppError::new("TIMEOUT", "Sign-in timed out. Click Sign in to open a new browser session.")),
    };
    if result.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_provider_authorization_pages_open_and_duplicates_are_ignored() {
        for (provider, valid) in [
            (
                "google",
                "https://accounts.google.com/o/oauth2/v2/auth?state=private",
            ),
            ("claude", "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A12345%2Fcallback&state=private"),
        ] {
            let opened = Arc::new(Mutex::new(Vec::new()));
            let sink = opened.clone();
            let browser = BrowserSignIn::new(
                provider,
                Arc::new(move |url| {
                    sink.lock().unwrap().push(url.to_owned());
                    Ok(())
                }),
            )
            .unwrap();
            for bad in [
                "https://accounts.google.com.evil.test/o/oauth2/auth",
                "https://claude.ai.evil.test/oauth/authorize",
                "https://claude.ai/settings",
                "https://evil.test/oauth/authorize",
                "https://user:secret@claude.ai/oauth/authorize",
                "http://claude.ai/oauth/authorize",
                "https://claude.com/cai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback",
                "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Fevil.test%3A12345%2Fcallback",
            ] {
                assert!(!browser.observe(bad).unwrap());
            }
            assert!(browser
                .observe(&format!("Open this link: {valid}\n"))
                .unwrap());
            assert!(browser.observe(valid).unwrap());
            assert_eq!(*opened.lock().unwrap(), [valid]);
        }
    }
    #[test]
    fn browser_failure_contains_no_temporary_oauth_url() {
        let browser =
            BrowserSignIn::new("claude", Arc::new(|url| Err(AppError::new("RAW", url)))).unwrap();
        let error = browser
            .observe("https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A12345%2Fcallback&state=secret")
            .unwrap_err();
        assert_eq!(error.code, "BROWSER");
        assert!(!error.message.contains("secret"));
        assert!(browser.failed.is_cancelled());
    }
}

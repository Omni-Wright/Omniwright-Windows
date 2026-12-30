//! ACP v1 JSON-RPC over stdio. Native executable/arguments are supplied by the
//! trusted host, never arbitrary WebView commands. No terminal/filesystem tools
//! are advertised, and permission requests always go through a one-shot broker.
use crate::{
    core::errors::{AppError, Result},
    execution::runner,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
    sync::oneshot,
};
use tokio_util::sync::CancellationToken;
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct PermissionOption {
    pub id: String,
    pub label: String,
    pub kind: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct PermissionRequest {
    pub ticket: String,
    pub title: String,
    pub options: Vec<PermissionOption>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AgentEvent {
    Progress {
        text: String,
    },
    TextSnapshot {
        text: String,
    },
    Text {
        delta: String,
    },
    Reasoning {
        delta: String,
    },
    Tool {
        id: String,
        title: String,
        status: String,
    },
    Usage {
        input: Option<u64>,
        output: Option<u64>,
    },
    Permission {
        request: PermissionRequest,
    },
    Error {
        code: String,
        message: String,
    },
}
struct Pending {
    request: PermissionRequest,
    reply: oneshot::Sender<Option<String>>,
    generation: Option<String>,
}
#[derive(Default)]
pub struct PermissionBroker {
    pending: Arc<Mutex<HashMap<String, Pending>>>,
    owner: Option<crate::database::Database>,
}
impl PermissionBroker {
    pub fn scoped(&self, db: crate::database::Database) -> Result<Self> {
        Ok(Self {
            pending: self.pending.clone(),
            owner: Some(db.pin()?),
        })
    }
    fn generation(&self) -> Result<Option<String>> {
        self.owner.as_ref().map(|db| db.generation()).transpose()
    }
    pub fn cancel_all(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            for (_, entry) in pending.drain() {
                let _ = entry.reply.send(None);
            }
        }
    }
    pub fn pending(&self) -> Vec<PermissionRequest> {
        let Ok(generation) = self.generation() else {
            return vec![];
        };
        self.pending
            .lock()
            .map(|rows| {
                rows.values()
                    .filter(|entry| entry.generation == generation)
                    .map(|entry| entry.request.clone())
                    .collect()
            })
            .unwrap_or_default()
    }
    pub fn respond(&self, ticket: &str, option: Option<&str>) -> Result<()> {
        let generation = self.generation()?;
        let mut pending = self
            .pending
            .lock()
            .map_err(|_| AppError::new("STATE", "Permission state unavailable."))?;
        let choices = pending
            .get(ticket)
            .ok_or_else(|| AppError::new("PERMISSION_EXPIRED", "This request has expired."))?;
        if choices.generation != generation {
            return Err(AppError::new(
                "PERMISSION_EXPIRED",
                "This request belongs to a different account session.",
            ));
        }
        if option.is_some_and(|value| !choices.request.options.iter().any(|v| v.id == value)) {
            return Err(AppError::new(
                "PERMISSION_OPTION",
                "Choose one of the offered options.",
            ));
        }
        if let Some(entry) = pending.remove(ticket) {
            let _ = entry.reply.send(option.map(str::to_owned));
        }
        Ok(())
    }
    pub(crate) async fn ask(
        &self,
        title: &str,
        options: Vec<PermissionOption>,
        emit: &Arc<dyn Fn(AgentEvent) + Send + Sync>,
        cancel: &CancellationToken,
    ) -> Option<String> {
        let generation = self.generation().ok()?;
        if cancel.is_cancelled() {
            return None;
        }
        let options = options
            .into_iter()
            .filter(|v| {
                matches!(v.kind.as_str(), "allow_once" | "reject_once") && v.id.len() <= 128
            })
            .take(8)
            .collect::<Vec<_>>();
        if options.is_empty() {
            return None;
        }
        let ticket = crate::core::models::id();
        let (tx, rx) = oneshot::channel();
        if let Ok(mut pending) = self.pending.lock() {
            if self.generation().ok() != Some(generation.clone()) || cancel.is_cancelled() {
                return None;
            }
            if pending.len() >= 8 {
                return None;
            }
            pending.insert(
                ticket.clone(),
                Pending {
                    request: PermissionRequest {
                        ticket: ticket.clone(),
                        title: title.chars().take(12000).collect(),
                        options: options.clone(),
                    },
                    reply: tx,
                    generation: generation.clone(),
                },
            );
        } else {
            return None;
        }
        emit(AgentEvent::Permission {
            request: PermissionRequest {
                ticket: ticket.clone(),
                title: title.chars().take(12000).collect(),
                options,
            },
        });
        let choice = tokio::select! {_=cancel.cancelled()=>None,_=tokio::time::sleep(Duration::from_secs(60))=>None,answer=rx=>answer.ok().flatten()};
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&ticket);
        }
        if self.generation().ok() == Some(generation) {
            choice
        } else {
            None
        }
    }
}
pub struct AcpClient {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    sequence: u64,
    require_version: bool,
    #[cfg(windows)]
    _job: crate::execution::job::ProcessJob,
    stderr: tokio::task::JoinHandle<()>,
    sign_in_browser: Option<Arc<crate::execution::sign_in::BrowserSignIn>>,
    _browser_commands: Option<tempfile::TempDir>,
}
impl AcpClient {
    pub fn process_id(&self) -> Option<u32> {
        self.child.id()
    }
    pub fn spawn(binary: &Path, args: &[String], cwd: &Path) -> Result<Self> {
        Self::spawn_inner(binary, args, cwd, None, &[], None)
    }
    pub fn spawn_for_sign_in(
        binary: &Path,
        args: &[String],
        cwd: &Path,
        browser: Arc<crate::execution::sign_in::BrowserSignIn>,
        environment: &[(std::ffi::OsString, std::ffi::OsString)],
        browser_commands: Option<tempfile::TempDir>,
    ) -> Result<Self> {
        Self::spawn_inner(
            binary,
            args,
            cwd,
            Some(browser),
            environment,
            browser_commands,
        )
    }
    fn spawn_inner(
        binary: &Path,
        args: &[String],
        cwd: &Path,
        sign_in_browser: Option<Arc<crate::execution::sign_in::BrowserSignIn>>,
        environment: &[(std::ffi::OsString, std::ffi::OsString)],
        browser_commands: Option<tempfile::TempDir>,
    ) -> Result<Self> {
        if !runner::is_native_executable(binary) {
            return Err(AppError::new(
                "ACP_BINARY",
                "Choose an authorized native agent executable.",
            ));
        }
        crate::execution::runtime::validate_binary(binary)?;
        let mut provider_environment = runner::environment();
        provider_environment.extend(environment.iter().cloned());
        let mut provider_environment =
            crate::execution::runtime::environment(binary, provider_environment);
        if let Some(directory) = &browser_commands {
            // This trusted, app-owned launcher root applies only to explicit
            // Google sign-in. The provider's home/AppData/PATH remain isolated.
            provider_environment.retain(|(key, _)| !key.eq_ignore_ascii_case("SYSTEMROOT"));
            provider_environment.push(("SYSTEMROOT".into(), directory.path().as_os_str().into()));
        }
        let mut command = Command::new(binary);
        command
            .args(crate::execution::runtime::arguments(binary, args))
            .current_dir(cwd)
            .env_clear()
            .envs(provider_environment)
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command.spawn()?;
        #[cfg(windows)]
        let job = crate::execution::job::ProcessJob::assign(
            child
                .id()
                .ok_or_else(|| AppError::new("PROCESS", "Agent process unavailable."))?,
        )?;
        let input = child
            .stdin
            .take()
            .ok_or_else(|| AppError::new("PROCESS", "Agent input unavailable."))?;
        let output = BufReader::new(
            child
                .stdout
                .take()
                .ok_or_else(|| AppError::new("PROCESS", "Agent output unavailable."))?,
        );
        let mut error = child
            .stderr
            .take()
            .ok_or_else(|| AppError::new("PROCESS", "Agent diagnostics unavailable."))?;
        let browser = sign_in_browser.clone();
        let stderr = tokio::spawn(async move {
            if let Some(browser) = browser {
                if crate::execution::sign_in::read_links(&mut error, &browser)
                    .await
                    .is_err()
                {
                    browser.failed.cancel();
                }
                return;
            }
            let mut buffer = [0u8; 8192];
            while let Ok(n) = error.read(&mut buffer).await {
                if n == 0 {
                    break;
                }
            }
        });
        Ok(Self {
            child,
            input,
            output,
            sequence: 0,
            require_version: true,
            #[cfg(windows)]
            _job: job,
            stderr,
            sign_in_browser,
            _browser_commands: browser_commands,
        })
    }
    // Codex's documented stdio protocol omits the JSON-RPC version member.
    pub fn spawn_codex(binary: &Path, args: &[String], cwd: &Path) -> Result<Self> {
        let mut client = Self::spawn(binary, args, cwd)?;
        client.require_version = false;
        Ok(client)
    }
    pub async fn notify_initialized(&mut self) -> Result<()> {
        self.write(&json!({"method":"initialized"})).await
    }
    /// Wait for this Codex browser login, ignoring unrelated account updates.
    pub async fn wait_for_login(
        &mut self,
        login_id: &str,
        cancel: CancellationToken,
    ) -> Result<Value> {
        let work = async {
            loop {
                let mut bytes = Vec::new();
                let count = (&mut self.output)
                    .take(1_048_577)
                    .read_until(b'\n', &mut bytes)
                    .await?;
                if count == 0 {
                    return Err(AppError::new(
                        "ACP_EXIT",
                        "The sign-in provider closed before completion.",
                    ));
                }
                if bytes.len() > 1_048_576 {
                    return Err(AppError::new(
                        "ACP_LIMIT",
                        "The sign-in provider exceeded its response limit.",
                    ));
                }
                let message: Value = serde_json::from_slice(&bytes)?;
                if message["method"] == "account/login/completed"
                    && message["params"]["loginId"] == login_id
                {
                    return Ok(message["params"].clone());
                }
                if let Some(id) = message
                    .get("id")
                    .filter(|_| message.get("method").is_some())
                {
                    self.write(&json!({"id":id,"error":{"code":-32601,"message":"Client capability is disabled"}})).await?;
                }
            }
        };
        tokio::select! {
            result = work => result,
            _ = cancel.cancelled() => Err(AppError::new("CANCELLED", "Sign-in cancelled.")),
            _ = tokio::time::sleep(Duration::from_secs(300)) => Err(AppError::new("TIMEOUT", "Sign-in timed out. Try signing in again.")),
        }
    }
    async fn write(&mut self, value: &Value) -> Result<()> {
        let mut bytes = serde_json::to_vec(value)?;
        // A million-token text prompt can span several megabytes of JSON.
        // Incoming frames retain their separate, smaller safety limit.
        if bytes.len() > 32 * 1024 * 1024 {
            return Err(AppError::new(
                "ACP_LIMIT",
                "Agent request exceeded its limit.",
            ));
        }
        bytes.push(b'\n');
        self.input.write_all(&bytes).await?;
        self.input.flush().await?;
        Ok(())
    }
    pub async fn request(
        &mut self,
        method: &str,
        params: Value,
        emit: Arc<dyn Fn(AgentEvent) + Send + Sync>,
        broker: Arc<PermissionBroker>,
        cancel: CancellationToken,
        timeout: Duration,
    ) -> Result<Value> {
        self.sequence += 1;
        let id = self.sequence;
        let session = params.get("sessionId").cloned();
        let request = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
        tokio::select! {_=cancel.cancelled()=>return Err(AppError::new("CANCELLED","Agent cancelled.")),result=tokio::time::timeout(timeout,self.write(&request))=>result.map_err(|_|AppError::new("TIMEOUT","The agent did not read its request."))??};
        let browser_failed = self
            .sign_in_browser
            .as_ref()
            .map(|b| b.failed.clone())
            .unwrap_or_default();
        let work = async {
            loop {
                let mut bytes = Vec::new();
                let count = (&mut self.output)
                    .take(1_048_577)
                    .read_until(b'\n', &mut bytes)
                    .await?;
                if count == 0 {
                    return Err(AppError::new(
                        "ACP_EXIT",
                        "The agent exited before responding.",
                    ));
                }
                if bytes.len() > 1_048_576 {
                    return Err(AppError::new(
                        "ACP_LIMIT",
                        "Agent frame exceeded its limit.",
                    ));
                }
                if method == "authenticate" && !bytes.starts_with(b"{") {
                    if let Some(browser) = &self.sign_in_browser {
                        if browser.observe(&String::from_utf8_lossy(&bytes))? {
                            continue;
                        }
                    }
                }
                // Legacy ACP prints the authorization URL as a plain line.
                // Keep it out of app events and diagnostics.
                if method == "authenticate" && bytes.starts_with(b"Open the following link to authenticate the ACP server: https://accounts.google.com/") { continue; }
                let value: Value = serde_json::from_slice(&bytes)?;
                if self.require_version
                    && value.get("jsonrpc").and_then(Value::as_str) != Some("2.0")
                {
                    return Err(AppError::new("ACP_PROTOCOL", "Expected JSON-RPC 2.0."));
                }
                if value.get("id") == Some(&json!(id)) && value.get("method").is_none() {
                    if let Some(error) = value.get("error") {
                        let message = error["message"]
                            .as_str()
                            .unwrap_or_default()
                            .to_ascii_lowercase();
                        let (code, detail) = if message.contains("x509:")
                            || message.contains("certificate signed by unknown authority")
                            || message.contains("failed to verify certificate")
                        {
                            ("TLS_CERTIFICATE", "Antigravity could not verify Google's secure connection during sign-in. Check your system's trusted certificates and try again.")
                        } else if message.contains("invalid_grant") {
                            (
                                "AUTH_CODE_REJECTED",
                                "The sign-in code was rejected. Start a new browser sign-in.",
                            )
                        } else if error["code"] == -32000
                            || message.contains("auth")
                            || message.contains("sign in")
                        {
                            ("AUTH_REQUIRED","Sign in with Google in Providers, then refresh the Antigravity connection.")
                        } else if message.contains("quota") || message.contains("rate limit") {
                            ("QUOTA","Antigravity reported an account usage limit. Retry after your allowance recovers.")
                        } else {
                            ("ACP_ERROR","The agent rejected this operation. Check its official runtime for details.")
                        };
                        return Err(AppError::new(code, detail));
                    }
                    return Ok(value.get("result").cloned().unwrap_or(Value::Null));
                }
                match value.get("method").and_then(Value::as_str) {
                    Some("session/update") => {
                        let update = &value["params"]["update"];
                        match update["sessionUpdate"].as_str() {
                            Some("agent_message_chunk") => {
                                if let Some(text) = update["content"]["text"].as_str() {
                                    emit(AgentEvent::Text { delta: text.into() });
                                }
                            }
                            Some("agent_thought_chunk") => {
                                if let Some(text) = update["content"]["text"].as_str() {
                                    emit(AgentEvent::Reasoning { delta: text.into() });
                                }
                            }
                            Some("tool_call") | Some("tool_call_update") => {
                                emit(AgentEvent::Tool {
                                    id: update["toolCallId"]
                                        .as_str()
                                        .unwrap_or("")
                                        .chars()
                                        .take(128)
                                        .collect(),
                                    title: update["title"]
                                        .as_str()
                                        .unwrap_or("Agent tool")
                                        .chars()
                                        .take(500)
                                        .collect(),
                                    status: update["status"].as_str().unwrap_or("pending").into(),
                                })
                            }
                            _ => {}
                        }
                    }
                    Some("session/request_permission") => {
                        if let Some(request_id) = value.get("id") {
                            let options = value["params"]["options"]
                                .as_array()
                                .map(|rows| {
                                    rows.iter()
                                        .filter_map(|row| {
                                            Some(PermissionOption {
                                                id: row["optionId"].as_str()?.into(),
                                                label: row["name"]
                                                    .as_str()?
                                                    .chars()
                                                    .take(100)
                                                    .collect(),
                                                kind: row["kind"].as_str()?.into(),
                                            })
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            let choice = broker
                                .ask(
                                    value["params"]["toolCall"]["title"]
                                        .as_str()
                                        .unwrap_or("Agent requests permission"),
                                    options,
                                    &emit,
                                    &cancel,
                                )
                                .await;
                            let outcome = match choice {
                                Some(option) => json!({"outcome":"selected","optionId":option}),
                                None => json!({"outcome":"cancelled"}),
                            };
                            self.write(&json!({"jsonrpc":"2.0","id":request_id,"result":{"outcome":outcome}})).await?;
                        }
                    }
                    Some(_) => {
                        if let Some(request_id) = value.get("id") {
                            self.write(&json!({"jsonrpc":"2.0","id":request_id,"error":{"code":-32601,"message":"Client capability is disabled"}})).await?;
                        }
                    }
                    None => {}
                }
            }
        };
        let result = tokio::select! {_=browser_failed.cancelled()=>Err(crate::execution::sign_in::BrowserSignIn::browser_error()),_=cancel.cancelled()=>Err(AppError::new("CANCELLED","Agent cancelled.")),_=tokio::time::sleep(timeout)=>Err(AppError::new("TIMEOUT","The agent timed out. No retry was sent.")),result=work=>result};
        if result.is_err() {
            if let Some(session) = session {
                let _=tokio::time::timeout(Duration::from_millis(250),self.write(&json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":session}}))).await;
            }
            let _ = self.child.kill().await;
            let _ = self.child.wait().await;
        }
        result
    }
    pub async fn initialize(&mut self, cancel: CancellationToken) -> Result<Value> {
        let value=self.request("initialize",json!({"protocolVersion":1,"clientInfo":{"name":"omniwright","version":env!("CARGO_PKG_VERSION")},"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}),Arc::new(|_|{}),Arc::new(PermissionBroker::default()),cancel,Duration::from_secs(20)).await?;
        if value["protocolVersion"] != 1 {
            return Err(AppError::new(
                "ACP_VERSION",
                "This agent does not support ACP v1.",
            ));
        }
        Ok(value)
    }
}
impl Drop for AcpClient {
    fn drop(&mut self) {
        self.stderr.abort();
        let _ = self.child.start_kill();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn permission_tickets_are_bound_to_the_original_owner_and_relogin_generation() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let global = PermissionBroker::default();
        let a = Arc::new(global.scoped(db.clone()).unwrap());
        let (tx, mut rx) = tokio::sync::mpsc::channel(8);
        let emit: Arc<dyn Fn(AgentEvent) + Send + Sync> = Arc::new(move |event| {
            let _ = tx.try_send(event);
        });
        let option = || {
            vec![PermissionOption {
                id: "once".into(),
                label: "Allow once".into(),
                kind: "allow_once".into(),
            }]
        };
        let caller = a.clone();
        let events = emit.clone();
        let choices = option();
        let work = tokio::spawn(async move {
            caller
                .ask(
                    "A private approval",
                    choices,
                    &events,
                    &CancellationToken::new(),
                )
                .await
        });
        let Some(AgentEvent::Permission { request }) = rx.recv().await else {
            panic!("Missing A request");
        };
        assert!(global.respond(&request.ticket, Some("once")).is_err());
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        let b = global.scoped(db.clone()).unwrap();
        assert!(b.pending().is_empty());
        assert!(b.respond(&request.ticket, Some("once")).is_err());
        global.cancel_all();
        assert_eq!(work.await.unwrap(), None);
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let next = global.scoped(db.clone()).unwrap();
        assert!(next.respond(&request.ticket, Some("once")).is_err());
        assert_eq!(
            a.ask(
                "A stale late approval",
                option(),
                &emit,
                &CancellationToken::new()
            )
            .await,
            None
        );
        assert!(rx.try_recv().is_err());
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            next.ask("Already cancelled", option(), &emit, &cancelled)
                .await,
            None
        );
        assert!(next.pending().is_empty());
        db.close().await;
    }
    #[tokio::test]
    async fn permissions_require_an_offered_one_shot_choice() {
        let broker = Arc::new(PermissionBroker::default());
        let (tx, mut rx) = tokio::sync::mpsc::channel(1);
        let event: Arc<dyn Fn(AgentEvent) + Send + Sync> = Arc::new(move |event| {
            let _ = tx.try_send(event);
        });
        let caller = broker.clone();
        let task = tokio::spawn(async move {
            caller
                .ask(
                    "Read project",
                    vec![PermissionOption {
                        id: "once".into(),
                        label: "Allow once".into(),
                        kind: "allow_once".into(),
                    }],
                    &event,
                    &CancellationToken::new(),
                )
                .await
        });
        let Some(AgentEvent::Permission { request }) = rx.recv().await else {
            panic!("permission event missing")
        };
        assert!(broker.respond(&request.ticket, Some("invented")).is_err());
        broker.respond(&request.ticket, Some("once")).unwrap();
        assert_eq!(task.await.unwrap().as_deref(), Some("once"));
        assert!(broker.respond(&request.ticket, Some("once")).is_err());
    }
}

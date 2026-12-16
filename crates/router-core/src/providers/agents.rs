//! Official account-backed agent runtimes. Credentials stay with each runtime.
use super::{Provider, ProviderReply};
use crate::{
    core::{
        errors::{AppError, Result},
        models::ProviderStatus,
    },
    database::Database,
    execution::runner,
    transport::acp::{AcpClient, AgentEvent, PermissionBroker},
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone, Default, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentModel {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub reasoning_efforts: Vec<String>,
    #[serde(default)]
    pub recommended_effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub context_window_tokens: Option<usize>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentConnection {
    pub provider: String,
    pub binary_path: Option<PathBuf>,
    pub model: Option<String>,
    pub models: Vec<AgentModel>,
    pub auto_routing: bool,
    pub checked_at: Option<String>,
    #[serde(default)]
    pub reported_email: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plan_name: Option<String>,
}
impl AgentConnection {
    pub fn empty(provider: &str) -> Self {
        Self {
            provider: provider.into(),
            binary_path: None,
            model: None,
            models: vec![],
            auto_routing: false,
            checked_at: None,
            reported_email: None,
            plan_name: None,
        }
    }
}
pub fn validate_provider(provider: &str) -> Result<()> {
    if matches!(provider, "openai" | "google" | "claude") {
        Ok(())
    } else {
        Err(AppError::new(
            "UNSUPPORTED",
            "Choose Codex, Antigravity, or Claude Code.",
        ))
    }
}
pub fn validate_binary(provider: &str, path: &Path) -> Result<()> {
    validate_provider(provider)?;
    let expected = match provider {
        "openai" => "codex",
        "google" => "agy",
        _ => "claude",
    };
    if runner::is_native_executable(path)
        && path
            .file_stem()
            .is_some_and(|s| s.eq_ignore_ascii_case(expected))
    {
        Ok(())
    } else {
        Err(AppError::new(
            "CLI_PATH",
            &format!("Choose the official native {expected} executable."),
        ))
    }
}
pub fn binary(config: &AgentConnection) -> Option<PathBuf> {
    if crate::execution::runtime::managed() {
        return crate::execution::runtime::binary(&config.provider);
    }
    if let Some(path) = &config.binary_path {
        return validate_binary(&config.provider, path)
            .ok()
            .map(|_| path.clone());
    }
    if config.provider == "openai" {
        return runner::codex_binary();
    }
    let stem = if config.provider == "google" {
        "agy"
    } else {
        "claude"
    };
    let name = format!("{stem}{}", std::env::consts::EXE_SUFFIX);
    if let Ok(path) = which::which(name) {
        if validate_binary(&config.provider, &path).is_ok() {
            return Some(path);
        }
    }
    if cfg!(target_os = "linux") {
        return None;
    }
    let path = if config.provider == "google" {
        PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("agy/bin/agy.exe")
    } else {
        PathBuf::from(std::env::var_os("USERPROFILE")?).join(".local/bin/claude.exe")
    };
    validate_binary(&config.provider, &path).ok().map(|_| path)
}
pub async fn connection(db: &Database, provider: &str) -> Result<AgentConnection> {
    if provider == "orchestrator" {
        let selected = match super::accounts::current(provider) {
            Some(account) => account,
            None => super::orchestrators::resolve(db, None).await?,
        };
        return super::orchestrators::accounts(db)
            .await?
            .into_iter()
            .find(|row| row.id == selected.id)
            .map(|row| row.connection)
            .ok_or_else(|| AppError::new("ORCHESTRATOR", "Orchestrator not found."));
    }
    if provider == "api" {
        let selected = match super::accounts::current("api") {
            Some(account) => account,
            None => super::api::resolve(db, None).await?,
        };
        return super::api::accounts(db)
            .await?
            .into_iter()
            .find(|row| row.id == selected.id)
            .map(|row| row.connection)
            .ok_or_else(|| AppError::new("API_ACCOUNT", "API connection not found."));
    }
    validate_provider(provider)?;
    let id = provider.to_owned();
    let key = super::accounts::key(provider);
    db.call(move |c| {
        let value: Option<String> = c
            .query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [key],
                |r| r.get(0),
            )
            .optional()?;
        match value {
            Some(value) => Ok(serde_json::from_str(&value)?),
            None => Ok(AgentConnection::empty(&id)),
        }
    })
    .await
}
pub async fn save(db: &Database, config: &AgentConnection) -> Result<()> {
    validate_provider(&config.provider)?;
    if config.models.len() > 1000
        || config
            .models
            .iter()
            .any(|m| !valid_model(&m.id) || m.name.len() > 256)
        || config
            .model
            .as_ref()
            .is_some_and(|m| !config.models.iter().any(|row| &row.id == m))
    {
        return Err(AppError::new(
            "MODEL_UNAVAILABLE",
            "Refresh models and select one offered by the runtime.",
        ));
    }
    if let Some(path) = &config.binary_path {
        validate_binary(&config.provider, path)?;
    }
    let key = super::accounts::key(&config.provider);
    let json = serde_json::to_string(config)?;
    db.call(move |c| { c.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value", [key,json])?; Ok(()) }).await
}
// A chat choice overrides this request only; it never changes provider defaults.
pub async fn request_connection(
    db: &Database,
    provider: &str,
    model: Option<&str>,
) -> Result<AgentConnection> {
    let mut config = connection(db, provider).await?;
    if let Some(model) = model {
        if !config.models.iter().any(|row| row.id == model) {
            return Err(AppError::new("MODEL_UNAVAILABLE", "This model is no longer reported by the selected provider. Refresh models and choose again."));
        }
        config.model = Some(model.into());
    }
    Ok(config)
}
pub(crate) fn valid_model(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:/[]".contains(&b))
}
pub fn validate_effort(
    config: &AgentConnection,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<()> {
    if let Some(effort) = effort {
        if !config.models.iter().any(|row| {
            Some(row.id.as_str()) == model && row.reasoning_efforts.iter().any(|e| e == effort)
        }) {
            return Err(AppError::new(
                "REASONING_UNAVAILABLE",
                "Choose a reasoning effort reported for this model.",
            ));
        }
    }
    Ok(())
}
pub fn thought_options(session: &Value) -> Option<(String, Vec<String>)> {
    let option = session["configOptions"]
        .as_array()?
        .iter()
        .find(|row| row["category"] == "thought_level" && row["type"] == "select")?;
    let id = option["id"].as_str()?.to_owned();
    let mut values = Vec::new();
    for row in option["options"].as_array()? {
        if let Some(value) = row["value"].as_str() {
            values.push(value.to_owned());
        }
        if let Some(group) = row["options"].as_array() {
            for child in group {
                if let Some(value) = child["value"].as_str() {
                    values.push(value.to_owned());
                }
            }
        }
    }
    Some((id, values))
}
fn no_events() -> Arc<dyn Fn(AgentEvent) + Send + Sync> {
    Arc::new(|_| {})
}

/// No inference, no browser launch: only local auth inspection and agent metadata.
pub async fn inspect(db: &Database, provider: &str) -> Result<ProviderStatus> {
    let mut config = connection(db, provider).await?;
    let path = binary(&config);
    let mut status = ProviderStatus {
        id: provider.into(),
        name: if provider == "google" {
            "Antigravity"
        } else {
            "Claude Code"
        }
        .into(),
        state: "not_installed".into(),
        detail: "Install this provider to connect your account.".into(),
        enabled: true,
        installed: path.is_some(),
        eligible: false,
        last_successful_at: None,
        capabilities: vec!["text".into(), "native-agent".into(), "cancellation".into()],
        models: vec![],
        quota: if provider == "google" {
            "Quota is available in provider settings."
        } else {
            "Your account's agent allowance applies."
        }
        .into(),
    };
    if !config.auto_routing {
        status.capabilities.push("manual-only".into());
    }
    let Some(path) = path else {
        return Ok(status);
    };
    if provider == "google" && !crate::execution::runtime::antigravity_signed_in() {
        status.state = "authentication_required".into();
        status.detail = "Sign in with Google to connect your Antigravity agent.".into();
        return Ok(status);
    }
    let workspace = crate::execution::runtime::workspace(provider)?;
    let result = if provider == "google" {
        let started = std::time::SystemTime::now();
        let mut agent = AcpClient::spawn(
            &path,
            &crate::execution::runtime::antigravity_arguments(),
            workspace.path(),
        )?;
        match agent.initialize(CancellationToken::new()).await {
            Ok(_) => agent
                .request(
                    "session/new",
                    json!({"cwd":workspace.path(),"mcpServers":[]}),
                    no_events(),
                    Arc::default(),
                    CancellationToken::new(),
                    Duration::from_secs(30),
                )
                .await
                .map(|session| {
                    config.reported_email = super::metadata::email_from(&session).or_else(|| {
                        crate::execution::runtime::layout().ok().and_then(|layout| {
                            agent.process_id().and_then(|pid| {
                                super::metadata::antigravity_log_email(
                                    &layout.profile("google"),
                                    pid,
                                    started,
                                )
                            })
                        })
                    });
                    config.plan_name = super::metadata::antigravity_plan(&session);
                    let (models, current) = antigravity_models(&session);
                    (models, current)
                }),
            Err(error) => Err(error),
        }
    } else {
        match claude_auth(&path, workspace.path()).await {
            Ok(()) => super::metadata::claude_models(&path, workspace.path()).await,
            Err(error) => Err(error),
        }
    };
    match result {
        Ok((models, current)) if !models.is_empty() => {
            if !config
                .model
                .as_ref()
                .is_some_and(|id| models.iter().any(|m| &m.id == id))
            {
                config.model = current.or_else(|| models.first().map(|m| m.id.clone()));
            }
            config.models = models;
            config.checked_at = Some(crate::core::models::now());
            save(db, &config).await?;
            status.state = "unverified".into();
            status.eligible = true;
            status.detail = if provider == "google" {
                "Signed in with Google. Choose a model and start chatting."
            } else {
                "Signed in with Claude. Choose a model and start chatting."
            }
            .into();
            status.models = config.models.iter().map(|m| m.id.clone()).collect();
        }
        Ok(_) => {
            status.state = "setup_required".into();
            status.detail =
                "The agent returned no available models. Refresh after signing in.".into();
        }
        Err(error) => {
            status.state = if error.code == "AUTH_REQUIRED" {
                "authentication_required"
            } else if error.code == "QUOTA" {
                "rate_limited"
            } else {
                "error"
            }
            .into();
            status.detail = error.message;
        }
    }
    Ok(status)
}
pub fn antigravity_models(session: &Value) -> (Vec<AgentModel>, Option<String>) {
    let efforts = thought_options(session)
        .map(|(_, values)| values)
        .unwrap_or_default();
    let models = session["models"]["availableModels"]
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    let id = row["modelId"].as_str()?;
                    valid_model(id).then(|| AgentModel {
                        context_window_tokens: super::metadata::context_window(row),
                        reasoning_efforts: if session["models"]["currentModelId"].as_str()
                            == Some(id)
                        {
                            efforts.clone()
                        } else {
                            Vec::new()
                        },
                        recommended_effort: None,
                        id: id.into(),
                        name: row["name"]
                            .as_str()
                            .unwrap_or(id)
                            .chars()
                            .take(256)
                            .collect(),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let current = session["models"]["currentModelId"]
        .as_str()
        .filter(|id| models.iter().any(|m| m.id == *id))
        .map(str::to_owned);
    (models, current)
}
pub async fn claude_auth(path: &Path, cwd: &Path) -> Result<()> {
    let output = runner::run(
        path,
        &["auth".into(), "status".into(), "--json".into()],
        cwd,
        "",
        Duration::from_secs(15),
        CancellationToken::new(),
        |_| Ok(()),
    )
    .await?;
    let value: Value = serde_json::from_str(&output.stdout).map_err(|_| {
        AppError::new(
            "AUTH_REQUIRED",
            "Sign in with your Claude subscription using Claude Code.",
        )
    })?;
    if output.success && subscription_authenticated(&value) {
        Ok(())
    } else {
        Err(AppError::new("AUTH_REQUIRED", "Sign in with your Claude subscription. API-key and third-party endpoint access are not used by this connection."))
    }
}
fn subscription_authenticated(value: &Value) -> bool {
    let method = value["authMethod"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    value["loggedIn"] == true
        && matches!(
            method.as_str(),
            "oauth" | "oauth_token" | "claude.ai" | "claudeai"
        )
        && value["apiProvider"]
            .as_str()
            .is_none_or(|s| s == "firstParty")
}

pub struct NativeAgent {
    effort: Option<String>,
    db: Database,
    config: AgentConnection,
    broker: Arc<PermissionBroker>,
}
impl NativeAgent {
    pub async fn for_chat(
        db: &Database,
        provider: &str,
        model: Option<&str>,
        effort: Option<&str>,
        broker: Arc<PermissionBroker>,
    ) -> Result<Self> {
        let config = request_connection(db, provider, model).await?;
        validate_effort(&config, model, effort)?;
        Ok(Self {
            effort: effort.map(str::to_owned),
            db: db.clone(),
            config: request_connection(db, provider, model).await?,
            broker,
        })
    }
    pub async fn configured(
        db: &Database,
        provider: &str,
        broker: Arc<PermissionBroker>,
    ) -> Result<Self> {
        Ok(Self {
            effort: None,
            db: db.clone(),
            config: connection(db, provider).await?,
            broker,
        })
    }
    async fn antigravity(
        &self,
        prompt: &str,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        emit: Arc<dyn Fn(AgentEvent) + Send + Sync>,
    ) -> Result<ProviderReply> {
        let path = binary(&self.config).ok_or_else(|| {
            AppError::new("CLI_MISSING", "Install Antigravity from Providers first.")
        })?;
        let mut agent = AcpClient::spawn(
            &path,
            &crate::execution::runtime::antigravity_arguments(),
            cwd,
        )?;
        let initialized = agent.initialize(cancel.clone()).await?;
        if !crate::core::attachments::current().is_empty()
            && initialized["agentCapabilities"]["promptCapabilities"]["image"] != true
        {
            return Err(AppError::new(
                "IMAGE_UNSUPPORTED",
                "This agent connection does not support image prompts. Choose another provider.",
            ));
        }
        let session = agent
            .request(
                "session/new",
                json!({"cwd":cwd,"mcpServers":[]}),
                emit.clone(),
                self.broker.clone(),
                cancel.clone(),
                timeout,
            )
            .await?;
        let id = session["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .ok_or_else(|| AppError::new("ACP_SESSION", "The agent did not return a session."))?
            .to_owned();
        let (models, current) = antigravity_models(&session);
        let selected = self.config.model.clone().or(current);
        if let Some(model) = &selected {
            if !models.iter().any(|m| &m.id == model) {
                return Err(AppError::new(
                    "MODEL_UNAVAILABLE",
                    "This Antigravity model is no longer available. Refresh models in Providers.",
                ));
            }
            let changed = agent
                .request(
                    "session/set_model",
                    json!({"sessionId":id,"modelId":model}),
                    emit.clone(),
                    self.broker.clone(),
                    cancel.clone(),
                    timeout,
                )
                .await?;
            if let Some(effort) = &self.effort {
                let (config_id, values) = thought_options(&changed)
                    .or_else(|| {
                        (session["models"]["currentModelId"].as_str() == Some(model.as_str()))
                            .then(|| thought_options(&session))
                            .flatten()
                    })
                    .ok_or_else(|| {
                        AppError::new(
                            "REASONING_UNAVAILABLE",
                            "This session did not report reasoning controls.",
                        )
                    })?;
                if !values.contains(effort) {
                    return Err(AppError::new(
                        "REASONING_UNAVAILABLE",
                        "The selected model no longer supports this effort.",
                    ));
                }
                agent
                    .request(
                        "session/set_config_option",
                        json!({"sessionId":id,"configId":config_id,"value":effort}),
                        emit.clone(),
                        self.broker.clone(),
                        cancel.clone(),
                        timeout,
                    )
                    .await?;
            }
        }
        let text = Arc::new(Mutex::new(String::new()));
        let captured = text.clone();
        let exceeded = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let limit = exceeded.clone();
        let stop = cancel.clone();
        let events = Arc::new(move |event: AgentEvent| {
            if let AgentEvent::Text { delta } = &event {
                if let Ok(mut value) = captured.lock() {
                    if value.len() + delta.len() > 2_000_000 {
                        limit.store(true, std::sync::atomic::Ordering::Relaxed);
                        stop.cancel();
                        return;
                    }
                    value.push_str(delta);
                }
            }
            emit(event);
        });
        let result = agent
            .request(
                "session/prompt",
                json!({"sessionId":id,"prompt":crate::core::attachments::acp_prompt(prompt)}),
                events,
                self.broker.clone(),
                cancel,
                timeout,
            )
            .await;
        if exceeded.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(AppError::new(
                "OUTPUT_LIMIT",
                "The reply exceeded its local limit.",
            ));
        }
        if result?["stopReason"] != "end_turn" {
            return Err(AppError::new(
                "STREAM_INCOMPLETE",
                "The agent stopped before completing its reply. No retry was sent.",
            ));
        }
        let content = text
            .lock()
            .map_err(|_| AppError::new("STATE", "Reply unavailable."))?
            .clone();
        if content.trim().is_empty() {
            return Err(AppError::new(
                "STREAM_INCOMPLETE",
                "The agent returned no text reply.",
            ));
        }
        Ok(ProviderReply {
            content,
            model: selected,
            ..Default::default()
        })
    }
}
#[async_trait::async_trait]
impl Provider for NativeAgent {
    async fn detect(&self) -> ProviderStatus {
        let installed = binary(&self.config).is_some();
        ProviderStatus {
            id: self.config.provider.clone(),
            name: self.config.provider.clone(),
            state: "unverified".into(),
            detail: "Refresh this connection in Providers.".into(),
            enabled: true,
            installed,
            eligible: installed,
            last_successful_at: None,
            capabilities: vec!["native-agent".into()],
            models: vec![],
            quota: "Managed by the official runtime.".into(),
        }
    }
    async fn execute(
        &self,
        prompt: &str,
        _: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply> {
        if self.config.provider == "google" {
            let text = Mutex::new(String::new());
            return self
                .antigravity(
                    prompt,
                    cwd,
                    timeout,
                    cancel,
                    Arc::new(move |event| {
                        if let AgentEvent::Text { delta } = event {
                            if let Ok(mut text) = text.lock() {
                                text.push_str(&delta);
                                on_text(text.clone());
                            }
                        }
                    }),
                )
                .await;
        }
        let path = binary(&self.config).ok_or_else(|| {
            AppError::new("CLI_MISSING", "Install Claude Code from Providers first.")
        })?;
        claude_auth(&path, cwd).await?;
        let parser = Mutex::new(ClaudeParser::default());
        let mut args = claude_arguments(self.config.model.as_deref(), self.effort.as_deref());
        let structured = crate::core::attachments::claude_prompt(prompt);
        if structured.is_some() {
            args.extend(["--input-format".into(), "stream-json".into()]);
        }
        let output = runner::run(
            &path,
            &args,
            cwd,
            structured.as_deref().unwrap_or(prompt),
            timeout,
            cancel,
            |line| {
                let mut parser = parser
                    .lock()
                    .map_err(|_| AppError::new("STATE", "Reply parser unavailable."))?;
                if parser.line(&line)? {
                    on_text(parser.content.clone());
                }
                Ok(())
            },
        )
        .await;
        let parser = parser
            .into_inner()
            .map_err(|_| AppError::new("STATE", "Reply parser unavailable."))?;
        if let Some(quota) = &parser.quota {
            if let Some(account) = super::accounts::current("claude") {
                super::accounts::record_usage(&self.db, &account, quota).await?;
                super::accounts::invalidate(&self.db, &account).await?;
            }
        }
        let output = output?;
        if !output.success {
            return Err(normalize(&output.stderr));
        }
        parser.finish()
    }
    async fn stream(
        &self,
        prompt: &str,
        session: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        emit: Arc<dyn Fn(AgentEvent) + Send + Sync>,
    ) -> Result<ProviderReply> {
        if self.config.provider == "google" {
            return self.antigravity(prompt, cwd, timeout, cancel, emit).await;
        }
        let previous = Mutex::new(String::new());
        self.execute(
            prompt,
            session,
            cwd,
            timeout,
            cancel,
            Box::new(move |text| {
                if let Ok(mut old) = previous.lock() {
                    if let Some(delta) = text.strip_prefix(old.as_str()) {
                        emit(AgentEvent::Text {
                            delta: delta.into(),
                        });
                    }
                    *old = text;
                }
            }),
        )
        .await
    }
}
pub(crate) fn claude_arguments(model: Option<&str>, effort: Option<&str>) -> Vec<String> {
    let mut args = [
        "--print",
        "--output-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        "--safe-mode",
        "--tools",
        "",
        "--disallowedTools",
        "*",
        "--strict-mcp-config",
        "--mcp-config",
        r#"{"mcpServers":{}}"#,
        "--no-session-persistence",
        "--disable-slash-commands",
    ]
    .map(str::to_owned)
    .to_vec();
    if let Some(model) = model.filter(|m| *m != "default") {
        args.extend(["--model".into(), model.into()]);
    }
    if let Some(effort) = effort {
        args.extend(["--effort".into(), effort.into()]);
    }
    args
}
#[derive(Default)]
struct ClaudeParser {
    content: String,
    model: Option<String>,
    usage: Option<Value>,
    quota: Option<super::accounts::AccountUsage>,
    completed: bool,
}
impl ClaudeParser {
    fn line(&mut self, line: &str) -> Result<bool> {
        let value: Value = serde_json::from_str(line).map_err(|_| {
            AppError::new(
                "PROVIDER_PROTOCOL",
                "Claude Code returned an invalid event.",
            )
        })?;
        match value["type"].as_str() {
            Some("rate_limit_event") => {
                if let Some(mut quota) = super::accounts::claude_usage(&value) {
                    if let Some(previous) = self.quota.take() {
                        for window in previous.windows {
                            if !quota.windows.iter().any(|row| row.id == window.id) {
                                quota.windows.push(window);
                            }
                        }
                    }
                    self.quota = Some(quota);
                }
            }
            Some("stream_event") => {
                let event = &value["event"];
                if let Some(model) = event["message"]["model"].as_str() {
                    self.model = Some(model.into());
                }
                if event["type"] == "content_block_delta" && event["delta"]["type"] == "text_delta"
                {
                    if let Some(text) = event["delta"]["text"].as_str() {
                        self.content.push_str(text);
                        return Ok(true);
                    }
                }
            }
            Some("assistant") => {
                if let Some(model) = value["message"]["model"].as_str() {
                    self.model = Some(model.into());
                }
                if let Some(parts) = value["message"]["content"].as_array() {
                    let text = parts
                        .iter()
                        .filter(|p| p["type"] == "text")
                        .filter_map(|p| p["text"].as_str())
                        .collect::<String>();
                    if !text.is_empty() && text != self.content {
                        self.content = text;
                        return Ok(true);
                    }
                }
            }
            Some("result") => {
                if value["is_error"] == true || value["subtype"] != "success" {
                    return Err(normalize(
                        value["result"]
                            .as_str()
                            .or_else(|| value["errors"][0].as_str())
                            .unwrap_or("Claude Code did not complete its reply."),
                    ));
                }
                if let Some(text) = value["result"].as_str() {
                    self.content = text.into();
                }
                self.usage = value.get("usage").cloned();
                self.completed = true;
                return Ok(true);
            }
            _ => {}
        }
        if self.content.len() > 2_000_000 {
            return Err(AppError::new(
                "OUTPUT_LIMIT",
                "The reply exceeded its local limit.",
            ));
        }
        Ok(false)
    }
    fn finish(self) -> Result<ProviderReply> {
        if !self.completed || self.content.trim().is_empty() {
            return Err(AppError::new(
                "STREAM_INCOMPLETE",
                "Claude Code exited before completing its reply. No retry was sent.",
            ));
        }
        Ok(ProviderReply {
            content: self.content,
            model: self.model,
            usage: self.usage,
            ..Default::default()
        })
    }
}
fn normalize(message: &str) -> AppError {
    let lower = message.to_ascii_lowercase();
    if lower.contains("rate limit")
        || lower.contains("rate_limit")
        || lower.contains("quota")
        || lower.contains("usage limit")
        || lower.contains("429")
    {
        AppError::new(
            "QUOTA",
            "The agent reported an account usage limit. Check its allowance and retry later.",
        )
    } else if lower.contains("model")
        && [
            "not available",
            "not found",
            "not supported",
            "does not exist",
            "not have access",
            "not entitled",
        ]
        .iter()
        .any(|s| lower.contains(s))
    {
        AppError::new(
            "MODEL_UNAVAILABLE",
            "This account cannot currently use the requested model.",
        )
    } else if lower.contains("auth")
        || lower.contains("login")
        || lower.contains("log in")
        || lower.contains("sign in")
    {
        AppError::new(
            "AUTH_REQUIRED",
            "Sign in with the official agent runtime, then refresh Providers.",
        )
    } else {
        AppError::new("PROVIDER_ERROR","The official agent did not complete this request. Check its connection and retry deliberately.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reasoning_controls_are_reported_model_scoped_and_reject_unreported_values() {
        let session = json!({"models":{"currentModelId":"one","availableModels":[{"modelId":"one"},{"modelId":"two"}]},"configOptions":[{"id":"thought","category":"thought_level","type":"select","options":[{"value":"low"},{"group":"Advanced","options":[{"value":"high"}]}]}]});
        let (models, _) = antigravity_models(&session);
        assert_eq!(models[0].reasoning_efforts, vec!["low", "high"]);
        assert!(models[1].reasoning_efforts.is_empty());
        let mut config = AgentConnection::empty("google");
        config.models = models;
        assert!(validate_effort(&config, Some("one"), Some("high")).is_ok());
        assert!(validate_effort(&config, Some("two"), Some("high")).is_err());
        assert!(validate_effort(&config, Some("one"), Some("invented")).is_err());
        assert!(validate_effort(&config, Some("two"), None).is_ok());
    }
    #[test]
    fn claude_rate_limit_events_are_usage_metadata_not_fake_text() {
        let mut parser = ClaudeParser::default();
        parser.line(r#"{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"five_hour","utilization":0.3,"resetsAt":2000000000}}"#).unwrap();
        assert_eq!(parser.quota.as_ref().unwrap().windows[0].used_percent, 30.0);
        assert!(parser.content.is_empty());
        assert!(!parser.completed);
        parser.line(r#"{"type":"rate_limit_event","rate_limit_info":{"rateLimitType":"seven_day","utilization":0.2}}"#).unwrap();
        parser
            .line(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}"#)
            .unwrap();
        assert_eq!(parser.quota.as_ref().unwrap().windows.len(), 2);
    }
    #[tokio::test]
    async fn chat_models_are_provider_scoped_and_never_overwrite_saved_defaults() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("test.db")).await.unwrap();
        for provider in ["openai", "google", "claude"] {
            let mut config = AgentConnection::empty(provider);
            config.models = vec![
                AgentModel {
                    id: "saved".into(),
                    name: "Saved".into(),
                    ..Default::default()
                },
                AgentModel {
                    id: format!("{provider}-chat"),
                    name: "Chat model".into(),
                    ..Default::default()
                },
            ];
            config.model = Some("saved".into());
            save(&db, &config).await.unwrap();
            let chat_model = format!("{provider}-chat");
            let request = request_connection(&db, provider, Some(&chat_model))
                .await
                .unwrap();
            assert_eq!(request.model.as_deref(), Some(chat_model.as_str()));
            assert_eq!(
                connection(&db, provider).await.unwrap().model.as_deref(),
                Some("saved")
            );
            assert_eq!(
                request_connection(&db, provider, None)
                    .await
                    .unwrap()
                    .model
                    .as_deref(),
                Some("saved")
            );
            assert!(
                request_connection(&db, provider, Some("other-provider-model"))
                    .await
                    .is_err()
            );
        }
    }
    #[test]
    fn recognizes_official_subscription_status_without_accepting_api_authentication() {
        for method in ["claude.ai", "oauth_token", "oauth"] {
            assert!(subscription_authenticated(
                &json!({"loggedIn":true,"authMethod":method,"apiProvider":"firstParty"})
            ));
        }
        assert!(!subscription_authenticated(
            &json!({"loggedIn":true,"authMethod":"api_key","apiProvider":"firstParty"})
        ));
        assert!(!subscription_authenticated(
            &json!({"loggedIn":false,"authMethod":"claude.ai"})
        ));
        assert!(!subscription_authenticated(
            &json!({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"bedrock"})
        ));
    }
    #[test]
    fn generic_generation_errors_are_not_misreported_as_rate_limits() {
        assert_eq!(
            normalize("Could not generate a reply").code,
            "PROVIDER_ERROR"
        );
        assert_eq!(normalize("Rate limit reached").code, "QUOTA");
    }
    #[test]
    fn all_antigravity_models_are_retained_including_other_families() {
        let value = json!({"models":{"currentModelId":"gemini-fixture","availableModels":[{"modelId":"gemini-fixture","name":"Gemini"},{"modelId":"claude-fixture","name":"Claude"},{"modelId":"gpt-fixture","name":"GPT"}]}});
        let (models, current) = antigravity_models(&value);
        assert_eq!(models.len(), 3);
        assert_eq!(current.as_deref(), Some("gemini-fixture"));
    }
    #[test]
    fn claude_stream_does_not_duplicate_snapshot_text_and_requires_terminal_success() {
        let mut p = ClaudeParser::default();
        p.line(r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hello"}}}"#).unwrap();
        p.line(r#"{"type":"assistant","message":{"model":"fixture","content":[{"type":"text","text":"Hello"}]}}"#).unwrap();
        assert_eq!(p.content, "Hello");
        assert!(p.finish().is_err());
        let mut p = ClaudeParser::default();
        p.line(r#"{"type":"result","subtype":"success","is_error":false,"result":"Hello","usage":{"output_tokens":1}}"#).unwrap();
        assert_eq!(p.finish().unwrap().content, "Hello");
    }
    #[test]
    fn claude_error_result_never_becomes_a_success() {
        let mut p = ClaudeParser::default();
        assert_eq!(p.line(r#"{"type":"result","subtype":"error_during_execution","is_error":true,"result":"Please log in"}"#).unwrap_err().code,"AUTH_REQUIRED");
    }
    #[test]
    fn claude_launch_is_noninteractive_and_has_no_tools_or_key_flags() {
        let args = claude_arguments(Some("sonnet"), Some("high"));
        assert!(args.windows(2).any(|p| p == ["--tools", ""]));
        assert!(args.contains(&"--safe-mode".into()));
        assert!(!args.iter().any(|a| a.contains("skip-permissions")));
    }
    #[tokio::test]
    async fn agent_configuration_is_nonsecret_and_does_not_read_legacy_api_configuration() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("test.db")).await.unwrap();
        let mut config = connection(&db, "google").await.unwrap();
        assert!(config.models.is_empty());
        config.models = vec![AgentModel {
            id: "fixture".into(),
            name: "Fixture".into(),
            ..Default::default()
        }];
        config.model = Some("fixture".into());
        save(&db, &config).await.unwrap();
        assert_eq!(
            connection(&db, "google").await.unwrap().model.as_deref(),
            Some("fixture")
        );
        config.model = Some("missing".into());
        assert!(save(&db, &config).await.is_err());
    }
}

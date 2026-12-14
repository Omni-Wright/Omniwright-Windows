//! Opt-in native ACP adapter. Only the trusted host environment can configure
//! an executable. Consumer service authorization is never inferred from login.
use super::{Provider, ProviderReply};
use crate::{
    core::{
        errors::{AppError, Result},
        models::ProviderStatus,
    },
    transport::acp::{AcpClient, AgentEvent, PermissionBroker},
};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

pub fn configured() -> bool {
    configuration().is_ok()
}
fn configuration() -> Result<(PathBuf, Vec<String>)> {
    if std::env::var("OMNIWRIGHT_ACP_AUTHORIZED")
        .or_else(|_| std::env::var("PROMPT_ROUTER_ACP_AUTHORIZED"))
        .as_deref()
        != Ok("1")
    {
        return Err(AppError::new(
            "ACP_DISABLED",
            "Configure an authorized native ACP agent in the host environment first.",
        ));
    }
    let path = PathBuf::from(
        std::env::var_os("OMNIWRIGHT_ACP_BINARY")
            .or_else(|| std::env::var_os("PROMPT_ROUTER_ACP_BINARY"))
            .ok_or_else(|| AppError::new("ACP_BINARY", "An ACP executable is required."))?,
    );
    if !path.is_absolute()
        || !path.is_file()
        || !path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
    {
        return Err(AppError::new(
            "ACP_BINARY",
            "ACP requires an absolute native executable path.",
        ));
    }
    let raw = std::env::var("OMNIWRIGHT_ACP_ARGS")
        .or_else(|_| std::env::var("PROMPT_ROUTER_ACP_ARGS"))
        .unwrap_or_else(|_| "[]".into());
    if raw.len() > 8000 {
        return Err(AppError::new("ACP_ARGS", "ACP configuration is too large."));
    }
    let args: Vec<String> = serde_json::from_str(&raw)?;
    if args.len() > 16 || args.iter().any(|v| v.len() > 2000 || v.contains('\0')) {
        return Err(AppError::new(
            "ACP_ARGS",
            "ACP arguments exceed their limit.",
        ));
    }
    Ok((path, args))
}
pub struct Acp {
    broker: Arc<PermissionBroker>,
}
impl Acp {
    pub fn new(broker: Arc<PermissionBroker>) -> Self {
        Self { broker }
    }
}
#[async_trait::async_trait]
impl Provider for Acp {
    async fn detect(&self) -> ProviderStatus {
        let ready = configured();
        ProviderStatus { id:"acp".into(), name:"Local ACP agent".into(), state:if ready {"unverified"} else {"disabled"}.into(), detail:"Locally configured ACP agent. Its operator must authorize this integration. Each request requires confirmation; agent tools can access resources allowed by that agent.".into(), enabled:ready, installed:ready, eligible:ready, last_successful_at:None, capabilities:vec!["text".into(),"manual-only".into(),"permission prompts".into()], models:vec![], quota:"Agent billing and quota are managed by its official runtime.".into() }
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
        let content = Mutex::new(String::new());
        self.stream(
            prompt,
            None,
            cwd,
            timeout,
            cancel,
            Arc::new(move |event| {
                if let AgentEvent::Text { delta } = event {
                    if let Ok(mut text) = content.lock() {
                        text.push_str(&delta);
                        on_text(text.clone());
                    }
                }
            }),
        )
        .await
    }
    async fn stream(
        &self,
        prompt: &str,
        _: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        emit: Arc<dyn Fn(AgentEvent) + Send + Sync>,
    ) -> Result<ProviderReply> {
        let (binary, args) = configuration()?;
        let mut agent = AcpClient::spawn(&binary, &args, cwd)?;
        let initialized = agent.initialize(cancel.clone()).await?;
        if !crate::core::attachments::current().is_empty()
            && initialized["agentCapabilities"]["promptCapabilities"]["image"] != true
        {
            return Err(AppError::new(
                "IMAGE_UNSUPPORTED",
                "This agent connection does not support image prompts.",
            ));
        }
        let session = agent
            .request(
                "session/new",
                serde_json::json!({"cwd":cwd,"mcpServers":[]}),
                emit.clone(),
                self.broker.clone(),
                cancel.clone(),
                timeout,
            )
            .await?;
        let session_id = session["sessionId"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 512)
            .ok_or_else(|| {
                AppError::new("ACP_SESSION", "The agent did not return a valid session.")
            })?
            .to_owned();
        let text = Arc::new(Mutex::new(String::new()));
        let overflow = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let captured = text.clone();
        let limit = overflow.clone();
        let cancelled = cancel.clone();
        let events = Arc::new(move |event: AgentEvent| {
            if let AgentEvent::Text { delta } = &event {
                if let Ok(mut text) = captured.lock() {
                    if text.len() + delta.len() > 2_000_000 {
                        limit.store(true, std::sync::atomic::Ordering::Relaxed);
                        cancelled.cancel();
                        return;
                    }
                    text.push_str(delta);
                }
            }
            emit(event);
        });
        let result=agent.request("session/prompt",serde_json::json!({"sessionId":session_id,"prompt":crate::core::attachments::acp_prompt(prompt)}),events,self.broker.clone(),cancel,timeout).await;
        if overflow.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(AppError::new(
                "OUTPUT_LIMIT",
                "The agent response exceeded the local limit.",
            ));
        }
        let result = result?;
        if result["stopReason"].as_str() != Some("end_turn") {
            return Err(AppError::new(
                "ACP_STOP",
                "The agent stopped before completing its answer. No retry was sent.",
            ));
        }
        let content = text
            .lock()
            .map_err(|_| AppError::new("STATE", "Agent response unavailable."))?
            .clone();
        if content.trim().is_empty() {
            return Err(AppError::new(
                "ACP_EMPTY",
                "The agent completed without a text response.",
            ));
        }
        Ok(ProviderReply {
            content,
            ..Default::default()
        })
    }
}

use crate::core::{errors::Result, models::ProviderStatus};
use std::{path::Path, time::Duration};
use tokio_util::sync::CancellationToken;
pub mod accounts;
pub mod acp;
pub mod agents;
pub mod api;
mod api_keys;
pub mod catalog;
pub mod codex;
pub mod google;
pub mod metadata;
pub mod orchestrators;
use crate::transport::acp::AgentEvent;
#[derive(Default)]
pub struct ProviderReply {
    pub content: String,
    pub session: Option<String>,
    pub usage: Option<serde_json::Value>,
    pub model: Option<String>,
}
#[async_trait::async_trait]
pub trait Provider: Send + Sync {
    fn enable_web_search(&mut self, _mode: &str) -> bool {
        false
    }
    async fn detect(&self) -> ProviderStatus;
    async fn execute(
        &self,
        prompt: &str,
        session: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply>;
    async fn stream(
        &self,
        prompt: &str,
        session: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        emit: std::sync::Arc<dyn Fn(AgentEvent) + Send + Sync>,
    ) -> Result<ProviderReply> {
        let previous = std::sync::Mutex::new(String::new());
        let events = emit.clone();
        let result = self
            .execute(
                prompt,
                session,
                cwd,
                timeout,
                cancel,
                Box::new(move |text| {
                    if let Ok(mut old) = previous.lock() {
                        // Structured CLI drivers report complete message snapshots.
                        if let Some(delta) = text.strip_prefix(old.as_str()) {
                            events(AgentEvent::Text {
                                delta: delta.into(),
                            });
                        }
                        *old = text;
                    }
                }),
            )
            .await;
        match &result {
            Ok(reply) => {
                if let Some(usage) = &reply.usage {
                    emit(AgentEvent::Usage {
                        input: usage["input_tokens"].as_u64(),
                        output: usage["output_tokens"].as_u64(),
                    });
                }
            }
            Err(error) => emit(AgentEvent::Error {
                code: error.code.clone(),
                message: error.message.clone(),
            }),
        }
        result
    }
}
pub fn external(id: &str) -> ProviderStatus {
    ProviderStatus {
        id: id.into(),
        name: if id == "google" {
            "Antigravity"
        } else {
            "Claude Code"
        }
        .into(),
        state: "external".into(),
        detail: "Legacy external handoff; new requests use official agent connections.".into(),
        enabled: true,
        installed: false,
        eligible: false,
        last_successful_at: None,
        capabilities: vec!["external handoff".into()],
        models: vec![],
        quota: "Quota information unavailable.".into(),
    }
}
pub async fn statuses(db: &crate::database::Database) -> Result<Vec<ProviderStatus>> {
    statuses_with_refresh(db, false).await
}
pub async fn statuses_with_refresh(
    db: &crate::database::Database,
    refresh: bool,
) -> Result<Vec<ProviderStatus>> {
    let (codex, google, claude) = tokio::join!(
        accounts::active(db, "openai", refresh),
        accounts::active(db, "google", refresh),
        accounts::active(db, "claude", refresh)
    );
    let mut all = [("openai", codex), ("google", google), ("claude", claude)]
        .into_iter()
        .map(|(id, result)| match result {
            Ok(account) => account.status,
            Err(error) => ProviderStatus {
                id: id.into(),
                name: match id {
                    "openai" => "OpenAI Codex",
                    "google" => "Antigravity",
                    _ => "Claude Code",
                }
                .into(),
                state: "error".into(),
                detail: error.message,
                enabled: true,
                installed: crate::execution::runtime::binary(id).is_some(),
                eligible: false,
                last_successful_at: None,
                capabilities: vec!["native-agent".into()],
                models: vec![],
                quota: "Usage unavailable while the provider connection is failing.".into(),
            },
        })
        .collect::<Vec<_>>();
    if db.has_access() {
        let api = api::status(db).await?;
        if !api.models.is_empty() {
            all.push(api);
        }
        let orchestration = orchestrators::status(db).await?;
        if !orchestration.models.is_empty() {
            all.push(orchestration);
        }
    }
    if db.has_access() && acp::configured() {
        all.push(acp::Acp::new(Default::default()).detect().await);
    }
    let settings = db.settings().await?;
    for p in &mut all {
        if let Some(config) = settings.providers.iter().find(|c| c.provider_id == p.id) {
            p.enabled = config.enabled;
            if !config.enabled {
                p.eligible = false;
                p.state = "disabled".into();
                p.detail = "Disabled in your settings.".into();
            }
        }
    }
    Ok(all)
}

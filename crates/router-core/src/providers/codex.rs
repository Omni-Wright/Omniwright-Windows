use super::*;
use crate::{
    core::errors::{normalize, AppError},
    execution::{parser::CodexParser, runner},
};
#[derive(Default)]
pub struct Codex {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub context_window: Option<usize>,
    pub web_search: String,
}
impl Codex {
    pub async fn for_chat(
        db: &crate::database::Database,
        model: Option<&str>,
        effort: Option<&str>,
    ) -> Result<Self> {
        let config = super::agents::request_connection(db, "openai", model).await?;
        super::agents::validate_effort(&config, model, effort)?;
        let skills = crate::core::skills::settings(db).await?;
        Ok(Self {
            context_window: Some(crate::context::policy::window(
                "openai",
                config
                    .models
                    .iter()
                    .find(|entry| Some(&entry.id) == config.model.as_ref()),
            )),
            effort: effort.map(str::to_owned),
            model: config.model,
            web_search: if skills.native_web_search && crate::core::skills::native_tools_allowed() {
                skills.codex_search_mode
            } else {
                "disabled".into()
            },
        })
    }
    pub async fn configured(db: &crate::database::Database) -> Result<Self> {
        Ok(Self {
            context_window: None,
            effort: None,
            model: super::agents::connection(db, "openai").await?.model,
            web_search: "disabled".into(),
        })
    }
}
pub async fn inspect(db: &crate::database::Database) -> Result<ProviderStatus> {
    let mut status = Codex::default().detect().await;
    if !status.eligible {
        let mut config = super::agents::connection(db, "openai").await?;
        config.models.clear();
        config.model = None;
        config.checked_at = None;
        super::agents::save(db, &config).await?;
        return Ok(status);
    }
    if !status.installed || status.state == "unsupported" {
        return Ok(status);
    }
    let binary = runner::codex_binary()
        .ok_or_else(|| AppError::new("CLI_MISSING", "Install Codex first."))?;
    let workspace = crate::execution::runtime::workspace("openai")?;
    let mut config = super::agents::connection(db, "openai").await?;
    match super::metadata::codex_models(&binary, workspace.path()).await {
        Ok((models, current)) => {
            if !config
                .model
                .as_ref()
                .is_some_and(|id| models.iter().any(|m| &m.id == id))
            {
                config.model = current.or_else(|| models.first().map(|m| m.id.clone()));
            }
            config.models = models;
            config.checked_at = Some(crate::core::models::now());
            status.models = config.models.iter().map(|m| m.id.clone()).collect();
        }
        Err(_) => {
            config.models.clear();
            config.model = None;
            config.checked_at = None;
            if status.eligible {
                status.detail = "Signed in. Models could not be loaded; refresh to try again. You can use the provider default.".into();
            }
        }
    }
    super::agents::save(db, &config).await?;
    Ok(status)
}
pub fn arguments(session: Option<&str>, model: Option<&str>, effort: Option<&str>) -> Vec<String> {
    arguments_with_window(session, model, effort, None)
}
fn arguments_with_window(
    session: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    window: Option<usize>,
) -> Vec<String> {
    let mut args = vec![
        "exec",
        "--json",
        "--ignore-user-config",
        "--ignore-rules",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "-c",
        "approval_policy=\"never\"",
        "-c",
        "model_provider=\"openai\"",
        "-c",
        "forced_login_method=\"chatgpt\"",
        "-c",
        "features.shell_tool=false",
        "-c",
        "features.apply_patch_freeform=false",
        "-c",
        "features.multi_agent=false",
        "-c",
        "features.js_repl=false",
        "-c",
        "features.apps=false",
        "-c",
        "web_search=\"disabled\"",
        "-c",
        "analytics.enabled=false",
    ]
    .into_iter()
    .map(str::to_string)
    .collect::<Vec<_>>();
    if let Some(window) = window {
        args.extend([
            "-c".into(),
            format!("model_context_window={window}"),
            "-c".into(),
            format!("model_auto_compact_token_limit={}", window * 80 / 100),
        ]);
    }
    if let Some(effort) = effort {
        args.extend([
            "-c".into(),
            format!(
                "model_reasoning_effort={}",
                serde_json::to_string(effort).unwrap_or_default()
            ),
        ]);
    }
    if let Some(model) = model {
        args.extend(["--model".into(), model.into()]);
    }
    if let Some(session) = session {
        args.push("resume".into());
        args.push(session.into());
    }
    args.push("-".into());
    args
}
#[async_trait::async_trait]
impl Provider for Codex {
    fn enable_web_search(&mut self, mode: &str) -> bool {
        self.web_search = mode.to_owned();
        true
    }
    async fn detect(&self) -> ProviderStatus {
        let binary = runner::codex_binary();
        let mut p = ProviderStatus {
            id: "openai".into(),
            name: "OpenAI Codex".into(),
            state: "not_installed".into(),
            detail: "Install Codex to connect your ChatGPT account.".into(),
            enabled: true,
            installed: binary.is_some(),
            eligible: false,
            last_successful_at: None,
            capabilities: vec![
                "text".into(),
                "native sessions".into(),
                "structured events".into(),
                "cancellation".into(),
            ],
            models: vec![],
            quota: "Quota information unavailable.".into(),
        };
        if let Some(binary) = binary {
            let workspace = match crate::execution::runtime::workspace("openai") {
                Ok(d) => d,
                Err(_) => {
                    p.state = "error".into();
                    return p;
                }
            };
            let cancel = CancellationToken::new();
            let auth_args = ["login".into(), "status".into()];
            let help_args = ["exec".into(), "--help".into()];
            let (auth, help) = tokio::join!(
                runner::run(
                    &binary,
                    &auth_args,
                    workspace.path(),
                    "",
                    Duration::from_secs(15),
                    cancel.clone(),
                    |_| Ok(()),
                ),
                runner::run(
                    &binary,
                    &help_args,
                    workspace.path(),
                    "",
                    Duration::from_secs(15),
                    cancel,
                    |_| Ok(()),
                )
            );
            match (auth, help) {
                (Ok(auth), Ok(help)) => {
                    let text = format!("{}{}", auth.stdout, auth.stderr);
                    if !help.stdout.contains("--ignore-user-config") {
                        p.state = "unsupported".into();
                        p.detail =
                            "Update Codex. This version cannot isolate configuration safely."
                                .into();
                    } else if auth.success
                        && text.contains("Logged in using ChatGPT")
                        && !text.to_lowercase().contains("api key")
                    {
                        p.state = "unverified".into();
                        p.eligible = true;
                        p.detail = "Signed in with ChatGPT. Ready to chat.".into();
                    } else {
                        p.state = "authentication_required".into();
                        p.detail = "Sign in with ChatGPT to connect your Codex agent.".into();
                    }
                }
                _ => {
                    p.state = "error".into();
                    p.detail = "The Codex runtime could not be inspected.".into();
                }
            }
        }
        p
    }
    async fn execute(
        &self,
        prompt: &str,
        session: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<super::ProviderReply> {
        let status = self.detect().await;
        if !status.eligible {
            return Err(AppError::new("AUTH_REQUIRED", &status.detail));
        }
        if let Some(s) = session {
            uuid::Uuid::parse_str(s).map_err(|_| {
                AppError::new(
                    "SESSION_INVALID",
                    "Invalid saved provider session. Retry explicitly to rebuild context.",
                )
            })?;
        }
        let binary = runner::codex_binary()
            .ok_or_else(|| AppError::new("CLI_MISSING", "Codex is not installed."))?;
        let parser = std::sync::Mutex::new(CodexParser::default());
        let mut args = arguments_with_window(
            session,
            self.model.as_deref(),
            self.effort.as_deref(),
            self.context_window,
        );
        if crate::core::skills::native_tools_allowed() {
            enable_search(&mut args, &self.web_search);
        }
        let images = crate::core::attachments::materialize(cwd).await?;
        for path in images {
            let index = args.len() - 1;
            args.splice(
                index..index,
                ["--image".into(), path.to_string_lossy().into_owned()],
            );
        }
        let output = runner::run(&binary, &args, cwd, prompt, timeout, cancel, |line| {
            let mut p = parser
                .lock()
                .map_err(|_| AppError::new("STATE", "Parser state unavailable."))?;
            if p.line(&line)? {
                on_text(p.content.clone());
            }
            Ok(())
        })
        .await?;
        if !output.success {
            return Err(normalize(&output.stderr));
        }
        let parser = parser
            .into_inner()
            .map_err(|_| AppError::new("STATE", "Parser state unavailable."))?;
        parser.validate()?;
        Ok(super::ProviderReply {
            content: parser.content,
            session: parser.session,
            usage: parser.usage,
            model: parser.model,
        })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrictive_arguments() {
        let args = arguments(Some("session-id"), Some("runtime-model"), Some("high"));
        let large = arguments_with_window(None, Some("gpt-6.1-sol"), None, Some(1_000_000));
        assert!(large
            .iter()
            .any(|arg| arg == "model_context_window=1000000"));
        assert!(large
            .iter()
            .any(|arg| arg == "model_auto_compact_token_limit=800000"));
        assert!(args.contains(&"read-only".into()));
        assert!(args.contains(&"resume".into()));
        assert!(args.windows(2).any(|w| w == ["--model", "runtime-model"]));
        assert!(args.contains(&"forced_login_method=\"chatgpt\"".into()));
        assert!(!args.iter().any(|a| a.contains("dangerously")));
        assert_eq!(args.last().map(String::as_str), Some("-"));
        let mut enabled = args.clone();
        enable_search(&mut enabled, "live");
        assert!(enabled.contains(&"web_search=\"live\"".into()));
        assert!(enabled.contains(&"read-only".into()));
        let mut invalid = args.clone();
        enable_search(&mut invalid, "arbitrary");
        assert_eq!(args, invalid);
    }
}
fn enable_search(args: &mut [String], mode: &str) {
    if matches!(mode, "cached" | "live") {
        if let Some(option) = args
            .iter_mut()
            .find(|option| option.as_str() == "web_search=\"disabled\"")
        {
            *option = format!("web_search=\"{mode}\"");
        }
    }
}

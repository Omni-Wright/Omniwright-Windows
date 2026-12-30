use crate::core::{
    errors::{AppError, Result},
    models::Settings,
    state::AppState,
};
use router_core::execution::{install, runtime, sign_in};
use router_core::{
    providers::{
        accounts::{self, ProviderAccount},
        agents::{self, AgentConnection},
        google,
    },
    transport::acp::AcpClient,
};
use tauri::Emitter;

fn account_updated(
    app: &tauri::AppHandle,
    db: &crate::database::Database,
    payload: serde_json::Value,
) {
    if let Some(payload) = crate::owner_state::event_payload(db, payload) {
        let _ = app.emit("provider_account_updated", payload);
    }
}

#[tauri::command]
pub async fn provider_packages(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<runtime::RuntimeOffer>> {
    accounts::within_owner(
        &state.db,
        accounts::AccountRef {
            provider: "openai".into(),
            id: "default".into(),
        },
        async { runtime::offers() },
    )
    .await
}
#[tauri::command]
pub async fn check_provider_updates(
    state: crate::owner_state::OwnerState,
    provider: String,
) -> Result<Vec<runtime::RuntimeOffer>> {
    accounts::within_owner(
        &state.db,
        accounts::AccountRef {
            provider: provider.clone(),
            id: "default".into(),
        },
        runtime::check_releases(&provider),
    )
    .await
}
#[tauri::command]
pub async fn provider_install_status() -> Result<install::InstallSnapshot> {
    Ok(install::status())
}
#[tauri::command]
pub async fn install_providers(
    state: crate::owner_state::OwnerState,
    providers: Vec<String>,
    versions: Option<std::collections::HashMap<String, String>>,
    on_progress: tauri::ipc::Channel<install::InstallProgress>,
) -> Result<Vec<install::InstallResult>> {
    let _guard = state.reserve()?;
    let cancel = tokio_util::sync::CancellationToken::new();
    state
        .active
        .lock()
        .map_err(|_| AppError::new("STATE", "Installation state unavailable."))?
        .insert("provider-install".into(), cancel.clone());
    let provider = providers.first().cloned().unwrap_or_default();
    let result = accounts::within_owner(
        &state.db,
        accounts::AccountRef {
            provider,
            id: "default".into(),
        },
        install::install_versions(
            providers,
            versions.unwrap_or_default(),
            cancel.clone(),
            std::sync::Arc::new(move |event| {
                let _ = on_progress.send(event);
            }),
        ),
    )
    .await;
    cancel.cancel();
    if let Ok(mut active) = state.active.lock() {
        active.remove("provider-install");
    }
    if let Ok(results) = &result {
        for result in results {
            if result.installed {
                state
                    .db
                    .verify_provider(&result.provider, "unverified")
                    .await?;
            }
        }
    }
    result
}

pub async fn restore_runtime(db: &crate::database::Database) -> Result<()> {
    db.call(|c| {
        let tx=c.transaction()?;
        if tx.execute("INSERT OR IGNORE INTO application_settings(id,value) VALUES('bundled-providers:v1','true')",[])? == 1 {
            tx.execute("UPDATE provider_settings SET last_verified_status='unverified',last_successful_at=NULL",[])?;
            tx.execute("DELETE FROM application_settings WHERE id IN ('runtime:codex','agent:google','agent:claude')",[])?;
        }
        tx.commit()?; Ok(())
    }).await
}
#[tauri::command]
pub async fn provider_connections(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<AgentConnection>> {
    accounts::connections(&state.db).await
}
#[tauri::command]
pub async fn set_provider_enabled(
    state: crate::owner_state::OwnerState,
    provider: String,
    enabled: bool,
) -> Result<Settings> {
    crate::security::provider(&provider)?;
    let _guard = state.reserve()?;
    let mut settings = state.db.settings().await?;
    let config = settings
        .providers
        .iter_mut()
        .find(|p| p.provider_id == provider)
        .ok_or_else(|| AppError::new("UNSUPPORTED", "This provider cannot be switched here."))?;
    config.enabled = enabled;
    if !enabled && settings.default_mode == provider {
        settings.default_mode = "auto".into();
    }
    state.db.save_settings(&settings).await?;
    Ok(settings)
}
#[tauri::command]
pub async fn set_provider_default(
    state: crate::owner_state::OwnerState,
    provider: String,
) -> Result<Settings> {
    crate::security::provider(&provider)?;
    let _guard = state.reserve()?;
    let mut settings = state.db.settings().await?;
    if !settings
        .providers
        .iter()
        .any(|p| p.provider_id == provider && p.enabled)
    {
        return Err(AppError::new(
            "PROVIDER_DISABLED",
            "Enable this provider first.",
        ));
    }
    settings.default_provider = provider.clone();
    settings.default_mode = provider;
    state.db.save_settings(&settings).await?;
    Ok(settings)
}
#[tauri::command]
pub async fn configure_agent_provider(
    state: crate::owner_state::OwnerState,
    provider: String,
    model: String,
    auto_routing: bool,
    account_id: Option<String>,
) -> Result<AgentConnection> {
    let account = accounts::resolve(&state.db, &provider, account_id.as_deref()).await?;
    let _guard = state.reserve()?;
    accounts::within(account, async {
        let mut config = agents::connection(&state.db, &provider).await?;
        if config.model.as_deref() != Some(&model) {
            state.db.verify_provider(&provider, "unverified").await?;
        }
        config.model = Some(model);
        config.auto_routing = auto_routing;
        agents::save(&state.db, &config).await?;
        Ok(config)
    })
    .await
}
#[tauri::command]
pub async fn sign_in_provider(
    state: crate::owner_state::OwnerState,
    app: tauri::AppHandle,
    provider: String,
    account_id: Option<String>,
) -> Result<serde_json::Value> {
    let account = accounts::resolve(&state.db, &provider, account_id.as_deref()).await?;
    let operation = state.reserve_provider_sign_in(&provider, &account.id)?;
    let epoch = google::epoch(&state.db, &account).await?;
    let authenticated = accounts::within_owner(
        &state.db,
        account.clone(),
        sign_in_scoped(&state, provider, operation.cancel.clone()),
    )
    .await?;
    if let Some(authenticated) = authenticated {
        let epoch = google::confirm(
            &state.db,
            &account,
            epoch,
            authenticated.agent.process_id(),
            authenticated.started,
        )
        .await?;
        let payload = serde_json::json!({"provider":account.provider,"accountId":account.id});
        let db = state.db.pin()?;
        let event_db = db.clone();
        let updated = std::sync::Arc::new(move || {
            account_updated(&app, &event_db, payload.clone());
        });
        tauri::async_runtime::spawn(google::finish(db, account, epoch, authenticated, updated));
        return Ok(serde_json::json!({"ok":true}));
    }
    let result = accounts::inspect(&state.db, account.clone(), true).await?;
    if !result.signed_in {
        return Err(AppError::new(
            match result.status.state.as_str() {
                "rate_limited" => "QUOTA",
                "setup_required" => "SETUP_REQUIRED",
                "error" => "PROVIDER_CHECK",
                _ => "AUTH_REQUIRED",
            },
            &result.status.detail,
        ));
    }
    accounts::select(&state.db, &account).await?;
    Ok(serde_json::json!({"ok":true}))
}
async fn sign_in_scoped(
    state: &AppState,
    provider: String,
    cancel: tokio_util::sync::CancellationToken,
) -> Result<Option<google::Authenticated>> {
    crate::security::provider(&provider)?;
    if let Some(layout) = runtime::layout().ok() {
        layout.prepare_provider(&provider)?;
    }
    let workspace = runtime::workspace(&provider)?;
    let started = std::time::SystemTime::now();
    let mut google_agent = None;
    let result: Result<()> = async {
        if matches!(provider.as_str(), "google" | "claude" | "openai") {
            let path = if provider == "openai" {
                crate::execution::runner::codex_binary()
            } else {
                agents::binary(&agents::connection(&state.db, &provider).await?)
            }
            .ok_or_else(|| {
                AppError::new("CLI_MISSING", "Install this provider from Providers first.")
            })?;
            let browser = sign_in::BrowserSignIn::new(
                &provider,
                std::sync::Arc::new(|url| {
                    open::that(url).map_err(|_| {
                        AppError::new("BROWSER", "The system browser could not be opened.")
                    })
                }),
            )?;
            if provider == "google" {
                google_agent = Some(
                    sign_in::antigravity(
                        &path,
                        &runtime::antigravity_arguments(),
                        workspace.path(),
                        cancel.clone(),
                        browser,
                    )
                    .await?,
                );
            } else if provider == "claude" {
                sign_in::claude(&path, workspace.path(), cancel.clone(), browser).await?;
            } else {
                sign_in::codex(&path, workspace.path(), cancel.clone(), browser).await?;
            }
        } else {
            return Err(AppError::new(
                "UNSUPPORTED",
                "This agent has no built-in sign-in flow.",
            ));
        }
        state.db.verify_provider(&provider, "unverified").await?;
        Ok(())
    }
    .await;
    cancel.cancel();
    result?;
    Ok(google_agent.map(|agent| google::Authenticated {
        agent,
        workspace,
        started,
    }))
}

#[tauri::command]
pub fn provider_operations(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<router_core::core::state::ProviderOperation>> {
    state.provider_operations()
}

#[tauri::command]
pub async fn provider_accounts(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<ProviderAccount>> {
    accounts::list(&state.db).await
}
#[tauri::command]
pub async fn api_models_json(state: crate::owner_state::OwnerState) -> Result<String> {
    router_core::providers::api::json(&state.db).await
}
#[tauri::command]
pub async fn orchestrators(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<router_core::providers::orchestrators::Profile>> {
    router_core::providers::orchestrators::list(&state.db).await
}
#[tauri::command]
pub async fn skill_settings(
    state: crate::owner_state::OwnerState,
) -> Result<router_core::core::skills::SkillSettings> {
    router_core::core::skills::settings(&state.db).await
}
#[tauri::command]
pub async fn save_skill_settings(
    state: crate::owner_state::OwnerState,
    settings: router_core::core::skills::SkillSettings,
) -> Result<router_core::core::skills::SkillSettings> {
    let _guard = state.reserve_metadata()?;
    router_core::core::skills::save(&state.db, settings).await
}
#[tauri::command]
pub fn builtin_skills() -> serde_json::Value {
    serde_json::json!(router_core::core::skills::catalog())
}
#[tauri::command]
pub async fn save_orchestrators(
    state: crate::owner_state::OwnerState,
    profiles: Vec<router_core::providers::orchestrators::Profile>,
) -> Result<Vec<router_core::providers::orchestrators::Profile>> {
    let _guard = state.reserve_metadata()?;
    router_core::providers::orchestrators::save(&state.db, profiles).await
}
#[tauri::command]
pub async fn save_api_models_json(
    state: crate::owner_state::OwnerState,
    json: String,
) -> Result<String> {
    let _guard = state.reserve_metadata()?;
    router_core::providers::api::save(&state.db, &json).await
}
#[tauri::command]
pub async fn test_api_model(
    state: crate::owner_state::OwnerState,
    account_id: String,
    model_id: String,
) -> Result<()> {
    use router_core::providers::{api::Api, Provider};
    let _guard = state.reserve_metadata()?;
    let account = accounts::resolve(&state.db, "api", Some(&account_id)).await?;
    accounts::within(account, async {
        let api = Api::for_chat(&state.db, Some(&model_id), None).await?;
        let workspace = tempfile::tempdir()?;
        api.execute(
            "Reply with OK.",
            None,
            workspace.path(),
            std::time::Duration::from_secs(45),
            tokio_util::sync::CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await?;
        state.db.verify_provider("api", "connected").await?;
        Ok(())
    })
    .await
}
#[tauri::command]
pub async fn add_provider_account(
    state: crate::owner_state::OwnerState,
    provider: String,
) -> Result<String> {
    let _guard = state.reserve()?;
    accounts::add(&state.db, &provider).await
}
#[tauri::command]
pub async fn rename_provider_account(
    state: crate::owner_state::OwnerState,
    provider: String,
    account_id: String,
    label: String,
) -> Result<()> {
    let _guard = state.reserve()?;
    let account = accounts::resolve(&state.db, &provider, Some(&account_id)).await?;
    accounts::rename(&state.db, account, &label).await
}
#[tauri::command]
pub async fn select_provider_account(
    state: crate::owner_state::OwnerState,
    provider: String,
    account_id: String,
) -> Result<()> {
    let _guard = state.reserve()?;
    let account = accounts::resolve(&state.db, &provider, Some(&account_id)).await?;
    accounts::select(&state.db, &account).await
}
#[tauri::command]
pub async fn refresh_provider_account(
    state: crate::owner_state::OwnerState,
    app: tauri::AppHandle,
    provider: String,
    account_id: String,
    refresh: Option<bool>,
    include_usage: Option<bool>,
) -> Result<ProviderAccount> {
    let account = accounts::resolve(&state.db, &provider, Some(&account_id)).await?;
    let current = accounts::list(&state.db)
        .await?
        .into_iter()
        .find(|row| row.provider == provider && row.id == account_id);
    if include_usage.unwrap_or(false)
        && provider == "google"
        && current
            .as_ref()
            .is_some_and(|row| row.signed_in && row.email.is_some())
    {
        let payload = serde_json::json!({"provider":provider,"accountId":account_id});
        let models = async {
            let result =
                accounts::inspect(&state.db, account.clone(), refresh.unwrap_or(true)).await;
            account_updated(&app, &state.db, payload.clone());
            result
        };
        let quota = async {
            let result =
                accounts::refresh_google_usage(&state.db, account.clone(), refresh.unwrap_or(true))
                    .await;
            account_updated(&app, &state.db, payload.clone());
            result
        };
        tokio::try_join!(models, quota)?;
        return accounts::list(&state.db)
            .await?
            .into_iter()
            .find(|row| row.provider == provider && row.id == account_id)
            .ok_or_else(|| AppError::new("ACCOUNT", "Account not found."));
    }
    let inspected = accounts::inspect(&state.db, account.clone(), refresh.unwrap_or(true)).await?;
    if include_usage.unwrap_or(false) && provider == "google" && inspected.signed_in {
        return accounts::refresh_google_usage(&state.db, account, refresh.unwrap_or(true)).await;
    }
    Ok(inspected)
}
#[tauri::command]
pub async fn sign_out_provider_account(
    state: crate::owner_state::OwnerState,
    provider: String,
    account_id: String,
) -> Result<()> {
    let _guard = state.reserve()?;
    let account = accounts::resolve(&state.db, &provider, Some(&account_id)).await?;
    accounts::within_owner(&state.db, account.clone(), async {
        if let Some(binary) = runtime::binary(&provider) {
            if provider == "google" {
                let workspace = runtime::workspace(&provider)?;
                let mut agent =
                    AcpClient::spawn(&binary, &runtime::antigravity_arguments(), workspace.path())?;
                let cancel = tokio_util::sync::CancellationToken::new();
                let initialized = agent.initialize(cancel.clone()).await?;
                if initialized["agentCapabilities"]["auth"]["logout"].is_object() {
                    agent
                        .request(
                            "logout",
                            serde_json::json!({}),
                            std::sync::Arc::new(|_| {}),
                            std::sync::Arc::default(),
                            cancel,
                            std::time::Duration::from_secs(20),
                        )
                        .await?;
                }
                let profile = runtime::layout()?.profile("google");
                for path in [".gemini/antigravity-cli", "antigravity-acp"]
                    .into_iter()
                    .flat_map(|directory| {
                        [
                            "acp_token.json",
                            "cache/acp-auth-state.json",
                            "antigravity-oauth-token",
                        ]
                        .map(|name| profile.join(directory).join(name))
                    })
                {
                    match tokio::fs::remove_file(path).await {
                        Ok(()) => {}
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => return Err(error.into()),
                    }
                }
            } else {
                let args: Vec<String> = if provider == "openai" {
                    vec!["logout".into()]
                } else {
                    vec!["auth".into(), "logout".into()]
                };
                let workspace = runtime::workspace(&provider)?;
                let output = crate::execution::runner::run(
                    &binary,
                    &args,
                    workspace.path(),
                    "",
                    std::time::Duration::from_secs(20),
                    tokio_util::sync::CancellationToken::new(),
                    |_| Ok(()),
                )
                .await?;
                if !output.success {
                    return Err(AppError::new(
                        "SIGN_OUT",
                        "The provider could not complete sign-out. Refresh and retry.",
                    ));
                }
            }
        }
        accounts::signed_out(&state.db, &account).await
    })
    .await
}

#[tauri::command]
pub async fn set_provider_account_email(
    state: crate::owner_state::OwnerState,
    provider: String,
    account_id: String,
    email: String,
) -> Result<()> {
    let _guard = state.reserve()?;
    let account = accounts::resolve(&state.db, &provider, Some(&account_id)).await?;
    accounts::set_email(&state.db, account, &email).await
}

use crate::{
    core::{
        errors::{AppError, Result},
        models::*,
        state::AppState,
    },
    database::legacy,
};
use serde::Deserialize;
use tauri::{ipc::Channel, Emitter, Manager, State};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;
#[tauri::command]
async fn copy_text(app: tauri::AppHandle, text: String) -> Result<()> {
    if text.chars().count() > 2_000_000 {
        return Err(AppError::new(
            "OUTPUT_LIMIT",
            "Clipboard text exceeds the local limit.",
        ));
    }
    app.clipboard()
        .write_text(text)
        .map_err(|_| AppError::new("CLIPBOARD", "The Windows clipboard could not be written."))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversationUpdate {
    pub title: Option<String>,
    pub favorite: Option<bool>,
}
#[tauri::command]
async fn message_images(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    message_id: String,
) -> Result<Vec<crate::core::attachments::ImageAttachment>> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&conversation_id, Some("chat"), None)
            .await?;
    }
    state.db.detail(&conversation_id).await?;
    crate::core::attachments::for_message(&state.db, &conversation_id, &message_id).await
}
#[tauri::command]
async fn list_conversations(
    state: crate::owner_state::OwnerState,
    query: Option<String>,
) -> Result<Vec<Conversation>> {
    let mut rows = state
        .db
        .conversations(query.as_deref().unwrap_or(""))
        .await?;
    if !state.db.has_access() {
        rows.retain(|row| row.workspace == "chat");
    }
    Ok(rows)
}
#[tauri::command]
async fn create_conversation(
    state: crate::owner_state::OwnerState,
    title: Option<String>,
    workspace: Option<String>,
    project_root: Option<String>,
) -> Result<Conversation> {
    let _guard = state.reserve_metadata()?;
    if !state.db.has_access()
        && (workspace.as_deref().unwrap_or("chat") != "chat" || project_root.is_some())
    {
        return Err(crate::auth::required());
    }
    if let Some(root) = &project_root {
        crate::workspace::check_root(&state.db, root)?;
    }
    state
        .db
        .create_scoped_conversation(
            title.as_deref(),
            workspace.as_deref().unwrap_or("chat"),
            project_root,
        )
        .await
}
#[tauri::command]
async fn get_conversation_context(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<ConversationContext> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&conversation_id, Some("chat"), None)
            .await?;
    }
    state.db.conversation_context(&conversation_id).await
}
#[tauri::command]
async fn save_conversation_context(
    state: crate::owner_state::OwnerState,
    input: ConversationContext,
) -> Result<ConversationContext> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&input.conversation_id, Some("chat"), None)
            .await?;
    }
    let _guard = state.reserve()?;
    state.db.save_conversation_context(input).await
}
#[tauri::command]
async fn list_design_projects(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<crate::database::designs::DesignProjectSummary>> {
    state.db.design_project_summaries().await
}
#[tauri::command]
async fn create_design_project(
    state: crate::owner_state::OwnerState,
    name: String,
    description: String,
    kind: String,
) -> Result<crate::database::designs::DesignProject> {
    let _guard = state.reserve_metadata()?;
    state.db.create_design(name, description, kind).await
}
#[tauri::command]
async fn get_design_project(
    state: crate::owner_state::OwnerState,
    id: String,
) -> Result<crate::database::designs::DesignProject> {
    state.db.design_project(id).await
}
#[tauri::command]
async fn manage_design_project(
    state: crate::owner_state::OwnerState,
    id: String,
    name: String,
    duplicate: bool,
) -> Result<String> {
    let _guard = state.reserve_metadata()?;
    state.db.manage_design(id, name, duplicate).await
}
#[tauri::command]
async fn save_design_project(
    state: crate::owner_state::OwnerState,
    id: String,
    revision: i64,
    document: serde_json::Value,
) -> Result<crate::database::designs::DesignProject> {
    let _guard = state.reserve_metadata()?;
    state.db.save_design(id, revision, document).await
}

#[tauri::command]
async fn get_conversation(
    state: crate::owner_state::OwnerState,
    id: String,
    before: Option<i64>,
    limit: Option<usize>,
) -> Result<ConversationDetail> {
    if !state.db.has_access() {
        state.db.check_workspace(&id, Some("chat"), None).await?;
    }
    state.db.page(&id, before, limit.unwrap_or(80)).await
}
#[tauri::command]
async fn get_interaction_state(
    state: crate::owner_state::OwnerState,
    id: String,
) -> Result<crate::core::interaction::InteractionState> {
    if !state.db.has_access() {
        state.db.check_workspace(&id, Some("chat"), None).await?;
    }
    state.db.interaction_state(&id).await
}
#[tauri::command]
async fn update_conversation(
    state: crate::owner_state::OwnerState,
    id: String,
    data: ConversationUpdate,
) -> Result<Conversation> {
    if !state.db.has_access() {
        state.db.check_workspace(&id, Some("chat"), None).await?;
    }
    let _g = state.reserve_metadata()?;
    state
        .db
        .update_conversation(&id, data.title.as_deref(), data.favorite)
        .await
}
#[tauri::command]
async fn delete_conversation(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    id: String,
) -> Result<serde_json::Value> {
    if !state.db.has_access() {
        state.db.check_workspace(&id, Some("chat"), None).await?;
    }
    let _g = state.reserve_metadata()?;
    if state.checks.active(&id) {
        return Err(AppError::new(
            "BUSY",
            "Stop the project check before deleting its session.",
        ));
    }
    if state.session_has_active_request(&id) {
        return Err(AppError::new(
            "BUSY",
            "Stop this session before deleting it.",
        ));
    }
    if crate::core::code_automation::has_active_work(&state.db, &id).await? {
        return Err(AppError::new(
            "BUSY",
            "Pause active goals and stop scheduled runs before deleting this session.",
        ));
    }
    state.db.delete_conversation(&id).await?;
    app.state::<crate::android::Hub>()
        .after_session_delete(&state)
        .await;
    state.terminals.close_owner(&id);
    state.mcp.close_owner(&id);
    app.state::<crate::code_preview::PreviewHub>()
        .close_owner(&app, &id);
    Ok(serde_json::json!({"ok":true}))
}
#[tauri::command]
async fn provider_status(
    state: crate::owner_state::OwnerState,
    refresh: Option<bool>,
    local_only: Option<bool>,
) -> Result<Vec<ProviderStatus>> {
    if local_only.unwrap_or(false) {
        if !state.db.has_access() {
            return Ok(Vec::new());
        }
        use crate::providers::{acp, Provider};
        if acp::configured()
            && !state
                .db
                .settings()
                .await?
                .providers
                .iter()
                .any(|p| p.provider_id == "acp" && !p.enabled)
        {
            return Ok(vec![acp::Acp::new(Default::default()).detect().await]);
        }
        return Ok(Vec::new());
    }
    crate::providers::statuses_with_refresh(&state.db, refresh.unwrap_or(false)).await
}
#[tauri::command]
async fn test_provider(
    state: crate::owner_state::OwnerState,
    provider: String,
    account_id: Option<String>,
) -> Result<serde_json::Value> {
    let account =
        crate::providers::accounts::resolve(&state.db, &provider, account_id.as_deref()).await?;
    crate::providers::accounts::within_owner(
        &state.db,
        account,
        crate::core::chat::test(&state, &provider),
    )
    .await
}
#[tauri::command]
async fn get_settings(state: crate::owner_state::OwnerState) -> Result<Settings> {
    state.db.settings().await
}
#[tauri::command]
async fn save_settings(
    state: crate::owner_state::OwnerState,
    settings: Settings,
) -> Result<Settings> {
    let _g = state.reserve()?;
    state.db.save_settings(&settings).await?;
    Ok(settings)
}
#[tauri::command]
async fn routing_preview(
    state: crate::owner_state::OwnerState,
    content: String,
    mode: String,
) -> Result<crate::routing::Decision> {
    crate::security::text(&content, 16000)?;
    state.db.check_provider_access(&mode, None)?;
    crate::routing::decide(
        &content,
        &mode,
        &crate::providers::statuses(&state.db).await?,
        &state.db.settings().await?,
        None,
    )
}
fn execution_channel(
    app: tauri::AppHandle,
    on_event: Channel<ExecutionEvent>,
) -> crate::core::chat::Emit {
    std::sync::Arc::new(move |event| {
        let Ok(generation) = app.state::<AppState>().db.generation() else {
            return;
        };
        if event.owner_generation.as_deref() != Some(generation.as_str()) {
            return;
        }
        if event.kind == "agent" && event.data["kind"] == "permission" {
            let _ = app.emit("agent_permission", serde_json::json!({"ownerGeneration":event.owner_generation,"request":event.data["request"]}));
            app.state::<crate::lifecycle::Lifecycle>().show(&app);
        }
        if event.kind == "done"
            || event.kind == "agent"
                && event.data["kind"] == "tool"
                && event.data["status"] != "running"
        {
            let state = app.state::<AppState>();
            if let Ok(state) = state.pin() {
                crate::owner_state::emit_permissions(&app, &state.db, &state.permissions);
            }
        }
        let _ = on_event.send(event);
    })
}
#[tauri::command]
async fn chat_draft_read(
    state: crate::owner_state::OwnerState,
    key: String,
) -> Result<Option<String>> {
    crate::core::drafts::read(&state.db, &key).await
}
#[tauri::command]
async fn chat_draft_save(
    state: crate::owner_state::OwnerState,
    key: String,
    text: String,
) -> Result<()> {
    crate::core::drafts::save(&state.db, &key, text).await
}
#[tauri::command]
async fn start_chat(
    state: crate::owner_state::OwnerState,
    app: tauri::AppHandle,
    input: ChatInput,
    on_event: Channel<ExecutionEvent>,
) -> Result<String> {
    crate::core::chat::start(
        state.inner().clone(),
        input,
        execution_channel(app, on_event),
    )
}
#[tauri::command]
async fn active_chats(state: crate::owner_state::OwnerState) -> Result<Vec<ActiveChatInfo>> {
    state.active_chats()
}
#[tauri::command]
async fn attach_execution(
    state: crate::owner_state::OwnerState,
    app: tauri::AppHandle,
    execution_id: String,
    on_event: Channel<ExecutionEvent>,
) -> Result<bool> {
    crate::core::chat::attach(&state, &execution_id, execution_channel(app, on_event)).await
}
#[tauri::command]
fn cancel_execution(state: crate::owner_state::OwnerState, execution_id: String) -> Result<bool> {
    state.cancel(&execution_id)
}
#[tauri::command]
async fn import_answer(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    message_id: String,
    content: String,
) -> Result<serde_json::Value> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&conversation_id, Some("chat"), None)
            .await?;
    }
    let _g = state.reserve()?;
    crate::security::text(&content, 100000)?;
    let detail = state.db.detail(&conversation_id).await?;
    let mut message = detail
        .messages
        .into_iter()
        .find(|m| {
            m.id == message_id
                && m.status == "handoff"
                && matches!(m.provider_id.as_deref(), Some("google" | "claude"))
        })
        .ok_or_else(|| {
            AppError::new(
                "INVALID_IMPORT",
                "This message is not awaiting an external answer.",
            )
        })?;
    message.content = content;
    message.status = "complete".into();
    message.routing_reason=Some("Manually imported by you. External origin and model were not verified by this application.".into());
    message.blocks = crate::render::IncrementalDocument::parse(&message.content);
    state.db.save_message(&message).await?;
    state
        .db
        .save_blocks(&message.id, 1, &message.blocks)
        .await?;
    state
        .db
        .update_conversation(&conversation_id, None, None)
        .await?;
    state.db.clear_sessions(Some(&conversation_id)).await?;
    Ok(serde_json::json!({"ok":true}))
}
#[tauri::command]
async fn list_memories(
    state: crate::owner_state::OwnerState,
    query: Option<String>,
) -> Result<Vec<Memory>> {
    crate::memory::list(&state.db, query.as_deref().unwrap_or("")).await
}
#[tauri::command]
async fn save_memory(state: crate::owner_state::OwnerState, input: MemoryInput) -> Result<Memory> {
    let _g = state.reserve()?;
    crate::memory::save(&state.db, input).await
}
#[tauri::command]
async fn delete_memory(state: crate::owner_state::OwnerState, id: String) -> Result<()> {
    let _g = state.reserve()?;
    crate::memory::delete(&state.db, &id).await
}
#[tauri::command]
async fn get_usage(state: crate::owner_state::OwnerState) -> Result<serde_json::Value> {
    state.db.usage().await
}
#[tauri::command]
async fn data_info(state: State<'_, AppState>) -> Result<serde_json::Value> {
    let generation = state.db.transition_generation()?;
    let Ok(owner) = state.db.pin() else {
        return Ok(
            serde_json::json!({"path":null,"bytes":0,"encrypted":false,"locked":true,"ownerGeneration":generation,"member":false}),
        );
    };
    let path = owner.path()?;
    let bytes = tokio::fs::metadata(&path).await?.len();
    let restore_id: Option<String> = owner
        .call(|c| {
            Ok(c.query_row(
                "SELECT (SELECT value FROM application_settings WHERE id='restore-origin:v1')",
                [],
                |row| row.get(0),
            )?)
        })
        .await?;
    crate::owner_state::check(Some(&generation), &state)?;
    let info = serde_json::json!({"path":path,"bytes":bytes,"encrypted":false,"restoreId":restore_id,
        "legacyAvailable":state.db.has_legacy_store(),"ownerGeneration":generation,"member":owner.has_access(),"locked":false});
    #[cfg(debug_assertions)]
    if let Some(origin) = option_env!("OMNIWRIGHT_QA_AUTH_URL") {
        let mut info = info;
        info["qaAuthUrl"] = origin.into();
        info["qaAuthProject"] = crate::auth::PROJECT.into();
        let runtime = crate::execution::runtime::layout()?;
        info["qaProviderHomesScoped"] = ["openai", "google", "claude"]
            .iter()
            .all(|id| {
                runtime
                    .profile(id)
                    .starts_with(path.with_file_name("providers"))
            })
            .into();
        return Ok(info);
    }
    Ok(info)
}
#[tauri::command]
async fn clear_history(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
) -> Result<serde_json::Value> {
    let _g = state.reserve()?;
    state.db.clear_history().await?;
    app.state::<crate::android::Hub>().reset().await;
    Ok(serde_json::json!({"ok":true}))
}
#[tauri::command]
async fn reset_settings(state: crate::owner_state::OwnerState) -> Result<Settings> {
    let _g = state.reserve()?;
    let s = Settings::default();
    state.db.save_settings(&s).await?;
    Ok(s)
}
#[tauri::command]
async fn choose_legacy(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    previous_device: Option<bool>,
) -> Result<Option<legacy::ImportPreview>> {
    let _g = state.reserve()?;
    let path = if previous_device == Some(true) {
        state.db.legacy_path()?.canonicalize()?
    } else {
        let path = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .add_filter("SQLite database", &["db", "sqlite", "sqlite3"])
                .blocking_pick_file()
        })
        .await
        .map_err(|_| AppError::new("DIALOG", "The file dialog could not open."))?;
        let Some(path) = path else { return Ok(None) };
        path.into_path()
            .map_err(|_| AppError::new("IMPORT_PATH", "Choose a local SQLite file."))?
            .canonicalize()?
    };
    let preview = legacy::preview(&state.db, &path).await?;
    state.remember_import(&preview, path)?;
    Ok(Some(preview))
}
#[tauri::command]
async fn cancel_import(state: crate::owner_state::OwnerState, ticket: String) -> Result<()> {
    state.cancel_import(&ticket)
}
#[tauri::command]
async fn import_legacy(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    ticket: String,
    fingerprint: String,
    preferences: bool,
    approved: bool,
    editor_inventory_sha256: Option<String>,
) -> Result<legacy::ImportReport> {
    if !approved {
        return Err(AppError::new(
            "IMPORT_APPROVAL",
            "Review and approve the import preview first.",
        ));
    }
    let _g = state.reserve()?;
    let path = state.consume_import(&ticket, &fingerprint)?;
    let preview = legacy::preview(&state.db, &path).await?;
    if preview.fingerprint != fingerprint {
        return Err(AppError::new(
            "IMPORT_CHANGED",
            "The file changed. Review a fresh preview.",
        ));
    }
    let replacing = preview.restore;
    if replacing {
        state.permissions.cancel_all();
        state.cancel_all();
    }
    let report = legacy::import_with_inventory(
        &state.db,
        &path,
        &fingerprint,
        preferences,
        editor_inventory_sha256,
    )
    .await?;
    if replacing {
        state.terminals.shutdown();
        state.mcp.shutdown();
        app.state::<crate::android::Hub>().reset().await;
        app.state::<crate::code_preview::PreviewHub>().reset(&app);
        if let Ok(mut tickets) = state.import_tickets.lock() {
            tickets.clear();
        }
        crate::workspace::reset_root();
    }
    Ok(report)
}
#[tauri::command]
async fn export_data(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
) -> Result<Option<String>> {
    let _g = state.reserve()?;
    let path = tauri::async_runtime::spawn_blocking(move || {
        // The Windows save dialog can return its default filename after a path
        // change. Select the directory and let the backup create a new file.
        app.dialog()
            .file()
            .set_title("Choose a folder for the database backup")
            .blocking_pick_folder()
    })
    .await
    .map_err(|_| AppError::new("DIALOG", "The save dialog could not open."))?;
    let Some(path) = path else { return Ok(None) };
    let path = path
        .into_path()
        .map_err(|_| AppError::new("EXPORT_PATH", "Choose a local folder."))?
        .join(format!("omniwright-backup-{}.db", uuid::Uuid::new_v4()));
    crate::database::backup::export(&state.db, &path).await?;
    Ok(Some(path.to_string_lossy().into()))
}
#[tauri::command]
async fn open_external(url: String) -> Result<()> {
    let url=crate::render::safe_href(&url).ok_or_else(||AppError::new("URL","Only ordinary HTTP(S) links without embedded credentials can open in the system browser."))?;
    open::that(url).map_err(|_| AppError::new("BROWSER", "The system browser could not be opened."))
}
#[tauri::command]
async fn window_state(
    app: tauri::AppHandle,
    lifecycle: State<'_, crate::lifecycle::Lifecycle>,
) -> Result<serde_json::Value> {
    Ok(
        serde_json::json!({"visible":app.get_window("main").and_then(|w|w.is_visible().ok()).unwrap_or(false),"windowCount":app.windows().len(),"ecoQos":lifecycle.eco()}),
    )
}
#[tauri::command]
async fn hide_window(
    app: tauri::AppHandle,
    lifecycle: State<'_, crate::lifecycle::Lifecycle>,
) -> Result<()> {
    lifecycle.close(&app);
    Ok(())
}
#[tauri::command]
fn release_window(
    app: tauri::AppHandle,
    lifecycle: State<'_, crate::lifecycle::Lifecycle>,
    generation: u64,
    dirty: bool,
) {
    lifecycle.release_if_clean(&app, generation, dirty);
}
#[tauri::command]
async fn show_window(
    app: tauri::AppHandle,
    lifecycle: State<'_, crate::lifecycle::Lifecycle>,
) -> Result<()> {
    lifecycle.show(&app);
    Ok(())
}
#[tauri::command]
async fn respond_permission(
    state: crate::owner_state::OwnerState,
    ticket: String,
    option_id: Option<String>,
) -> Result<()> {
    state.permissions.respond(&ticket, option_id.as_deref())
}
#[tauri::command]
async fn pending_permissions(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<crate::transport::acp::PermissionRequest>> {
    Ok(state.permissions.pending())
}
pub fn handler() -> impl Fn(tauri::ipc::Invoke<tauri::Wry>) -> bool + Send + Sync + 'static {
    tauri::generate_handler![
        chat_draft_read,
        chat_draft_save,
        crate::agent_commands::agent_extension_connect,
        crate::agent_commands::agent_extension_reply,
        crate::agent_commands::agent_catalog,
        crate::agent_commands::agent_invoke,
        crate::agent_commands::agent_tasks,
        crate::agent_commands::agent_task_create,
        crate::agent_commands::agent_task_get,
        crate::agent_commands::agent_task_run,
        crate::agent_commands::agent_task_bind,
        crate::agent_commands::agent_task_attach_png,
        crate::agent_commands::agent_task_skip,
        crate::agent_commands::agent_task_cancel,
        crate::auth::auth_status,
        crate::auth::auth_browser_url,
        crate::auth::browser_return::auth_browser_begin,
        crate::auth::browser_return::auth_browser_wait,
        crate::auth::browser_return::auth_browser_cancel,
        crate::auth::auth_login,
        crate::auth::auth_code,
        crate::auth::auth_email,
        crate::auth::auth_logout,
        release_window,
        crate::workspace::code_workspace_open,
        crate::workspace::code_workspace_restore,
        crate::workspace::code_workspace_files,
        crate::workspace::code_workspace_read,
        crate::workspace::code_workspace_save,
        crate::workspace::code_workspace_import_png,
        crate::workspace::code_terminal_open,
        crate::workspace::code_terminal_list,
        crate::workspace::code_terminal_read,
        crate::workspace::code_terminal_write,
        crate::workspace::code_terminal_resize,
        crate::workspace::code_terminal_close,
        crate::workspace::code_mcp_servers,
        crate::workspace::code_mcp_save,
        crate::workspace::code_mcp_remove,
        crate::workspace::code_mcp_tools,
        crate::workspace::code_mcp_disconnect,
        crate::checks::code_check_tasks,
        crate::checks::code_check_history,
        crate::checks::code_check_run,
        crate::checks::code_check_cancel,
        crate::android::android_state,
        crate::android::android_install,
        crate::android::android_build_install,
        crate::android::language::code_tool_install,
        crate::android::android_cancel_install,
        crate::android::android_manage,
        crate::android::actions::android_apks,
        crate::android::actions::android_action,
        crate::platform::plugin_hardware,
        crate::modules::desktop_modules,
        crate::modules::publisher_policy,
        crate::modules::module_check,
        crate::modules::module_rollback,
        crate::modules::module_install,
        crate::modules::module_cancel,
        crate::modules::module_remove,
        crate::modules::module_restart,
        crate::android::debug::android_inspect,
        crate::android::actions::android_stream,
        crate::android::actions::android_end_stream,
        crate::code_preview::listeners::code_preview_listeners,
        crate::code_preview::code_preview_state,
        crate::code_preview::code_preview_open,
        crate::code_preview::code_preview_bounds,
        crate::code_preview::code_preview_hide,
        crate::code_preview::code_preview_action,
        message_images,
        crate::workspace::code_project_action,
        crate::workspace::code_skills,
        crate::workspace::code_git_identity_detach,
        crate::workspace::code_git_identity_state,
        crate::workspace::code_git_identity_save,
        crate::workspace::code_git_identity_apply,
        crate::workspace::code_git_identity_remove,
        crate::workspace::code_git_host_state,
        crate::workspace::code_git_account_save,
        crate::workspace::code_git_account_remove,
        crate::workspace::code_git_account_verify,
        crate::workspace::code_git_host_bind,
        crate::workspace::code_git_host_list,
        crate::workspace::code_git_host_diff,
        crate::workspace::code_git_host_publish,
        crate::workspace::code_session_new,
        crate::workspace::code_goals,
        crate::workspace::code_goal_save,
        crate::workspace::code_goal_control,
        crate::workspace::code_schedules,
        crate::workspace::code_schedule_save,
        crate::workspace::code_schedule_run_now,
        crate::workspace::code_schedule_cancel_run,
        crate::workspace::code_automation_remove,
        crate::workspace::code_worktrees,
        crate::workspace::code_worktree_create,
        crate::workspace::code_worktree_review,
        crate::workspace::code_worktree_integrate,
        crate::workspace::code_worktree_archive,
        crate::workspace::code_multi_runs,
        crate::workspace::code_multi_run,
        crate::workspace::code_fusion,
        crate::workspace::code_projects,
        crate::workspace::code_session_index,
        crate::workspace::code_workbench_state,
        crate::workspace::code_session_options,
        crate::workspace::code_project_item_save,
        crate::workspace::code_session_fork,
        crate::workspace::code_session_export,
        crate::workspace::code_project_new_session,
        crate::workspace::code_git_state,
        crate::workspace::code_git_diff,
        crate::workspace::code_git_operate,
        crate::workspace::code_agent_state,
        crate::workspace::code_agent_share,
        crate::workspace::code_agent_apply,
        crate::workspace::code_agent_discard,
        crate::provider_commands::provider_connections,
        crate::provider_commands::provider_accounts,
        crate::provider_commands::api_models_json,
        crate::provider_commands::orchestrators,
        crate::provider_commands::skill_settings,
        crate::provider_commands::save_skill_settings,
        crate::provider_commands::builtin_skills,
        crate::provider_commands::save_orchestrators,
        crate::provider_commands::save_api_models_json,
        crate::provider_commands::test_api_model,
        crate::provider_commands::set_provider_account_email,
        context_status,
        compact_conversation,
        clear_compaction,
        crate::provider_commands::add_provider_account,
        crate::provider_commands::rename_provider_account,
        crate::provider_commands::select_provider_account,
        crate::provider_commands::refresh_provider_account,
        crate::provider_commands::sign_out_provider_account,
        crate::provider_commands::provider_packages,
        crate::provider_commands::check_provider_updates,
        crate::provider_commands::provider_install_status,
        crate::provider_commands::install_providers,
        crate::provider_commands::set_provider_enabled,
        crate::provider_commands::set_provider_default,
        crate::provider_commands::configure_agent_provider,
        crate::provider_commands::sign_in_provider,
        crate::provider_commands::provider_operations,
        crate::updates::update_configuration,
        crate::updates::check_update,
        crate::updates::install_update,
        respond_permission,
        pending_permissions,
        window_state,
        hide_window,
        show_window,
        copy_text,
        list_conversations,
        create_conversation,
        get_conversation_context,
        save_conversation_context,
        list_design_projects,
        create_design_project,
        get_design_project,
        save_design_project,
        manage_design_project,
        get_conversation,
        get_interaction_state,
        update_conversation,
        delete_conversation,
        provider_status,
        test_provider,
        get_settings,
        save_settings,
        routing_preview,
        start_chat,
        active_chats,
        attach_execution,
        cancel_execution,
        import_answer,
        list_memories,
        save_memory,
        delete_memory,
        get_usage,
        data_info,
        clear_history,
        reset_settings,
        choose_legacy,
        cancel_import,
        import_legacy,
        export_data,
        crate::documents::read_document,
        crate::documents::export_response,
        crate::documents::export_artwork,
        open_external
    ]
}

#[tauri::command]
async fn context_status(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    provider: Option<String>,
    account_id: Option<String>,
    model_id: Option<String>,
) -> Result<crate::context::compaction::ContextStatus> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&conversation_id, Some("chat"), None)
            .await?;
    }
    crate::security::id(&conversation_id)?;
    let settings = state
        .db
        .scoped_settings(&conversation_id, state.db.settings().await?)
        .await?;
    let detail = state.db.detail(&conversation_id).await?;
    let last = detail
        .messages
        .iter()
        .rev()
        .find(|message| message.role == "assistant" && message.status == "complete");
    let provider = provider
        .as_deref()
        .or(last.and_then(|message| message.provider_id.as_deref()))
        .unwrap_or(&settings.default_provider);
    let model = model_id.as_deref().or(last
        .filter(|message| message.provider_id.as_deref() == Some(provider))
        .and_then(|message| message.model_id.as_deref()));
    let settings = crate::context::policy::settings_for(
        &state.db,
        &settings,
        provider,
        model,
        account_id.as_deref(),
    )
    .await?;
    crate::context::compaction::status(&state.db, &conversation_id, &settings).await
}
#[tauri::command]
async fn clear_compaction(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<()> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&conversation_id, Some("chat"), None)
            .await?;
    }
    crate::security::id(&conversation_id)?;
    let _guard = state.reserve()?;
    state
        .db
        .call(move |c| {
            let tx = c.transaction()?;
            let exists: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?)",
                [&conversation_id],
                |row| row.get(0),
            )?;
            if !exists {
                return Err(AppError::new("NOT_FOUND", "Conversation not found."));
            }
            tx.execute(
                "DELETE FROM conversation_compactions WHERE conversation_id=?",
                [&conversation_id],
            )?;
            tx.execute(
                "DELETE FROM provider_sessions WHERE conversation_id=?",
                [conversation_id],
            )?;
            tx.commit()?;
            Ok(())
        })
        .await
}
#[tauri::command]
async fn compact_conversation(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    provider: String,
    account_id: String,
    model_id: String,
    reasoning_effort: Option<String>,
) -> Result<crate::context::compaction::ContextStatus> {
    if !state.db.has_access() {
        state
            .db
            .check_workspace(&conversation_id, Some("chat"), None)
            .await?;
    }
    use crate::providers::{accounts, agents, codex::Codex, Provider};
    crate::security::id(&conversation_id)?;
    let account = accounts::resolve(&state.db, &provider, Some(&account_id)).await?;
    let _guard = state.reserve()?;
    let cancel = tokio_util::sync::CancellationToken::new();
    state
        .active
        .lock()
        .map_err(|_| AppError::new("STATE", "Execution state unavailable."))?
        .insert("conversation-compact".into(), cancel.clone());
    let result = accounts::within_owner(&state.db, account.clone(), async {
        let settings = state
            .db
            .scoped_settings(&conversation_id, state.db.settings().await?)
            .await?;
        let settings = crate::context::policy::settings_for(
            &state.db,
            &settings,
            &provider,
            Some(&model_id),
            Some(&account.id),
        )
        .await?;
        state.db.detail(&conversation_id).await?;
        if !matches!(provider.as_str(), "api" | "orchestrator")
            && !settings
                .providers
                .iter()
                .any(|p| p.provider_id == provider && p.enabled)
        {
            return Err(AppError::new(
                "PROVIDER_DISABLED",
                "Enable this provider before compacting context.",
            ));
        }
        let adapter: Box<dyn Provider> = if provider == "orchestrator" {
            Box::pin(crate::core::chat::chat_provider(
                &state,
                &provider,
                Some(&model_id),
                reasoning_effort.as_deref(),
            ))
            .await?
        } else if provider == "api" {
            Box::new(
                crate::providers::api::Api::for_chat(
                    &state.db,
                    Some(&model_id),
                    reasoning_effort.as_deref(),
                )
                .await?,
            )
        } else if provider == "openai" {
            Box::new(
                Codex::for_chat(&state.db, Some(&model_id), reasoning_effort.as_deref()).await?,
            )
        } else {
            Box::new(
                agents::NativeAgent::for_chat(
                    &state.db,
                    &provider,
                    Some(&model_id),
                    reasoning_effort.as_deref(),
                    state.permissions.clone(),
                )
                .await?,
            )
        };
        let workspace = crate::execution::runtime::workspace(&provider)?;
        crate::context::compaction::maintain(
            &state.db,
            &conversation_id,
            &settings,
            adapter.as_ref(),
            &provider,
            workspace.path(),
            cancel.clone(),
            state.permissions.clone(),
            true,
            std::sync::Arc::new(|_| {}),
        )
        .await?;
        accounts::invalidate(&state.db, &account).await?;
        crate::context::compaction::status(&state.db, &conversation_id, &settings).await
    })
    .await;
    cancel.cancel();
    if let Ok(mut active) = state.active.lock() {
        active.remove("conversation-compact");
    }
    result
}

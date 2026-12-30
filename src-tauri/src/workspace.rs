use crate::core::errors::{AppError, Result};
#[cfg(test)]
use router_core::core::code_files::{allowed, file_path};
use router_core::core::code_files::{project as list, save, CodeFile, CodeProject};
use std::{
    path::PathBuf,
    sync::{Mutex, OnceLock},
};
use tauri_plugin_dialog::DialogExt;

struct SelectedRoot {
    path: PathBuf,
    generation: String,
}
static ROOT: OnceLock<Mutex<Option<SelectedRoot>>> = OnceLock::new();
#[tauri::command]
pub async fn code_agent_state(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::code_agent::CodeState> {
    router_core::core::code_agent::state(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_agent_share(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    path: String,
) -> Result<router_core::core::code_agent::CodeState> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_agent::share(&state.db, &conversation_id, path).await
}
#[tauri::command]
pub async fn code_agent_apply(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    path: String,
) -> Result<router_core::core::code_agent::CodeState> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_agent::apply(&state.db, &conversation_id, path).await
}
#[tauri::command]
pub async fn code_agent_discard(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::code_agent::CodeState> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_agent::discard(&state.db, &conversation_id).await
}
fn fail(message: &str) -> AppError {
    AppError::new("WORKSPACE", message)
}
pub(crate) fn reset_root() {
    if let Ok(mut root) = ROOT.get_or_init(Default::default).lock() {
        *root = None;
    }
}
fn select_root(db: &crate::database::Database, path: PathBuf) -> Result<()> {
    let mut selected = ROOT
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| fail("Workspace is unavailable."))?;
    *selected = Some(SelectedRoot {
        path,
        generation: db.generation()?,
    });
    Ok(())
}
fn with_root<T>(
    db: &crate::database::Database,
    expected: &str,
    work: impl FnOnce(&PathBuf) -> Result<T>,
) -> Result<T> {
    let selected = ROOT
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| fail("Workspace is unavailable."))?;
    let generation = db.generation()?;
    let root = selected
        .as_ref()
        .ok_or_else(|| fail("Open a project folder first."))?;
    if root.generation != generation || root.path.to_string_lossy() != expected {
        return Err(fail("The selected project changed. Reopen the intended folder before reading or saving files."));
    }
    work(&root.path)
}
pub(crate) fn check_root(db: &crate::database::Database, expected: &str) -> Result<()> {
    with_root(db, expected, |_| Ok(()))
}
#[tauri::command]
pub async fn code_workspace_open(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
) -> Result<Option<CodeProject>> {
    let chosen =
        tauri::async_runtime::spawn_blocking(move || app.dialog().file().blocking_pick_folder())
            .await
            .map_err(|_| fail("Folder picker could not open."))?;
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let base = chosen
        .into_path()
        .map_err(|_| fail("Choose a local project folder."))?
        .canonicalize()
        .map_err(|_| fail("Folder is unavailable."))?;
    let _guard = state.reserve_metadata()?;
    let mut result = list(&base)?;
    let conversation = state
        .db
        .create_scoped_conversation(None, "code", Some(base.to_string_lossy().into_owned()))
        .await?;
    result.conversation_id = Some(conversation.id);
    select_root(&state.db, base)?;
    Ok(Some(result))
}
#[tauri::command]
pub async fn code_workspace_restore(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Option<CodeProject>> {
    let _guard = state.reserve_metadata()?;
    if crate::database::backup::pending_code_root(&state.db, &conversation_id)
        .await?
        .is_some()
    {
        let chosen = tauri::async_runtime::spawn_blocking(move || {
            app.dialog()
                .file()
                .set_title("Restored project: choose its original folder to approve local access")
                .blocking_pick_folder()
        })
        .await
        .map_err(|_| fail("Folder picker could not open."))?;
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let chosen = chosen
            .into_path()
            .map_err(|_| fail("Choose a local project folder."))?;
        crate::database::backup::confirm_code_root(&state.db, &conversation_id, &chosen).await?;
    }
    let scope = state.db.conversation_context(&conversation_id).await?;
    if scope.workspace != "code" {
        return Err(fail("This conversation does not belong to Code."));
    }
    let Some(saved) = scope.project_root else {
        return Ok(None);
    };
    let base=std::fs::canonicalize(&saved).map_err(|_|fail("This conversation's project folder is unavailable. Open a folder to start a separate project conversation."))?;
    if base.to_string_lossy() != saved {
        return Err(fail(
            "The project folder identity changed. Open a new project conversation.",
        ));
    }
    let mut result = list(&base)?;
    result.conversation_id = Some(conversation_id);
    select_root(&state.db, base)?;
    Ok(Some(result))
}
#[tauri::command]
pub async fn code_workspace_files(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    expected_root: String,
) -> Result<CodeProject> {
    state
        .db
        .check_workspace(&conversation_id, Some("code"), Some(&expected_root))
        .await?;
    with_root(&state.db, &expected_root, |base| list(base))
}
#[tauri::command]
pub async fn code_workspace_read(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    path: String,
    expected_root: String,
) -> Result<CodeFile> {
    state
        .db
        .check_workspace(&conversation_id, Some("code"), Some(&expected_root))
        .await?;
    with_root(&state.db, &expected_root, |base| {
        router_core::core::code_files::read(base, &path)
    })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageCopy {
    project: String,
    revision: i64,
    source_digest: String,
    digest: String,
    data: String,
}

fn checked_png(image: &ImageCopy) -> Result<Vec<u8>> {
    use base64::Engine;
    use sha2::{Digest, Sha256};
    const LIMIT: usize = 16 * 1024 * 1024;
    if image.data.len() > LIMIT.div_ceil(3) * 4 {
        return Err(fail("Choose a PNG up to 16 MB."));
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&image.data)
        .map_err(|_| fail("The shared image is unreadable."))?;
    if bytes.len() < 33
        || bytes.len() > LIMIT
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")
        || format!("{:x}", Sha256::digest(&bytes)) != image.digest
    {
        return Err(fail("The shared PNG no longer matches the selected file."));
    }
    Ok(bytes)
}

fn checked_source(
    project: &crate::database::designs::DesignProject,
    image: &ImageCopy,
) -> Result<()> {
    use sha2::{Digest, Sha256};
    let studio = &project.document["studio"];
    if project.info.kind != "images"
        || project.revision != image.revision
        || studio["engine"] != "images"
        || !studio["data"].as_str().is_some_and(|data| {
            !data.is_empty()
                && format!("{:x}", Sha256::digest(data.as_bytes())) == image.source_digest
        })
    {
        return Err(fail(
            "The saved image changed. Share its current revision again.",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn code_workspace_import_png(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    expected_root: String,
    image: ImageCopy,
) -> Result<Option<String>> {
    if !state.db.has_access() {
        return Err(fail("Sign in to Omniwright to use this feature."));
    }
    state
        .db
        .check_workspace(&conversation_id, Some("code"), Some(&expected_root))
        .await?;
    let base = with_root(&state.db, &expected_root, |base| Ok(base.clone()))?;
    let bytes = checked_png(&image)?;
    let project = state.db.design_project(image.project.clone()).await?;
    checked_source(&project, &image)?;
    let name = format!("image-{}.png", &image.digest[..16]);
    let target = base.join(&name);
    if target
        .try_exists()
        .map_err(|_| fail("Check access to the project folder."))?
    {
        return Err(fail("The file already exists. No files were replaced."));
    }
    let started = std::time::Instant::now();
    let (send, answer) = tokio::sync::oneshot::channel();
    app.dialog().message(format!(
        "Copy the PNG from {} (revision {}) to {}? This creates one file and never replaces an existing file.",
        project.info.name, project.revision, target.display()
    )).title("Copy image to Code")
        .buttons(tauri_plugin_dialog::MessageDialogButtons::OkCancel)
        .show(move |approved| { let _ = send.send(approved); });
    if !answer.await.unwrap_or(false) {
        return Ok(None);
    }
    if started.elapsed() >= std::time::Duration::from_secs(300) {
        return Err(fail("Approval expired. Review the image again."));
    }
    let _guard = state.reserve()?;
    state
        .db
        .check_workspace(&conversation_id, Some("code"), Some(&expected_root))
        .await?;
    let db = state.db.clone();
    state
        .db
        .with_design_project(image.project.clone(), move |saved| {
            checked_source(&saved, &image)?;
            with_root(&db, &expected_root, |selected| {
                if selected != &base || base.canonicalize().ok().as_ref() != Some(&base) {
                    return Err(fail("The selected Code project changed."));
                }
                crate::documents::save_bytes(&target, "png", &bytes).map_err(fail)?;
                Ok(Some(name))
            })
        })
        .await
}

#[tauri::command]
pub async fn code_workspace_save(
    state: crate::owner_state::OwnerState,
    path: String,
    content: String,
    expected_hash: Option<String>,
    expected_root: String,
    conversation_id: Option<String>,
    message_id: Option<String>,
) -> Result<CodeFile> {
    let _maintenance = state.reserve_metadata()?;
    if let Some(id) = &conversation_id {
        router_core::security::id(id)?;
    }
    if let Some(id) = &message_id {
        router_core::security::id(id)?;
    }
    if message_id.is_some() && conversation_id.is_none() {
        return Err(fail(
            "Both conversation and proposal are required to track an agent edit.",
        ));
    }
    let owner = conversation_id
        .as_deref()
        .ok_or_else(|| fail("Open the owning Code conversation before saving."))?;
    state
        .db
        .check_workspace(owner, Some("code"), Some(&expected_root))
        .await?;
    if let (Some(conversation), Some(message)) = (&conversation_id, &message_id) {
        let conversation = conversation.clone();
        let message = message.clone();
        let valid: bool = state.db.call(move |c| Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND role='assistant' AND status='complete')",[message,conversation],|r|r.get(0))?)).await?;
        if !valid {
            return Err(fail("The file proposal is not part of this conversation."));
        }
    }
    let (file, base) = with_root(&state.db, &expected_root, |base| {
        Ok((save(base, path, content, expected_hash)?, base.clone()))
    })?;
    if let (Some(conversation), Some(message)) = (conversation_id, message_id) {
        state.db.record_file_saved(&conversation,&message,base.join(&file.path).to_string_lossy().into_owned(),file.hash.clone().unwrap_or_default()).await
            .map_err(|_| fail("The file was saved, but its task record could not be written. Reopen the file before retrying."))?;
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    #[test]
    fn code_png_requires_matching_bytes_and_saved_revision() {
        use base64::Engine;
        use sha2::{Digest, Sha256};
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .unwrap();
        let mut image = super::ImageCopy {
            project: "image".into(),
            revision: 3,
            source_digest: format!("{:x}", Sha256::digest(b"saved")),
            digest: format!("{:x}", Sha256::digest(&bytes)),
            data: data.into(),
        };
        let project = serde_json::from_value(serde_json::json!({
            "id":"image","name":"test","description":"","kind":"images","updatedAt":"",
            "revision":3,"document":{"studio":{"engine":"images","data":"saved"}}
        }))
        .unwrap();
        super::checked_source(&project, &image).unwrap();
        assert_eq!(super::checked_png(&image).unwrap(), bytes);
        image.revision += 1;
        assert!(super::checked_source(&project, &image).is_err());
        image.revision -= 1;
        image.source_digest.clear();
        assert!(super::checked_source(&project, &image).is_err());
        image.digest.clear();
        assert!(super::checked_png(&image).is_err());
    }

    #[test]
    fn windows_path_aliases_cannot_bypass_project_file_restrictions() {
        for path in [
            ".git./config",
            ".ssh /id_rsa",
            "safe.txt.",
            "safe.txt ",
            "src/NUL.txt",
            "CON",
            "conin$",
            "CONOUT$.txt",
            "src/COM1",
            "LPT9.log",
            "COM¹.txt",
            "LPT²",
            "bad|name",
        ] {
            assert!(!super::allowed(path), "must reject {path}");
        }
        for path in [
            "src/main.rs",
            "docs/CONTEXT.md",
            "src/COM10.txt",
            "README",
            "assets/日本語.txt",
        ] {
            assert!(super::allowed(path), "must allow {path}");
        }
    }

    #[tokio::test]
    async fn a_stale_project_root_is_rejected_even_if_file_contents_match() {
        let directory = tempfile::tempdir().unwrap();
        let first = directory.path().join("first");
        let second = directory.path().join("second");
        std::fs::create_dir_all(&first).unwrap();
        std::fs::create_dir_all(&second).unwrap();
        std::fs::write(first.join("same.txt"), "same").unwrap();
        std::fs::write(second.join("same.txt"), "same").unwrap();
        let first = first.canonicalize().unwrap();
        let second = second.canonicalize().unwrap();
        let desktop = crate::database::Database::open_desktop(directory.path())
            .await
            .unwrap();
        desktop
            .switch_owner(Some("root-review-a"), u64::MAX)
            .await
            .unwrap();
        let a = desktop.pin().unwrap();
        select_root(&a, first.clone()).unwrap();
        assert!(check_root(&a, &second.to_string_lossy()).is_err());
        assert!(check_root(&a, &first.to_string_lossy()).is_ok());

        desktop
            .switch_owner(Some("root-review-b"), u64::MAX)
            .await
            .unwrap();
        let b = desktop.pin().unwrap();
        assert!(check_root(&b, &first.to_string_lossy()).is_err());
        select_root(&b, second.clone()).unwrap();
        assert!(select_root(&a, first.clone()).is_err());
        assert!(check_root(&b, &second.to_string_lossy()).is_ok());
        assert!(with_root(&a, &second.to_string_lossy(), |_| -> Result<()> {
            panic!("a revoked folder operation reached the filesystem");
        })
        .is_err());

        desktop
            .switch_owner(Some("root-review-a"), u64::MAX)
            .await
            .unwrap();
        let returned = desktop.pin().unwrap();
        assert!(check_root(&returned, &first.to_string_lossy()).is_err());
        select_root(&returned, first.clone()).unwrap();
        assert!(check_root(&returned, &first.to_string_lossy()).is_ok());
        reset_root();
        desktop.close().await;
    }
    use super::*;
    #[test]
    fn edits_stay_in_the_project_and_require_the_loaded_revision() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path().canonicalize().unwrap();
        assert!(file_path(&base, "../outside").is_err());
        assert!(file_path(&base, ".env").is_err());
        assert!(file_path(&base, ".git/config").is_err());
        let first = save(&base, "src/test.txt".into(), "one".into(), None).unwrap();
        assert!(save(&base, "src/test.txt".into(), "two".into(), None).is_err());
        save(&base, "src/test.txt".into(), "two".into(), first.hash).unwrap();
        assert_eq!(
            std::fs::read_to_string(base.join("src/test.txt")).unwrap(),
            "two"
        );
    }
}

#[tauri::command]
pub async fn code_workbench_state(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::code_workbench::WorkbenchState> {
    router_core::core::code_workbench::state(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_session_options(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    options: router_core::core::code_workbench::SessionOptions,
) -> Result<router_core::core::code_workbench::SessionOptions> {
    router_core::core::code_workbench::save_options(&state.db, &conversation_id, options).await
}
#[tauri::command]
pub async fn code_project_item_save(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    item: router_core::core::code_workbench::ProjectItem,
) -> Result<router_core::core::code_workbench::ProjectItem> {
    router_core::core::code_workbench::save_item(&state.db, &conversation_id, item).await
}
#[tauri::command]
pub async fn code_session_fork(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    through_message: Option<String>,
) -> Result<crate::core::models::Conversation> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_workbench::fork(&state.db, &conversation_id, through_message).await
}
#[tauri::command]
pub async fn code_session_export(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<String> {
    router_core::core::code_workbench::export(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_project_new_session(
    state: crate::owner_state::OwnerState,
    project_id: String,
) -> Result<crate::core::models::Conversation> {
    router_core::security::id(&project_id)?;
    let root = state
        .db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT root FROM agent_projects WHERE id=? AND workspace='code'",
                [project_id],
                |r| r.get::<_, String>(0),
            )?)
        })
        .await?;
    state
        .db
        .create_scoped_conversation(None, "code", Some(root))
        .await
}
#[tauri::command]
pub async fn code_git_state(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::code_git::GitState> {
    router_core::core::code_git::status(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_git_diff(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    path: Option<String>,
    staged: bool,
    commit: Option<String>,
) -> Result<String> {
    router_core::core::code_git::diff(&state.db, &conversation_id, path, staged, commit).await
}
#[tauri::command]
pub async fn code_git_operate(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    operation: router_core::core::code_git::GitOperation,
) -> Result<router_core::core::code_git::GitState> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_git::operate(&state.db, &conversation_id, operation).await
}

#[tauri::command]
pub async fn code_session_index(
    state: crate::owner_state::OwnerState,
) -> Result<std::collections::BTreeMap<String, router_core::core::code_workbench::SessionOptions>> {
    router_core::core::code_workbench::session_index(&state.db).await
}

#[tauri::command]
pub async fn code_projects(
    state: crate::owner_state::OwnerState,
) -> Result<Vec<router_core::core::code_workbench::CodeProjectInfo>> {
    router_core::core::code_workbench::catalog(&state.db).await
}

#[tauri::command]
pub async fn code_terminal_open(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    command: Option<router_core::core::code_terminal::TerminalCommand>,
    rows: u16,
    cols: u16,
) -> Result<router_core::core::code_terminal::TerminalSession> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_terminal::open(
        &state.db,
        state.terminals.clone(),
        &conversation_id,
        command,
        rows,
        cols,
    )
    .await
}
#[tauri::command]
pub async fn code_terminal_list(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_terminal::TerminalSession>> {
    router_core::core::code_git::root(&state.db, &conversation_id).await?;
    state.terminals.list(&conversation_id)
}
#[tauri::command]
pub async fn code_terminal_read(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    terminal_id: String,
    cursor: u64,
) -> Result<router_core::core::code_terminal::TerminalRead> {
    router_core::core::code_git::root(&state.db, &conversation_id).await?;
    state.terminals.read(&conversation_id, &terminal_id, cursor)
}
#[tauri::command]
pub async fn code_terminal_write(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    terminal_id: String,
    input: String,
) -> Result<()> {
    router_core::core::code_git::root(&state.db, &conversation_id).await?;
    let hub = state.terminals.clone();
    tauri::async_runtime::spawn_blocking(move || hub.write(&conversation_id, &terminal_id, &input))
        .await
        .map_err(|_| fail("Terminal input worker stopped."))?
}
#[tauri::command]
pub async fn code_terminal_resize(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    terminal_id: String,
    rows: u16,
    cols: u16,
) -> Result<()> {
    router_core::core::code_git::root(&state.db, &conversation_id).await?;
    state
        .terminals
        .resize(&conversation_id, &terminal_id, rows, cols)
}
#[tauri::command]
pub async fn code_terminal_close(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    terminal_id: String,
) -> Result<()> {
    router_core::security::id(&conversation_id)?;
    let hub = state.terminals.clone();
    tauri::async_runtime::spawn_blocking(move || hub.close(&conversation_id, &terminal_id))
        .await
        .map_err(|_| fail("Terminal close worker stopped."))?
}

#[tauri::command]
pub async fn code_mcp_servers(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_mcp::McpServer>> {
    router_core::core::code_mcp::servers(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_mcp_save(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    server: router_core::core::code_mcp::McpServer,
) -> Result<router_core::core::code_mcp::McpServer> {
    let _guard = state.reserve_metadata()?;
    let saved = router_core::core::code_mcp::save(&state.db, &conversation_id, server).await?;
    state.mcp.disconnect_server(&saved.id);
    Ok(saved)
}
#[tauri::command]
pub async fn code_mcp_remove(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    server_id: String,
) -> Result<()> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_mcp::remove(&state.db, &conversation_id, &server_id).await?;
    state.mcp.disconnect_server(&server_id);
    Ok(())
}
#[tauri::command]
pub async fn code_mcp_tools(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    server_id: String,
) -> Result<Vec<router_core::core::code_mcp::McpTool>> {
    let _guard = state.reserve_metadata()?;
    state
        .mcp
        .tools(
            &state.db,
            &conversation_id,
            &server_id,
            tokio_util::sync::CancellationToken::new(),
        )
        .await
}
#[tauri::command]
pub async fn code_mcp_disconnect(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    server_id: String,
) -> Result<()> {
    if !router_core::core::code_mcp::servers(&state.db, &conversation_id)
        .await?
        .iter()
        .any(|s| s.id == server_id)
    {
        return Err(fail("This server is outside the current scope."));
    }
    state.mcp.disconnect_server(&server_id);
    Ok(())
}

pub(crate) fn code_background_events(
    app: tauri::AppHandle,
    state: crate::core::state::AppState,
) -> router_core::core::chat::Emit {
    use tauri::Emitter;
    let generation = state.db.generation().ok();
    std::sync::Arc::new(move |mut event| {
        let current = state.db.generation().ok();
        if event.owner_generation.is_none() {
            event.owner_generation = generation.clone();
        }
        if current.is_none() || event.owner_generation != current {
            return;
        }
        if event.kind == "agent" && event.data["kind"] == "permission" {
            crate::owner_state::emit_permissions(&app, &state.db, &state.permissions);
            use tauri::Manager;
            app.state::<crate::lifecycle::Lifecycle>().show(&app);
        }
        let _ = app.emit("code_background_event", event);
    })
}
#[tauri::command]
pub async fn code_worktrees(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_runs::Worktree>> {
    router_core::core::code_runs::worktrees(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_worktree_create(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    branch: String,
    base: String,
) -> Result<crate::core::models::Conversation> {
    let _maintenance = state.reserve_metadata()?;
    router_core::core::code_runs::create_worktree(&state.db, &conversation_id, branch, base).await
}
#[tauri::command]
pub async fn code_worktree_archive(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    worktree_id: String,
    archived: bool,
) -> Result<Vec<router_core::core::code_runs::Worktree>> {
    let _maintenance = state.reserve_metadata()?;
    let trees = router_core::core::code_runs::worktrees(&state.db, &conversation_id).await?;
    let tree = trees
        .iter()
        .find(|t| t.id == worktree_id)
        .ok_or_else(|| fail("This worktree does not belong to the project."))?;
    if state
        .active_chats()?
        .iter()
        .any(|job| tree.sessions.contains(&job.conversation_id))
    {
        return Err(fail(
            "Stop the worktree's active sessions before archiving it.",
        ));
    }
    for owner in &tree.sessions {
        if state.session_has_active_request(owner) {
            return Err(fail(
                "Stop this worktree's active requests before archiving it.",
            ));
        }
        if router_core::core::code_automation::has_active_work(&state.db, owner).await? {
            return Err(fail(
                "Pause active goals and stop scheduled runs before archiving this worktree.",
            ));
        }
    }
    router_core::core::code_runs::archive_worktree(
        &state.db,
        &conversation_id,
        &worktree_id,
        archived,
    )
    .await
}
#[tauri::command]
pub async fn code_multi_runs(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_runs::MultiRun>> {
    router_core::core::code_runs::groups(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_multi_run(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    name: String,
    prompt: String,
    models: Vec<router_core::core::code_runs::RunModel>,
    isolated: bool,
) -> Result<router_core::core::code_runs::MultiRun> {
    let emit = code_background_events(app, state.inner().clone());
    router_core::core::code_runs::launch(
        &state,
        &conversation_id,
        name,
        prompt,
        models,
        isolated,
        emit,
    )
    .await
}
#[tauri::command]
pub async fn code_fusion(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    group_id: String,
    selection: router_core::core::code_runs::RunModel,
) -> Result<crate::core::models::Conversation> {
    let emit = code_background_events(app, state.inner().clone());
    router_core::core::code_runs::fusion(&state, &conversation_id, &group_id, selection, emit).await
}

#[tauri::command]
pub async fn code_session_new(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<crate::core::models::Conversation> {
    let _maintenance = state.reserve_metadata()?;
    router_core::core::code_runs::new_session(&state.db, &conversation_id, None).await
}

#[tauri::command]
pub async fn code_goals(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_automation::Goal>> {
    router_core::core::code_automation::goals(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_goal_save(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    goal: router_core::core::code_automation::Goal,
) -> Result<router_core::core::code_automation::Goal> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_automation::save_goal(&state, &conversation_id, goal).await
}
#[tauri::command]
pub async fn code_goal_control(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    goal_id: String,
    action: String,
) -> Result<router_core::core::code_automation::Goal> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_automation::goal_control(&state, &conversation_id, &goal_id, &action)
        .await
}
#[tauri::command]
pub async fn code_schedules(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_automation::Schedule>> {
    router_core::core::code_automation::schedules(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_schedule_save(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    schedule: router_core::core::code_automation::Schedule,
) -> Result<router_core::core::code_automation::Schedule> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_automation::save_schedule(&state, &conversation_id, schedule).await
}
#[tauri::command]
pub async fn code_automation_remove(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    item_id: String,
) -> Result<()> {
    let _guard = state.reserve_metadata()?;
    router_core::core::code_automation::remove(&state, &conversation_id, &item_id).await
}

#[tauri::command]
pub async fn code_project_action(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    item_id: String,
    revision: i64,
) -> Result<router_core::core::code_terminal::TerminalSession> {
    let events_app = app.clone();
    let permissions = state.permissions.clone();
    let permission_db = state.db.clone();
    let emit: std::sync::Arc<dyn Fn(crate::transport::acp::AgentEvent) + Send + Sync> =
        std::sync::Arc::new(move |event| {
            if let crate::transport::acp::AgentEvent::Permission { .. } = event {
                crate::owner_state::emit_permissions(&events_app, &permission_db, &permissions);
            }
        });
    let result = router_core::core::code_actions::run(
        &state,
        &conversation_id,
        &item_id,
        revision,
        tokio_util::sync::CancellationToken::new(),
        emit,
    )
    .await;
    crate::owner_state::emit_permissions(&app, &state.db, &state.permissions);
    result
}

#[tauri::command]
pub async fn code_skills(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<Vec<router_core::core::code_skills::SkillInfo>> {
    router_core::core::skills::code_catalog(&state.db, &conversation_id).await
}

#[tauri::command]
pub async fn code_git_host_state(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::git_hosts::GitHostState> {
    router_core::core::git_hosts::state(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_git_account_save(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    account: router_core::core::git_hosts::GitAccount,
    secret: Option<String>,
) -> Result<router_core::core::git_hosts::GitAccount> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_hosts::save_account(&state.db, &conversation_id, account, secret).await
}
#[tauri::command]
pub async fn code_git_account_remove(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    account_id: String,
) -> Result<()> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_hosts::remove_account(&state.db, &conversation_id, &account_id).await
}
#[tauri::command]
pub async fn code_git_account_verify(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    account_id: String,
) -> Result<router_core::core::git_hosts::GitAccount> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_hosts::verify(&state.db, &conversation_id, &account_id).await
}
#[tauri::command]
pub async fn code_git_host_bind(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    binding: router_core::core::git_hosts::GitBinding,
) -> Result<router_core::core::git_hosts::GitBinding> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_hosts::bind(&state.db, &conversation_id, binding).await
}
#[tauri::command]
pub async fn code_git_host_list(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    reviews: bool,
    page: u32,
    status: String,
) -> Result<router_core::core::git_hosts::GitHostPage> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_hosts::list(&state.db, &conversation_id, reviews, page, &status).await
}
#[tauri::command]
pub async fn code_git_host_diff(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    number: u64,
) -> Result<String> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_hosts::diff(&state.db, &conversation_id, number).await
}
#[tauri::command]
pub async fn code_git_host_publish(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    mutation: router_core::core::git_hosts::GitMutation,
) -> Result<serde_json::Value> {
    let events = app.clone();
    let permissions = state.permissions.clone();
    let permission_db = state.db.clone();
    let emit: std::sync::Arc<dyn Fn(crate::transport::acp::AgentEvent) + Send + Sync> =
        std::sync::Arc::new(move |event| {
            if let crate::transport::acp::AgentEvent::Permission { .. } = event {
                crate::owner_state::emit_permissions(&events, &permission_db, &permissions);
            }
        });
    let result = router_core::core::git_hosts::publish(
        &state,
        &conversation_id,
        mutation,
        tokio_util::sync::CancellationToken::new(),
        emit,
    )
    .await;
    crate::owner_state::emit_permissions(&app, &state.db, &state.permissions);
    result
}

#[tauri::command]
pub async fn code_schedule_run_now(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    schedule_id: String,
) -> Result<router_core::core::code_automation::Schedule> {
    let emit = code_background_events(app, state.inner().clone());
    router_core::core::code_automation::run_now(&state, &conversation_id, &schedule_id, emit).await
}

#[tauri::command]
pub async fn code_git_identity_state(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::git_identities::GitIdentityState> {
    router_core::core::git_identities::state(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn code_git_identity_save(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    identity: router_core::core::git_identities::GitIdentity,
) -> Result<router_core::core::git_identities::GitIdentity> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_identities::save(&state.db, &conversation_id, identity).await
}
#[tauri::command]
pub async fn code_git_identity_apply(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    identity_id: Option<String>,
) -> Result<router_core::core::git_identities::GitIdentityState> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_identities::apply(&state.db, &conversation_id, identity_id).await
}
#[tauri::command]
pub async fn code_git_identity_remove(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    identity_id: String,
) -> Result<()> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_identities::remove(&state.db, &conversation_id, &identity_id).await
}

#[tauri::command]
pub async fn code_git_identity_detach(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
) -> Result<router_core::core::git_identities::GitIdentityState> {
    let _guard = state.reserve_metadata()?;
    router_core::core::git_identities::detach(&state.db, &conversation_id).await
}

#[tauri::command]
pub async fn code_worktree_review(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    worktree_id: String,
) -> Result<router_core::core::code_runs::integration::IntegrationReview> {
    router_core::core::code_runs::integration::review(&state.db, &conversation_id, &worktree_id)
        .await
}
#[tauri::command]
pub async fn code_worktree_integrate(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    review: router_core::core::code_runs::integration::IntegrationReview,
    squash: bool,
) -> Result<router_core::core::code_git::GitState> {
    let events = app.clone();
    let permissions = state.permissions.clone();
    let permission_db = state.db.clone();
    let emit: std::sync::Arc<dyn Fn(crate::transport::acp::AgentEvent) + Send + Sync> =
        std::sync::Arc::new(move |event| {
            if let crate::transport::acp::AgentEvent::Permission { .. } = event {
                crate::owner_state::emit_permissions(&events, &permission_db, &permissions);
            }
        });
    let result = router_core::core::code_runs::integration::apply(
        &state,
        &conversation_id,
        review,
        squash,
        tokio_util::sync::CancellationToken::new(),
        emit,
    )
    .await;
    crate::owner_state::emit_permissions(&app, &state.db, &state.permissions);
    result
}

#[tauri::command]
pub async fn code_schedule_cancel_run(
    state: crate::owner_state::OwnerState,
    conversation_id: String,
    schedule_id: String,
    run_id: String,
) -> Result<()> {
    router_core::core::code_automation::cancel_run(&state, &conversation_id, &schedule_id, &run_id)
        .await
}

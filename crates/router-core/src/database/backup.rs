use super::{legacy, Database};
use crate::core::{
    errors::{AppError, Result},
    models::id,
};
use rusqlite::{Connection, OptionalExtension};
use std::path::Path;
mod portable;
pub use portable::export;
pub(super) use portable::recover_pending;

pub(super) fn inspect(connection: &Connection, path: &Path) -> Result<legacy::ImportPreview> {
    let version: i64 = connection.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if !(2..=16).contains(&version) {
        return Err(AppError::new("IMPORT_SCHEMA", "This backup version is not supported. Use the application version that created it or a newer version."));
    }
    if connection
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_some()
    {
        return Err(AppError::new(
            "IMPORT_INTEGRITY",
            "The backup contains broken data references.",
        ));
    }
    Ok(legacy::ImportPreview {
        restore: true, ticket: id(), source: path.to_string_lossy().into(),
        fingerprint: legacy::fingerprint(path)?,
        conversations: connection.query_row("SELECT COUNT(*) FROM conversations", [], |r| r.get(0))?,
        messages: connection.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get(0))?,
        execution_logs: connection.query_row("SELECT COUNT(*) FROM execution_logs", [], |r| r.get(0))?,
        already_imported: false,
        warnings: vec!["Restoring replaces all chats, designs, memories and settings. A backup of the current database is saved first. Video timelines are included. Imported media stays on the original device and may need relinking. Provider credentials are not restored; accounts are rechecked against this device's private profiles. Existing terminals, MCP connections and preview windows close after restoration. Restored schedules are disabled and active goals paused for review.".into()],
    })
}

fn schema(connection: &Connection) -> Result<Vec<(String, String, Option<String>)>> {
    Ok(connection.prepare("SELECT type,name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

pub async fn restore(db: &Database, path: &Path, expected: &str) -> Result<legacy::ImportReport> {
    restore_checked(&db.pin()?, path, expected, None, |_| Ok(())).await
}

fn stamp(c: &Connection) -> Result<(u64, i64)> {
    Ok((
        c.total_changes(),
        c.query_row("PRAGMA data_version", [], |r| r.get(0))?,
    ))
}

pub(super) async fn restore_checked(
    db: &Database,
    path: &Path,
    expected: &str,
    editor_sha256: Option<String>,
    checkpoint: impl Fn(&str) -> Result<()> + Send + 'static,
) -> Result<legacy::ImportReport> {
    if !db.has_access() {
        return Err(super::unavailable());
    }
    let preview = legacy::preview(db, path).await?;
    if !preview.restore || preview.fingerprint != expected {
        return Err(AppError::new(
            "IMPORT_CHANGED",
            "Choose this backup again and review a fresh preview.",
        ));
    }
    let directory = db
        .path()?
        .parent()
        .ok_or_else(|| AppError::new("IMPORT_PATH", "Missing application data directory."))?
        .join("backups");
    super::check_owner_entry(&directory)?;
    std::fs::create_dir_all(&directory)?;
    let tag = id();
    let source_backup = directory.join(format!("restore-source-{tag}.db"));
    let destination_backup = directory.join(format!("desktop-before-restore-{tag}.db"));
    let journal = directory.join(format!("restore-{tag}.jsonl"));
    let event = |phase: &str| serde_json::json!({"phase":phase,"at":crate::core::models::now()});
    legacy::journal_record(
        &journal,
        serde_json::json!({"schema":1,"phase":"started","operation":tag,
        "at":crate::core::models::now(),"fingerprint":expected,"sourceBackup":source_backup,
        "destinationBackup":destination_backup}),
        true,
    )?;
    let result = async {
        let source_path = path.to_owned();
        let staged = source_backup.clone();
        let expected = expected.to_owned();
        let (epoch,original) = db
            .call(move |c| {
                let source = legacy::source(&source_path)?;
                source.execute("VACUUM INTO ?", [staged.to_string_lossy().as_ref()])?;
                if legacy::fingerprint(&source_path)? != expected {
                    return Err(AppError::new(
                        "IMPORT_CHANGED",
                        "The backup changed while being copied. Preview it again.",
                    ));
                }
                Ok((c.query_row(
                    "SELECT COALESCE(MAX(epoch),0)+1 FROM provider_accounts",
                    [],
                    |r| r.get::<_, i64>(0),
                )?,stamp(c)?))
            })
            .await?;
        checkpoint("snapshot")?;
        let scratch = tempfile::tempdir_in(&directory)?;
        let prepared_path = scratch.path().join("prepared.db");
        std::fs::copy(&source_backup,&prepared_path)?;
        let staged = Database::open(&prepared_path).await?;
        let root = db.path()?.parent().ok_or_else(super::unavailable)?.to_owned();
        // Only the actual pre-membership database may bring its sibling attachments.
        // A user-selected SQLite file cannot designate an arbitrary media directory.
        let legacy_root = db.legacy_path().ok().filter(|previous| {
            super::check_owner_entry(previous).is_ok() &&
            previous.canonicalize().is_ok_and(|p|p == path)
        }).and_then(|p| p.parent().map(Path::to_owned));
        let staging_root = scratch.path().to_owned();
        let prepared = staged.call(move |c| {
            let tx = c.transaction()?;
            let count = sanitize(&tx, epoch)?;
            tx.execute("INSERT INTO application_settings(id,value) VALUES('restore-origin:v1',?)",[tag])?;
            let files = portable::Files::stage(&tx,&root,legacy_root.as_deref(),&staging_root)?;
            tx.commit()?;
            Ok((count,files))
        }).await;
        staged.close().await;
        let (paused_automations,mut files) = prepared?;
        let owner = db.pin()?;
        let snapshot = prepared_path;
        let source_copy = source_backup.clone();
        let destination = destination_backup.clone();
        let log = journal.clone();
        db.call(move |c| {
            let _scratch = scratch;
            if stamp(c)? != original {return Err(AppError::new("RESTORE_BUSY","The current workspace changed. Review a fresh preview."));}
            let source = legacy::source(&snapshot)?;
            if schema(&source)? != schema(c)? {
                return Err(AppError::new("IMPORT_SCHEMA","The backup does not match the supported application schema. No existing records were changed."));
            }
            if source.query_row("PRAGMA integrity_check", [], |r| r.get::<_,String>(0))? != "ok" ||
                source.prepare("PRAGMA foreign_key_check")?.exists([])? {
                return Err(AppError::new("IMPORT_INTEGRITY","The prepared backup failed its integrity check. No existing records were changed."));
            }
            let inventory = portable::inventory(&source)?;
            c.execute("VACUUM INTO ?", [destination.to_string_lossy().as_ref()])?;
            legacy::journal_record(&log,serde_json::json!({"phase":"verified","at":crate::core::models::now(),
                "sourceDigest":legacy::fingerprint(&source_copy)?,"destinationDigest":legacy::fingerprint(&destination)?,
                "preparedDigest":legacy::fingerprint(&snapshot)?,"editorInventorySha256":editor_sha256,"inventory":inventory}),false)?;
            checkpoint("verified")?;
            owner.generation()?;
            files.publish(&owner.path()?)?;
            legacy::journal_record(&log,event("activating"),false)?;
            checkpoint("activating")?;
            c.flush_prepared_statement_cache();
            // Detect a second connection committing during file publication
            // or while this connection waits for the destination writer lock.
            let observer=Connection::open_with_flags(owner.path()?,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let before_lock=stamp(&observer)?;
            let changed=||AppError::new("RESTORE_BUSY","The workspace changed during restore. Review a fresh preview.");
            if stamp(c)?!=original {return Err(changed());}
            if source.query_row("PRAGMA page_count",[],|r|r.get::<_,i64>(0))? < 2 {
                return Err(AppError::new("IMPORT_SCHEMA","Incomplete backup database."));
            }
            {
                checkpoint("locking")?;
                let copy = rusqlite::backup::Backup::new(&source, c)?;
                let started = std::time::Instant::now();
                // A partial copy holds the transaction open for rollback.
                if !matches!(copy.step(1)?,rusqlite::backup::StepResult::More) || stamp(&observer)?!=before_lock {
                    return Err(changed());
                }
                loop {
                    let active = owner.session_generation.read().map_err(|_|super::unavailable())?;
                    if *active != owner.generation()? {return Err(super::unavailable());}
                    let step = copy.step(128)?;
                    drop(active);
                    if matches!(step, rusqlite::backup::StepResult::Done) { break; }
                    if !matches!(step, rusqlite::backup::StepResult::More) {return Err(changed());}
                    checkpoint("copying")?;
                    if started.elapsed() > std::time::Duration::from_secs(30) {
                        return Err(AppError::new("RESTORE_BUSY","The database is locked or restoration took too long. The previous database is preserved."));
                    }
                    std::thread::sleep(std::time::Duration::from_millis(5));
                }
            }
            files.committed();
            checkpoint("activated")?;
            c.flush_prepared_statement_cache();
            Ok(())
        }).await?;
        let mut warnings = preview.warnings;
        warnings.push("Imported API and MCP connections are disabled. Git and MCP credentials were cleared and pending requests cancelled. Review and reconnect before use.".into());
        warnings.push("Restored Code folders and worktrees are disconnected. Reopen the imported session and choose its original local folder to approve access on this device. No worktree is resumed automatically.".into());
        if paused_automations > 0 {
            warnings.push("Restored schedules are disabled and active goals are paused. Review them before enabling or resuming automation.".into());
        }
        if legacy::journal_record(&journal,event("committed"),false).is_err() {
            warnings.push("Restore committed. The journal could not be finalized. Check the restored data before retrying.".into());
        }
        Ok(legacy::ImportReport {
            journal: journal.to_string_lossy().into(),
            imported_conversations: preview.conversations as u64,
            imported_messages: preview.messages as u64,
            imported_logs: preview.execution_logs as u64,
            source_backup: source_backup.to_string_lossy().into(),
            destination_backup: destination_backup.to_string_lossy().into(),
            warnings,
            ..Default::default()
        })
        }.await;
    if result.is_err() {
        let _ = legacy::journal_record(&journal, event("interrupted"), false);
    }
    result
}

fn sanitize(c: &Connection, epoch: i64) -> Result<usize> {
    crate::security::settings(&super::settings_from(c)?)?;
    c.execute_batch("DELETE FROM provider_sessions; DELETE FROM application_settings WHERE id GLOB 'usage:*' OR id GLOB 'account-email:*' OR id GLOB 'agent:*' OR id GLOB 'auto-route-health:*';")?;
    c.execute(
        "DELETE FROM application_settings WHERE id IN ('api-model-keys','restore-origin:v1')",
        [],
    )?;
    c.execute_batch(
        "UPDATE messages SET provider_conversation_id=NULL;
            DELETE FROM code_session_options;
            DELETE FROM code_git_bindings;
            DELETE FROM code_git_identity_bindings;",
    )?;
    crate::core::tasks::restored(c)?;
    let roots = {
        let mut q = c.prepare(
            "SELECT id,root FROM agent_projects WHERE workspace='code' AND root IS NOT NULL",
        )?;
        let rows = q
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    for (project, root) in roots {
        c.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",
                rusqlite::params![format!("restore-code-root:v1:{project}"),root])?;
    }
    c.execute_batch("UPDATE agent_projects SET root=NULL WHERE workspace='code'; DELETE FROM code_session_worktrees; UPDATE code_worktrees SET archived=1; DELETE FROM code_preview_history;")?;
    c.execute_batch("UPDATE interaction_requests SET status='cancelled',reply_json=NULL WHERE status IN ('pending','answered');
            DELETE FROM code_agent_commands;
            DELETE FROM code_agent_sessions;")?;
    let accounts = {
        let mut q = c.prepare("SELECT id,config_json FROM code_git_accounts")?;
        let rows = q
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    for (id, json) in accounts {
        let mut account: crate::core::git_hosts::GitAccount = serde_json::from_str(&json)?;
        account.has_secret = false;
        account.verified_user = None;
        account.revision = account.revision.checked_add(1).ok_or_else(|| {
            AppError::new("IMPORT_SCHEMA", "Invalid Git account revision in backup.")
        })?;
        c.execute(
            "UPDATE code_git_accounts SET secret=NULL,config_json=? WHERE id=?",
            rusqlite::params![serde_json::to_string(&account)?, id],
        )?;
    }
    let servers = {
        let mut q = c.prepare("SELECT id,config_json FROM code_mcp_servers")?;
        let rows = q
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows
    };
    for (id, json) in servers {
        let mut server: crate::core::code_mcp::McpServer = serde_json::from_str(&json)?;
        server.enabled = false;
        server.env.clear();
        server.headers.clear();
        server.command.clear();
        server.args.clear();
        server.url.clear();
        server.revision = server.revision.checked_add(1).ok_or_else(|| {
            AppError::new("IMPORT_SCHEMA", "Invalid MCP server revision in backup.")
        })?;
        c.execute(
            "UPDATE code_mcp_servers SET config_json=? WHERE id=?",
            rusqlite::params![serde_json::to_string(&server)?, id],
        )?;
    }
    let api: Option<String> = c
        .query_row(
            "SELECT value FROM application_settings WHERE id='api-model-connections'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(api) = api {
        let mut config: crate::providers::api::Config = serde_json::from_str(&api)?;
        for connection in &mut config.connections {
            connection.api_key.clear();
            connection.enabled = false;
        }
        c.execute(
            "UPDATE application_settings SET value=? WHERE id='api-model-connections'",
            [serde_json::to_string(&config)?],
        )?;
    }
    c.execute("UPDATE provider_accounts SET snapshot=NULL,last_verified_status='unverified',last_successful_at=NULL,epoch=epoch+?", [epoch])?;
    c.execute(
        "UPDATE provider_settings SET last_verified_status='unverified',last_successful_at=NULL",
        [],
    )?;
    let count = crate::core::code_automation::recover_connection(
        c,
        "Backup restored. Review work before resuming automation.",
    )?;
    Ok(count)
}

pub async fn pending_code_root(db: &Database, conversation: &str) -> Result<Option<String>> {
    let conversation = conversation.to_owned();
    db.call(move |c| Ok(c.query_row("SELECT s.value FROM application_settings s JOIN conversations c ON s.id='restore-code-root:v1:'||c.project_id WHERE c.id=? AND c.workspace='code'", [conversation], |row| row.get(0)).optional()?)).await
}

pub async fn confirm_code_root(db: &Database, conversation: &str, selected: &Path) -> Result<()> {
    let selected = selected.canonicalize()?;
    if !selected.is_dir() {
        return Err(AppError::new(
            "RESTORE_ROOT",
            "Choose the original project folder.",
        ));
    }
    let selected = selected.to_string_lossy().into_owned();
    let conversation = conversation.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        let (project,expected): (String,String) = tx.query_row("SELECT c.project_id,s.value FROM conversations c JOIN application_settings s ON s.id='restore-code-root:v1:'||c.project_id WHERE c.id=? AND c.workspace='code'", [conversation], |row| Ok((row.get(0)?,row.get(1)?)))?;
        if expected != selected { return Err(AppError::new("RESTORE_ROOT", "This is a different folder. The imported history remains disconnected; choose its original folder.")); }
        let used: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM agent_projects WHERE root=? AND id<>?)", rusqlite::params![selected,project], |row| row.get(0))?;
        if used { return Err(AppError::new("RESTORE_ROOT", "This folder is already attached to another project. Its sessions and the imported history remain separate.")); }
        tx.execute("UPDATE agent_projects SET root=? WHERE id=? AND root IS NULL", rusqlite::params![selected,project])?;
        tx.execute("DELETE FROM application_settings WHERE id=?", [format!("restore-code-root:v1:{project}")])?;
        tx.commit()?;
        Ok(())
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn empty_mixed_and_damaged_history_do_not_change_owners_on_two_restarts() {
        let parent = tempfile::tempdir().unwrap();
        for kind in ["fresh", "empty", "mixed", "damaged"] {
            let root = parent.path().join("दस्तावेज़ 📁").join(kind);
            let path = root.join("router.db");
            let mut ids = Vec::new();
            let mut attachment = None;
            if kind != "fresh" {
                let source = Database::open(&path).await.unwrap();
                if kind != "empty" {
                    for name in ["previous one", "previous two"] {
                        let chat = source.create_conversation(Some(name)).await.unwrap();
                        source
                            .append(&chat.id, "user", name, "complete")
                            .await
                            .unwrap();
                        ids.push(chat.id);
                    }
                    let asset = crate::database::attachments::store(
                        &source,
                        b"mixed history".to_vec(),
                        "text/plain",
                    )
                    .await
                    .unwrap();
                    let original = root.join("attachments").join(&asset.hash);
                    if kind == "damaged" {
                        std::fs::write(&original, b"bad").unwrap();
                    }
                    attachment = Some(original);
                }
                source.close().await;
            }
            let digest = path.exists().then(|| legacy::fingerprint(&path).unwrap());
            let db = Database::open_desktop(&root).await.unwrap();
            assert_eq!(db.has_legacy_store(), digest.is_some());
            db.switch_owner(Some("A"), u64::MAX).await.unwrap();
            let a = db.path().unwrap();
            let prior = db.create_conversation(Some("A only")).await.unwrap();
            if let Some(expected) = &digest {
                let source = path.canonicalize().unwrap();
                let preview = legacy::preview(&db, &source).await.unwrap();
                assert_eq!(preview.conversations as usize, ids.len());
                assert_eq!(&preview.fingerprint, expected);
                // A review followed by cancellation must leave the destination intact.
                assert!(db.detail(&prior.id).await.is_ok());
                if kind == "damaged" {
                    let error = legacy::import(&db, &source, expected, false)
                        .await
                        .unwrap_err();
                    assert_eq!(error.code, "BACKUP_ATTACHMENT");
                }
            }
            db.close().await;
            for _ in 0..2 {
                let db = Database::open_desktop(&root).await.unwrap();
                assert_eq!(db.has_legacy_store(), digest.is_some());
                for uid in [None, Some("B"), Some("A")] {
                    db.switch_owner(uid, if uid.is_some() { u64::MAX } else { 0 })
                        .await
                        .unwrap();
                    let is_a = uid == Some("A");
                    assert_eq!(db.path().unwrap() == a, is_a);
                    assert_eq!(db.detail(&prior.id).await.is_ok(), is_a);
                    assert_eq!(db.conversations("").await.unwrap().len(), usize::from(is_a));
                    for id in &ids {
                        assert!(db.detail(id).await.is_err());
                    }
                    let folder = db.path().unwrap().parent().unwrap().join("attachments");
                    assert!(
                        !folder.exists() || std::fs::read_dir(folder).unwrap().next().is_none()
                    );
                }
                db.close().await;
                if let Some(expected) = &digest {
                    assert_eq!(&legacy::fingerprint(&path).unwrap(), expected);
                }
                if let Some(original) = &attachment {
                    let expected: &[u8] = if kind == "damaged" {
                        b"bad"
                    } else {
                        b"mixed history"
                    };
                    assert_eq!(std::fs::read(original).unwrap(), expected);
                }
            }
        }
    }

    #[tokio::test]
    async fn interrupted_restore_rejects_foreign_paths_and_locked_markers() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("router.db");
        Database::open(&path).await.unwrap().close().await;
        let control = root.path().join("control");
        std::fs::write(&control, "untouched").unwrap();
        let marker = root.path().join("router.db.restore-pending");
        std::fs::write(&marker, r#"[["../control",9,"text/plain"]]"#).unwrap();
        let lock = std::fs::File::open(&marker).unwrap();
        lock.try_lock().unwrap();
        let error = Database::open(&path).await.err().unwrap();
        assert_eq!(error.code, "RESTORE_BUSY");
        drop(lock);
        let error = Database::open(&path).await.err().unwrap();
        assert_eq!(error.code, "BACKUP_ATTACHMENT");
        assert!(marker.exists());
        assert_eq!(std::fs::read_to_string(control).unwrap(), "untouched");
    }

    #[tokio::test]
    async fn process_interruption_preserves_one_complete_database() {
        const ROOT: &str = "OMNIWRIGHT_TEST_NEW_RESTORE_DIR";
        const PHASE: &str = "OMNIWRIGHT_TEST_RESTORE_PHASE";
        if let Some(root) = std::env::var_os(ROOT) {
            // The child owns a new directory and exits without running destructors.
            let root = std::path::PathBuf::from(root).join("attempt");
            std::fs::create_dir(&root).unwrap();
            let source = Database::open(&root.join("source/new.db")).await.unwrap();
            crate::database::attachments::store(&source, b"new payload".to_vec(), "text/plain")
                .await
                .unwrap();
            let chat = source.create_conversation(Some("After")).await.unwrap();
            source
                .append(&chat.id, "user", &"message ".repeat(100000), "complete")
                .await
                .unwrap();
            let path = root.join("backup.db");
            export(&source, &path).await.unwrap();
            source.close().await;
            let db = Database::open(&root.join("active.db")).await.unwrap();
            db.create_conversation(Some("Before")).await.unwrap();
            crate::database::attachments::store(&db, b"previous payload".to_vec(), "text/plain")
                .await
                .unwrap();
            let digest = legacy::fingerprint(&path).unwrap();
            restore_checked(&db, &path, &digest, None, |phase| {
                if std::env::var(PHASE).as_deref() == Ok(phase) {
                    std::process::exit(86);
                }
                Ok(())
            })
            .await
            .unwrap();
            panic!("The requested interruption was never reached");
        }
        for phase in ["snapshot", "verified", "activating", "copying", "activated"] {
            let parent = tempfile::tempdir().unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "database::backup::tests::process_interruption_preserves_one_complete_database",
                ])
                .env(ROOT, parent.path())
                .env(PHASE, phase)
                .status()
                .unwrap();
            assert_eq!(status.code(), Some(86), "phase {phase}");
            let root = parent.path().join("attempt");
            for _ in 0..2 {
                let db = Database::open(&root.join("active.db")).await.unwrap();
                let chats = db.conversations("").await.unwrap();
                assert_eq!(chats.len(), 1);
                let activated = db
                    .call(|c| {
                        Ok(c.prepare(
                            "SELECT 1 FROM application_settings WHERE id='restore-origin:v1'",
                        )?
                        .exists([])?)
                    })
                    .await
                    .unwrap();
                assert_eq!(activated, phase == "activated");
                let mut payloads = std::fs::read_dir(root.join("attachments"))
                    .unwrap()
                    .map(|entry| std::fs::read(entry.unwrap().path()).unwrap())
                    .collect::<Vec<_>>();
                payloads.sort();
                let mut expected = vec![b"previous payload".to_vec()];
                if activated {
                    // The pre-restore backup still references the original payload.
                    expected.insert(0, b"new payload".to_vec());
                }
                assert_eq!(payloads, expected, "file recovery after {phase}");
                assert!(!root.join("active.db.restore-pending").exists());
                let recovered = std::fs::read_dir(root.join("backups"))
                    .unwrap()
                    .flatten()
                    .filter(|e| {
                        e.file_name()
                            .to_string_lossy()
                            .starts_with("interrupted-attachments-")
                    })
                    .count();
                assert_eq!(
                    recovered,
                    usize::from(matches!(phase, "activating" | "copying"))
                );
                assert_eq!(
                    chats[0].title,
                    if phase == "activated" {
                        "After"
                    } else {
                        "Before"
                    }
                );
                assert_eq!(
                    db.detail(&chats[0].id).await.unwrap().messages.len(),
                    usize::from(phase == "activated")
                );
                db.close().await;
            }
        }
    }
    #[tokio::test]
    async fn device_history_requires_a_decision_and_only_the_confirmed_owner_receives_the_files() {
        let profile = tempfile::tempdir().unwrap();
        let legacy_path = profile.path().join("router.db");
        let source = Database::open(&legacy_path).await.unwrap();
        let chat = source
            .create_conversation(Some("Unknown previous owner"))
            .await
            .unwrap();
        source
            .append(&chat.id, "user", "legacy content", "complete")
            .await
            .unwrap();
        let data = b"local attachment".to_vec();
        let attachment = crate::database::attachments::store(&source, data.clone(), "text/plain")
            .await
            .unwrap();
        source.close().await;
        let path = legacy_path.canonicalize().unwrap();
        let digest = legacy::fingerprint(&path).unwrap();
        // Guest opening, two different logins and a restart cannot claim the previous database.
        let db = Database::open_desktop(profile.path()).await.unwrap();
        assert!(db.has_legacy_store());
        assert!(legacy::import(&db, &path, &digest, false).await.is_err());
        for uid in [Some("A"), Some("B"), None] {
            db.switch_owner(uid, if uid.is_some() { u64::MAX } else { 0 })
                .await
                .unwrap();
            assert!(db.detail(&chat.id).await.is_err());
            assert!(!db
                .path()
                .unwrap()
                .parent()
                .unwrap()
                .join("attachments")
                .exists());
        }
        db.close().await;
        let db = Database::open_desktop(profile.path()).await.unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let before = legacy::preview(&db, &path).await.unwrap();
        assert_eq!(before.fingerprint, digest);
        legacy::import(&db, &path, &digest, false).await.unwrap();
        db.close().await;
        for _ in 0..2 {
            let db = Database::open_desktop(profile.path()).await.unwrap();
            assert!(db.detail(&chat.id).await.is_err());
            db.switch_owner(Some("B"), u64::MAX).await.unwrap();
            assert!(db.detail(&chat.id).await.is_err());
            assert!(!db
                .path()
                .unwrap()
                .parent()
                .unwrap()
                .join("attachments")
                .exists());
            db.switch_owner(Some("A"), u64::MAX).await.unwrap();
            let folder = db.path().unwrap().parent().unwrap().join("attachments");
            assert_eq!(std::fs::read_dir(&folder).unwrap().count(), 1);
            assert_eq!(std::fs::read(folder.join(&attachment.hash)).unwrap(), data);
            assert_eq!(db.detail(&chat.id).await.unwrap().messages.len(), 1);
            assert_eq!(legacy::fingerprint(&path).unwrap(), digest);
            db.close().await;
        }
    }

    #[tokio::test]
    async fn damaged_project_and_unavailable_backup_root_keep_prior_data() {
        let dir = tempfile::tempdir().unwrap();
        let source = Database::open(&dir.path().join("src.db")).await.unwrap();
        source
            .create_design(
                "Invalid version fixture".into(),
                String::new(),
                "video".into(),
            )
            .await
            .unwrap();
        let path = dir.path().join("source.db");
        source.snapshot(&path).await.unwrap();
        source.close().await;
        let db = Database::open(&dir.path().join("target.db")).await.unwrap();
        let prior = db.create_conversation(Some("Retain")).await.unwrap();
        let digest = legacy::fingerprint(&path).unwrap();
        let unavailable = dir.path().join("backups");
        std::fs::write(&unavailable, b"fixture").unwrap();
        assert!(restore(&db, &path, &digest).await.is_err());
        assert!(db.detail(&prior.id).await.is_ok());
        assert_eq!(std::fs::read(&unavailable).unwrap(), b"fixture");
        std::fs::remove_file(&unavailable).unwrap();
        let error = restore_checked(&db, &path, &digest, None, |phase| {
            if phase == "verified" {
                return Err(std::io::Error::from(std::io::ErrorKind::StorageFull).into());
            }
            Ok(())
        })
        .await
        .unwrap_err();
        assert_eq!(error.code, "IO");
        assert!(db.detail(&prior.id).await.is_ok());
        Connection::open(&path)
            .unwrap()
            .execute(
                "UPDATE design_projects SET document=?",
                [r#"{"version":999}"#],
            )
            .unwrap();
        assert!(restore(&db, &path, &legacy::fingerprint(&path).unwrap())
            .await
            .is_err());
        assert!(db.detail(&prior.id).await.is_ok());
        db.close().await;
    }
    #[tokio::test]
    async fn external_write_during_activation_is_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let source = Database::open(&dir.path().join("original/router.db"))
            .await
            .unwrap();
        source.create_conversation(Some("Incoming")).await.unwrap();
        let backup = dir.path().join("portable.db");
        export(&source, &backup).await.unwrap();
        source.close().await;
        let target = dir.path().join("working/router.db");
        let owner = Database::open(&target).await.unwrap();
        owner.create_conversation(Some("Existing")).await.unwrap();
        for stage in ["activating", "locking"] {
            let target = target.clone();
            let result = restore_checked(
                &owner,
                &backup,
                &legacy::fingerprint(&backup).unwrap(),
                None,
                move |phase| {
                    if phase == stage {
                        let updated = Connection::open(&target)?
                            .execute("UPDATE conversations SET title=?", [stage])?;
                        assert_eq!(updated, 1);
                    }
                    Ok(())
                },
            )
            .await;
            assert!(matches!(result,Err(e) if e.code=="RESTORE_BUSY"));
            let title: String = owner
                .call(|c| Ok(c.query_row("SELECT title FROM conversations", [], |r| r.get(0))?))
                .await
                .unwrap();
            assert_eq!(title, stage);
        }
        owner.close().await;
    }
    #[tokio::test]
    async fn portable_files_are_verified_before_atomic_activation_and_two_reopens() {
        let dir = tempfile::tempdir().unwrap();
        let source = Database::open(&dir.path().join("source/router.db"))
            .await
            .unwrap();
        let original = source
            .create_conversation(Some("Portable source"))
            .await
            .unwrap();
        source
            .append(&original.id, "user", "only once", "complete")
            .await
            .unwrap();
        let design = source
            .create_design("Saved picture".into(), String::new(), "images".into())
            .await
            .unwrap();
        use base64::Engine as _;
        use sha2::{Digest, Sha256};
        let archive = b"PRGRAPHICS1:images\n{\"native\":\"private image fixture\"}";
        let data = base64::engine::general_purpose::STANDARD.encode(archive);
        let design = source
            .save_design(
                design.info.id,
                design.revision,
                serde_json::json!({
                    "version":1,"screens":[],"studio":{"engine":"images","data":data}
                }),
            )
            .await
            .unwrap();
        let external = dir.path().join("external-repository");
        std::fs::create_dir(&external).unwrap();
        let external = external.canonicalize().unwrap();
        let code = source
            .create_scoped_conversation(
                Some("External files"),
                "code",
                Some(external.to_string_lossy().into_owned()),
            )
            .await
            .unwrap();
        let code_project = source
            .conversation_context(&code.id)
            .await
            .unwrap()
            .project_id
            .unwrap();
        std::fs::remove_dir(&external).unwrap();
        let bytes = vec![7u8; 1024 * 1024];
        let asset = crate::database::attachments::store(&source, bytes.clone(), "image/png")
            .await
            .unwrap();
        let backup = dir.path().join("portable.db");
        export(&source, &backup).await.unwrap();
        let digest = legacy::fingerprint(&backup).unwrap();
        assert_eq!(
            export(&source, &backup).await.unwrap_err().code,
            "BACKUP_EXISTS"
        );
        assert_eq!(legacy::fingerprint(&backup).unwrap(), digest);
        let target = dir.path().join("destination/router.db");
        let target_asset = target
            .parent()
            .unwrap()
            .join("attachments")
            .join(&asset.hash);
        let owner = Database::open(&target).await.unwrap();
        let previous = owner.create_conversation(Some("Prior work")).await.unwrap();
        let broken = dir.path().join("damaged.db");
        std::fs::copy(&backup, &broken).unwrap();
        Connection::open(&broken)
            .unwrap()
            .execute(
                "UPDATE portable_attachments SET data=zeroblob(length(data))",
                [],
            )
            .unwrap();
        assert_eq!(
            restore(&owner, &broken, &legacy::fingerprint(&broken).unwrap())
                .await
                .unwrap_err()
                .code,
            "BACKUP_ATTACHMENT"
        );
        assert!(!target_asset.exists());
        assert!(owner.detail(&previous.id).await.is_ok());
        for stop in ["snapshot", "verified", "activating", "copying"] {
            let inject: fn(&str) -> Result<()> = match stop {
                "snapshot" => |p| fail_at(p, "snapshot"),
                "verified" => |p| fail_at(p, "verified"),
                "activating" => |p| fail_at(p, "activating"),
                _ => |p| fail_at(p, "copying"),
            };
            let error = restore_checked(&owner, &backup, &digest, None, inject)
                .await
                .unwrap_err();
            assert_eq!(error.code, "FIXTURE_INTERRUPTED", "{stop}: {error:?}");
            assert!(owner.detail(&previous.id).await.is_ok());
            assert!(owner.detail(&original.id).await.is_err());
            assert!(!target_asset.exists());
            assert_eq!(legacy::fingerprint(&backup).unwrap(), digest);
        }
        let editor = "b".repeat(64);
        let report =
            legacy::import_with_inventory(&owner, &backup, &digest, false, Some(editor.clone()))
                .await
                .unwrap();
        assert_eq!(report.imported_messages, 1);
        let log = std::fs::read_to_string(&report.journal).unwrap();
        let verified = log
            .lines()
            .map(|line| serde_json::from_str::<serde_json::Value>(line).unwrap())
            .find(|event| event["phase"] == "verified")
            .unwrap();
        assert_eq!(verified["editorInventorySha256"], editor);
        let inventory = &verified["inventory"];
        assert_eq!(inventory["counts"]["projects"], 1);
        assert_eq!(inventory["counts"]["attachments"], 1);
        assert_eq!(inventory["counts"]["localReferences"], 1);
        let reference = &inventory["localReferences"][0];
        assert_eq!(reference["project"], code_project);
        assert_eq!(reference["requiresLocalApproval"], true);
        assert_eq!(
            reference["referenceDigest"],
            format!(
                "{:x}",
                Sha256::digest(
                    serde_json::to_vec(&[
                        code_project.as_str(),
                        external.to_string_lossy().as_ref(),
                    ])
                    .unwrap()
                )
            )
        );
        assert!(!log.contains("external-repository"));
        assert_eq!(
            inventory["projects"][0]["archive"]["sha256"],
            format!("{:x}", Sha256::digest(archive))
        );
        assert_eq!(inventory["projects"][0]["documentVersion"], 1);
        assert_eq!(inventory["hostVersion"], env!("CARGO_PKG_VERSION"));
        assert_eq!(inventory["externalMediaIncluded"], false);
        assert!(!log.contains(&data));
        assert!(
            log.contains(&asset.hash) && log.contains("committed") && !log.contains("only once")
        );
        owner.close().await;
        for _ in 0..2 {
            let db = Database::open(&target).await.unwrap();
            assert_eq!(db.detail(&original.id).await.unwrap().messages.len(), 1);
            assert!(db.detail(&previous.id).await.is_err());
            assert_eq!(
                db.design_project(design.info.id.clone())
                    .await
                    .unwrap()
                    .revision,
                design.revision
            );
            assert_eq!(std::fs::read(&target_asset).unwrap(), bytes);
            let saved: String = db
                .call(|c| Ok(c.query_row("SELECT path FROM attachments", [], |r| r.get(0))?))
                .await
                .unwrap();
            assert_eq!(Path::new(&saved), target_asset);
            db.close().await;
        }
        std::fs::write(
            dir.path().join("source/attachments").join(&asset.hash),
            b"damaged",
        )
        .unwrap();
        let failed = dir.path().join("failed.db");
        assert_eq!(
            export(&source, &failed).await.unwrap_err().code,
            "BACKUP_ATTACHMENT"
        );
        assert!(!failed.exists());
        source.close().await;
    }
    fn fail_at(phase: &str, stop: &str) -> Result<()> {
        if phase == stop {
            Err(AppError::new(
                "FIXTURE_INTERRUPTED",
                "Simulated interruption.",
            ))
        } else {
            Ok(())
        }
    }

    #[tokio::test]
    async fn import_consent_is_one_use_bound_to_the_reviewed_digest_and_session() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open_desktop(dir.path()).await.unwrap();
        assert!(!db.has_legacy_store());
        let path = dir.path().join("fixture.db");
        assert!(export(&db, &path).await.is_err());
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        export(&db, &path).await.unwrap();
        let state = crate::core::state::AppState::new(db);
        let p = legacy::preview(&state.db, &path).await.unwrap();
        state.remember_import(&p, path.clone()).unwrap();
        state.cancel_import(&p.ticket).unwrap();
        assert!(state.consume_import(&p.ticket, &p.fingerprint).is_err());
        state.remember_import(&p, path.clone()).unwrap();
        assert!(state.consume_import(&p.ticket, "changed").is_err());
        assert!(state.consume_import(&p.ticket, &p.fingerprint).is_err());
        state.remember_import(&p, path.clone()).unwrap();
        state.db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(state.consume_import(&p.ticket, &p.fingerprint).is_err());
        let p = legacy::preview(&state.db, &path).await.unwrap();
        state.remember_import(&p, path.clone()).unwrap();
        assert_eq!(
            state.consume_import(&p.ticket, &p.fingerprint).unwrap(),
            path
        );
        assert!(state.consume_import(&p.ticket, &p.fingerprint).is_err());
        state.db.close().await;
    }

    #[tokio::test]
    async fn restored_code_roots_require_exact_local_reapproval_and_keep_history() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("original-project");
        let wrong = root.path().join("other-project");
        std::fs::create_dir(&original).unwrap();
        std::fs::create_dir(&wrong).unwrap();
        std::fs::write(original.join("private.txt"), "original private contents").unwrap();
        let source = Database::open(&root.path().join("source.db"))
            .await
            .unwrap();
        let chat = source
            .create_scoped_conversation(
                Some("Imported Code history"),
                "code",
                Some(original.to_string_lossy().into_owned()),
            )
            .await
            .unwrap();
        let scope = source.conversation_context(&chat.id).await.unwrap();
        let project = scope.project_id.clone().unwrap();
        source
            .append(&chat.id, "user", "Keep this imported request", "complete")
            .await
            .unwrap();
        let source_project = project.clone();
        let conversation = chat.id.clone();
        let worktree = original.to_string_lossy().into_owned();
        source.call(move |c| {
            c.execute("INSERT INTO code_worktrees(id,project_id,root,branch,created_at) VALUES('old-tree',?,?,'old-branch','now')", rusqlite::params![source_project,worktree])?;
            c.execute("INSERT INTO code_session_worktrees VALUES(?,'old-tree')", [conversation])?;
            c.execute("INSERT INTO code_preview_history VALUES(?,'{\"url\":\"https://example.org/private\"}',0)", [source_project])?;
            Ok(())
        }).await.unwrap();
        let exported = root.path().join("export.db");
        source.snapshot(&exported).await.unwrap();
        let digest = legacy::fingerprint(&exported).unwrap();
        let destination = Database::open(&root.path().join("destination.db"))
            .await
            .unwrap();
        restore(&destination, &exported, &digest).await.unwrap();
        assert!(destination
            .conversation_context(&chat.id)
            .await
            .unwrap()
            .project_root
            .is_none());
        assert!(crate::core::code_git::root(&destination, &chat.id)
            .await
            .is_err());
        assert!(crate::core::code_agent::state(&destination, &chat.id)
            .await
            .unwrap()
            .root
            .is_none());
        assert_eq!(
            destination.detail(&chat.id).await.unwrap().messages[0].content,
            "Keep this imported request"
        );
        assert_eq!(
            pending_code_root(&destination, &chat.id).await.unwrap(),
            scope.project_root
        );
        assert_eq!(
            confirm_code_root(&destination, &chat.id, &wrong)
                .await
                .unwrap_err()
                .code,
            "RESTORE_ROOT"
        );
        assert!(crate::core::code_git::root(&destination, &chat.id)
            .await
            .is_err());
        destination
            .call(|c| {
                assert_eq!(
                    c.query_row("SELECT count(*) FROM code_session_worktrees", [], |r| r
                        .get::<_, i64>(0))?,
                    0
                );
                assert_eq!(
                    c.query_row("SELECT count(*) FROM code_preview_history", [], |r| r
                        .get::<_, i64>(0))?,
                    0
                );
                assert_eq!(
                    c.query_row("SELECT archived FROM code_worktrees", [], |r| r
                        .get::<_, i64>(0))?,
                    1
                );
                Ok(())
            })
            .await
            .unwrap();
        confirm_code_root(&destination, &chat.id, &original)
            .await
            .unwrap();
        assert_eq!(
            crate::core::code_git::root(&destination, &chat.id)
                .await
                .unwrap(),
            original.canonicalize().unwrap()
        );
        assert_eq!(
            destination
                .conversation_context(&chat.id)
                .await
                .unwrap()
                .project_id,
            Some(project)
        );
        assert!(pending_code_root(&destination, &chat.id)
            .await
            .unwrap()
            .is_none());
        assert!(confirm_code_root(&destination, &chat.id, &original)
            .await
            .is_err());
        assert_eq!(legacy::fingerprint(&exported).unwrap(), digest);
        destination.close().await;
        source.close().await;
    }

    #[tokio::test]
    async fn restoration_never_rearms_queued_goals_or_scheduled_runs() {
        let dir = tempfile::tempdir().unwrap();
        let source = Database::open(&dir.path().join("source.db")).await.unwrap();
        let owner = source
            .create_scoped_conversation(
                None,
                "code",
                Some(dir.path().to_string_lossy().into_owned()),
            )
            .await
            .unwrap();
        let goal_id = id();
        let schedule_id = id();
        let conversation = owner.id.clone();
        let a = goal_id.clone();
        let b = schedule_id.clone();
        source.call(move|c|{let goal=serde_json::json!({"id":a,"conversationId":conversation,"objective":"Restored task","selection":crate::core::code_runs::RunModel::default(),"maxTurns":3,"turns":1,"status":"queued","note":"","executionId":"old-execution","revision":4,"audits":[],"updatedAt":"now"});let schedule=serde_json::json!({"id":b,"conversationId":conversation,"name":"Restored schedule","prompt":"Review the project","selection":crate::core::code_runs::RunModel::default(),"frequency":"daily","expression":"09:00","timezone":"Asia/Kolkata","enabled":true,"nextAt":"2020-01-01T00:00:00Z","revision":4,"history":[{"id":"run","conversationId":conversation,"executionId":"old-run","status":"running","note":"","startedAt":"now","finishedAt":null}],"updatedAt":"now"});c.execute("INSERT INTO code_automations(id,conversation_id,kind,state_json,revision) VALUES(?,?,'goal',?,4)",rusqlite::params![a,conversation,goal.to_string()])?;c.execute("INSERT INTO code_automations(id,conversation_id,kind,state_json,revision) VALUES(?,?,'schedule',?,4)",rusqlite::params![b,conversation,schedule.to_string()])?;Ok(())}).await.unwrap();
        let path = dir.path().join("export.db");
        source.snapshot(&path).await.unwrap();
        let digest = legacy::fingerprint(&path).unwrap();
        let destination = Database::open(&dir.path().join("destination.db"))
            .await
            .unwrap();
        let report = restore(&destination, &path, &digest).await.unwrap();
        assert_eq!(legacy::fingerprint(&path).unwrap(), digest);
        assert!(report
            .warnings
            .iter()
            .any(|warning| warning.contains("schedules are disabled")));
        let goal = crate::core::code_automation::goals(&destination, &owner.id)
            .await
            .unwrap()
            .remove(0);
        assert_eq!(goal.status, "paused");
        assert!(goal.execution_id.is_none());
        let job = crate::core::code_automation::schedules(&destination, &owner.id)
            .await
            .unwrap()
            .remove(0);
        assert!(!job.enabled);
        assert!(job.next_at.is_none());
        assert_eq!(job.history[0].status, "interrupted");
    }
    #[tokio::test]
    async fn exported_backup_restores_scoped_data_and_keeps_a_recoverable_copy_of_the_destination()
    {
        let directory = tempfile::tempdir().unwrap();
        let source = Database::open(&directory.path().join("source.db"))
            .await
            .unwrap();
        let chat = source
            .create_conversation(Some("Recover this chat"))
            .await
            .unwrap();
        let message = source
            .append(&chat.id, "user", "cerulean backup recovery", "complete")
            .await
            .unwrap();
        let design = source
            .create_design("Saved design".into(), "".into(), "ui-ux".into())
            .await
            .unwrap();
        let owner = chat.id.clone();
        source.call(move |c| {
            c.execute("INSERT INTO memories(id,title,content,conversation_id,created_at,updated_at) VALUES('saved-memory','Scoped','saved value',?,'now','now')", [owner])?;
            c.execute("UPDATE provider_accounts SET snapshot='{\"signedIn\":true}'", [])?;
            c.execute("INSERT INTO application_settings VALUES('usage:openai:default','{}')", [])?;
            Ok(())
        }).await.unwrap();
        source
            .save_session(&chat.id, "obsolete-native-session", &message.id)
            .await
            .unwrap();
        let exported = directory.path().join("exported.db");
        let fixture_key = if cfg!(windows) {
            "fixture-never-a-real-key"
        } else {
            "${env:OMNIWRIGHT_QA_RESTORE_KEY}"
        };
        crate::providers::api::save(
            &source,
            &serde_json::json!({
                "schemaVersion":1,"connections":[{
                    "name":"Backup fixture", "format":"openai-chat",
                    "url":"https://example.org/v1/chat/completions",
                    "apiKey":fixture_key, "enabled":true,
                    "models":[{"id":"fixture","contextWindow":8192}]
                }]
            })
            .to_string(),
        )
        .await
        .unwrap();
        source.snapshot(&exported).await.unwrap();
        // Exercise the upgrade path used by backups exported before the search migration.
        {
            let c = Connection::open(&exported).unwrap();
            c.execute_batch("PRAGMA user_version=10;").unwrap();
        }
        let original_digest = legacy::fingerprint(&exported).unwrap();
        let destination = Database::open(&directory.path().join("destination.db"))
            .await
            .unwrap();
        let previous = destination
            .create_conversation(Some("Existing destination chat"))
            .await
            .unwrap();
        destination
            .call(|c| {
                c.execute("UPDATE provider_accounts SET epoch=20", [])?;
                Ok(())
            })
            .await
            .unwrap();
        let preview = legacy::preview(&destination, &exported).await.unwrap();
        assert!(preview.restore);
        let report = legacy::import(&destination, &exported, &preview.fingerprint, false)
            .await
            .unwrap();
        assert_eq!(
            destination.detail(&chat.id).await.unwrap().messages[0].content,
            "cerulean backup recovery"
        );
        assert!(destination.detail(&previous.id).await.is_err());
        assert_eq!(
            destination
                .design_project(design.info.id)
                .await
                .unwrap()
                .info
                .name,
            "Saved design"
        );
        assert_eq!(
            destination.conversations("cerulean").await.unwrap().len(),
            1
        );
        assert!(destination.session(&chat.id).await.unwrap().is_none());
        let restored_api = crate::providers::api::config(&destination).await.unwrap();
        assert_eq!(restored_api.connections.len(), 1);
        assert!(!restored_api.connections[0].enabled);
        assert!(restored_api.connections[0].api_key.is_empty());
        destination.call(|c| {
            assert_eq!(c.query_row("SELECT COUNT(*) FROM application_settings WHERE id='api-model-keys'", [], |r|r.get::<_,i64>(0))?, 0);
            assert_eq!(c.query_row("SELECT content FROM memories WHERE id='saved-memory'", [], |r|r.get::<_, String>(0))?, "saved value");
            assert_eq!(c.query_row("SELECT COUNT(*) FROM provider_accounts WHERE snapshot IS NOT NULL OR epoch<=20", [], |r|r.get::<_, i64>(0))?, 0);
            assert_eq!(c.query_row("SELECT COUNT(*) FROM application_settings WHERE id GLOB 'usage:*'", [], |r|r.get::<_, i64>(0))?, 0);
            Ok(())
        }).await.unwrap();
        assert_eq!(legacy::fingerprint(&exported).unwrap(), original_digest);
        let previous_backup = Database::open(Path::new(&report.destination_backup))
            .await
            .unwrap();
        assert!(previous_backup.detail(&previous.id).await.is_ok());
        previous_backup.close().await;
        destination.close().await;
        source.close().await;
    }

    #[tokio::test]
    async fn changed_newer_and_unexpected_schema_backups_never_replace_existing_data() {
        let directory = tempfile::tempdir().unwrap();
        let source = Database::open(&directory.path().join("source.db"))
            .await
            .unwrap();
        let exported = directory.path().join("exported.db");
        source.snapshot(&exported).await.unwrap();
        let destination = Database::open(&directory.path().join("destination.db"))
            .await
            .unwrap();
        let kept = destination
            .create_conversation(Some("Keep this"))
            .await
            .unwrap();
        let preview = legacy::preview(&destination, &exported).await.unwrap();
        let connection = Connection::open(&exported).unwrap();
        connection
            .execute_batch("CREATE TABLE unexpected(value TEXT);")
            .unwrap();
        assert_eq!(
            restore(&destination, &exported, &preview.fingerprint)
                .await
                .unwrap_err()
                .code,
            "IMPORT_CHANGED"
        );
        let changed = legacy::preview(&destination, &exported).await.unwrap();
        assert_eq!(
            restore(&destination, &exported, &changed.fingerprint)
                .await
                .unwrap_err()
                .code,
            "IMPORT_SCHEMA"
        );
        connection
            .execute_batch("PRAGMA user_version=999;")
            .unwrap();
        assert_eq!(
            legacy::preview(&destination, &exported)
                .await
                .unwrap_err()
                .code,
            "IMPORT_SCHEMA"
        );
        assert!(destination.detail(&kept.id).await.is_ok());
        assert!(legacy::preview(&destination, &destination.path().unwrap())
            .await
            .is_err());
        destination.close().await;
        source.close().await;
    }

    #[tokio::test]
    async fn portable_restore_cannot_reuse_git_mcp_credentials_or_pending_requests() {
        let root = tempfile::tempdir().unwrap();
        let source = Database::open(&root.path().join("source.db"))
            .await
            .unwrap();
        let chat = source
            .create_conversation(Some("Retained history"))
            .await
            .unwrap();
        let message = source
            .append(&chat.id, "assistant", "A saved proposal", "complete")
            .await
            .unwrap();
        source.call(move |c| {
            let git = serde_json::json!({"id":"git-fixture","name":"Git fixture","kind":"github","server":"https://github.com","username":"fixture","hasSecret":true,"verifiedUser":"old-user","revision":3});
            c.execute("INSERT INTO code_git_accounts VALUES(?,?,?)",rusqlite::params!["git-fixture",git.to_string(),vec![1u8,2,3]])?;
            let mcp = serde_json::json!({"id":"mcp-fixture","name":"MCP fixture","projectId":null,"transport":"remote","command":"private-command","args":["--token=fixture"],"env":{"TOKEN":"fixture"},"url":"https://example.org/private?token=fixture","headers":{"Authorization":"Bearer fixture"},"enabled":true,"revision":2});
            c.execute("INSERT INTO code_mcp_servers VALUES(?,NULL,?,?)",rusqlite::params!["mcp-fixture","MCP fixture",mcp.to_string()])?;
            let tool = serde_json::to_string(&crate::core::interaction::ApplicationTool::ListSkills { query: "fixture".into() })?;
            c.execute("INSERT INTO interaction_requests VALUES(?,?,?,?, 'pending',NULL,'now')",rusqlite::params!["pending-fixture",chat.id,message.id,tool])?;
            c.execute("INSERT INTO code_agent_commands VALUES('pending-fixture','approved',NULL)",[])?;
            Ok(())
        }).await.unwrap();
        let clean = root.path().join("portable.db");
        source.call(|c|{
            c.execute("INSERT INTO application_settings VALUES('api-model-keys','fixture-private-key')",[])?;
            c.execute("UPDATE messages SET provider_conversation_id='private-provider-session'",[])?;
            Ok(())
        }).await.unwrap();
        export(&source, &clean).await.unwrap();
        let raw = std::fs::read(&clean).unwrap();
        for marker in [
            "private-command",
            "--token=fixture",
            "Bearer fixture",
            "fixture-private-key",
            "private-provider-session",
        ] {
            assert!(!raw.windows(marker.len()).any(|s| s == marker.as_bytes()));
        }
        let checked = legacy::source(&clean).unwrap();
        assert!(!checked
            .prepare("SELECT 1 FROM code_git_accounts WHERE secret IS NOT NULL")
            .unwrap()
            .exists([])
            .unwrap());
        assert!(!checked
            .prepare("SELECT 1 FROM code_agent_commands")
            .unwrap()
            .exists([])
            .unwrap());
        drop(checked);
        let path = root.path().join("export.db");
        source.snapshot(&path).await.unwrap();
        let digest = legacy::fingerprint(&path).unwrap();
        let destination = Database::open(&root.path().join("destination.db"))
            .await
            .unwrap();
        restore(&destination, &path, &digest).await.unwrap();
        destination
            .call(|c| {
                let (json, secret): (String, Option<Vec<u8>>) = c.query_row(
                    "SELECT config_json,secret FROM code_git_accounts",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                assert!(secret.is_none());
                let account: crate::core::git_hosts::GitAccount = serde_json::from_str(&json)?;
                assert!(!account.has_secret);
                assert!(account.verified_user.is_none());
                assert_eq!(account.revision, 4);
                let json: String =
                    c.query_row("SELECT config_json FROM code_mcp_servers", [], |r| r.get(0))?;
                let server: crate::core::code_mcp::McpServer = serde_json::from_str(&json)?;
                assert!(!server.enabled);
                assert!(
                    server.args.is_empty()
                        && server.env.is_empty()
                        && server.headers.is_empty()
                        && server.url.is_empty()
                        && server.command.is_empty()
                );
                assert_eq!(server.revision, 3);
                assert_eq!(server.name, "MCP fixture");
                assert_eq!(
                    c.query_row("SELECT status FROM interaction_requests", [], |r| r
                        .get::<_, String>(0))?,
                    "cancelled"
                );
                assert_eq!(
                    c.query_row("SELECT count(*) FROM code_agent_commands", [], |r| r
                        .get::<_, i64>(0))?,
                    0
                );
                Ok(())
            })
            .await
            .unwrap();
        assert_eq!(legacy::fingerprint(&path).unwrap(), digest);
        assert!(source
            .call(|c| Ok(c.query_row(
                "SELECT secret IS NOT NULL FROM code_git_accounts",
                [],
                |r| r.get::<_, bool>(0)
            )?))
            .await
            .unwrap());
        destination.close().await;
        source.close().await;
    }
}

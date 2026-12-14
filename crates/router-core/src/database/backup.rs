use super::{legacy, Database};
use crate::core::{
    errors::{AppError, Result},
    models::id,
};
use rusqlite::Connection;
use std::path::Path;

pub(super) fn inspect(connection: &Connection, path: &Path) -> Result<legacy::ImportPreview> {
    let version: i64 = connection.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if !(2..=15).contains(&version) {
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
    let preview = legacy::preview(db, path).await?;
    if !preview.restore || preview.fingerprint != expected {
        return Err(AppError::new(
            "IMPORT_CHANGED",
            "Choose this backup again and review a fresh preview.",
        ));
    }
    let directory = db
        .path
        .parent()
        .ok_or_else(|| AppError::new("IMPORT_PATH", "Missing application data directory."))?
        .join("backups");
    std::fs::create_dir_all(&directory)?;
    let tag = id();
    let source_backup = directory.join(format!("restore-source-{tag}.db"));
    let destination_backup = directory.join(format!("desktop-before-restore-{tag}.db"));
    let source_path = path.to_owned();
    let staged = source_backup.clone();
    let expected = expected.to_owned();
    let epoch = db
        .call(move |c| {
            let source = legacy::source(&source_path)?;
            source.execute("VACUUM INTO ?", [staged.to_string_lossy().as_ref()])?;
            if legacy::fingerprint(&source_path)? != expected {
                return Err(AppError::new(
                    "IMPORT_CHANGED",
                    "The backup changed while being copied. Preview it again.",
                ));
            }
            Ok(c.query_row(
                "SELECT COALESCE(MAX(epoch),0)+1 FROM provider_accounts",
                [],
                |r| r.get::<_, i64>(0),
            )?)
        })
        .await?;
    // Upgrade only the private snapshot; never modify the selected backup.
    let staged = Database::open(&source_backup).await?;
    let prepared = staged.call(move |c| {
        crate::security::settings(&super::settings_from(c)?)?;
        c.execute_batch("DELETE FROM provider_sessions; DELETE FROM application_settings WHERE id GLOB 'usage:*' OR id GLOB 'account-email:*' OR id GLOB 'agent:*' OR id GLOB 'auto-route-health:*';")?;
        c.execute("UPDATE provider_accounts SET snapshot=NULL,last_verified_status='unverified',last_successful_at=NULL,epoch=epoch+?", [epoch])?;
        c.execute("UPDATE provider_settings SET last_verified_status='unverified',last_successful_at=NULL", [])?;
        let items={let mut query=c.prepare("SELECT id,kind,state_json,revision FROM code_automations")?;let rows=query.query_map([],|row|Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?,row.get::<_,String>(2)?,row.get::<_,i64>(3)?)))?.collect::<std::result::Result<Vec<_>,_>>()?;rows};
        let count=items.len();
        for(id,kind,json,revision)in items{
            let json=if kind=="goal"{let mut goal:crate::core::code_automation::Goal=serde_json::from_str(&json)?;
                if matches!(goal.status.as_str(),"queued"|"running"|"auditing"){goal.status="paused".into();goal.note="Backup restored. Review the session before resuming this goal.".into();}
                goal.execution_id=None;goal.revision=revision+1;serde_json::to_string(&goal)?
            }else if kind=="schedule"{let mut job:crate::core::code_automation::Schedule=serde_json::from_str(&json)?;job.enabled=false;job.next_at=None;job.revision=revision+1;
                for run in &mut job.history{if matches!(run.status.as_str(),"starting"|"running"){run.status="interrupted".into();run.note="Backup restored. This run was not replayed.".into();run.finished_at=Some(crate::core::models::now());}}
                serde_json::to_string(&job)?
            }else{return Err(AppError::new("IMPORT_SCHEMA","The backup contains an unsupported automation type."));};
            c.execute("UPDATE code_automations SET state_json=?,revision=? WHERE id=?",rusqlite::params![json,revision+1,id])?;
        }
        Ok(count)
    }).await;
    staged.close().await;
    let paused_automations = prepared?;
    let snapshot = source_backup.clone();
    let destination = destination_backup.clone();
    db.call(move |c| {
        let source = legacy::source(&snapshot)?;
        if schema(&source)? != schema(c)? {
            return Err(AppError::new("IMPORT_SCHEMA", "The backup does not match the supported application schema. No existing records were changed."));
        }
        let integrity: String = source.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if integrity != "ok" || source.prepare("PRAGMA foreign_key_check")?.query([])?.next()?.is_some() {
            return Err(AppError::new("IMPORT_INTEGRITY", "The prepared backup failed its integrity check. No existing records were changed."));
        }
        c.execute("VACUUM INTO ?", [destination.to_string_lossy().as_ref()])?;
        c.flush_prepared_statement_cache();
        {
            let copy = rusqlite::backup::Backup::new(&source, c)?;
            let started = std::time::Instant::now();
            loop {
                if matches!(copy.step(128)?, rusqlite::backup::StepResult::Done) { break; }
                if started.elapsed() > std::time::Duration::from_secs(30) {
                    return Err(AppError::new("RESTORE_BUSY", "The database is locked or restoration took too long. Close other database tools and retry. The previous database is preserved."));
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        }
        c.flush_prepared_statement_cache();
        Ok(())
    }).await?;
    let mut warnings = preview.warnings;
    if paused_automations > 0 {
        warnings.push("Restored schedules are disabled and active goals are paused. Review them before enabling or resuming automation.".into());
    }
    Ok(legacy::ImportReport {
        imported_conversations: preview.conversations as u64,
        imported_messages: preview.messages as u64,
        imported_logs: preview.execution_logs as u64,
        source_backup: source_backup.to_string_lossy().into(),
        destination_backup: destination_backup.to_string_lossy().into(),
        warnings,
        ..Default::default()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
        destination.call(|c| {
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
        assert!(legacy::preview(&destination, &destination.path)
            .await
            .is_err());
        destination.close().await;
        source.close().await;
    }
}

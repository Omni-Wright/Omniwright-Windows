use prompt_router_core::{
    core::{errors::Result, models::*},
    database::{legacy, Database},
    memory,
};

async fn database() -> (tempfile::TempDir, Database) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).await.unwrap();
    (dir, db)
}
#[tokio::test]
async fn version_two_upgrade_preserves_history_and_assigns_it_to_the_original_account() {
    let (dir, db) = database().await;
    let log = db.start_log("openai", None).await.unwrap();
    db.end_log(
        &log,
        "complete",
        10,
        None,
        Some(&serde_json::json!({"input_tokens":25,"output_tokens":5})),
    )
    .await
    .unwrap();
    let path = dir.path().join("test.db");
    db.close().await;
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection.execute_batch("DROP TABLE account_executions; DROP TABLE provider_accounts; PRAGMA user_version=2;").unwrap();
    }
    let reopened = Database::open(&path).await.unwrap();
    let accounts = prompt_router_core::providers::accounts::list(&reopened)
        .await
        .unwrap();
    assert_eq!(accounts.len(), 3);
    let first = accounts.iter().find(|a| a.provider == "openai").unwrap();
    assert_eq!(first.id, "default");
    assert!(first.selected);
    assert_eq!(first.usage.requests, 1);
    assert_eq!(first.usage.input_tokens, 25);
    assert_eq!(
        reopened
            .call(|c| Ok(c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?))
            .await
            .unwrap(),
        15
    );
    assert!(std::fs::read_dir(dir.path()).unwrap().flatten().any(|p| p
        .file_name()
        .to_string_lossy()
        .starts_with("router-before-core-upgrade-")));
}
#[tokio::test]
async fn conversations_survive_reopen_and_support_search_favorites_rename() {
    let (dir, db) = database().await;
    let c = db.create_conversation(Some("Original")).await.unwrap();
    db.append(&c.id, "user", "cerulean mongoose", "complete")
        .await
        .unwrap();
    db.update_conversation(&c.id, Some("Renamed"), Some(true))
        .await
        .unwrap();
    assert_eq!(db.conversations("mongoose").await.unwrap().len(), 1);
    assert_eq!(db.conversations("Renamed").await.unwrap().len(), 1);
    db.close().await;
    let reopened = Database::open(&dir.path().join("test.db")).await.unwrap();
    let d = reopened.detail(&c.id).await.unwrap();
    assert_eq!(d.conversation.title, "Renamed");
    assert!(d.conversation.favorite);
    assert_eq!(d.messages[0].content, "cerulean mongoose");
}
#[tokio::test]
async fn deletion_cascades_messages_and_scoped_memories_retains_usage() {
    let (_, db) = database().await;
    let c = db.create_conversation(None).await.unwrap();
    let m = db.append(&c.id, "user", "hello", "complete").await.unwrap();
    db.start_log("openai", Some(&m.id)).await.unwrap();
    memory::save(
        &db,
        MemoryInput {
            project_id: None,
            id: None,
            title: "Preference".into(),
            content: "Use Rust".into(),
            enabled: true,
            conversation_id: Some(c.id.clone()),
            project: String::new(),
            expires_at: None,
        },
    )
    .await
    .unwrap();
    db.delete_conversation(&c.id).await.unwrap();
    assert_eq!(
        db.call(|c| Ok(c.query_row("SELECT COUNT(*) FROM messages", [], |r| r.get::<_, i64>(0))?))
            .await
            .unwrap(),
        0
    );
    assert!(memory::list(&db, "").await.unwrap().is_empty());
    assert_eq!(
        db.call(
            |c| Ok(c.query_row("SELECT COUNT(*) FROM execution_logs", [], |r| r
                .get::<_, i64>(0))?)
        )
        .await
        .unwrap(),
        1
    );
}
#[tokio::test]
async fn memory_is_opt_in_scoped_ranked_enabled_and_unexpired() {
    let (_, db) = database().await;
    let c = db.create_conversation(None).await.unwrap();
    for (title, enabled, scope, expires) in [
        ("Global Rust", true, None, None),
        (
            "Other Rust",
            true,
            Some(db.create_conversation(None).await.unwrap().id),
            None,
        ),
        ("Disabled Rust", false, None, None),
        (
            "Expired Rust",
            true,
            None,
            Some("2000-01-01T00:00:00.000Z".into()),
        ),
    ] {
        memory::save(
            &db,
            MemoryInput {
                project_id: None,
                id: None,
                title: title.into(),
                content: "Rust project requirements".into(),
                enabled,
                conversation_id: scope,
                project: "Router".into(),
                expires_at: expires,
            },
        )
        .await
        .unwrap();
    }
    let mut s = Settings::default();
    assert!(memory::retrieve(&db, "Rust", &c.id, &s)
        .await
        .unwrap()
        .is_empty());
    s.memory_enabled = true;
    let found = memory::retrieve(&db, "Rust", &c.id, &s).await.unwrap();
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].title, "Global Rust");
    let mut item = found[0].clone();
    item.content = "Use TypeScript instead".into();
    memory::save(
        &db,
        MemoryInput {
            project_id: None,
            id: Some(item.id.clone()),
            title: "Changed".into(),
            content: item.content,
            enabled: true,
            conversation_id: None,
            project: String::new(),
            expires_at: None,
        },
    )
    .await
    .unwrap();
    assert!(memory::list(&db, "TypeScript")
        .await
        .unwrap()
        .iter()
        .any(|m| m.id == item.id));
    memory::delete(&db, &item.id).await.unwrap();
    assert!(!memory::list(&db, "")
        .await
        .unwrap()
        .iter()
        .any(|m| m.id == item.id));
}
#[tokio::test]
async fn legacy_request_caps_and_workspace_flags_are_retired_without_losing_preferences() {
    let (_, db) = database().await;
    let mut old = serde_json::to_value(db.settings().await.unwrap()).unwrap();
    old["dailyLimit"] = serde_json::json!(1);
    old["restoreConversation"] = serde_json::json!(true);
    old["showRoutingDetails"] = serde_json::json!(false);
    old["projectContext"] = serde_json::json!("Keep answers concise.");
    old["rules"]["writing"] = serde_json::json!("claude");
    for provider in old["providers"].as_array_mut().unwrap() {
        provider["dailyLimit"] = serde_json::json!(1);
    }
    let settings: Settings = serde_json::from_value(old).unwrap();
    db.save_settings(&settings).await.unwrap();
    for _ in 0..3 {
        db.start_log("openai", None).await.unwrap();
    }
    let effective = db.settings().await.unwrap();
    assert_eq!(effective.daily_limit, 0);
    assert!(effective.providers.iter().all(|p| p.daily_limit == 0));
    assert!(!effective.restore_conversation);
    assert!(effective.show_routing_details);
    assert_eq!(effective.project_context, "Keep answers concise.");
    assert_eq!(effective.rules["writing"], "claude");
    let public = serde_json::to_value(effective).unwrap();
    for retired in ["dailyLimit", "restoreConversation", "showRoutingDetails"] {
        assert!(public.get(retired).is_none());
    }
    assert!(public["providers"]
        .as_array()
        .unwrap()
        .iter()
        .all(|p| p.get("dailyLimit").is_none()));
}
#[tokio::test]
async fn foreign_keys_reject_orphan_messages() {
    let (_, db) = database().await;
    assert!(db
        .append("missing", "user", "hello", "complete")
        .await
        .is_err());
}
#[tokio::test]
async fn interrupted_executions_are_marked_on_restart_without_retry() {
    let (dir, db) = database().await;
    let c = db.create_conversation(None).await.unwrap();
    db.append(&c.id, "assistant", "partial", "running")
        .await
        .unwrap();
    db.close().await;
    let db = Database::open(&dir.path().join("test.db")).await.unwrap();
    assert_eq!(
        db.detail(&c.id).await.unwrap().messages[0]
            .error_code
            .as_deref(),
        Some("INTERRUPTED")
    );
}
async fn fixture(path: &std::path::Path, invalid: bool) -> Result<()> {
    let connection = rusqlite::Connection::open(path)?;
    connection.execute_batch(include_str!("../../fixtures/legacy-schema.sql"))?;
    connection.execute("INSERT INTO Conversation(id,title,createdAt,updatedAt,favorite) VALUES('legacy-conversation','Original legacy title',1700000000000,1700000000000,1)", [])?;
    connection.execute("INSERT INTO Message(id,conversationId,role,content,status,createdAt) VALUES('legacy-message','legacy-conversation','user','Original legacy text','complete',?)", [if invalid { "invalid timestamp" } else { "2023-11-14T22:13:20.000Z" }])?;
    Ok(())
}
#[tokio::test]
async fn legacy_preview_import_backup_ids_timestamps_and_duplicate_prevention() {
    let (dir, db) = database().await;
    let source = dir.path().join("legacy.db");
    fixture(&source, false).await.unwrap();
    let bytes = tokio::fs::read(&source).await.unwrap();
    let preview = legacy::preview(&db, &source).await.unwrap();
    assert_eq!(preview.conversations, 1);
    assert_eq!(preview.messages, 1);
    assert!(db.conversations("").await.unwrap().is_empty());
    let report = legacy::import(&db, &source, &preview.fingerprint, true)
        .await
        .unwrap();
    assert_eq!(report.imported_messages, 1);
    assert!(std::path::Path::new(&report.source_backup).is_file());
    assert!(std::path::Path::new(&report.destination_backup).is_file());
    assert_eq!(tokio::fs::read(&source).await.unwrap(), bytes);
    let d = db.detail("legacy-conversation").await.unwrap();
    assert!(d.conversation.favorite);
    assert_eq!(d.messages[0].id, "legacy-message");
    assert_eq!(d.messages[0].content, "Original legacy text");
    assert_eq!(d.conversation.created_at, "2023-11-14T22:13:20.000Z");
    assert_eq!(
        legacy::import(&db, &source, &preview.fingerprint, true)
            .await
            .unwrap_err()
            .code,
        "ALREADY_IMPORTED"
    );
}
#[tokio::test]
async fn invalid_record_rolls_back_the_whole_import() {
    let (dir, db) = database().await;
    let source = dir.path().join("invalid.db");
    fixture(&source, true).await.unwrap();
    let preview = legacy::preview(&db, &source).await.unwrap();
    assert!(legacy::import(&db, &source, &preview.fingerprint, true)
        .await
        .is_err());
    assert!(db.conversations("").await.unwrap().is_empty());
    assert_eq!(
        db.call(|c| Ok(c.query_row("SELECT COUNT(*) FROM imports", [], |r| r.get::<_, i64>(0))?))
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn fresh_profile_legacy_import_keeps_preferences_unless_explicitly_selected() {
    let (dir, db) = database().await;
    let source = dir.path().join("legacy-no-preferences.db");
    fixture(&source, false).await.unwrap();
    {
        let legacy = rusqlite::Connection::open(&source).unwrap();
        legacy
            .execute(
                "UPDATE AppSettings SET defaultProvider='claude',fallbackEnabled=0",
                [],
            )
            .unwrap();
    }
    let original = db.settings().await.unwrap();
    let preview = legacy::preview(&db, &source).await.unwrap();
    let report = legacy::import(&db, &source, &preview.fingerprint, false)
        .await
        .unwrap();
    assert!(report.imported_messages > 0);
    let actual = db.settings().await.unwrap();
    assert_eq!(actual.default_provider, original.default_provider);
    assert_eq!(actual.fallback_enabled, original.fallback_enabled);
    assert_eq!(actual.memory_enabled, original.memory_enabled);
    db.close().await;
}
#[tokio::test]
async fn five_hundred_messages_page_in_order_without_loading_whole_history() {
    let (_, db) = database().await;
    let conversation = db.create_conversation(Some("Large history")).await.unwrap();
    for i in 0..500 {
        db.append(
            &conversation.id,
            "user",
            &format!("Message {i}"),
            "complete",
        )
        .await
        .unwrap();
    }
    let page = db.page(&conversation.id, None, 500).await.unwrap();
    assert_eq!(page.messages.len(), 100);
    assert_eq!(page.total_messages, 500);
    assert!(page.has_more);
    assert_eq!(page.messages[0].sequence, 401);
    assert_eq!(page.messages[99].sequence, 500);
    let older = db.page(&conversation.id, Some(401), 50).await.unwrap();
    assert_eq!(older.messages[0].sequence, 351);
    assert_eq!(older.messages[49].sequence, 400);
    assert!(older.has_more);
}
#[tokio::test]
async fn sqlx_database_is_backed_up_and_migrated_without_losing_rows() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("old.db");
    {
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection
            .execute_batch(include_str!(
                "../../crates/router-core/migrations/0001_initial.sql"
            ))
            .unwrap();
        connection.execute_batch("CREATE TABLE _sqlx_migrations(version INTEGER PRIMARY KEY); INSERT INTO _sqlx_migrations VALUES(1); INSERT INTO conversations VALUES('existing','Keep this','2026-01-01','2026-01-01',1);").unwrap();
    }
    let db = Database::open(&path).await.unwrap();
    assert!(db.detail("existing").await.unwrap().conversation.favorite);
    assert_eq!(
        db.call(|c| Ok(
            c.query_row("SELECT COUNT(*) FROM _sqlx_migrations", [], |r| r
                .get::<_, i64>(0))?
        ))
        .await
        .unwrap(),
        1
    );
    assert!(std::fs::read_dir(directory.path())
        .unwrap()
        .flatten()
        .any(|f| f
            .file_name()
            .to_string_lossy()
            .starts_with("router-before-core-upgrade-")));
}
#[tokio::test]
async fn attachments_are_deduplicated_on_disk() {
    let (dir, db) = database().await;
    let a = prompt_router_core::database::attachments::store(
        &db,
        b"fixture attachment".to_vec(),
        "text/plain",
    )
    .await
    .unwrap();
    let b = prompt_router_core::database::attachments::store(
        &db,
        b"fixture attachment".to_vec(),
        "text/plain",
    )
    .await
    .unwrap();
    assert_eq!(a.hash, b.hash);
    assert!(dir.path().join("attachments").join(a.hash).is_file());
    assert_eq!(
        db.call(
            |c| Ok(c.query_row("SELECT COUNT(*) FROM attachments", [], |r| r
                .get::<_, i64>(0))?)
        )
        .await
        .unwrap(),
        1
    );
}

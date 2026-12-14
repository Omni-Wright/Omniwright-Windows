use prompt_router_core::{
    context::{self, compaction},
    core::{
        errors::{AppError, Result},
        models::{ProviderStatus, Settings},
    },
    database::Database,
    providers::{Provider, ProviderReply},
    transport::acp::PermissionBroker,
};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;
struct Summary {
    prompts: Mutex<Vec<String>>,
    fail: bool,
    cancel_after: bool,
}
impl Summary {
    fn new() -> Self {
        Self {
            prompts: Mutex::new(vec![]),
            fail: false,
            cancel_after: false,
        }
    }
}
#[async_trait::async_trait]
impl Provider for Summary {
    async fn detect(&self) -> ProviderStatus {
        unreachable!()
    }
    async fn execute(
        &self,
        prompt: &str,
        session: Option<&str>,
        _: &Path,
        _: Duration,
        cancel: CancellationToken,
        _: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply> {
        assert!(session.is_none());
        self.prompts.lock().unwrap().push(prompt.into());
        if self.fail {
            return Err(AppError::new("FIXTURE_FAILURE", "Controlled failure"));
        }
        if self.cancel_after {
            cancel.cancel();
        }
        Ok(ProviderReply {
            content: "Fixture checkpoint: preserve the agreed project goals.".into(),
            ..Default::default()
        })
    }
}
async fn setup() -> (tempfile::TempDir, Database, String, Settings) {
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("test.db")).await.unwrap();
    let chat = db.create_conversation(None).await.unwrap();
    for n in 0..10 {
        db.append(
            &chat.id,
            if n % 2 == 0 { "user" } else { "assistant" },
            &format!("older-{n} {}", "data ".repeat(500)),
            "complete",
        )
        .await
        .unwrap();
    }
    db.append(&chat.id, "user", "LATEST PROTECTED QUESTION", "complete")
        .await
        .unwrap();
    let settings = Settings {
        context_chars: 17000,
        compaction_keep_messages: 2,
        compaction_target_chars: 1000,
        ..Default::default()
    };
    (dir, db, chat.id, settings)
}
#[tokio::test]
async fn automatic_model_handoff_compacts_for_small_windows_and_restores_full_history_for_large_ones(
) {
    use prompt_router_core::{context::policy, providers::agents::AgentModel};
    let (_dir, db, id, legacy) = setup().await;
    for n in 0..12 {
        db.append(
            &id,
            if n % 2 == 0 { "assistant" } else { "user" },
            &format!("additional-{n} {}", "data ".repeat(500)),
            "complete",
        )
        .await
        .unwrap();
    }
    let original = db.detail(&id).await.unwrap().messages;
    let small = policy::apply(
        &legacy,
        "google",
        Some(&AgentModel {
            id: "small".into(),
            context_window_tokens: Some(8192),
            ..Default::default()
        }),
    );
    let provider = Summary::new();
    assert!(
        compact(&db, &id, &small, &provider, false, CancellationToken::new())
            .await
            .unwrap()
    );
    assert!(compaction::load(&db, &id).await.unwrap().checkpoint.covered > 0);
    let large = policy::apply(
        &legacy,
        "google",
        Some(&AgentModel {
            id: "large".into(),
            context_window_tokens: Some(1_000_000),
            ..Default::default()
        }),
    );
    let no_summary_needed = Summary::new();
    compact(
        &db,
        &id,
        &large,
        &no_summary_needed,
        false,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    let restored = compaction::load(&db, &id).await.unwrap();
    assert!(restored.checkpoint.summary.is_empty());
    assert_eq!(restored.tail.len(), original.len());
    assert!(no_summary_needed.prompts.lock().unwrap().is_empty());
    assert_eq!(
        db.detail(&id)
            .await
            .unwrap()
            .messages
            .iter()
            .map(|message| &message.content)
            .collect::<Vec<_>>(),
        original
            .iter()
            .map(|message| &message.content)
            .collect::<Vec<_>>()
    );
}
#[tokio::test]
async fn million_token_trigger_is_eighty_percent_and_normal_context_keeps_long_turns_intact() {
    use prompt_router_core::{context::policy, providers::agents::AgentModel};
    let (_dir, db, id, legacy) = setup().await;
    let settings = policy::apply(
        &legacy,
        "google",
        Some(&AgentModel {
            id: "large".into(),
            context_window_tokens: Some(1_000_000),
            ..Default::default()
        }),
    );
    let mut boundary = compaction::View {
        checkpoint: Default::default(),
        tail: vec![],
        tail_chars: 1,
        tail_tokens: 799_699,
    };
    assert!(!compaction::triggered(&boundary, &settings));
    boundary.tail_tokens += 1;
    assert!(compaction::triggered(&boundary, &settings));
    boundary.tail_tokens = 799_600;
    assert!(!compaction::triggered(&boundary, &settings));
    let mut with_memories = settings.clone();
    with_memories.context_overhead_tokens = 100;
    assert!(compaction::triggered(&boundary, &with_memories));
    let long = format!(
        "{} UNIQUE_MIDDLE_REFERENCE {}",
        "begin ".repeat(4000),
        "end ".repeat(4000)
    );
    db.append(&id, "user", &long, "complete").await.unwrap();
    let view = compaction::load(&db, &id).await.unwrap();
    assert_eq!(view.tail.last().unwrap().content, long);
    let prompt = context::build_tokens(&view.tail, &[], "", policy::input_budget(&settings), None);
    assert!(prompt.text.contains("UNIQUE_MIDDLE_REFERENCE"));
    assert_eq!(prompt.omitted_messages, 0);
    assert!(policy::tokens(&prompt.text) < policy::input_budget(&settings));
}
async fn compact(
    db: &Database,
    id: &str,
    settings: &Settings,
    provider: &dyn Provider,
    force: bool,
    cancel: CancellationToken,
) -> Result<bool> {
    let dir = tempfile::tempdir().unwrap();
    compaction::maintain(
        db,
        id,
        settings,
        provider,
        "openai",
        dir.path(),
        cancel,
        Arc::new(PermissionBroker::default()),
        force,
        Arc::new(|_| {}),
    )
    .await
}
#[tokio::test]
async fn automatic_compaction_preserves_originals_protects_recent_turns_and_reuses_checkpoint() {
    let (dir, db, id, settings) = setup().await;
    let provider = Summary::new();
    let originals = db.detail(&id).await.unwrap().messages;
    db.save_session(&id, "old-full-history", &originals.last().unwrap().id)
        .await
        .unwrap();
    assert!(compaction::triggered(
        &compaction::load(&db, &id).await.unwrap(),
        &settings
    ));
    assert!(compact(
        &db,
        &id,
        &settings,
        &provider,
        false,
        CancellationToken::new()
    )
    .await
    .unwrap());
    let view = compaction::load(&db, &id).await.unwrap();
    assert!(view.checkpoint.covered > 0);
    assert!(!compaction::triggered(&view, &settings));
    assert!(view.checkpoint.updated_at.is_some());
    assert_eq!(
        view.tail.last().unwrap().content,
        "LATEST PROTECTED QUESTION"
    );
    assert!(provider
        .prompts
        .lock()
        .unwrap()
        .iter()
        .all(|p| !p.contains("LATEST PROTECTED QUESTION")));
    assert!(db.session(&id).await.unwrap().is_none());
    let package = context::build_with_summary(
        &view.tail,
        &[],
        "Project instructions",
        settings.context_chars,
        Some(&view.checkpoint.summary),
    );
    assert!(package.text.contains("Fixture checkpoint"));
    assert!(package.text.contains("LATEST PROTECTED QUESTION"));
    assert!(package.text.contains("Project instructions"));
    assert_eq!(package.omitted_messages, 0);
    assert_eq!(
        db.detail(&id)
            .await
            .unwrap()
            .messages
            .iter()
            .map(|m| &m.content)
            .collect::<Vec<_>>(),
        originals.iter().map(|m| &m.content).collect::<Vec<_>>()
    );
    let calls = provider.prompts.lock().unwrap().len();
    assert!(!compact(
        &db,
        &id,
        &settings,
        &provider,
        false,
        CancellationToken::new()
    )
    .await
    .unwrap());
    assert_eq!(provider.prompts.lock().unwrap().len(), calls);
    db.close().await;
    let reopened = Database::open(&dir.path().join("test.db")).await.unwrap();
    assert_eq!(
        compaction::load(&reopened, &id)
            .await
            .unwrap()
            .checkpoint
            .summary,
        view.checkpoint.summary
    );
}

#[tokio::test]
async fn edited_source_invalidates_a_checkpoint_even_when_message_count_is_unchanged() {
    let (_dir, db, id, settings) = setup().await;
    compact(
        &db,
        &id,
        &settings,
        &Summary::new(),
        false,
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert!(compaction::load(&db, &id).await.unwrap().checkpoint.covered > 0);
    let mut first = db.detail(&id).await.unwrap().messages.remove(0);
    first.content = "Corrected fact replacing the summarized source".into();
    db.save_message(&first).await.unwrap();
    db.save_session(&id, "stale-session", &first.id)
        .await
        .unwrap();
    let current = compaction::load(&db, &id).await.unwrap();
    assert!(current.checkpoint.summary.is_empty());
    assert!(current
        .tail
        .iter()
        .any(|message| message.content == first.content));
    assert!(db.session(&id).await.unwrap().is_none());
    db.close().await;
}

struct SourceChangesDuringSummary {
    db: Database,
    message: prompt_router_core::core::models::Message,
}
#[async_trait::async_trait]
impl Provider for SourceChangesDuringSummary {
    async fn detect(&self) -> ProviderStatus {
        unreachable!()
    }
    async fn execute(
        &self,
        prompt: &str,
        session: Option<&str>,
        cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply> {
        let mut changed = self.message.clone();
        changed.content.push_str(" changed during provider work");
        self.db.save_message(&changed).await?;
        Summary::new()
            .execute(prompt, session, cwd, timeout, cancel, on_text)
            .await
    }
}
#[tokio::test]
async fn changed_history_cannot_be_blessed_by_a_summary_from_older_content() {
    let (_dir, db, id, settings) = setup().await;
    let provider = SourceChangesDuringSummary {
        db: db.clone(),
        message: db.detail(&id).await.unwrap().messages.remove(0),
    };
    let error = compact(
        &db,
        &id,
        &settings,
        &provider,
        false,
        CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "CONTEXT_CHANGED");
    assert!(compaction::load(&db, &id)
        .await
        .unwrap()
        .checkpoint
        .summary
        .is_empty());
    assert!(db.detail(&id).await.unwrap().messages[0]
        .content
        .ends_with("changed during provider work"));
    db.close().await;
}
#[tokio::test]
async fn disabled_compaction_makes_no_request_and_manual_compaction_is_explicit() {
    let (_dir, db, id, mut settings) = setup().await;
    settings.compaction_enabled = false;
    let provider = Summary::new();
    assert!(!compact(
        &db,
        &id,
        &settings,
        &provider,
        false,
        CancellationToken::new()
    )
    .await
    .unwrap());
    assert!(provider.prompts.lock().unwrap().is_empty());
    assert!(compact(
        &db,
        &id,
        &settings,
        &provider,
        true,
        CancellationToken::new()
    )
    .await
    .unwrap());
}
#[tokio::test]
async fn failed_or_cancelled_summary_never_replaces_checkpoint_or_retries() {
    let (_dir, db, id, settings) = setup().await;
    let good = Summary::new();
    compact(&db, &id, &settings, &good, true, CancellationToken::new())
        .await
        .unwrap();
    // Add enough older turns so a second checkpoint is possible.
    for _ in 0..4 {
        db.append(&id, "user", &"new context ".repeat(500), "complete")
            .await
            .unwrap();
    }
    let previous = compaction::load(&db, &id).await.unwrap().checkpoint.summary;
    let bad = Summary {
        fail: true,
        ..Summary::new()
    };
    assert!(
        compact(&db, &id, &settings, &bad, true, CancellationToken::new())
            .await
            .is_err()
    );
    assert_eq!(bad.prompts.lock().unwrap().len(), 1);
    assert_eq!(
        compaction::load(&db, &id).await.unwrap().checkpoint.summary,
        previous
    );
    let cancelled = Summary {
        cancel_after: true,
        ..Summary::new()
    };
    let error = compact(
        &db,
        &id,
        &settings,
        &cancelled,
        true,
        CancellationToken::new(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "CANCELLED");
    assert_eq!(
        compaction::load(&db, &id).await.unwrap().checkpoint.summary,
        previous
    );
}
#[tokio::test]
async fn schema_three_upgrade_preserves_accounts_and_history_and_creates_checkpoint_table() {
    let (dir, db, id, _) = setup().await;
    let count = db.detail(&id).await.unwrap().messages.len();
    db.close().await;
    {
        let connection = rusqlite::Connection::open(dir.path().join("test.db")).unwrap();
        connection
            .execute_batch("DROP TABLE conversation_compactions; PRAGMA user_version=3;")
            .unwrap();
    }
    let db = Database::open(&dir.path().join("test.db")).await.unwrap();
    assert_eq!(db.detail(&id).await.unwrap().messages.len(), count);
    assert_eq!(
        prompt_router_core::providers::accounts::list(&db)
            .await
            .unwrap()
            .len(),
        3
    );
    assert!(compaction::load(&db, &id)
        .await
        .unwrap()
        .checkpoint
        .summary
        .is_empty());
    assert!(std::fs::read_dir(dir.path()).unwrap().flatten().any(|p| p
        .file_name()
        .to_string_lossy()
        .starts_with("router-before-core-upgrade-")));
}

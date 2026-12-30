use super::*;
use serde_json::json;
use std::collections::VecDeque;

struct Fake {
    db: Database,
    label: &'static str,
    replies: Mutex<VecDeque<&'static str>>,
    calls: Arc<Mutex<Vec<(String, String, String)>>>,
}
#[async_trait::async_trait]
impl Provider for Fake {
    async fn detect(&self) -> ProviderStatus {
        panic!("No runtime metadata probe should be needed")
    }
    async fn execute(
        &self,
        prompt: &str,
        _: Option<&str>,
        _: &Path,
        _: Duration,
        cancel: CancellationToken,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply> {
        if cancel.is_cancelled() {
            return Err(AppError::new("CANCELLED", "Stopped"));
        }
        let account = accounts::current("api")
            .or_else(|| accounts::current("openai"))
            .expect("A direct account must scope every stage");
        self.calls
            .lock()
            .unwrap()
            .push((self.label.into(), account.id, prompt.into()));
        let answer = self
            .replies
            .lock()
            .unwrap()
            .pop_front()
            .expect("Unexpected extra inference call");
        if answer == "CHANGE_PROFILE" {
            let mut profile = list(&self.db).await.unwrap().remove(0);
            profile.executor = profile.orchestrator.clone();
            save(&self.db, vec![profile]).await.unwrap();
        }
        if answer == "CHANGE_ENDPOINT" {
            let mut config = super::super::api::config(&self.db).await.unwrap();
            config.connections[1].url = "http://localhost:1236/v1/chat/completions".into();
            super::super::api::save(&self.db, &serde_json::to_string(&config).unwrap())
                .await
                .unwrap();
        }
        if answer == "RECONNECT_EXECUTOR" {
            self.db.call(|c| {
                assert_eq!(c.execute(
                    "UPDATE provider_accounts SET epoch=epoch+1 WHERE provider='openai' AND id='default'",
                    [],
                )?, 1);
                Ok(())
            }).await.unwrap();
        }
        if answer == "DISABLE_EXECUTOR" {
            let profile = list(&self.db).await.unwrap().remove(0);
            let mut config = super::super::api::config(&self.db).await.unwrap();
            config
                .connections
                .iter_mut()
                .find(|row| row.id == profile.executor.account_id)
                .unwrap()
                .enabled = false;
            super::super::api::save(&self.db, &serde_json::to_string(&config).unwrap())
                .await
                .unwrap();
        }
        if answer == "FAIL" {
            return Err(AppError::new("API_ERROR", "Fixture error"));
        }
        if answer == "STALL" {
            on_text("Partial executor draft".into());
            cancel.cancelled().await;
            return Err(AppError::new("CANCELLED", "Stopped"));
        }
        on_text(answer.into());
        Ok(ProviderReply {
            content: answer.into(),
            usage: Some(json!({"input_tokens":10,"output_tokens":20})),
            ..Default::default()
        })
    }
}
async fn setup() -> (tempfile::TempDir, AppState, Profile) {
    let temp = tempfile::tempdir().unwrap();
    let db = Database::open(&temp.path().join("app.db")).await.unwrap();
    let planner = uuid::Uuid::new_v4().to_string();
    let executor = uuid::Uuid::new_v4().to_string();
    super::super::api::save(&db,&json!({"schemaVersion":1,"connections":[
        {"id":planner,"name":"Planner account","format":"openai-chat","url":"http://localhost:1234/v1/chat/completions","models":[{"id":"planner-model","contextWindow":32768}]},
        {"id":executor,"name":"Executor account","format":"openai-chat","url":"http://localhost:1235/v1/chat/completions","models":[{"id":"executor-model","contextWindow":65536}]}
    ]}).to_string()).await.unwrap();
    let profile = Profile {
        id: uuid::Uuid::new_v4().to_string(),
        name: "My team".into(),
        enabled: true,
        orchestrator: Target {
            provider: "api".into(),
            account_id: planner,
            model_id: "planner-model".into(),
            reasoning_effort: None,
        },
        executor: Target {
            provider: "api".into(),
            account_id: executor,
            model_id: "executor-model".into(),
            reasoning_effort: None,
        },
    };
    save(&db, vec![profile.clone()]).await.unwrap();
    (temp, AppState::new(db), profile)
}
fn fakes(
    state: &AppState,
    planner: &[&'static str],
    executor: &[&'static str],
) -> Arc<Mutex<Vec<(String, String, String)>>> {
    let calls = Arc::new(Mutex::new(vec![]));
    state.test_providers.lock().unwrap().extend([
        Box::new(Fake {
            db: state.db.clone(),
            label: "planner",
            replies: Mutex::new(planner.iter().copied().collect()),
            calls: calls.clone(),
        }) as Box<dyn Provider>,
        Box::new(Fake {
            db: state.db.clone(),
            label: "executor",
            replies: Mutex::new(executor.iter().copied().collect()),
            calls: calls.clone(),
        }) as Box<dyn Provider>,
    ]);
    calls
}
async fn chat(
    state: &AppState,
    profile: &Profile,
) -> (
    String,
    Vec<crate::core::models::Message>,
    Arc<Mutex<Vec<crate::core::models::ExecutionEvent>>>,
) {
    chat_in(state, profile, "chat").await
}
async fn chat_in(
    state: &AppState,
    profile: &Profile,
    workspace: &str,
) -> (
    String,
    Vec<crate::core::models::Message>,
    Arc<Mutex<Vec<crate::core::models::ExecutionEvent>>>,
) {
    let conversation = state
        .db
        .create_scoped_conversation(None, workspace, None)
        .await
        .unwrap();
    state
        .db
        .append(&conversation.id, "user", "Earlier context", "complete")
        .await
        .unwrap();
    let input=serde_json::from_value(json!({"conversationId":conversation.id,"mode":"orchestrator","accountId":profile.id,"modelId":profile.executor.model_id,"content":"Complete the task","workspace":workspace})).unwrap();
    let events = Arc::new(Mutex::new(vec![]));
    let copy = events.clone();
    let emit: crate::core::chat::Emit = Arc::new(move |event| copy.lock().unwrap().push(event));
    let (_tx, rx) = tokio::sync::mpsc::channel(1);
    tokio::time::timeout(
        Duration::from_secs(10),
        crate::core::chat::run(
            state,
            input,
            "orchestrator-fixture",
            emit.clone(),
            CancellationToken::new(),
            rx,
            Arc::new(Mutex::new(emit)),
        ),
    )
    .await
    .unwrap();
    let messages = state.db.detail(&conversation.id).await.unwrap().messages;
    (conversation.id, messages, events)
}
#[tokio::test]
async fn named_profiles_persist_and_invalid_changes_are_atomic_and_manual_only() {
    let (_root, state, profile) = setup().await;
    let before = list(&state.db).await.unwrap();
    assert_eq!(before[0].name, "My team");
    let mut second = profile.clone();
    second.id = uuid::Uuid::new_v4().to_string();
    second.name = "Second team".into();
    save(&state.db, vec![profile.clone(), second.clone()])
        .await
        .unwrap();
    assert_eq!(accounts(&state.db).await.unwrap().len(), 2);
    second.name = "  MY TEAM  ".into();
    assert!(save(&state.db, vec![profile.clone(), second])
        .await
        .is_err());
    assert_eq!(list(&state.db).await.unwrap().len(), 2);
    let mut invalid = profile.clone();
    invalid.executor.provider = "orchestrator".into();
    assert!(save(&state.db, vec![invalid]).await.is_err());
    assert!(crate::routing::automatic::rank(
        "hello",
        None,
        &super::super::accounts::list(&state.db).await.unwrap(),
        &Default::default(),
        0
    )
    .is_empty());
    let mut disabled = profile;
    disabled.enabled = false;
    save(&state.db, vec![disabled.clone()]).await.unwrap();
    assert!(resolve(&state.db, Some(&disabled.id)).await.is_err());
    state.db.close().await;
}
#[tokio::test]
async fn real_chat_plans_executes_reviews_and_revises_with_exact_scoped_accounts() {
    let (_root, state, profile) = setup().await;
    let calls = fakes(
        &state,
        &[
            "Execution plan",
            r#"{"approved":false,"feedback":"Fix the missing step"}"#,
            r#"{"approved":true,"feedback":""}"#,
        ],
        &["First draft", "Final corrected answer"],
    );
    let (_id, messages, events) = chat(&state, &profile).await;
    let last = messages.last().unwrap();
    assert_eq!(
        last.status,
        "complete",
        "{:?}",
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event.kind == "error")
            .map(|e| &e.data)
            .collect::<Vec<_>>()
    );
    assert_eq!(last.content, "Final corrected answer");
    assert_eq!(last.model_id.as_deref(), Some("executor-model"));
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 5);
    assert!(calls[0].2.contains("Earlier context"));
    assert!(calls[1].2.contains("Execution plan"));
    assert!(calls[3].2.contains("Fix the missing step"));
    for (role, id, _) in calls.iter() {
        assert_eq!(
            id,
            if role == "planner" {
                &profile.orchestrator.account_id
            } else {
                &profile.executor.account_id
            }
        );
    }
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|event| event.kind == "progress"
            && event.data["text"]
                .as_str()
                .unwrap_or_default()
                .contains("reviewing")));
    let counts = state
        .db
        .call(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*) FROM execution_logs WHERE provider='api' AND outcome='complete'",
                [],
                |r| r.get::<_, i64>(0),
            )?)
        })
        .await
        .unwrap();
    assert_eq!(counts, 5);
    state.db.close().await;
}
#[tokio::test]
async fn review_limits_and_malformed_reviews_preserve_drafts_without_false_completion() {
    let rejected = r#"{"approved":false,"feedback":"Missing requirement"}"#;
    for (reviews, attempts) in [
        (vec!["Plan", rejected, rejected, rejected], 3),
        (vec!["Plan", "not valid JSON"], 1),
    ] {
        let (_root, state, profile) = setup().await;
        let calls = fakes(
            &state,
            &reviews,
            &vec!["Preserved executor draft"; attempts],
        );
        let (_id, messages, _events) = chat(&state, &profile).await;
        let last = messages.last().unwrap();
        assert_eq!(last.status, "error");
        assert_eq!(last.content, "Preserved executor draft");
        assert_eq!(calls.lock().unwrap().len(), 1 + 2 * attempts);
        state.db.close().await;
    }
}
#[tokio::test]
async fn legacy_settings_cannot_override_workspace_review() {
    let (_root, state, profile) = setup().await;
    let mut legacy = json!([profile]);
    legacy[0]["review"] = json!(false);
    legacy[0]["maxRevisions"] = json!(0);
    state
        .db
        .call(move |c| {
            c.execute(
                "UPDATE application_settings SET value=? WHERE id=?",
                params![legacy.to_string(), KEY],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    let restored = list(&state.db).await.unwrap().remove(0);
    assert_eq!(json!(restored), json!(profile));
    let calls = fakes(
        &state,
        &["Plan", r#"{"approved":true,"feedback":""}"#],
        &["Answer"],
    );
    let (_, messages, _) = chat(&state, &restored).await;
    assert_eq!(messages.last().unwrap().status, "complete");
    assert_eq!(calls.lock().unwrap().len(), 3);
    state.db.close().await;
}
#[tokio::test]
async fn code_uses_workspace_review_and_missing_models_never_substitute() {
    let (_root, state, mut profile) = setup().await;
    let calls = fakes(&state, &["Plan"], &["Executed"]);
    let (_, messages, _) = chat_in(&state, &profile, "code").await;
    assert_eq!(messages.last().unwrap().status, "complete");
    assert_eq!(messages.last().unwrap().content, "Executed");
    assert_eq!(calls.lock().unwrap().len(), 2);
    profile.executor.model_id = "not-the-selected-model".into();
    save(&state.db, vec![profile.clone()]).await.unwrap();
    assert!(resolve(&state.db, Some(&profile.id)).await.is_err());
    let (_, _, events) = chat(&state, &profile).await;
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|event| event.kind == "error"));
    assert_eq!(calls.lock().unwrap().len(), 2);
    state.db.close().await;
}
#[tokio::test]
async fn active_quota_and_cancellation_block_inference_before_disclosure() {
    let (_root, state, profile) = setup().await;
    let mut rows = accounts::list_direct(&state.db).await.unwrap();
    let settings = state.db.settings().await.unwrap();
    let executor = rows
        .iter_mut()
        .find(|row| row.id == profile.executor.account_id)
        .unwrap();
    executor.usage.windows.push(accounts::UsageWindow {
        id: "weekly".into(),
        label: "Weekly".into(),
        used_percent: 100.0,
        remaining_percent: 0.0,
        resets_at: Some(i64::MAX),
        group_name: None,
    });
    assert_eq!(
        destination(&rows, &profile.executor, &settings)
            .err()
            .unwrap()
            .code,
        "ORCHESTRATOR_QUOTA"
    );
    assert!(destination(&rows, &profile.orchestrator, &settings).is_ok());
    let executor = rows
        .iter_mut()
        .find(|row| row.id == profile.executor.account_id)
        .unwrap();
    executor.usage.windows[0].resets_at = Some(1);
    assert!(destination(&rows, &profile.executor, &settings).is_ok());
    state.db.close().await;
}

#[tokio::test]
async fn planner_failure_and_cancellation_do_not_start_the_executor() {
    for cancelled in [false, true] {
        let (_root, state, profile) = setup().await;
        let calls = fakes(&state, &["FAIL"], &[]);
        let account = resolve(&state.db, Some(&profile.id)).await.unwrap();
        accounts::within(account, async {
            let adapter = adapter(&state, Some("executor-model"), None, Some("chat"))
                .await
                .unwrap();
            let token = CancellationToken::new();
            if cancelled {
                token.cancel();
            }
            assert!(adapter
                .stream(
                    "Task",
                    None,
                    Path::new("."),
                    Duration::from_secs(5),
                    token,
                    Arc::new(|_| {})
                )
                .await
                .is_err());
        })
        .await;
        assert_eq!(calls.lock().unwrap().len(), usize::from(!cancelled));
        assert!(calls
            .lock()
            .unwrap()
            .iter()
            .all(|(role, _, _)| role == "planner"));
        state.db.close().await;
    }
}

#[tokio::test]
async fn destination_changes_require_renewed_approval_before_executor_dispatch() {
    for change in ["CHANGE_ENDPOINT", "CHANGE_PROFILE"] {
        let (_root, state, profile) = setup().await;
        let calls = fakes(&state, &[change], &["Should never be sent"]);
        let (_, messages, _) = chat(&state, &profile).await;
        assert_eq!(messages.last().unwrap().status, "error");
        let calls = calls.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].0, "planner");
        assert_eq!(calls[0].1, profile.orchestrator.account_id);
        drop(calls);
        state.db.close().await;
    }
}

#[tokio::test]
async fn reconnecting_a_native_slot_during_planning_stops_before_executor_inference() {
    let (_root, state, mut profile) = setup().await;
    let mut executor = accounts::list_direct(&state.db)
        .await
        .unwrap()
        .into_iter()
        .find(|row| row.id == profile.executor.account_id)
        .unwrap();
    executor.provider = "openai".into();
    executor.id = "default".into();
    let snapshot = serde_json::to_string(&executor).unwrap();
    state
        .db
        .call(move |c| {
            assert_eq!(c.execute(
            "UPDATE provider_accounts SET snapshot=? WHERE provider='openai' AND id='default'",
            [snapshot],
        )?, 1);
            Ok(())
        })
        .await
        .unwrap();
    profile.executor.provider = executor.provider;
    profile.executor.account_id = executor.id;
    save(&state.db, vec![profile.clone()]).await.unwrap();

    let calls = fakes(&state, &["RECONNECT_EXECUTOR"], &["Must never be sent"]);
    let (_, messages, _) = chat_in(&state, &profile, "code").await;
    let last = messages.last().unwrap();
    assert_eq!(
        last.error_code.as_deref(),
        Some("ORCHESTRATOR_RECIPIENT_CHANGED")
    );
    assert_eq!(calls.lock().unwrap().len(), 1);
    state.db.close().await;
}

#[tokio::test]
async fn an_account_disabled_during_planning_stops_before_executor_inference() {
    let (_root, state, profile) = setup().await;
    let calls = fakes(&state, &["DISABLE_EXECUTOR"], &[]);
    let (_, messages, events) = chat(&state, &profile).await;
    assert_eq!(messages.last().unwrap().status, "error");
    assert_eq!(calls.lock().unwrap().len(), 1);
    assert!(events
        .lock()
        .unwrap()
        .iter()
        .any(|event| event.kind == "error"
            && event.data["error"]
                .as_str()
                .unwrap_or_default()
                .contains("disabled")));
    state.db.close().await;
}

#[tokio::test]
async fn compaction_scope_uses_the_executor_without_planning_or_reviewing() {
    let (_root, state, profile) = setup().await;
    let calls = fakes(&state, &[], &["Compact checkpoint"]);
    let account = resolve(&state.db, Some(&profile.id)).await.unwrap();
    accounts::within(account, async {
        let adapter = adapter(&state, Some("executor-model"), None, Some("chat"))
            .await
            .unwrap();
        let result = crate::core::skills::without_native_tools(adapter.stream(
            "Summarize prior turns",
            None,
            Path::new("."),
            Duration::from_secs(5),
            CancellationToken::new(),
            Arc::new(|_| {}),
        ))
        .await
        .unwrap();
        assert_eq!(result.content, "Compact checkpoint");
    })
    .await;
    assert_eq!(calls.lock().unwrap().len(), 1);
    assert_eq!(calls.lock().unwrap()[0].0, "executor");
    state.db.close().await;
}

#[tokio::test]
async fn aborted_stages_close_their_account_logs_and_preserve_streamed_drafts() {
    let (_root, state, profile) = setup().await;
    fakes(&state, &["Plan"], &["STALL"]);
    let account = resolve(&state.db, Some(&profile.id)).await.unwrap();
    let adapter = accounts::within(
        account.clone(),
        adapter(&state, Some("executor-model"), None, Some("chat")),
    )
    .await
    .unwrap();
    let started = Arc::new(tokio::sync::Notify::new());
    let notice = started.clone();
    let work = tokio::spawn(accounts::within(account, async move {
        adapter
            .stream(
                "Task",
                None,
                Path::new("."),
                Duration::from_secs(5),
                CancellationToken::new(),
                Arc::new(move |event| {
                    if let AgentEvent::TextSnapshot { text } = event {
                        if text == "Partial executor draft" {
                            notice.notify_one();
                        }
                    }
                }),
            )
            .await
    }));
    tokio::time::timeout(Duration::from_secs(5), started.notified())
        .await
        .unwrap();
    work.abort();
    let _ = work.await;
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let running = state
                .db
                .call(|c| {
                    Ok(c.query_row(
                        "SELECT COUNT(*) FROM execution_logs WHERE outcome='running'",
                        [],
                        |r| r.get::<_, i64>(0),
                    )?)
                })
                .await
                .unwrap();
            if running == 0 {
                break;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    state.db.close().await;
}

#[tokio::test]
async fn real_http_adapters_keep_planner_and_executor_models_credentials_and_usage_separate() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (_root, state, profile) = setup().await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let mut config = super::super::api::config(&state.db).await.unwrap();
    for row in &mut config.connections {
        let role = if row.id == profile.orchestrator.account_id {
            "planner"
        } else {
            "executor"
        };
        row.url = format!("http://{address}/{role}");
        #[cfg(windows)]
        {
            row.api_key = format!("fixture-{role}-key");
        }
    }
    super::super::api::save(&state.db, &serde_json::to_string(&config).unwrap())
        .await
        .unwrap();
    let server = tokio::spawn(async move {
        let mut recipients = Vec::new();
        for (role, answer) in [
            ("planner", "Plan"),
            ("executor", "First draft"),
            (
                "planner",
                r#"{"approved":false,"feedback":"Include the correction"}"#,
            ),
            ("executor", "Corrected live fixture answer"),
            ("planner", r#"{"approved":true,"feedback":""}"#),
        ] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut bytes = vec![];
            let mut chunk = [0; 4096];
            loop {
                let n = socket.read(&mut chunk).await.unwrap();
                assert!(n > 0);
                bytes.extend_from_slice(&chunk[..n]);
                if let Some(end) = bytes.windows(4).position(|p| p == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&bytes[..end]).to_ascii_lowercase();
                    let count = headers
                        .lines()
                        .find_map(|line| {
                            line.strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap();
                    if bytes.len() >= end + 4 + count {
                        assert!(headers.starts_with(&format!("post /{role} ")));
                        #[cfg(windows)]
                        assert!(
                            headers.contains(&format!("authorization: bearer fixture-{role}-key"))
                        );
                        let body: serde_json::Value =
                            serde_json::from_slice(&bytes[end + 4..]).unwrap();
                        assert_eq!(body["model"], format!("{role}-model"));
                        assert!(body.to_string().contains("Earlier context"));
                        recipients.push(role);
                        break;
                    }
                }
                assert!(bytes.len() < 200_000);
            }
            let body=json!({"choices":[{"message":{"content":answer},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5}}).to_string();
            socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
        }
        recipients
    });
    let (_, messages, events) = chat(&state, &profile).await;
    assert_eq!(
        messages.last().unwrap().status,
        "complete",
        "{:?}",
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event.kind == "error")
            .map(|e| &e.data)
            .collect::<Vec<_>>()
    );
    assert_eq!(
        messages.last().unwrap().content,
        "Corrected live fixture answer"
    );
    let recipients = tokio::time::timeout(Duration::from_secs(5), server)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        recipients,
        ["planner", "executor", "planner", "executor", "planner"]
    );
    let (logs, input, output) = state
        .db
        .call(|c| {
            Ok(c.query_row(
                "SELECT COUNT(*), SUM(json_extract(token_usage,'$.input_tokens')),
                    SUM(json_extract(token_usage,'$.output_tokens'))
             FROM execution_logs WHERE provider='api' AND outcome='complete'",
                [],
                |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                },
            )?)
        })
        .await
        .unwrap();
    assert_eq!((logs, input, output), (5, 50, 25));
    println!("Loopback API calls={logs} recipients={recipients:?} input_tokens={input} output_tokens={output} billed_calls=0");
    state.db.close().await;
}

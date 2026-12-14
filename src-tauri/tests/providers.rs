#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    core::errors::Result,
    execution::runner,
    providers::{self, codex, Provider},
};
use std::{path::PathBuf, time::Duration};
use tokio_util::sync::CancellationToken;
#[tokio::test]
async fn chat_model_override_reaches_the_native_cli_without_changing_default() {
    use prompt_router_core::{
        database::Database,
        providers::agents::{self, AgentConnection, AgentModel, NativeAgent},
    };
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("chat-model.db"))
        .await
        .unwrap();
    let binary = dir.path().join("claude.exe");
    std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
    let mut config = AgentConnection::empty("claude");
    config.binary_path = Some(binary);
    config.models = ["fixture-model", "new-family"]
        .map(|id| AgentModel {
            context_window_tokens: None,
            id: id.into(),
            name: id.into(),
            reasoning_efforts: vec!["low".into(), "high".into()],
            recommended_effort: None,
        })
        .into();
    config.model = Some("fixture-model".into());
    agents::save(&db, &config).await.unwrap();
    let adapter = NativeAgent::for_chat(
        &db,
        "claude",
        Some("new-family"),
        Some("high"),
        Default::default(),
    )
    .await
    .unwrap();
    let reply = adapter
        .execute(
            "selected fixture prompt",
            None,
            dir.path(),
            Duration::from_secs(10),
            CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await
        .unwrap();
    assert_eq!(reply.model.as_deref(), Some("new-family"));
    assert_eq!(
        agents::connection(&db, "claude")
            .await
            .unwrap()
            .model
            .as_deref(),
        Some("fixture-model")
    );
}
#[tokio::test]
async fn codex_model_discovery_follows_all_pages_without_sending_inference() {
    let binary = PathBuf::from(env!("CARGO_BIN_EXE_process-fixture"));
    let dir = tempfile::tempdir().unwrap();
    let (models, current) = providers::metadata::codex_models(&binary, dir.path())
        .await
        .unwrap();
    assert_eq!(
        models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["fixture-model", "hidden-fixture"]
    );
    assert_eq!(current.as_deref(), Some("fixture-model"));
}
#[test]
fn unsupported_connections_never_claim_live_inference() {
    for p in ["google", "claude"] {
        let status = providers::external(p);
        assert_eq!(status.state, "external");
        assert!(!status.eligible);
        assert!(!status.installed);
    }
}
#[test]
fn command_contract_keeps_prompt_off_the_command_line() {
    let args = codex::arguments(None, None, None);
    assert_eq!(args.last().map(String::as_str), Some("-"));
    assert!(args.contains(&"--ignore-user-config".into()));
    assert!(args.contains(&"features.shell_tool=false".into()));
}
#[test]
fn environment_excludes_secrets_and_configuration_injection() {
    for (key, _) in runner::environment() {
        let k = key.to_string_lossy().to_uppercase();
        assert!(![
            "OPENAI_API_KEY",
            "GEMINI_API_KEY",
            "GOOGLE_APPLICATION_CREDENTIALS",
            "NODE_OPTIONS",
            "CODEX_HOME"
        ]
        .contains(&k.as_str()));
    }
}
#[cfg(windows)]
#[tokio::test]
async fn job_object_terminates_the_controlled_descendant() {
    use std::sync::atomic::{AtomicU32, Ordering};
    let fixture = PathBuf::from(env!("CARGO_BIN_EXE_process-fixture"));
    let dir = tempfile::tempdir().unwrap();
    let descendant = AtomicU32::new(0);
    let result = runner::run(
        &fixture,
        &["tree".into()],
        dir.path(),
        "",
        Duration::from_millis(500),
        CancellationToken::new(),
        |line| {
            descendant.store(line.parse().unwrap(), Ordering::SeqCst);
            Ok(())
        },
    )
    .await;
    assert_eq!(result.unwrap_err().code, "TIMEOUT");
    let pid = descendant.load(Ordering::SeqCst);
    assert!(pid > 0);
    for _ in 0..50 {
        let active = unsafe {
            use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::*};
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                false
            } else {
                let mut status = 0;
                let queried = GetExitCodeProcess(handle, &mut status) != 0;
                CloseHandle(handle);
                queried && status == 259
            }
        };
        if !active {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("Controlled descendant survived its job object's close");
}
// Controlled process double: these tests execute this repository's fixture binary, never an AI model.
#[tokio::test]
async fn process_timeout_and_cancel() {
    let fixture = PathBuf::from(env!("CARGO_BIN_EXE_process-fixture"));
    let dir = tempfile::tempdir().unwrap();
    let args = vec!["wait".into()];
    let timeout = runner::run(
        &fixture,
        &args,
        dir.path(),
        "",
        Duration::from_millis(100),
        CancellationToken::new(),
        |_| Ok(()),
    )
    .await;
    assert_eq!(timeout.unwrap_err().code, "TIMEOUT");
    let token = CancellationToken::new();
    let cancel = token.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        cancel.cancel();
    });
    let result = runner::run(
        &fixture,
        &args,
        dir.path(),
        "",
        Duration::from_secs(5),
        token,
        |_| Ok(()),
    )
    .await;
    assert_eq!(result.unwrap_err().code, "CANCELLED");
}
#[tokio::test]
async fn process_arguments_are_literal_and_stderr_is_separate() -> Result<()> {
    let fixture = PathBuf::from(env!("CARGO_BIN_EXE_process-fixture"));
    let dir = tempfile::tempdir()?;
    let malicious = "x; $(whoami) & echo owned";
    let result = runner::run(
        &fixture,
        &["args".into(), malicious.into()],
        dir.path(),
        "",
        Duration::from_secs(5),
        CancellationToken::new(),
        |_| Ok(()),
    )
    .await?;
    assert_eq!(
        serde_json::from_str::<Vec<String>>(&result.stdout).unwrap(),
        vec![malicious]
    );
    assert!(!result.stderr.is_empty());
    Ok(())
}
#[tokio::test]
async fn unterminated_stdout_is_bounded_and_stderr_is_drained() {
    let fixture = PathBuf::from(env!("CARGO_BIN_EXE_process-fixture"));
    let dir = tempfile::tempdir().unwrap();
    let result = runner::run(
        &fixture,
        &["flood".into()],
        dir.path(),
        "",
        Duration::from_secs(5),
        CancellationToken::new(),
        |_| Ok(()),
    )
    .await;
    assert_eq!(result.unwrap_err().code, "OUTPUT_LIMIT");
}
#[tokio::test]
async fn acp_subprocess_negotiates_and_requires_explicit_permission() {
    use prompt_router_core::transport::acp::*;
    use std::sync::Arc;
    let fixture = PathBuf::from(env!("CARGO_BIN_EXE_process-fixture"));
    let dir = tempfile::tempdir().unwrap();
    let mut client = AcpClient::spawn(&fixture, &["acp".into()], dir.path()).unwrap();
    client.initialize(CancellationToken::new()).await.unwrap();
    let broker = Arc::new(PermissionBroker::default());
    let controller = broker.clone();
    let text = Arc::new(std::sync::Mutex::new(String::new()));
    let output = text.clone();
    let events = Arc::new(move |event| match event {
        AgentEvent::Permission { request } => {
            assert_eq!(request.options.len(), 1);
            controller.respond(&request.ticket, Some("once")).unwrap();
        }
        AgentEvent::Text { delta } => output.lock().unwrap().push_str(&delta),
        _ => {}
    });
    let result=client.request("session/prompt",serde_json::json!({"sessionId":"controlled-fixture","prompt":[{"type":"text","text":"test"}]}),events,broker,CancellationToken::new(),Duration::from_secs(5)).await.unwrap();
    assert_eq!(result["stopReason"], "end_turn");
    assert!(text.lock().unwrap().contains("Recorded local fixture"));
}
#[tokio::test]
async fn native_account_adapters_use_the_expected_protocol_and_preserve_tool_approval() {
    use prompt_router_core::{
        database::Database,
        providers::agents::{self, NativeAgent},
        transport::acp::*,
    };
    use std::sync::{Arc, Mutex};
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("agents.db")).await.unwrap();
    for (id, name) in [("google", "agy.exe"), ("claude", "claude.exe")] {
        let binary = dir.path().join(name);
        std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
        let mut config = agents::AgentConnection::empty(id);
        config.binary_path = Some(binary);
        agents::save(&db, &config).await.unwrap();
        let inspected = agents::inspect(&db, id).await.unwrap();
        assert!(inspected.eligible, "{}", inspected.detail);
        let broker = Arc::new(PermissionBroker::default());
        let controller = broker.clone();
        let approvals = Arc::new(Mutex::new(0));
        let observed = approvals.clone();
        let adapter = NativeAgent::configured(&db, id, broker).await.unwrap();
        let text = Arc::new(Mutex::new(String::new()));
        let collected = text.clone();
        let reply = adapter
            .stream(
                "fixture prompt",
                None,
                dir.path(),
                Duration::from_secs(10),
                CancellationToken::new(),
                Arc::new(move |event| match event {
                    AgentEvent::Text { delta } => collected.lock().unwrap().push_str(&delta),
                    AgentEvent::Permission { request } => {
                        *observed.lock().unwrap() += 1;
                        controller.respond(&request.ticket, Some("once")).unwrap();
                    }
                    _ => {}
                }),
            )
            .await
            .unwrap();
        assert_eq!(*text.lock().unwrap(), reply.content);
        assert!(!reply.content.is_empty());
        assert_eq!(
            *approvals.lock().unwrap(),
            if id == "google" { 1 } else { 0 }
        );
    }
}
#[tokio::test]
#[ignore = "Uses the signed-in Antigravity account allowance; run explicitly"]
async fn live_antigravity_account_reply() {
    use prompt_router_core::{
        database::Database,
        providers::agents::{self, NativeAgent},
    };
    let dir = tempfile::tempdir().unwrap();
    let db = Database::open(&dir.path().join("live.db")).await.unwrap();
    let status = agents::inspect(&db, "google").await.unwrap();
    assert!(status.eligible, "{}", status.detail);
    let adapter = NativeAgent::configured(&db, "google", Default::default())
        .await
        .unwrap();
    let nonce = format!("ROUTER_OK_{}", &uuid::Uuid::new_v4().to_string()[..8]);
    let reply = adapter
        .execute(
            &format!("Reply with exactly this text, without formatting or tools: {nonce}"),
            None,
            dir.path(),
            Duration::from_secs(120),
            CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await
        .unwrap();
    assert_eq!(reply.content.trim(), nonce);
    println!(
        "{}",
        serde_json::json!({"liveAntigravity":"passed","model":reply.model,"availableModels":status.models.len()})
    );
}
#[tokio::test]
#[ignore = "Consumes authorized ChatGPT quota; run explicitly with --ignored"]
async fn live_codex_native_session_continuity() {
    let Some(_) = runner::codex_binary() else {
        panic!("Install the official Codex runtime first.")
    };
    let adapter = codex::Codex::default();
    assert!(adapter.detect().await.eligible);
    let dir = tempfile::tempdir().unwrap();
    let nonce = format!("CERULEAN_{}", &uuid::Uuid::new_v4().to_string()[..8]);
    let first = adapter
        .execute(
            &format!("Remember the code {nonce}. Reply with the code only."),
            None,
            dir.path(),
            Duration::from_secs(120),
            CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await
        .unwrap();
    assert_eq!(first.content.trim(), nonce);
    let session = first.session.unwrap();
    let second = adapter
        .execute(
            "What code did I give you? Reply with only the code.",
            Some(&session),
            dir.path(),
            Duration::from_secs(120),
            CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await
        .unwrap();
    assert_eq!(second.content.trim(), nonce);
}

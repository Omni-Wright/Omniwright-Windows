#![cfg(feature = "developer-tools")]
use prompt_router_core::{context::policy, transport::acp::AcpClient};
use std::{sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;
#[tokio::test]
async fn million_token_history_crosses_native_acp_without_inference_and_keeps_request_bounds() {
    let temp = tempfile::tempdir().unwrap();
    let mut client = AcpClient::spawn(
        std::path::Path::new(env!("CARGO_BIN_EXE_process-fixture")),
        &["acp".into()],
        temp.path(),
    )
    .unwrap();
    client.initialize(CancellationToken::new()).await.unwrap();
    let text = format!("{}UNIQUE_MILLION_CONTEXT_END", "context ".repeat(1_000_000));
    let tokens = policy::tokens(&text);
    assert!((1_000_000..1_010_000).contains(&tokens));
    let bytes = text.len();
    let reply = client
        .request(
            "fixture/echo_context",
            serde_json::json!({"text":text}),
            Arc::new(|_| {}),
            Arc::default(),
            CancellationToken::new(),
            Duration::from_secs(30),
        )
        .await
        .unwrap();
    assert_eq!(reply["bytes"].as_u64(), Some(bytes as u64));
    assert_eq!(reply["hasEnd"], true);
    let oversized = serde_json::json!({"text":"x".repeat(32*1024*1024)});
    let error = client
        .request(
            "fixture/echo_context",
            oversized,
            Arc::new(|_| {}),
            Arc::default(),
            CancellationToken::new(),
            Duration::from_secs(30),
        )
        .await
        .unwrap_err();
    assert_eq!(error.code, "ACP_LIMIT");
}

use super::*;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

fn connection(format: Format, url: &str) -> Connection {
    Connection {
        id: record_id(),
        name: "Fixture connection".into(),
        format,
        url: url.into(),
        api_key: String::new(),
        enabled: true,
        models: vec![ApiModel {
            id: "fixture-model".into(),
            name: "Fixture model".into(),
            context_window: 32768,
            max_output_tokens: 256,
            vision: false,
            reasoning_efforts: vec![],
            native_tools: vec![],
        }],
    }
}
async fn database() -> (tempfile::TempDir, Database) {
    let directory = tempfile::tempdir().unwrap();
    let db = Database::open(&directory.path().join("fixture.sqlite3"))
        .await
        .unwrap();
    (directory, db)
}
async fn save_connection(db: &Database, row: Connection) -> String {
    let id = row.id.clone();
    save(
        db,
        &serde_json::to_string(&Config {
            schema_version: 1,
            connections: vec![row],
        })
        .unwrap(),
    )
    .await
    .unwrap();
    id
}
async fn endpoint(
    body: String,
    content_type: &'static str,
    status: u16,
) -> (String, tokio::sync::oneshot::Receiver<String>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (send, request) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let length = socket.read(&mut chunk).await.unwrap();
            if length == 0 {
                break;
            }
            bytes.extend_from_slice(&chunk[..length]);
            if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&bytes[..end]).to_ascii_lowercase();
                let count = headers
                    .lines()
                    .find_map(|line| {
                        line.strip_prefix("content-length:")
                            .and_then(|value| value.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                if bytes.len() >= end + 4 + count {
                    break;
                }
            }
            assert!(bytes.len() < 100_000);
        }
        let _ = send.send(String::from_utf8(bytes).unwrap());
        let head=format!("HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",body.len());
        socket.write_all(head.as_bytes()).await.unwrap();
        // Deliberately split UTF-8 characters and SSE delimiters across network writes.
        for chunk in body.as_bytes().chunks(3) {
            if let Err(error) = socket.write_all(chunk).await {
                // The client rejects error responses from the status line and
                // can close before the mock finishes streaming the body.
                if status >= 400
                    && matches!(
                        error.kind(),
                        std::io::ErrorKind::BrokenPipe
                            | std::io::ErrorKind::ConnectionReset
                            | std::io::ErrorKind::ConnectionAborted
                    )
                {
                    return;
                }
                panic!("Mock response write failed: {error}");
            }
            tokio::task::yield_now().await;
        }
    });
    (format!("http://{address}/endpoint"), request)
}

#[tokio::test]
async fn json_round_trip_keeps_multiple_connections_and_account_model_isolation() {
    let (_directory, db) = database().await;
    let first = connection(
        Format::OpenaiChat,
        "http://localhost:1234/v1/chat/completions",
    );
    let mut second = connection(Format::Anthropic, "https://api.example.test/v1/messages");
    second.models[0].id = "second-model".into();
    let config = Config {
        schema_version: 1,
        connections: vec![first.clone(), second.clone()],
    };
    let saved = save(&db, &serde_json::to_string(&config).unwrap())
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Config>(&saved)
            .unwrap()
            .connections
            .len(),
        2
    );
    let rows = super::super::accounts::list(&db).await.unwrap();
    let rows: Vec<_> = rows.iter().filter(|row| row.provider == "api").collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].connection.models[0].id, "fixture-model");
    assert_eq!(rows[1].connection.models[0].id, "second-model");
    let account = resolve(&db, Some(&second.id)).await.unwrap();
    super::super::accounts::within(account, async {
        assert!(Api::for_chat(&db, Some("fixture-model"), None)
            .await
            .is_err());
        let settings = crate::context::policy::settings_for(
            &db,
            &Default::default(),
            "api",
            Some("second-model"),
            Some(&second.id),
        )
        .await
        .unwrap();
        assert_eq!(settings.context_chars, 32768);
    })
    .await;
    assert!(crate::routing::automatic::rank(
        "hello",
        None,
        &super::super::accounts::list(&db).await.unwrap(),
        &Default::default(),
        0
    )
    .is_empty());
    db.close().await;
}

#[tokio::test]
async fn invalid_json_does_not_overwrite_a_working_connection() {
    let (_directory, db) = database().await;
    save_connection(
        &db,
        connection(
            Format::OpenaiChat,
            "https://example.test/v1/chat/completions",
        ),
    )
    .await;
    let before = json(&db).await.unwrap();
    assert!(save(&db, "{ broken json").await.is_err());
    let mut invalid: Config = serde_json::from_str(&before).unwrap();
    invalid.connections[0].url = "https://user:password@example.test/v1".into();
    assert!(save(&db, &serde_json::to_string(&invalid).unwrap())
        .await
        .is_err());
    invalid.connections[0].url = "http://remote.example.test/v1".into();
    assert!(save(&db, &serde_json::to_string(&invalid).unwrap())
        .await
        .is_err());
    assert_eq!(json(&db).await.unwrap(), before);
    db.close().await;
}

#[test]
fn gemini_model_placeholder_cannot_change_the_credential_destination() {
    for url in [
        "https://{model}.example.test/generate",
        "https://example.test/generate?model={model}",
        "https://example.test/{model}/{model}",
    ] {
        assert!(validate(&Config {
            schema_version: 1,
            connections: vec![connection(Format::Gemini, url)],
        })
        .is_err());
    }
    assert!(validate(&Config {
        schema_version: 1,
        connections: vec![connection(
            Format::Gemini,
            "https://example.test/models/{model}:streamGenerateContent?alt=sse"
        )],
    })
    .is_ok());
}

#[test]
fn rejects_duplicate_models_and_unbounded_or_unknown_configuration() {
    let mut row = connection(
        Format::OpenaiChat,
        "https://example.test/v1/chat/completions",
    );
    row.models.push(row.models[0].clone());
    assert!(validate(&Config {
        schema_version: 1,
        connections: vec![row.clone()]
    })
    .is_err());
    row.models.pop();
    row.models[0].context_window = 0;
    assert!(validate(&Config {
        schema_version: 1,
        connections: vec![row]
    })
    .is_err());
    assert!(serde_json::from_value::<Config>(
        json!({"schemaVersion":1,"connections":[],"unexpected":true})
    )
    .is_err());
}

#[cfg(windows)]
#[tokio::test]
async fn api_keys_are_encrypted_and_redacted_and_removed_keys_cannot_be_reused() {
    let (_directory, db) = database().await;
    let mut row = connection(
        Format::OpenaiChat,
        "https://example.test/v1/chat/completions",
    );
    row.api_key = "fixture-secret-never-a-real-key".into();
    let id = save_connection(&db, row).await;
    let public = json(&db).await.unwrap();
    assert!(!public.contains("fixture-secret"));
    assert!(public.contains(STORED));
    let raw: String = db
        .call(|c| {
            Ok(c.query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [KEYS],
                |r| r.get(0),
            )?)
        })
        .await
        .unwrap();
    assert!(!raw.contains("fixture-secret"));
    let saved = config(&db).await.unwrap().connections.remove(0);
    assert_eq!(
        key(&saved, &snapshot(&db).await.unwrap().1).unwrap(),
        "fixture-secret-never-a-real-key"
    );
    let mut changed: Config = serde_json::from_str(&public).unwrap();
    changed.connections[0].url = "https://different.example.test/v1/chat/completions".into();
    assert!(save(&db, &serde_json::to_string(&changed).unwrap())
        .await
        .is_err());
    assert_eq!(json(&db).await.unwrap(), public);
    save(&db, &public).await.unwrap();
    save(&db, r#"{"schemaVersion":1,"connections":[]}"#)
        .await
        .unwrap();
    assert!(resolve(&db, Some(&id)).await.is_err());
    assert!(save(&db, &public).await.is_err());
    db.close().await;
}

#[tokio::test]
async fn openai_stream_handles_utf8_and_reports_usage_and_selected_model() {
    let events="data: {\"choices\":[{\"delta\":{\"content\":\"Hello हिन्दी\"}}]}\r\n\r\ndata: {\"choices\":[{\"finish_reason\":\"stop\",\"delta\":{}}],\"usage\":{\"prompt_tokens\":8,\"completion_tokens\":4}}\n\ndata: [DONE]\n\n";
    let (url, request) = endpoint(events.into(), "text/event-stream", 200).await;
    let (_directory, db) = database().await;
    save_connection(&db, connection(Format::OpenaiChat, &url)).await;
    let api = Api::for_chat(&db, Some("fixture-model"), None)
        .await
        .unwrap();
    let snapshots = Arc::new(Mutex::new(Vec::new()));
    let received = snapshots.clone();
    let reply = api
        .execute(
            "Hello",
            None,
            Path::new("."),
            Duration::from_secs(5),
            CancellationToken::new(),
            Box::new(move |text| received.lock().unwrap().push(text)),
        )
        .await
        .unwrap();
    assert_eq!(reply.content, "Hello हिन्दी");
    assert_eq!(reply.model.as_deref(), Some("fixture-model"));
    assert_eq!(reply.usage.unwrap()["input_tokens"], 8);
    assert_eq!(snapshots.lock().unwrap().last().unwrap(), "Hello हिन्दी");
    let request = request.await.unwrap();
    let body: serde_json::Value =
        serde_json::from_str(request.split("\r\n\r\n").nth(1).unwrap()).unwrap();
    assert_eq!(body["model"], "fixture-model");
    assert_eq!(body["stream"], true);
    db.close().await;
}

#[tokio::test]
async fn all_native_api_formats_stream_and_preserve_billing_isolation() {
    for (format,events) in [
        (Format::OpenaiResponses,"data: {\"type\":\"response.output_text.delta\",\"delta\":\"OK\"}\n\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":2,\"output_tokens\":1}}}\n\n"),
        (Format::Anthropic,"data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"OK\"}}\n\ndata: {\"type\":\"message_stop\"}\n\n"),
        (Format::Gemini,"data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"OK\"}]},\"finishReason\":\"STOP\"}]}\n\n"),
    ] {
        let (mut url,request)=endpoint(events.into(),"text/event-stream",200).await;
        if format==Format::Gemini {url.push_str("/{model}");}
        let (_directory,db)=database().await;
        save_connection(&db,connection(format,&url)).await;
        let api=Api::for_chat(&db,None,None).await.unwrap();
        let reply=api.execute("Hello",None,Path::new("."),Duration::from_secs(5),CancellationToken::new(),Box::new(|_|{})).await.unwrap();
        assert_eq!(reply.content,"OK");
        let request=request.await.unwrap();
        if format==Format::Anthropic {assert!(request.to_ascii_lowercase().contains("anthropic-version: 2023-06-01"));}
        db.close().await;
    }
}

#[tokio::test]
async fn cancellation_and_partial_streams_never_report_success() {
    let (_directory, db) = database().await;
    let (url, _request) = endpoint(
        "data: {\"choices\":[{\"delta\":{\"content\":\"partial\"}}]}\n\n".into(),
        "text/event-stream",
        200,
    )
    .await;
    save_connection(&db, connection(Format::OpenaiChat, &url)).await;
    let api = Api::for_chat(&db, None, None).await.unwrap();
    let result = api
        .execute(
            "Hello",
            None,
            Path::new("."),
            Duration::from_secs(5),
            CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await;
    assert_eq!(result.err().unwrap().code, "STREAM_INTERRUPTED");
    let cancel = CancellationToken::new();
    cancel.cancel();
    let error = api
        .execute(
            "Hello",
            None,
            Path::new("."),
            Duration::from_secs(5),
            cancel,
            Box::new(|_| {}),
        )
        .await
        .err()
        .unwrap();
    assert_eq!(error.code, "CANCELLED");
    db.close().await;
}

#[tokio::test]
async fn http_failures_do_not_echo_provider_credentials_or_response_bodies() {
    let (url, _request) = endpoint(
        "fixture secret reflected by provider".into(),
        "application/json",
        401,
    )
    .await;
    let (_directory, db) = database().await;
    save_connection(&db, connection(Format::OpenaiChat, &url)).await;
    let error = Api::for_chat(&db, None, None)
        .await
        .unwrap()
        .execute(
            "Hello",
            None,
            Path::new("."),
            Duration::from_secs(5),
            CancellationToken::new(),
            Box::new(|_| {}),
        )
        .await
        .err()
        .unwrap();
    assert_eq!(error.code, "AUTH");
    assert!(!error.message.contains("fixture secret"));
    db.close().await;
}

#[tokio::test]
async fn custom_api_runs_through_the_real_chat_pipeline_with_history_and_context() {
    let events="data: {\"choices\":[{\"delta\":{\"content\":\"API fixture answer\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
    let (url, request) = endpoint(events.into(), "text/event-stream", 200).await;
    let (_directory, db) = database().await;
    let account = save_connection(&db, connection(Format::OpenaiChat, &url)).await;
    let conversation = db.create_conversation(None).await.unwrap();
    db.append(&conversation.id, "user", "Earlier user context", "complete")
        .await
        .unwrap();
    db.append(
        &conversation.id,
        "assistant",
        "Earlier assistant answer",
        "complete",
    )
    .await
    .unwrap();
    let state = crate::core::state::AppState::new(db.clone());
    let input:crate::core::models::ChatInput=serde_json::from_value(json!({"conversationId":conversation.id,"mode":"api","accountId":account,"modelId":"fixture-model","content":"Continue the example","workspace":"chat","confirmFallback":false})).unwrap();
    crate::core::chat::validate(&input).unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let capture = events.clone();
    let emit: crate::core::chat::Emit = Arc::new(move |event| capture.lock().unwrap().push(event));
    let (_resume, resumes) = tokio::sync::mpsc::channel(1);
    let target = Arc::new(Mutex::new(emit.clone()));
    tokio::time::timeout(
        Duration::from_secs(10),
        crate::core::chat::run(
            &state,
            input,
            "api-fixture",
            emit,
            CancellationToken::new(),
            resumes,
            target,
        ),
    )
    .await
    .unwrap();
    let detail = db.detail(&conversation.id).await.unwrap();
    let last = detail.messages.last().unwrap();
    assert_eq!(
        last.status,
        "complete",
        "{:?}",
        events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event.kind == "error")
            .map(|event| &event.data)
            .collect::<Vec<_>>()
    );
    assert_eq!(last.content, "API fixture answer");
    assert_eq!(last.provider_id.as_deref(), Some("api"));
    assert_eq!(last.model_id.as_deref(), Some("fixture-model"));
    let request = request.await.unwrap();
    assert!(request.contains("Earlier user context"));
    assert!(request.contains("Continue the example"));
    db.close().await;
}

#[tokio::test]
async fn json_responses_and_output_limits_keep_partial_text_without_false_success() {
    for (format, body, expected_code) in [
        (
            Format::OpenaiChat,
            r#"{"choices":[{"message":{"content":"Complete answer"},"finish_reason":"stop"}],"usage":{"prompt_tokens":3,"completion_tokens":2}}"#,
            None,
        ),
        (
            Format::OpenaiChat,
            r#"{"choices":[{"message":{"content":"Partial answer"},"finish_reason":"length"}]}"#,
            Some("OUTPUT_LIMIT"),
        ),
        (
            Format::OpenaiResponses,
            r#"{"status":"completed","output":[{"content":[{"type":"output_text","text":"Complete answer"}]}]}"#,
            None,
        ),
        (
            Format::OpenaiResponses,
            r#"{"status":"incomplete","output":[{"content":[{"type":"output_text","text":"Partial answer"}]}]}"#,
            Some("STREAM_INTERRUPTED"),
        ),
    ] {
        let (url, _request) = endpoint(body.into(), "application/json", 200).await;
        let (_directory, db) = database().await;
        save_connection(&db, connection(format, &url)).await;
        let snapshots = Arc::new(Mutex::new(Vec::new()));
        let captured = snapshots.clone();
        let result = Api::for_chat(&db, None, None)
            .await
            .unwrap()
            .execute(
                "Hello",
                None,
                Path::new("."),
                Duration::from_secs(5),
                CancellationToken::new(),
                Box::new(move |text| captured.lock().unwrap().push(text)),
            )
            .await;
        match expected_code {
            Some(code) => {
                assert_eq!(result.err().unwrap().code, code);
                assert_eq!(snapshots.lock().unwrap().last().unwrap(), "Partial answer");
            }
            None => assert_eq!(result.unwrap().content, "Complete answer"),
        }
        db.close().await;
    }
}

#[tokio::test]
async fn image_payloads_require_explicit_model_vision_capability() {
    let (_directory, db) = database().await;
    save_connection(
        &db,
        connection(Format::OpenaiResponses, "https://example.test/v1/responses"),
    )
    .await;
    let mut api = Api::for_chat(&db, None, None).await.unwrap();
    let images = Arc::new(vec![crate::core::attachments::ImageAttachment {
        name: "fixture.png".into(),
        mime: "image/png".into(),
        data: "Zml4dHVyZQ==".into(),
    }]);
    crate::core::attachments::within(images, async {
        assert_eq!(
            api.body("Describe").err().unwrap().code,
            "IMAGE_UNSUPPORTED"
        );
        api.model.vision = true;
        let body = api.body("Describe").unwrap();
        assert_eq!(body["input"][0]["content"][1]["type"], "input_image");
        assert_eq!(
            body["input"][0]["content"][1]["image_url"],
            "data:image/png;base64,Zml4dHVyZQ=="
        );
        assert_eq!(body["store"], false);
    })
    .await;
    db.close().await;
}

#[tokio::test]
async fn native_search_requires_both_opt_ins_and_renders_provider_citations() {
    for (format, body) in [
        (
            Format::OpenaiResponses,
            json!({"status":"completed","output":[{"content":[{"type":"output_text","text":"Verified source","annotations":[{"type":"url_citation","url":"https://example.test/source","title":"Evidence","start_index":9,"end_index":15}]}]}]}),
        ),
        (
            Format::Anthropic,
            json!({"content":[{"type":"text","text":"Verified source","citations":[{"type":"web_search_result_location","url":"https://example.test/source","title":"Evidence"}]}],"stop_reason":"end_turn"}),
        ),
    ] {
        let (url, request) = endpoint(body.to_string(), "application/json", 200).await;
        let (_root, db) = database().await;
        let mut row = connection(format, &url);
        row.models[0].native_tools = vec!["web-search".into()];
        save_connection(&db, row).await;
        assert!(Api::for_chat(&db, None, None)
            .await
            .unwrap()
            .body("Research")
            .unwrap()
            .get("tools")
            .is_none());
        let mut once = Api::for_chat(&db, None, None).await.unwrap();
        assert!(once.enable_web_search("cached"));
        assert!(once.body("Research").unwrap()["tools"].is_array());
        assert!(!Api::for_chat(&db, None, None).await.unwrap().web_search);
        once.model.native_tools.clear();
        assert!(!once.enable_web_search("cached"));
        let mut settings = crate::core::skills::settings(&db).await.unwrap();
        settings.native_web_search = true;
        crate::core::skills::save(&db, settings).await.unwrap();
        let api = Api::for_chat(&db, None, None).await.unwrap();
        assert!(api.body("Research").unwrap()["tools"].is_array());
        crate::core::skills::without_native_tools(async {
            assert!(api.body("Plan").unwrap().get("tools").is_none());
            assert!(!Api::for_chat(&db, None, None).await.unwrap().web_search);
        })
        .await;
        let reply = api
            .execute(
                "Research",
                None,
                Path::new("."),
                Duration::from_secs(5),
                CancellationToken::new(),
                Box::new(|_| {}),
            )
            .await
            .unwrap();
        assert!(reply.content.contains("https://example.test/source"));
        assert!(reply.content.contains("[Evidence]"));
        let request = request.await.unwrap();
        assert!(request.contains(if format == Format::OpenaiResponses {
            "web_search"
        } else {
            "web_search_20250305"
        }));
        db.close().await;
    }
}

#[tokio::test]
async fn document_type_from_attachment_selects_its_enabled_skill_in_the_real_chat_prompt() {
    let (url, request) = endpoint(
        r#"{"choices":[{"message":{"content":"Document summary"},"finish_reason":"stop"}]}"#.into(),
        "application/json",
        200,
    )
    .await;
    let (_root, db) = database().await;
    let account = save_connection(&db, connection(Format::OpenaiChat, &url)).await;
    let conversation = db.create_conversation(None).await.unwrap();
    let input=serde_json::from_value(json!({"conversationId":conversation.id,"mode":"api","accountId":account,"modelId":"fixture-model","content":"Summarize the attachment","workspace":"chat","documents":[{"name":"report.pdf","text":"Page 1: supplied content","description":"PDF text snapshot"}]})).unwrap();
    let state = crate::core::state::AppState::new(db.clone());
    let emit: crate::core::chat::Emit = Arc::new(|_| {});
    let (_tx, rx) = tokio::sync::mpsc::channel(1);
    tokio::time::timeout(
        Duration::from_secs(10),
        crate::core::chat::run(
            &state,
            input,
            "skill-fixture",
            emit.clone(),
            CancellationToken::new(),
            rx,
            Arc::new(Mutex::new(emit)),
        ),
    )
    .await
    .unwrap();
    let prompt = request.await.unwrap();
    assert!(prompt.contains("name: pdf"));
    assert!(!prompt.contains("name: presentations"));
    assert!(prompt.contains("Page 1: supplied content"));
    assert_eq!(
        db.detail(&conversation.id)
            .await
            .unwrap()
            .messages
            .last()
            .unwrap()
            .status,
        "complete"
    );
    db.close().await;
}

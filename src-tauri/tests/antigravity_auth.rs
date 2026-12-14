#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    database::Database,
    execution::runtime,
    providers::{accounts, agents},
    transport::acp::AcpClient,
};
use std::{sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn keyring_sign_in_is_confirmed_without_a_legacy_token_file() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("runtimes");
    let data = temp.path().join("providers");
    let catalog =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/provider-catalog.json");
    runtime::initialize_catalog(&catalog, root, data).unwrap();
    let recipe = runtime::recipe("google").unwrap();
    let install = runtime::layout().unwrap().install_dir(&recipe);
    let binary = install.join(&recipe.entry);
    std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
    std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
    std::fs::write(
        install.join("installed.json"),
        serde_json::to_vec(&serde_json::json!({"version":recipe.version,"digest":recipe.digest}))
            .unwrap(),
    )
    .unwrap();
    runtime::layout()
        .unwrap()
        .prepare_provider("google")
        .unwrap();
    let profile = runtime::layout().unwrap().profile("google");
    let db = Database::open(&temp.path().join("test.db")).await.unwrap();
    let account = accounts::resolve(&db, "google", None).await.unwrap();
    assert!(
        !accounts::inspect(&db, account.clone(), true)
            .await
            .unwrap()
            .signed_in
    );

    let mut client =
        AcpClient::spawn(&binary, &runtime::antigravity_arguments(), temp.path()).unwrap();
    let initialized = client.initialize(CancellationToken::new()).await.unwrap();
    assert!(initialized["agentCapabilities"]["auth"]["logout"].is_object());
    client
        .request(
            "authenticate",
            serde_json::json!({"methodId":"oauth-personal"}),
            Arc::new(|_| {}),
            Arc::default(),
            CancellationToken::new(),
            Duration::from_secs(10),
        )
        .await
        .unwrap();
    drop(client);
    assert!(!profile
        .join(".gemini/antigravity-cli/acp_token.json")
        .exists());
    let signed_in = accounts::inspect(&db, account.clone(), true).await.unwrap();
    assert!(signed_in.signed_in);
    assert_eq!(signed_in.connection.models[0].id, "fixture-model");
    assert_eq!(
        signed_in.email.as_deref(),
        Some("google-fixture@example.test")
    );
    assert_eq!(
        signed_in.connection.plan_name.as_deref(),
        Some("Fixture Pro")
    );
    assert!(
        !profile.join("quota-count").exists(),
        "Metadata must never launch quota checks"
    );
    let (first, second) = tokio::join!(
        accounts::refresh_google_usage(&db, account.clone(), true),
        accounts::refresh_google_usage(&db, account.clone(), true)
    );
    assert_eq!(first.unwrap().usage.windows.len(), 5);
    assert_eq!(second.unwrap().usage.windows.len(), 5);
    let quota_count = || {
        std::fs::read_to_string(profile.join("quota-count"))
            .unwrap()
            .lines()
            .count()
    };
    assert_eq!(
        quota_count(),
        1,
        "Concurrent quota checks must share one process"
    );
    accounts::refresh_google_usage(&db, account.clone(), false)
        .await
        .unwrap();
    assert_eq!(quota_count(), 1, "Fresh quota must be cached");
    let refreshed = accounts::inspect(&db, account.clone(), true).await.unwrap();
    assert_eq!(
        refreshed.usage.windows.len(),
        5,
        "Metadata refresh must preserve cached quota"
    );
    std::fs::write(profile.join("quota-wrong-identity"), b"").unwrap();
    let mismatch = accounts::refresh_google_usage(&db, account.clone(), true)
        .await
        .unwrap();
    assert!(mismatch.usage.windows.is_empty());
    assert!(mismatch.usage.note.contains("account changed"));
    std::fs::remove_file(profile.join("quota-wrong-identity")).unwrap();
    let refreshed = accounts::refresh_google_usage(&db, account.clone(), true)
        .await
        .unwrap();
    assert_eq!(refreshed.usage.windows.len(), 5);
    assert_eq!(
        refreshed.connection.plan_name.as_deref(),
        Some("Fixture Pro")
    );
    std::fs::write(profile.join("quota-needs-login"), b"").unwrap();
    let started = std::time::Instant::now();
    let expired = accounts::refresh_google_usage(&db, account.clone(), true)
        .await
        .unwrap();
    assert!(
        expired.signed_in,
        "Quota failure must preserve the connected account"
    );
    assert!(expired.usage.windows.is_empty());
    assert!(expired.usage.note.contains("needs sign-in"));
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "Unexpected login must stop immediately"
    );
    std::fs::remove_file(profile.join("quota-needs-login")).unwrap();
    let count = || {
        std::fs::read_to_string(profile.join("inspection-count"))
            .unwrap()
            .parse::<u32>()
            .unwrap()
    };
    let before = count();
    std::fs::write(profile.join("delay-inspection"), b"").unwrap();
    let (first, second) = tokio::join!(
        accounts::inspect(&db, account.clone(), true),
        accounts::inspect(&db, account.clone(), true)
    );
    assert!(first.unwrap().signed_in && second.unwrap().signed_in);
    assert_eq!(
        count(),
        before + 1,
        "Concurrent refreshes must share one runtime probe"
    );
    std::fs::remove_file(profile.join("delay-inspection")).unwrap();

    // A marker permits inspection, but never overrides the runtime rejecting auth.
    std::fs::write(profile.join("reject-auth"), b"").unwrap();
    let rejected = accounts::inspect(&db, account.clone(), true).await.unwrap();
    assert!(!rejected.signed_in);
    assert_eq!(rejected.status.state, "authentication_required");
    assert!(rejected.connection.models.is_empty());
    std::fs::remove_file(profile.join("reject-auth")).unwrap();

    let other = accounts::add(&db, "google").await.unwrap();
    let other = accounts::resolve(&db, "google", Some(&other))
        .await
        .unwrap();
    assert!(!accounts::inspect(&db, other, true).await.unwrap().signed_in);

    let mut client =
        AcpClient::spawn(&binary, &runtime::antigravity_arguments(), temp.path()).unwrap();
    client.initialize(CancellationToken::new()).await.unwrap();
    client
        .request(
            "logout",
            serde_json::json!({}),
            Arc::new(|_| {}),
            Arc::default(),
            CancellationToken::new(),
            Duration::from_secs(10),
        )
        .await
        .unwrap();
    drop(client);
    accounts::signed_out(&db, &account).await.unwrap();
    let signed_out = accounts::inspect(&db, account, true).await.unwrap();
    assert!(!signed_out.signed_in);
    assert!(signed_out.connection.models.is_empty());
    assert!(signed_out.usage.windows.is_empty());
    assert_eq!(agents::connection(&db, "google").await.unwrap().model, None);
}

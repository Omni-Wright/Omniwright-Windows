#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    database::Database,
    execution::runtime,
    providers::{self, accounts},
};
#[tokio::test]
async fn stale_quota_recovers_and_broken_runtime_does_not_hide_healthy_providers() {
    let repo = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    let temp = tempfile::tempdir().unwrap();
    runtime::initialize_catalog(
        &repo.join("resources/provider-catalog.json"),
        temp.path().join("runtimes"),
        temp.path().join("providers"),
    )
    .unwrap();
    for id in ["claude", "google"] {
        let recipe = runtime::recipe(id).unwrap();
        let install = runtime::layout().unwrap().install_dir(&recipe);
        let binary = install.join(&recipe.entry);
        std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
        if id == "claude" {
            std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
        } else {
            std::fs::write(&binary, b"An unusable installed runtime").unwrap();
        }
        std::fs::write(
            install.join("installed.json"),
            serde_json::to_vec(
                &serde_json::json!({"version":recipe.version,"digest":recipe.digest}),
            )
            .unwrap(),
        )
        .unwrap();
    }
    runtime::layout()
        .unwrap()
        .prepare_provider("google")
        .unwrap();
    let auth = runtime::layout()
        .unwrap()
        .profile("google")
        .join(".gemini/antigravity-cli/acp_token.json");
    std::fs::create_dir_all(auth.parent().unwrap()).unwrap();
    std::fs::write(auth, b"{}").unwrap();
    let db = Database::open(&temp.path().join("audit.db")).await.unwrap();
    let account = accounts::resolve(&db, "claude", None).await.unwrap();
    assert!(
        accounts::inspect(&db, account.clone(), true)
            .await
            .unwrap()
            .status
            .eligible
    );
    accounts::within(account.clone(), db.verify_provider("claude", "QUOTA"))
        .await
        .unwrap();
    for _ in 0..2 {
        let refreshed = accounts::inspect(&db, account.clone(), true).await.unwrap();
        assert!(
            refreshed.signed_in && refreshed.status.eligible,
            "Old request quota must not override fresh authentication"
        );
    }
    let result = providers::statuses_with_refresh(&db, true).await;

    db.close().await;
    let statuses = result.expect("A broken Google runtime must not hide healthy Claude");
    assert!(statuses.iter().any(|p| p.id == "claude" && p.eligible));
    assert!(statuses
        .iter()
        .any(|p| p.id == "google" && !p.eligible && p.state == "error"));
}

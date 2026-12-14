#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    database::Database,
    execution::{
        runtime,
        sign_in::{self, BrowserSignIn},
    },
    providers::{accounts, google},
};
use std::{
    sync::Arc,
    time::{Duration, SystemTime},
};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn login_publishes_identity_before_models_reuses_the_process_and_overlaps_quota() {
    let temp = tempfile::tempdir().unwrap();
    let catalog =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/provider-catalog.json");
    runtime::initialize_catalog(
        &catalog,
        temp.path().join("runtimes"),
        temp.path().join("providers"),
    )
    .unwrap();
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
    let mut previous_pid = None;
    for stage in 0..3 {
        let sign_out_during_load = stage != 0;
        let _ = std::fs::remove_file(profile.join("quota-started"));
        std::fs::write(profile.join("slow-quota"), b"").unwrap();
        if stage == 2 {
            std::fs::remove_file(profile.join("slow-quota")).unwrap();
            std::fs::write(profile.join("slow-models"), b"").unwrap();
        }
        std::fs::write(profile.join("wait-for-quota"), b"").unwrap();
        let epoch = google::epoch(&db, &account).await.unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let started = SystemTime::now();
        let browser = BrowserSignIn::with_helper(
            "google",
            Arc::new(|_| Ok(())),
            env!("CARGO_BIN_EXE_process-fixture").into(),
        )
        .unwrap();
        let mut args = runtime::antigravity_arguments();
        args.push("--browser-sign-in-fixture".into());
        let agent = sign_in::antigravity(
            &binary,
            &args,
            workspace.path(),
            CancellationToken::new(),
            browser,
        )
        .await
        .unwrap();
        let pid = agent.process_id().unwrap();
        assert_ne!(previous_pid, Some(pid));
        previous_pid = Some(pid);
        let authenticated = google::Authenticated {
            agent,
            workspace,
            started,
        };
        let epoch = google::confirm(
            &db,
            &account,
            epoch,
            authenticated.agent.process_id(),
            authenticated.started,
        )
        .await
        .unwrap();
        let confirmed = accounts::list(&db)
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.provider == "google")
            .unwrap();
        assert!(confirmed.signed_in);
        assert_eq!(
            confirmed.email.as_deref(),
            Some("google-fixture@example.test")
        );
        assert!(confirmed.connection.models.is_empty());
        assert_eq!(confirmed.status.state, "loading");
        assert_eq!(confirmed.usage.note, "Checking quota...");
        assert!(!profile.join("quota-started").exists());
        let notifications = Arc::new(tokio::sync::Notify::new());
        let sink = notifications.clone();
        let task = tokio::spawn(google::finish(
            db.clone(),
            account.clone(),
            epoch,
            authenticated,
            Arc::new(move || sink.notify_one()),
        ));
        tokio::time::timeout(Duration::from_secs(5), notifications.notified())
            .await
            .unwrap();
        let models = accounts::list(&db)
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.provider == "google")
            .unwrap();
        if stage == 2 {
            assert!(
                models.connection.models.is_empty(),
                "This probe deliberately keeps models pending"
            );
            assert_eq!(
                models.usage.windows.len(),
                5,
                "Quota must publish before delayed models"
            );
        } else {
            assert_eq!(
                models.connection.models.len(),
                1,
                "Models must render while quota is still pending"
            );
            assert!(models.usage.windows.is_empty());
        }
        assert!(
            profile.join("quota-started").exists(),
            "Quota runs concurrently with models"
        );
        assert!(profile
            .join(format!(
                ".gemini/antigravity-cli/log/acp-server-fixture-{pid}.log"
            ))
            .exists());
        if sign_out_during_load {
            accounts::signed_out(&db, &account).await.unwrap();
        }
        task.await.unwrap();
        let complete = accounts::list(&db)
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.provider == "google")
            .unwrap();
        if sign_out_during_load {
            assert!(!complete.signed_in);
            assert!(complete.connection.models.is_empty());
            assert!(complete.usage.windows.is_empty());
        } else {
            assert_eq!(complete.usage.windows.len(), 5);
            assert_eq!(
                complete.connection.plan_name.as_deref(),
                Some("Fixture Pro")
            );
            let process_logs = std::fs::read_dir(profile.join(".gemini/antigravity-cli/log"))
                .unwrap()
                .count();
            assert_eq!(
                process_logs, 1,
                "There must be no second metadata process after login"
            );
        }
    }
}

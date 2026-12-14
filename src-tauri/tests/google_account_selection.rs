#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    database::Database,
    execution::runtime,
    providers::{accounts, google},
};
use std::time::SystemTime;

#[tokio::test]
async fn confirming_another_google_account_is_atomic_and_keeps_existing_accounts_connected() {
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
    let db = Database::open(&temp.path().join("accounts.db"))
        .await
        .unwrap();
    let first = accounts::resolve(&db, "google", None).await.unwrap();
    let first_epoch = google::confirm(&db, &first, 0, None, SystemTime::now())
        .await
        .unwrap();
    let original_snapshot = db
        .call(|c| {
            Ok(c.query_row(
                "SELECT snapshot FROM provider_accounts WHERE provider='google' AND id='default'",
                [],
                |r| r.get::<_, String>(0),
            )?)
        })
        .await
        .unwrap();
    let second_id = accounts::add(&db, "google").await.unwrap();
    let second_id = db
        .call(move |c| {
            let fixed = "00000000-0000-4000-8000-000000000001";
            c.execute(
                "UPDATE provider_accounts SET id=? WHERE provider='google' AND id=?",
                [fixed, &second_id],
            )?;
            Ok(fixed.to_owned())
        })
        .await
        .unwrap();
    let second = accounts::resolve(&db, "google", Some(&second_id))
        .await
        .unwrap();
    // Fix the UUID so this account sorts before 'default' in the primary index.
    // A single UPDATE selecting the target can hit the unique index before it
    // deselects the old row. This is the second-account production failure.
    assert!(second.id < first.id);
    let second_epoch = google::confirm(&db, &second, 0, None, SystemTime::now())
        .await
        .unwrap();
    let rows = accounts::list(&db).await.unwrap();
    assert!(
        rows.iter()
            .find(|r| r.provider == "google" && r.id == first.id)
            .unwrap()
            .signed_in
    );
    let connected = rows
        .iter()
        .find(|r| r.provider == "google" && r.id == second.id)
        .unwrap();
    assert!(connected.signed_in && connected.selected);
    assert_eq!(
        rows.iter()
            .filter(|r| r.provider == "google" && r.selected)
            .count(),
        1
    );
    assert!(rows
        .iter()
        .filter(|r| r.provider != "google")
        .all(|r| r.id == "default" && r.selected && !r.signed_in));
    let preserved = db
        .call(|c| {
            Ok(c.query_row(
                "SELECT snapshot FROM provider_accounts WHERE provider='google' AND id='default'",
                [],
                |r| r.get::<_, String>(0),
            )?)
        })
        .await
        .unwrap();
    assert_eq!(
        preserved, original_snapshot,
        "Switching accounts must not rewrite the first account's identity, models or usage"
    );
    // Rejected stale completions roll back without altering the active account.
    let stale = google::confirm(&db, &first, 0, None, SystemTime::now())
        .await
        .unwrap_err();
    assert_eq!(stale.code, "ACCOUNT_CHANGED");
    assert_eq!(
        accounts::resolve(&db, "google", None).await.unwrap().id,
        second.id
    );
    google::confirm(&db, &first, first_epoch, None, SystemTime::now())
        .await
        .unwrap();
    assert_eq!(
        accounts::resolve(&db, "google", None).await.unwrap().id,
        first.id
    );
    google::confirm(&db, &second, second_epoch, None, SystemTime::now())
        .await
        .unwrap();
    let rows = accounts::list(&db).await.unwrap();
    assert_eq!(
        rows.iter()
            .filter(|r| r.provider == "google" && r.signed_in)
            .count(),
        2
    );
    assert_eq!(
        rows.iter()
            .filter(|r| r.provider == "google" && r.selected)
            .count(),
        1
    );
    db.close().await;
}

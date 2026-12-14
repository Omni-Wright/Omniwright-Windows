//! Metadata only by default. Explicit --live sends one synthetic challenge per
//! enabled, connected provider. Never print prompts, credentials or raw replies.
use prompt_router_core::{
    database::Database,
    execution::{runtime, sign_in},
    providers::accounts,
};
use std::path::PathBuf;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(result) = sign_in::forward_browser_request() {
        return Ok(result?);
    }
    let base = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("Pass the existing app data directory")?,
    );
    if !base.join("router.db").is_file() {
        return Err("Existing app database required".into());
    }
    let catalog = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/provider-catalog.json");
    runtime::initialize_catalog(&catalog, base.join("runtimes"), base.join("providers"))?;
    let mode = std::env::args_os().nth(2);
    if mode.as_deref() == Some(std::ffi::OsStr::new("--install")) {
        let results = prompt_router_core::execution::install::install_selected(
            std::env::args().skip(3).collect(),
            tokio_util::sync::CancellationToken::new(),
            std::sync::Arc::new(|event| {
                if matches!(event.phase.as_str(), "installed" | "error") {
                    println!("{}: {}", event.provider, event.message);
                }
            }),
        )
        .await?;
        if results.iter().any(|result| !result.installed) {
            return Err("One or more selected runtimes did not install".into());
        }
        return Ok(());
    }
    let all = mode.as_deref() == Some(std::ffi::OsStr::new("--live-all"));
    if all || mode.as_deref() == Some(std::ffi::OsStr::new("--live")) {
        // Keep verification logs and schema changes out of the user's database.
        let tmp = tempfile::tempdir()?;
        let snapshot = tmp.path().join("router.db");
        rusqlite::Connection::open_with_flags(
            base.join("router.db"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?
        .backup("main", &snapshot, None::<fn(rusqlite::backup::Progress)>)?;
        let db = Database::open(&snapshot).await?;
        let state = prompt_router_core::core::state::AppState::new(db.clone());
        let mut report = vec![];
        let mut passed = std::collections::HashSet::new();
        let mut failed = false;
        for row in accounts::list(&db).await?.into_iter().filter(|r| {
            (r.selected || (all && r.signed_in))
                && matches!(r.provider.as_str(), "openai" | "google" | "claude")
        }) {
            let start = std::time::Instant::now();
            let provider = row.provider;
            let account = accounts::AccountRef {
                provider: provider.clone(),
                id: row.id,
            };
            let mut model = row.connection.model.clone();
            let status = match accounts::inspect(&db, account.clone(), true).await {
                Ok(a) if !a.status.installed => "not_installed".to_string(),
                Ok(a) if !a.signed_in => "signed_out".to_string(),
                Err(e) => {
                    failed = true;
                    e.code
                }
                Ok(_) => match accounts::within(
                    account,
                    prompt_router_core::core::chat::test(&state, &provider),
                )
                .await
                {
                    Ok(value) => {
                        passed.insert(provider.clone());
                        model = value["model"].as_str().map(str::to_owned).or(model);
                        "matched".to_string()
                    }
                    Err(e) => {
                        failed |= e.code != "PROVIDER_DISABLED";
                        e.code
                    }
                },
            };
            report.push(serde_json::json!({"provider":provider,"status":status,"selected":row.selected,"model":model,"elapsedMs":start.elapsed().as_millis()}));
        }
        db.close().await;
        println!("{}", serde_json::to_string_pretty(&report)?);
        if failed || passed.len() < 2 {
            return Err(
                "Live validation requires two successful providers and no failed checks".into(),
            );
        }
        return Ok(());
    }
    let db = Database::open(&base.join("router.db")).await?;
    let rows = accounts::list(&db).await?;
    if let Some(directory) = std::env::args_os().nth(2) {
        let directory = PathBuf::from(directory);
        std::fs::create_dir_all(&directory)?;
        let account = accounts::resolve(&db, "google", None).await?;
        let email = rows
            .iter()
            .find(|row| row.provider == "google" && row.selected)
            .and_then(|row| row.email.clone())
            .ok_or("Connected Google identity required")?;
        let result = accounts::within(account, async {
            let binary = runtime::binary("google").ok_or("Install Antigravity first")?;
            Ok::<_, Box<dyn std::error::Error>>(
                prompt_router_core::providers::metadata::antigravity_usage(
                    &binary, &directory, &email,
                )
                .await,
            )
        })
        .await?;
        println!(
            "{}",
            serde_json::json!({"quotaWindows":result.as_ref().map(|usage|usage.windows.len()).unwrap_or(0), "error":result.err().map(|error|error.code)})
        );
        return Ok(());
    }
    let mut report = Vec::new();
    for row in rows.into_iter().filter(|row| row.selected) {
        let started = std::time::Instant::now();
        let reference = accounts::AccountRef {
            provider: row.provider.clone(),
            id: row.id.clone(),
        };
        let mut checked = accounts::inspect(&db, reference.clone(), true).await?;
        if checked.provider == "google" && checked.signed_in {
            checked = accounts::refresh_google_usage(&db, reference, true).await?;
        }
        report.push(serde_json::json!({
            "provider":checked.provider,"installed":checked.status.installed,
            "signedIn":checked.signed_in,"state":checked.status.state,
            "hasProviderEmail":checked.email.is_some(),"models":checked.connection.models.len(),
            "quotaWindows":checked.usage.windows.len(),"quotaNote":checked.usage.note,
            "elapsedMs":started.elapsed().as_millis(),"inferenceRequests":0
        }));
    }
    db.close().await;
    println!("{}", serde_json::to_string_pretty(&report)?);
    Ok(())
}

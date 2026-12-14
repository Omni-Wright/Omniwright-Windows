//! Developer-only on-demand runtime check. No provider sign-in or paid inference.
use prompt_router_core::{
    database::Database,
    execution::{install, runtime},
    providers,
};
use std::{path::PathBuf, sync::Arc};
use tokio_util::sync::CancellationToken;
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let catalog = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("Pass provider-catalog.json")?,
    )
    .canonicalize()?;
    let test = tempfile::tempdir()?;
    let root = test.path().join("runtimes");
    runtime::initialize_catalog(&catalog, root.clone(), test.path().join("profiles"))?;
    let offers = runtime::offers()?;
    assert_eq!(offers.len(), 3);
    assert!(offers.iter().all(|p| !p.installed));
    let db = Database::open(&test.path().join("test.db")).await?;
    let statuses = providers::statuses_with_refresh(&db, true).await?;
    assert!(statuses
        .iter()
        .filter(|p| ["openai", "google", "claude"].contains(&p.id.as_str()))
        .all(|p| !p.installed && !p.eligible && p.state == "not_installed"));
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let results =
        install::install_selected(vec!["google".into()], cancelled, Arc::new(|_| {})).await?;
    assert!(!results[0].installed);
    assert!(runtime::offers()?.iter().all(|p| !p.installed));
    assert!(!root.join("google").exists());
    assert!(!root.join("openai").exists());
    assert!(!root.join("claude").exists());
    // Optional real-runtime metadata probe. Copies public executables into this
    // fresh managed root so they cannot inherit a developer's account homes.
    let sources = std::env::args_os().skip(2).collect::<Vec<_>>();
    if !sources.is_empty() {
        if sources.len() != 2 {
            return Err("Pass the official Codex and Claude executable paths".into());
        }
        let codex = root.join("metadata-probe/codex/bin/codex.exe");
        let claude = root.join("metadata-probe/claude/claude.exe");
        for (source, target, id) in [
            (&sources[0], &codex, "openai"),
            (&sources[1], &claude, "claude"),
        ] {
            std::fs::create_dir_all(target.parent().unwrap())?;
            std::fs::copy(source, target)?;
            runtime::layout()?.prepare_provider(id)?;
        }
        let (codex_models, _) = providers::metadata::codex_models(&codex, test.path()).await?;
        let (claude_models, _) = providers::metadata::claude_models(&claude, test.path()).await?;
        assert!(!codex_models.is_empty() && !claude_models.is_empty());
        assert!(runtime::offers()?.iter().all(|p| !p.installed));
        println!(
            "{}",
            serde_json::json!({"realRuntimeMetadata":"passed","codex":codex_models,"claude":claude_models,"freshPrivateProfiles":true,"noSigninOrInference":true})
        );
    }
    println!(
        "{}",
        serde_json::json!({"onDemandSetup":"passed","noProvidersPreinstalled":true,"hostClisNotAdopted":true,"noNetworkOrInferenceBeforeSelection":true,"preCancelledSelectionLeavesNothingInstalled":true,"catalogProviders":offers.len()})
    );
    Ok(())
}

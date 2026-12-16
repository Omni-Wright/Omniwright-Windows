#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    execution::{
        runner, runtime,
        sign_in::{self, BrowserSignIn},
    },
    providers::accounts,
    transport::acp::AcpClient,
};
use std::{path::Path, sync::Arc, time::Duration};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn providers_keep_all_state_private_even_with_host_paths_and_overrides() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("app/runtimes");
    let data = temp.path().join("app/providers");
    let catalog = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/provider-catalog.json");
    runtime::initialize_catalog(&catalog, root.clone(), data).unwrap();
    let host = temp.path().join("standalone-provider-home");
    std::fs::create_dir_all(&host).unwrap();
    let sentinel = host.join("settings-and-login.fixture");
    std::fs::write(&sentinel, b"independent installation unchanged").unwrap();
    let parent_home = std::env::var_os("USERPROFILE");
    let parent_codex = std::env::var_os("CODEX_HOME");
    let keys = [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "TMPDIR",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "CODEX_HOME",
        "CODEX_SQLITE_HOME",
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_CODE_TMPDIR",
        "GEMINI_HOME",
    ];
    let hostile = keys
        .iter()
        .map(|key| ((*key).into(), host.clone().into_os_string()))
        .collect::<Vec<_>>();
    let db = prompt_router_core::database::Database::open(&temp.path().join("accounts.db"))
        .await
        .unwrap();
    // Reproduce snapshots saved before installation, as seen in the recording.
    for row in accounts::list(&db).await.unwrap() {
        assert_eq!(row.status.state, "not_installed");
        let snapshot = serde_json::to_string(&row).unwrap();
        db.call(move |c| {
            c.execute(
                "UPDATE provider_accounts SET snapshot=? WHERE provider=? AND id=?",
                rusqlite::params![snapshot, row.provider, row.id],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    }
    for provider in ["openai", "google", "claude"] {
        let recipe = runtime::recipe(provider).unwrap();
        let binary = runtime::layout()
            .unwrap()
            .install_dir(&recipe)
            .join(&recipe.entry);
        std::fs::create_dir_all(binary.parent().unwrap()).unwrap();
        std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
        std::fs::write(
            binary
                .ancestors()
                .find(|path| path.ends_with(&recipe.version))
                .unwrap()
                .join("installed.json"),
            serde_json::to_vec(
                &serde_json::json!({"version":recipe.version,"digest":recipe.digest}),
            )
            .unwrap(),
        )
        .unwrap();
        let installed = accounts::list(&db)
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.provider == provider)
            .unwrap();
        assert!(installed.status.installed);
        assert_eq!(installed.status.state, "authentication_required");
        assert!(!installed.signed_in);
        assert!(!installed.status.eligible);
        let mut scopes = Vec::new();
        for account_id in ["default", "second"] {
            accounts::within(
                accounts::AccountRef {
                    provider: provider.into(),
                    id: account_id.into(),
                },
                async {
                    let workspace = runtime::workspace(provider).unwrap();
                    let profile = runtime::layout().unwrap().profile(provider);
                    assert!(workspace.path().starts_with(profile.join("tmp")));
                    let result = runner::run_with_environment(
                        &binary,
                        &["isolation-probe".into()],
                        workspace.path(),
                        "",
                        Duration::from_secs(10),
                        CancellationToken::new(),
                        |_| Ok(()),
                        &hostile,
                    )
                    .await
                    .unwrap();
                    assert!(result.success, "{}", result.stderr);
                    let observed: serde_json::Value = serde_json::from_str(&result.stdout).unwrap();
                    for (key, value) in observed["environment"].as_object().unwrap() {
                        if keys.contains(&key.as_str()) {
                            assert!(
                                Path::new(value.as_str().unwrap()).starts_with(&profile),
                                "{key}: {value}"
                            );
                        }
                    }
                    if provider == "google" {
                        assert_eq!(observed["environment"]["AGY_ACP_FORCE_FILE_STORAGE"], "1");
                        assert_eq!(observed["environment"]["AGY_CLI_DISABLE_AUTO_UPDATE"], "1");
                        assert!(observed["environment"].get("SSH_CONNECTION").is_none());
                        assert_eq!(
                            observed["environment"]["WSL_INTEROP"],
                            "prompt-router-private-credentials"
                        );
                        let scope = observed["environment"]["ANTIGRAVITY_CREDENTIAL_SCOPE"]
                            .as_str()
                            .unwrap()
                            .to_string();
                        assert!(scope.starts_with("prompt-router-"));
                        scopes.push(scope);
                    }
                    if provider == "claude" {
                        assert_eq!(observed["environment"]["DISABLE_AUTOUPDATER"], "1");
                    }
                    if provider == "openai" {
                        assert!(runtime::arguments(&binary, &["logout".into()])
                            .windows(2)
                            .any(|args| args == ["-c", "cli_auth_credentials_store=\"file\""]));
                    }
                    if provider != "claude" {
                        let mut acp =
                            AcpClient::spawn(&binary, &["acp".into()], workspace.path()).unwrap();
                        acp.initialize(CancellationToken::new()).await.unwrap();
                        let observed = acp
                            .request(
                                "fixture/isolation",
                                serde_json::json!({}),
                                Arc::new(|_| {}),
                                Arc::default(),
                                CancellationToken::new(),
                                Duration::from_secs(10),
                            )
                            .await
                            .unwrap();
                        assert_eq!(
                            observed["environment"]["HOME"].as_str().unwrap(),
                            profile.to_string_lossy()
                        );
                        assert_eq!(
                            observed["environment"]["APPDATA"].as_str().unwrap(),
                            profile.join("AppData/Roaming").to_string_lossy()
                        );
                    }
                    if provider == "google" {
                        let host_home = parent_home.clone();
                        let host_system = std::env::var_os("SystemRoot");
                        let browser = BrowserSignIn::with_helper(
                            "google",
                            Arc::new(move |_| {
                                assert_eq!(std::env::var_os("USERPROFILE"), host_home);
                                assert_eq!(std::env::var_os("SystemRoot"), host_system);
                                Ok(())
                            }),
                            env!("CARGO_BIN_EXE_process-fixture").into(),
                        )
                        .unwrap();
                        let mut args = runtime::antigravity_arguments();
                        args.push("--browser-sign-in-fixture".into());
                        let mut client = sign_in::antigravity(
                            &binary,
                            &args,
                            workspace.path(),
                            CancellationToken::new(),
                            browser,
                        )
                        .await
                        .unwrap();
                        let observed = client
                            .request(
                                "fixture/isolation",
                                serde_json::json!({}),
                                Arc::new(|_| {}),
                                Arc::default(),
                                CancellationToken::new(),
                                Duration::from_secs(10),
                            )
                            .await
                            .unwrap();
                        assert_eq!(
                            observed["environment"]["HOME"].as_str().unwrap(),
                            profile.to_string_lossy()
                        );
                        assert_eq!(
                            observed["environment"]["LOCALAPPDATA"].as_str().unwrap(),
                            profile.join("AppData/Local").to_string_lossy()
                        );
                        #[cfg(windows)]
                        {
                            assert!(Path::new(
                                observed["environment"]["SYSTEMROOT"].as_str().unwrap()
                            )
                            .starts_with(workspace.path()));
                            let roots = Path::new(
                                observed["environment"]["SSL_CERT_FILE"].as_str().unwrap(),
                            );
                            assert!(roots.starts_with(workspace.path()));
                            let roots = std::fs::read_to_string(roots).unwrap();
                            assert!(roots.starts_with("-----BEGIN CERTIFICATE-----"));
                            assert!(!roots.contains("PRIVATE KEY"));
                        }
                        #[cfg(unix)]
                        {
                            let env = &observed["environment"];
                            assert_eq!(env["BROWSER"], env!("CARGO_BIN_EXE_process-fixture"));
                            assert_eq!(
                                env["SYSTEMROOT"].as_str(),
                                std::env::var("SYSTEMROOT").ok().as_deref()
                            );
                            assert_eq!(
                                env["SSL_CERT_FILE"].as_str(),
                                std::env::var("SSL_CERT_FILE").ok().as_deref()
                            );
                            let paths = std::env::split_paths(env["PATH"].as_str().unwrap())
                                .collect::<Vec<_>>();
                            assert_eq!(
                                paths,
                                [
                                    binary.parent().unwrap(),
                                    Path::new("/usr/bin"),
                                    Path::new("/bin")
                                ]
                            );
                        }
                    }
                },
            )
            .await;
        }
        if provider == "google" {
            assert_ne!(scopes[0], scopes[1]);
        }
    }
    assert_eq!(
        std::fs::read(&sentinel).unwrap(),
        b"independent installation unchanged"
    );
    assert_eq!(std::fs::read_dir(&host).unwrap().count(), 1);
    assert_eq!(std::env::var_os("USERPROFILE"), parent_home);
    assert_eq!(std::env::var_os("CODEX_HOME"), parent_codex);
    let outside = runner::run(
        Path::new(env!("CARGO_BIN_EXE_process-fixture")),
        &["isolation-probe".into()],
        temp.path(),
        "",
        Duration::from_secs(5),
        CancellationToken::new(),
        |_| Ok(()),
    )
    .await
    .unwrap_err();
    assert_eq!(outside.code, "RUNTIME_ISOLATION");
}

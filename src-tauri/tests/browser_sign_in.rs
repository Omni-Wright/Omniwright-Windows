#![cfg(feature = "developer-tools")]
use prompt_router_core::{
    core::errors::AppError,
    execution::sign_in::{self, BrowserSignIn},
};
use std::sync::{Arc, Mutex};
use tokio_util::sync::CancellationToken;

#[tokio::test]
async fn google_certificate_failure_is_distinct_from_a_rejected_sign_in_code() {
    let temp = tempfile::tempdir().unwrap();
    for (flag, expected) in [
        ("--tls-error-fixture", "TLS_CERTIFICATE"),
        ("--invalid-grant-fixture", "AUTH_CODE_REJECTED"),
    ] {
        let browser = BrowserSignIn::with_helper(
            "google",
            Arc::new(|_| Ok(())),
            env!("CARGO_BIN_EXE_process-fixture").into(),
        )
        .unwrap();
        let error = sign_in::antigravity(
            std::path::Path::new(env!("CARGO_BIN_EXE_process-fixture")),
            &[
                "acp".into(),
                "--gemini-dir".into(),
                temp.path().to_string_lossy().into_owned(),
                flag.into(),
            ],
            temp.path(),
            CancellationToken::new(),
            browser,
        )
        .await
        .err()
        .unwrap();
        assert_eq!(error.code, expected);
        assert!(!error.message.contains("private-state-value"));
    }
}

#[tokio::test]
async fn codex_login_hands_off_the_url_and_waits_for_its_own_completion() {
    let temp = tempfile::tempdir().unwrap();
    let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let sink = count.clone();
    let browser = BrowserSignIn::new(
        "openai",
        Arc::new(move |url| {
            assert!(url.starts_with("https://auth.openai.com/oauth/authorize?"));
            sink.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }),
    )
    .unwrap();
    sign_in::codex(
        std::path::Path::new(env!("CARGO_BIN_EXE_process-fixture")),
        temp.path(),
        CancellationToken::new(),
        browser,
    )
    .await
    .unwrap();
    assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[tokio::test]
async fn codex_login_cancels_its_callback_and_rejects_failed_completion() {
    let temp = tempfile::tempdir().unwrap();
    let binary = std::path::Path::new(env!("CARGO_BIN_EXE_process-fixture"));
    std::fs::write(temp.path().join("wait-for-cancel"), b"").unwrap();
    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    let browser = BrowserSignIn::new(
        "openai",
        Arc::new(move |_| {
            stop.cancel();
            Ok(())
        }),
    )
    .unwrap();
    assert_eq!(
        sign_in::codex(binary, temp.path(), cancel, browser)
            .await
            .unwrap_err()
            .code,
        "CANCELLED"
    );
    std::fs::remove_file(temp.path().join("wait-for-cancel")).unwrap();
    std::fs::write(temp.path().join("fail-login"), b"").unwrap();
    let browser = BrowserSignIn::new("openai", Arc::new(|_| Ok(()))).unwrap();
    assert_eq!(
        sign_in::codex(binary, temp.path(), CancellationToken::new(), browser)
            .await
            .unwrap_err()
            .code,
        "AUTH_REQUIRED"
    );
}

#[tokio::test]
async fn antigravity_explicit_login_opens_the_browser_instead_of_adopting_a_cached_account() {
    let temp = tempfile::tempdir().unwrap();
    let cache = temp.path().join(".gemini/antigravity-cli/cache");
    std::fs::create_dir_all(&cache).unwrap();
    std::fs::write(
        cache.join("acp-auth-state.json"),
        br#"{"methodId":"oauth-personal"}"#,
    )
    .unwrap();
    let opened = Arc::new(Mutex::new(Vec::new()));
    let sink = opened.clone();
    let browser = BrowserSignIn::with_helper(
        "google",
        Arc::new(move |url| {
            sink.lock().unwrap().push(url.to_owned());
            Ok(())
        }),
        env!("CARGO_BIN_EXE_process-fixture").into(),
    )
    .unwrap();
    sign_in::antigravity(
        std::path::Path::new(env!("CARGO_BIN_EXE_process-fixture")),
        &[
            "acp".into(),
            "--gemini-dir".into(),
            temp.path().to_string_lossy().into_owned(),
            "--browser-sign-in-fixture".into(),
        ],
        temp.path(),
        CancellationToken::new(),
        browser,
    )
    .await
    .unwrap();
    assert_eq!(
        *opened.lock().unwrap(),
        ["https://accounts.google.com/o/oauth2/v2/auth?state=private-fixture"]
    );
}

#[tokio::test]
async fn claude_browser_hook_uses_automatic_callback_and_deduplicates_stderr() {
    let temp = tempfile::tempdir().unwrap();
    let binary = temp.path().join("claude.exe");
    std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
    let signal = temp.path().join("browser-opened");
    let browser = BrowserSignIn::with_helper(
        "claude",
        Arc::new(move |url| {
            assert_eq!(
                url,
                "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A12345%2Fcallback&state=private-fixture&code=true"
            );
            std::fs::write(&signal, b"opened")?;
            Ok(())
        }),
        env!("CARGO_BIN_EXE_process-fixture").into(),
    )
    .unwrap();
    sign_in::claude(&binary, temp.path(), CancellationToken::new(), browser)
        .await
        .unwrap();
    assert!(temp.path().join("browser-opened").is_file());
}

#[tokio::test]
async fn browser_failure_and_cancellation_stop_login_without_exposing_oauth_urls() {
    let temp = tempfile::tempdir().unwrap();
    let binary = temp.path().join("claude.exe");
    std::fs::copy(env!("CARGO_BIN_EXE_process-fixture"), &binary).unwrap();
    let browser = BrowserSignIn::with_helper(
        "claude",
        Arc::new(|url| Err(AppError::new("RAW", url))),
        env!("CARGO_BIN_EXE_process-fixture").into(),
    )
    .unwrap();
    let error = sign_in::claude(
        &binary,
        temp.path(),
        CancellationToken::new(),
        browser.clone(),
    )
    .await
    .unwrap_err();
    assert_eq!(error.code, "BROWSER");
    assert!(!error.message.contains("private-fixture"));
    let cancel = CancellationToken::new();
    cancel.cancel();
    let error = sign_in::claude(&binary, temp.path(), cancel, browser)
        .await
        .unwrap_err();
    assert_eq!(error.code, "CANCELLED");
}

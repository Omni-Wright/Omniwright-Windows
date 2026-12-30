pub mod browser_return;
use crate::core::{
    errors::{AppError, Result},
    state::AppState,
};
use serde::{Deserialize, Serialize};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, State};
use tokio::sync::Mutex;

#[cfg(debug_assertions)]
const BASE: &str = match option_env!("OMNIWRIGHT_QA_AUTH_URL") {
    Some(url) => url,
    None => "https://omniwright.in/auth/v1",
};
#[cfg(not(debug_assertions))]
const BASE: &str = "https://omniwright.in/auth/v1";
#[cfg(debug_assertions)]
pub const PROJECT: &str = match option_env!("OMNIWRIGHT_QA_AUTH_URL") {
    None => "omniwright",
    Some(_) => match option_env!("OMNIWRIGHT_QA_AUTH_PROJECT") {
        Some(project) => project,
        None => "omniwright-qa",
    },
};
#[cfg(not(debug_assertions))]
pub const PROJECT: &str = "omniwright";
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    id: String,
    email: String,
    expires_at: u64,
    #[serde(default)]
    storage_key: String,
    #[serde(default)]
    generation: String,
}
#[derive(Clone, Deserialize)]
struct Session {
    token: String,
    #[serde(flatten)]
    user: Identity,
}
#[derive(Default, Clone)]
pub struct Auth(Arc<Mutex<Option<Session>>>);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn required() -> AppError {
    AppError::new(
        "LOGIN_REQUIRED",
        "Sign in to Omniwright to use this feature.",
    )
}
fn offline() -> AppError {
    AppError::new(
        "AUTH_CONNECTION",
        "Could not reach Omniwright accounts. Check your connection and try again.",
    )
}
#[tauri::command]
pub fn auth_browser_url(method: String) -> Result<String> {
    if !matches!(method.as_str(), "google" | "email") {
        return Err(AppError::new(
            "AUTH_METHOD",
            "Choose a supported browser sign-in method.",
        ));
    }
    Ok(format!("{BASE}/connect?method={method}"))
}
fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(!(cfg!(debug_assertions) && BASE == "http://127.0.0.1:18794/auth/v1"))
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| offline())
}

// New native commands are private unless explicitly included in the guest surface.
pub fn guest_command(command: &str) -> bool {
    matches!(
        command,
        "auth_status"
            | "chat_draft_read"
            | "chat_draft_save"
            | "agent_catalog"
            | "auth_login"
            | "auth_email"
            | "auth_code"
            | "auth_logout"
            | "release_window"
            | "window_state"
            | "hide_window"
            | "show_window"
            | "copy_text"
            | "open_external"
            | "auth_browser_url"
            | "auth_browser_begin"
            | "auth_browser_wait"
            | "auth_browser_cancel"
            | "provider_connections"
            | "provider_accounts"
            | "provider_packages"
            | "check_provider_updates"
            | "provider_install_status"
            | "install_providers"
            | "set_provider_enabled"
            | "set_provider_default"
            | "configure_agent_provider"
            | "sign_in_provider"
            | "provider_operations"
            | "set_provider_account_email"
            | "rename_provider_account"
            | "select_provider_account"
            | "refresh_provider_account"
            | "sign_out_provider_account"
            | "provider_status"
            | "test_provider"
            | "update_configuration"
            | "check_update"
            | "install_update"
            | "respond_permission"
            | "pending_permissions"
            | "message_images"
            | "list_conversations"
            | "create_conversation"
            | "get_conversation_context"
            | "save_conversation_context"
            | "get_conversation"
            | "get_interaction_state"
            | "update_conversation"
            | "delete_conversation"
            | "get_settings"
            | "save_settings"
            | "routing_preview"
            | "start_chat"
            | "active_chats"
            | "attach_execution"
            | "cancel_execution"
            | "import_answer"
            | "context_status"
            | "compact_conversation"
            | "clear_compaction"
            | "list_memories"
            | "save_memory"
            | "delete_memory"
            | "get_usage"
            | "data_info"
            | "reset_settings"
            | "read_document"
            | "export_response"
            | "skill_settings"
            | "builtin_skills"
            | "save_skill_settings"
    )
}
fn revoke(state: &AppState) {
    state.db.revoke_access();
    state.permissions.cancel_all();
    state.clear_fallback_reviews();
    crate::workspace::reset_root();
    if let Ok(mut tickets) = state.import_tickets.lock() {
        tickets.clear();
    }
    state.automations.pause_for_logout();
    state.terminals.shutdown();
    state.mcp.shutdown();
    if let Ok(active) = state.active.lock() {
        for token in active.values() {
            token.cancel();
        }
    }
}
const RECHECK: Duration = Duration::from_secs(120);
const LEASE_SECONDS: u64 = 300;

fn renewed_deadline(
    now: u64,
    expires: u64,
    still_active: bool,
    verification: Result<bool>,
) -> Option<u64> {
    if !still_active || now >= expires {
        return Some(0);
    }
    match verification {
        Ok(true) => Some(expires.min(now.saturating_add(LEASE_SECONDS))),
        Ok(false) => Some(0),
        Err(_) => None,
    }
}

pub fn initialize(app: &mut tauri::App, state: AppState) {
    let auth = Auth::default();
    app.manage(auth.clone());
    let handle = app.handle().clone();
    let lease_state = state.clone();
    let lease_auth = auth.clone();
    let lease_handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let mut guard = lease_auth.0.lock().await;
            if guard.is_some() && !lease_state.db.has_access() {
                *guard = None;
                expire_local(&lease_handle, &lease_state).await;
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(RECHECK).await;
            let Some(session) = auth.0.lock().await.clone() else {
                continue;
            };
            let result = verify(&session).await;
            let mut guard = auth.0.lock().await;
            if !guard
                .as_ref()
                .is_some_and(|current| same_session(current, &session))
            {
                continue;
            }
            match renewed_deadline(
                now(),
                session.user.expires_at,
                state.db.has_access(),
                result,
            ) {
                None => continue,
                Some(0) => {
                    *guard = None;
                    expire_local(&handle, &state).await;
                }
                Some(deadline) => state.db.set_access_until(deadline),
            }
        }
    });
}
fn same_session(current: &Session, expected: &Session) -> bool {
    current.token == expected.token && current.user.generation == expected.user.generation
}
async fn expire_local(app: &tauri::AppHandle, state: &AppState) {
    let _ = transition(app, state, None, true).await;
}
async fn verify(session: &Session) -> Result<bool> {
    if session.user.expires_at <= now() {
        return Ok(false);
    }
    let response = client()?
        .get(format!("{BASE}/session"))
        .bearer_auth(&session.token)
        .send()
        .await
        .map_err(|_| offline())?;
    if matches!(response.status().as_u16(), 401 | 403) {
        return Ok(false);
    }
    if !response.status().is_success() {
        return Err(offline());
    }
    let bytes = response.bytes().await.map_err(|_| offline())?;
    let user: Identity = serde_json::from_slice(&bytes).map_err(|_| offline())?;
    Ok(user.id == session.user.id && user.expires_at == session.user.expires_at)
}
#[tauri::command]
pub async fn auth_status(
    auth: State<'_, Auth>,
    state: State<'_, AppState>,
) -> Result<Option<Identity>> {
    let guard = auth.0.lock().await;
    Ok(guard
        .as_ref()
        .filter(|_| state.db.has_access())
        .map(|session| session.user.clone()))
}
#[tauri::command]
pub async fn auth_login(
    app: tauri::AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, AppState>,
    owner: crate::owner_state::OwnerTransition,
    email: String,
    password: String,
    signup: bool,
) -> Result<Identity> {
    if email.len() > 254 || !(12..=128).contains(&password.chars().count()) {
        return Err(AppError::new(
            "AUTH",
            "Enter a valid email and a password of 12 to 128 characters.",
        ));
    }
    let path = if signup { "signup" } else { "login" };
    let mut body = serde_json::json!({"email":email,"password":password});
    if signup {
        body["signupResult"] = "v2".into();
    }
    sign_in(app, auth, state, owner, path, body.to_string(), None).await
}

#[tauri::command]
pub async fn auth_email(email: String, reset: bool) -> Result<()> {
    if email.len() > 254 || !email.contains('@') {
        return Err(AppError::new("AUTH", "Enter a valid email address."));
    }
    post(
        if reset { "reset" } else { "otp" },
        serde_json::json!({"email":email}).to_string(),
    )
    .await?;
    Ok(())
}

#[tauri::command]
pub async fn auth_code(
    app: tauri::AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, AppState>,
    owner: crate::owner_state::OwnerTransition,
    code: String,
    email: Option<String>,
    attempt: Option<String>,
) -> Result<Identity> {
    let path = if email.is_some() {
        "verify"
    } else {
        "exchange"
    };
    if (path == "verify" && (code.len() != 8 || !code.bytes().all(|b| b.is_ascii_digit())))
        || (path == "exchange"
            && (code.len() != 43
                || !code
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')))
    {
        return Err(AppError::new("AUTH", "Check the code and try again."));
    }
    let mut input = serde_json::json!({"email":email,"code":code});
    if let Some(attempt) = attempt.as_deref() {
        if path != "exchange" {
            return Err(AppError::new("AUTH", "Choose a valid sign-in method."));
        }
        input["verifier"] =
            browser_return::verifier(attempt, &state.db.transition_generation()?)?.into();
    }
    sign_in(app, auth, state, owner, path, input.to_string(), attempt).await
}

async fn post(path: &str, body: String) -> Result<reqwest::Response> {
    let response = client()?
        .post(format!("{BASE}/{path}"))
        .header("Content-Type", "application/json")
        .body(body)
        .send()
        .await
        .map_err(|_| offline())?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let payload = response
            .json::<serde_json::Value>()
            .await
            .unwrap_or_default();
        return Err(response_error(path, status, payload["code"].as_str()));
    }
    Ok(response)
}

fn response_error(path: &str, status: u16, service_code: Option<&str>) -> AppError {
    let (code, message) = match status {
        400 => (
            "AUTH_INVALID_INPUT",
            "Check your email and sign-in details.",
        ),
        401 if matches!(path, "exchange" | "verify") => (
            "AUTH_CODE_INVALID_OR_EXPIRED",
            "Invalid or expired code. Request a new one.",
        ),
        403 if matches!(path, "signup" | "login") => (
            "EMAIL_VERIFICATION_REQUIRED",
            "Verify your email before signing in. Check your inbox or use an email code.",
        ),
        401 => ("AUTH_INVALID_CREDENTIALS", "Invalid email or password."),
        409 if path=="otp" && service_code==Some("OTP_NO_LONGER_CURRENT") => (
            "OTP_NO_LONGER_CURRENT",
            "That request expired or was replaced. Use the code from your newest request or send another.",
        ),
        503 if path=="otp" && service_code==Some("OTP_DELIVERY_UNAVAILABLE") => (
            "OTP_DELIVERY_UNAVAILABLE",
            "We could not deliver the email code. Check your address and request another code or sign in with your password.",
        ),
        409 => (
            "AUTH_ACCOUNT_CONFLICT",
            "Unable to create this account. Try signing in.",
        ),
        503 if path == "signup" && service_code == Some("VERIFICATION_DELIVERY_UNAVAILABLE") => (
            "VERIFICATION_DELIVERY_UNAVAILABLE",
            "We could not confirm delivery. Try signing in with an email code.",
        ),
        429 => (
            "AUTH_RATE_LIMITED",
            "Too many attempts. Try again in a minute.",
        ),
        _ => (
            "AUTH_SERVICE_UNAVAILABLE",
            "Account service unavailable. Try again later.",
        ),
    };
    AppError::new(code, message)
}

async fn reset_windows(app: &tauri::AppHandle) {
    app.state::<crate::code_preview::PreviewHub>().reset(app);
    app.state::<crate::android::Hub>().reset().await;
}

// Called with the Auth lock held. The frontend confirms ordinary unsaved
// work first. Expiry and logout must be able to cancel busy native work.
async fn transition(
    app: &tauri::AppHandle,
    state: &AppState,
    next: Option<&Identity>,
    expired: bool,
) -> Result<String> {
    browser_return::cancel();
    let previous = state.db.transition_generation().ok();
    revoke(state);
    let event = if expired {
        "omniwright_session_expired"
    } else {
        "omniwright_owner_changed"
    };
    let _ = app.emit(event, previous);
    reset_windows(app).await;
    let deadline = next.map_or(0, |user| {
        user.expires_at.min(now().saturating_add(LEASE_SECONDS))
    });
    state
        .db
        .switch_owner(next.map(|user| user.id.as_str()), deadline)
        .await?;
    state.db.generation()
}

async fn end_remote_session(session: Session) -> bool {
    let Ok(http) = client() else { return false };
    http.post(format!("{BASE}/logout"))
        .bearer_auth(session.token)
        .send()
        .await
        .is_ok_and(|response| response.status().is_success())
}

fn decode_sign_in(path: &str, status: u16, bytes: &[u8], current: u64) -> Result<Session> {
    if path == "signup" && status == 202 {
        let result: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| offline())?;
        if result["state"] != "verification_pending" {
            return Err(offline());
        }
        return Err(AppError::new(
            "EMAIL_VERIFICATION_REQUIRED",
            "Check your inbox for a verification link, then sign in. You can also use an email code.",
        ));
    }
    if status != 200 || path == "signup" {
        return Err(offline());
    }
    let session: Session = serde_json::from_slice(bytes).map_err(|_| offline())?;
    if session.user.expires_at <= current || session.token.len() != 43 || session.user.id.is_empty()
    {
        return Err(offline());
    }
    Ok(session)
}

async fn sign_in(
    app: tauri::AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, AppState>,
    owner: crate::owner_state::OwnerTransition,
    path: &str,
    body: String,
    attempt: Option<String>,
) -> Result<Identity> {
    let mut guard = auth.0.lock().await;
    owner.check(&state)?;
    if guard.is_some() && state.db.has_access() {
        return Err(AppError::new("AUTH", "Sign out before switching accounts."));
    }
    let _reservation = state.reserve()?;
    let response = post(path, body).await?;
    let status = response.status().as_u16();
    let bytes = response.bytes().await.map_err(|_| offline())?;
    let mut session = decode_sign_in(path, status, &bytes, now())?;
    if let Some(attempt) = attempt {
        let confirmed = state
            .db
            .transition_generation()
            .and_then(|generation| browser_return::verifier(&attempt, &generation));
        if let Err(error) = confirmed {
            drop(guard);
            drop(_reservation);
            let _ = end_remote_session(session).await;
            return Err(error);
        }
    }
    *guard = None;
    let opened = transition(&app, &state, Some(&session.user), false)
        .await
        .and_then(|generation| {
            let path = state.db.path()?;
            let key = path
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|name| name.to_str())
                .ok_or_else(offline)?;
            Ok((generation, key.to_owned()))
        });
    let (generation, storage_key) = match opened {
        Ok(value) => value,
        Err(error) => {
            revoke(&state);
            drop(guard);
            drop(_reservation);
            let _ = end_remote_session(session).await;
            return Err(error);
        }
    };
    session.user.generation = generation;
    session.user.storage_key = storage_key;
    let identity = session.user.clone();
    *guard = Some(session);
    Ok(identity)
}
#[tauri::command]
pub async fn auth_logout(
    app: tauri::AppHandle,
    auth: State<'_, Auth>,
    state: State<'_, AppState>,
    owner: crate::owner_state::OwnerTransition,
    result_version: Option<u8>,
) -> Result<serde_json::Value> {
    if result_version.is_some_and(|version| version != 2) {
        return Err(AppError::new(
            "AUTH_INVALID_INPUT",
            "Unsupported sign-out result version.",
        ));
    }
    let mut guard = auth.0.lock().await;
    owner.check(&state)?;
    let session = guard.take();
    let guest = transition(&app, &state, None, false).await;
    drop(guard);
    // A failed guest store open must not strand a usable remote session.
    let revoked = match session {
        Some(session) => end_remote_session(session).await,
        None => true,
    };
    let generation = guest?;
    Ok(logout_reply(revoked, &generation, result_version))
}

fn logout_reply(revoked: bool, generation: &str, version: Option<u8>) -> serde_json::Value {
    if version == Some(2) {
        serde_json::json!({"revoked": revoked, "generation": generation})
    } else {
        serde_json::json!(revoked)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn rechecks_cannot_revive_a_lapsed_lease_or_extend_an_outage() {
        assert_eq!(RECHECK.as_secs(), 120);
        let mut deadline = 300;
        for t in [120, 240, 299, 300] {
            if let Some(next) = renewed_deadline(t, 500, t < deadline, Err(offline())) {
                deadline = next;
            }
            assert_eq!(deadline, if t < 300 { 300 } else { 0 });
        }
        assert_eq!(renewed_deadline(120, 800, true, Ok(true)), Some(420));
        assert_eq!(renewed_deadline(120, 200, true, Ok(true)), Some(200));
        assert_eq!(renewed_deadline(120, 800, true, Ok(false)), Some(0));
        assert_eq!(renewed_deadline(300, 800, false, Ok(true)), Some(0));
        assert_eq!(renewed_deadline(800, 800, true, Ok(true)), Some(0));
    }

    #[test]
    fn signup_never_opens_a_store_from_pending_localized_or_unexpected_responses() {
        let session = serde_json::json!({"token":"z".repeat(43),"email":"test@example.invalid","id":"account","expiresAt":900});
        for message in ["Verify your email", "Adresse bestätigen", "ইমেল যাচাই করুন"]
        {
            let body = serde_json::json!({"state":"verification_pending","message":message});
            let pending = decode_sign_in("signup", 202, body.to_string().as_bytes(), 100);
            assert_eq!(pending.err().unwrap().code, "EMAIL_VERIFICATION_REQUIRED");
            assert_eq!(
                response_error("signup", 403, None).code,
                "EMAIL_VERIFICATION_REQUIRED"
            );
            assert!(decode_sign_in("login", 200, body.to_string().as_bytes(), 100).is_err());
        }
        let bytes = serde_json::to_vec(&session).unwrap();
        assert!(decode_sign_in("signup", 200, &bytes, 100).is_err());
        assert!(decode_sign_in("login", 202, &bytes, 100).is_err());
        assert!(decode_sign_in("login", 200, &bytes, 900).is_err());
        assert_eq!(
            decode_sign_in("login", 200, &bytes, 100).unwrap().user.id,
            "account"
        );
    }

    #[test]
    fn signout_results_preserve_legacy_clients_and_bind_the_committed_guest_generation() {
        assert_eq!(logout_reply(true, "guest-1", None), serde_json::json!(true));
        assert_eq!(
            logout_reply(false, "guest-1", Some(2)),
            serde_json::json!({"revoked": false, "generation": "guest-1"})
        );
    }
    #[test]
    fn service_failures_are_typed_without_misreporting_delivery() {
        assert_eq!(
            response_error("otp", 409, Some("OTP_NO_LONGER_CURRENT")).code,
            "OTP_NO_LONGER_CURRENT"
        );
        assert_eq!(
            response_error("otp", 503, Some("OTP_DELIVERY_UNAVAILABLE")).code,
            "OTP_DELIVERY_UNAVAILABLE"
        );
        assert_eq!(
            response_error("login", 503, Some("OTP_DELIVERY_UNAVAILABLE")).code,
            "AUTH_SERVICE_UNAVAILABLE"
        );
        for code in [
            None,
            Some("AUTH_SERVICE_UNAVAILABLE"),
            Some("untrusted-copy"),
        ] {
            assert_eq!(
                response_error("signup", 503, code).code,
                "AUTH_SERVICE_UNAVAILABLE"
            );
        }
        assert_eq!(
            response_error("signup", 503, Some("VERIFICATION_DELIVERY_UNAVAILABLE")).code,
            "VERIFICATION_DELIVERY_UNAVAILABLE"
        );
        assert_eq!(
            response_error("login", 503, Some("VERIFICATION_DELIVERY_UNAVAILABLE")).code,
            "AUTH_SERVICE_UNAVAILABLE"
        );
        assert_eq!(
            response_error("signup", 403, None).code,
            "EMAIL_VERIFICATION_REQUIRED"
        );
        assert_eq!(
            response_error("verify", 401, None).code,
            "AUTH_CODE_INVALID_OR_EXPIRED"
        );
        assert_eq!(
            response_error("exchange", 401, Some("arbitrary-copy")).code,
            "AUTH_CODE_INVALID_OR_EXPIRED"
        );
        assert_eq!(response_error("login", 429, None).code, "AUTH_RATE_LIMITED");
    }
    #[test]
    fn browser_sign_in_uses_the_compiled_auth_service_and_supported_methods() {
        assert_eq!(
            super::auth_browser_url("google".into()).unwrap(),
            format!("{}/connect?method=google", super::BASE)
        );
        assert_eq!(
            super::auth_browser_url("email".into()).unwrap(),
            format!("{}/connect?method=email", super::BASE)
        );
        assert!(super::auth_browser_url("google&return=https://example.org".into()).is_err());
    }
    use super::*;
    #[test]
    fn delayed_verification_cannot_extend_a_different_login_or_reopened_owner_session() {
        let session = |token: &str, generation: &str| Session {
            token: token.into(),
            user: Identity {
                id: "A".into(),
                email: "a@example.invalid".into(),
                expires_at: u64::MAX,
                storage_key: "owner-a".into(),
                generation: generation.into(),
            },
        };
        let first = session("one", "first");
        assert!(same_session(&first, &first.clone()));
        assert!(!same_session(&session("two", "first"), &first));
        assert!(!same_session(&session("one", "second"), &first));
    }
    #[tokio::test]
    async fn revocation_stops_work_while_chat_or_provider_operation_is_busy() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(
            crate::database::Database::open_desktop(root.path())
                .await
                .unwrap(),
        );
        state.db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let pinned = state.pin().unwrap();
        let old = pinned.db.generation().unwrap();
        let operation = state.reserve_provider_sign_in("openai", "default").unwrap();
        assert!(state.reserve().is_err());
        revoke(&state);
        assert!(operation.cancel.is_cancelled());
        assert!(pinned.db.generation().is_err());
        assert_ne!(old, state.db.transition_generation().unwrap());
        drop(operation);
        state.db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        let _running = state.reserve_chat("busy").unwrap();
        assert!(state.reserve().is_err());
        revoke(&state);
        assert!(state.pin().is_err());
        assert!(!pinned.db.has_access());
        state.db.close().await;
    }

    #[tokio::test]
    async fn account_switch_regression() {
        let root = tempfile::tempdir().unwrap();
        let legacy = crate::database::Database::open(&root.path().join("router.db"))
            .await
            .unwrap();
        let old = legacy.create_conversation(Some("legacy")).await.unwrap();
        legacy.close().await;
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        assert!(db.has_legacy_store());
        assert!(db.detail(&old.id).await.is_err());
        let state = AppState::new(db);
        let db = &state.db;
        let guest = db.create_conversation(Some("guest")).await.unwrap();
        let guest_marker = uuid::Uuid::new_v4().to_string();
        db.append(&guest.id, "user", &guest_marker, "complete")
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let a_path = db.path().unwrap();
        assert!(db.detail(&old.id).await.is_err());
        let delayed = db.pin().unwrap();
        let title = uuid::Uuid::new_v4().to_string();
        let chat = db.create_conversation(Some(&title)).await.unwrap();
        db.append(&chat.id, "assistant", "fixture response", "complete")
            .await
            .unwrap();
        let project = db
            .create_design("fixture image".into(), String::new(), "images".into())
            .await
            .unwrap();
        let config = serde_json::json!({
            "schemaVersion": 1,
            "connections": [{
                "name":"fixture connection", "format":"openai-chat",
                "url":"http://127.0.0.1:8080/v1/chat/completions", "apiKey":"",
                "enabled":true, "models":[{"id":"test","contextWindow":65536}]
            }]
        });
        crate::providers::api::save(db, &config.to_string())
            .await
            .unwrap();
        assert_eq!(db.conversations(&title).await.unwrap().len(), 1);
        revoke(&state);
        assert!(!db.has_access());
        assert!(db.detail(&chat.id).await.is_err());
        db.switch_owner(None, 0).await.unwrap();
        let original_guest = db.detail(&guest.id).await.unwrap();
        assert_eq!(original_guest.messages.len(), 1);
        assert_eq!(original_guest.messages[0].content, guest_marker);
        let guest_reads_a = db.detail(&chat.id).await.is_ok();
        let guest_searches_a = !db.conversations(&title).await.unwrap().is_empty();
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(crate::database::legacy::preview(db, &a_path).await.is_err());
        assert!(
            crate::database::legacy::preview(db, &db.legacy_path().unwrap())
                .await
                .is_ok()
        );
        assert!(delayed
            .create_conversation(Some("late write"))
            .await
            .is_err());
        assert!(db.conversations("late write").await.unwrap().is_empty());
        let b_reads_a = db.detail(&chat.id).await.is_ok();
        assert!(db
            .append(&chat.id, "user", "foreign write", "complete")
            .await
            .is_err());
        assert!(db.detail(&chat.id).await.is_err());
        assert!(db.conversations("foreign write").await.unwrap().is_empty());
        let b_reads_project = db.design_project(project.info.id.clone()).await.is_ok();
        let b_reads_api = crate::providers::api::json(db)
            .await
            .unwrap()
            .contains("fixture connection");
        db.close().await;
        let reopened = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        reopened.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert_eq!(reopened.path().unwrap(), a_path);
        let original = reopened.detail(&chat.id).await.unwrap();
        assert_eq!(original.messages.len(), 1);
        assert_eq!(original.messages[0].content, "fixture response");
        assert!(reopened.design_project(project.info.id).await.is_ok());
        assert!(crate::providers::api::json(&reopened)
            .await
            .unwrap()
            .contains("fixture connection"));
        reopened.close().await;
        let legacy = crate::database::Database::open(&root.path().join("router.db"))
            .await
            .unwrap();
        assert!(legacy.detail(&old.id).await.is_ok());
        legacy.close().await;
        assert_eq!(
            [
                guest_reads_a,
                guest_searches_a,
                b_reads_a,
                b_reads_project,
                b_reads_api
            ],
            [false; 5],
            "guest chat, guest search, B chat, B project, B API"
        );
    }

    #[tokio::test]
    async fn failed_owner_open_never_falls_back_or_inherits_access() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        let blocked = db.path().unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let chat = db.create_conversation(Some("A retained")).await.unwrap();
        std::fs::remove_file(&blocked).unwrap();
        std::fs::create_dir(&blocked).unwrap();
        assert!(db.switch_owner(Some("B"), u64::MAX).await.is_err());
        assert!(!db.has_access());
        assert!(db.path().is_err());
        assert!(db.conversations("").await.is_err());
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert!(db.detail(&chat.id).await.is_ok());
        db.switch_owner(None, 0).await.unwrap();
        let (a, b) = tokio::join!(
            db.switch_owner(Some("A"), u64::MAX),
            db.switch_owner(Some("C"), u64::MAX)
        );
        assert!(a.is_ok() && b.is_ok());
        db.close().await;
    }

    #[tokio::test]
    async fn immutable_uid_mapping_is_stable_and_separate_between_trusted_projects() {
        let root = tempfile::Builder::new()
            .prefix("owner-unicode-测试-")
            .tempdir()
            .unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        let guest = db.path().unwrap();
        db.switch_owner(Some("same-uid"), u64::MAX).await.unwrap();
        let original = db.path().unwrap();
        let mut user: Identity = serde_json::from_value(serde_json::json!({
            "id":"same-uid","email":"old@example.invalid","expiresAt":900
        }))
        .unwrap();
        user.email = "changed@example.invalid".into();
        db.switch_owner(Some(&user.id), u64::MAX).await.unwrap();
        assert_eq!(db.path().unwrap(), original);
        let chat = db
            .create_conversation(Some("Original identity data"))
            .await
            .unwrap();
        db.close().await;
        let other =
            crate::database::Database::open_desktop_for_project(root.path(), "omniwright-staging")
                .await
                .unwrap();
        assert_ne!(other.path().unwrap(), guest);
        other
            .switch_owner(Some("same-uid"), u64::MAX)
            .await
            .unwrap();
        assert_ne!(other.path().unwrap(), original);
        assert!(other.detail(&chat.id).await.is_err());
        other.close().await;
        let reopened = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        reopened
            .switch_owner(Some("same-uid"), u64::MAX)
            .await
            .unwrap();
        assert_eq!(reopened.path().unwrap(), original);
        assert!(reopened.detail(&chat.id).await.is_ok());
        reopened.close().await;
        assert!(
            crate::database::Database::open_desktop_for_project(root.path(), "../untrusted")
                .await
                .is_err()
        );
    }

    #[test]
    fn guest_commands_are_restricted() {
        for name in [
            "start_chat",
            "sign_in_provider",
            "auth_login",
            "provider_accounts",
        ] {
            assert!(guest_command(name));
        }
        for name in [
            "code_terminal_open",
            "code_workspace_import_png",
            "android_install",
            "desktop_modules",
            "agent_extension_connect",
            "agent_extension_reply",
            "module_check",
            "module_install",
            "module_remove",
            "plugin_hardware",
            "create_design_project",
            "list_design_projects",
            "export_artwork",
            "save_api_models_json",
            "api_models_json",
            "orchestrators",
            "save_orchestrators",
            "add_provider_account",
            "unknown",
        ] {
            assert!(!guest_command(name));
        }
    }
}

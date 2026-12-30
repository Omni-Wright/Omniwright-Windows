use crate::core::state::AppState;
use std::ops::Deref;
use tauri::ipc::{CommandArg, CommandItem, InvokeError};

// A native command keeps the store captured at dispatch, including across awaits.
#[derive(Clone)]
pub struct OwnerState(AppState);
pub fn event_payload(
    db: &crate::database::Database,
    mut payload: serde_json::Value,
) -> Option<serde_json::Value> {
    let generation = db.generation().ok()?;
    payload
        .as_object_mut()?
        .insert("ownerGeneration".into(), generation.into());
    Some(payload)
}
pub fn emit_permissions(
    app: &tauri::AppHandle,
    db: &crate::database::Database,
    permissions: &crate::transport::acp::PermissionBroker,
) {
    use tauri::Emitter;
    if let Some(payload) = event_payload(db, serde_json::json!({"requests":permissions.pending()}))
    {
        let _ = app.emit("agent_permissions_updated", payload);
    }
}

pub fn check(expected: Option<&str>, state: &AppState) -> crate::core::errors::Result<()> {
    if expected != Some(state.db.transition_generation()?.as_str()) {
        return Err(crate::core::errors::AppError::new(
            "OWNER_CHANGED",
            "The account session changed. Reopen this view and try again.",
        ));
    }
    Ok(())
}

pub struct OwnerTransition(String);
impl OwnerTransition {
    pub fn check(&self, state: &AppState) -> crate::core::errors::Result<()> {
        check(Some(&self.0), state)
    }
}
impl<'de, R: tauri::Runtime> CommandArg<'de, R> for OwnerTransition {
    fn from_command(command: CommandItem<'de, R>) -> std::result::Result<Self, InvokeError> {
        let expected = match command.message.payload() {
            tauri::ipc::InvokeBody::Json(body) => body
                .get("_ownerGeneration")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            _ => None,
        };
        let state = tauri::State::<AppState>::from_command(command)?;
        check(expected.as_deref(), &state).map_err(InvokeError::from)?;
        Ok(Self(expected.unwrap()))
    }
}

impl OwnerState {
    pub fn inner(&self) -> &AppState {
        &self.0
    }
}

impl Deref for OwnerState {
    type Target = AppState;
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl<'de, R: tauri::Runtime> CommandArg<'de, R> for OwnerState {
    fn from_command(command: CommandItem<'de, R>) -> std::result::Result<Self, InvokeError> {
        let expected = match command.message.payload() {
            tauri::ipc::InvokeBody::Json(body) => {
                body.get("_ownerGeneration").and_then(|v| v.as_str())
            }
            _ => None,
        };
        let state = tauri::State::<AppState>::from_command(command)?;
        let pinned = state.pin().map_err(InvokeError::from)?;
        check(expected, &pinned).map_err(InvokeError::from)?;
        if expected != Some(pinned.db.generation().map_err(InvokeError::from)?.as_str()) {
            return Err(InvokeError::from(crate::core::errors::AppError::new(
                "OWNER_CHANGED",
                "The account session changed. Reopen this view and try again.",
            )));
        }
        Ok(Self(pinned))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn delayed_provider_and_permission_events_cannot_gain_the_new_session_generation() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let a = db.pin().unwrap();
        let first = a.generation().unwrap();
        let payload = || serde_json::json!({"status":"fixture only"});
        assert_eq!(
            event_payload(&a, payload()).unwrap()["ownerGeneration"],
            first
        );
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        let b = db.pin().unwrap();
        let second = b.generation().unwrap();
        assert_ne!(first, second);
        assert!(event_payload(&a, payload()).is_none());
        assert_eq!(
            event_payload(&b, payload()).unwrap()["ownerGeneration"],
            second
        );
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert!(event_payload(&a, payload()).is_none());
        assert!(event_payload(&b, payload()).is_none());
        let current = db.pin().unwrap();
        let third = current.generation().unwrap();
        assert_ne!(first, third);
        assert_eq!(
            event_payload(&current, payload()).unwrap()["ownerGeneration"],
            third
        );
        assert!(event_payload(&current, serde_json::json!("not a record")).is_none());
        db.close().await;
    }

    #[tokio::test]
    async fn recovery_transitions_work_after_expiry_and_failed_store_open() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(
            crate::database::Database::open_desktop(root.path())
                .await
                .unwrap(),
        );
        state.db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let a = state.db.path().unwrap();
        let before = OwnerTransition(state.db.transition_generation().unwrap());
        state.db.set_access_until(0);
        assert!(state.pin().is_err());
        before.check(&state).unwrap();
        state.db.switch_owner(None, 0).await.unwrap();
        assert!(before.check(&state).is_err());
        std::fs::remove_file(&a).unwrap();
        std::fs::create_dir(&a).unwrap();
        assert!(state.db.switch_owner(Some("A"), u64::MAX).await.is_err());
        assert!(state.pin().is_err());
        let recovery = OwnerTransition(state.db.transition_generation().unwrap());
        recovery.check(&state).unwrap();
        state.db.switch_owner(None, 0).await.unwrap();
        assert!(recovery.check(&state).is_err());
        assert!(state.pin().is_ok());
        state.db.close().await;
    }

    #[tokio::test]
    async fn captured_command_cannot_write_after_owner_change_and_retains_legacy_preview() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("router.db"), []).unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        let state = AppState::new(db);
        state.db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let command = OwnerState(state.pin().unwrap());
        let payload = serde_json::json!({"accountId":"private-A"});
        assert_eq!(
            event_payload(&command.db, payload.clone()).unwrap()["ownerGeneration"],
            command.db.generation().unwrap()
        );
        let chat = command
            .db
            .create_conversation(Some("A pending command"))
            .await
            .unwrap();
        assert!(command.db.has_legacy_store());
        assert_eq!(
            command.db.legacy_path().unwrap(),
            root.path().join("router.db")
        );
        assert!(command.db.switch_owner(Some("C"), u64::MAX).await.is_err());
        state.db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(event_payload(&command.db, payload.clone()).is_none());
        assert!(command
            .db
            .create_conversation(Some("Late A write"))
            .await
            .is_err());
        assert!(state.db.detail(&chat.id).await.is_err());
        state.db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert!(event_payload(&command.db, payload).is_none());
        assert!(state.db.detail(&chat.id).await.is_ok());
        assert!(command
            .db
            .create_conversation(Some("Stale A command"))
            .await
            .is_err());
        state.db.close().await;
    }
}

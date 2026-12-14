use crate::{
    core::errors::{AppError, Result},
    database::Database,
};
use std::{
    collections::{HashMap, HashSet},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
};
use tokio_util::sync::CancellationToken;
#[derive(Clone, serde::Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderOperation {
    pub execution_id: String,
    pub provider: String,
    pub account_id: String,
}
#[derive(Clone)]
pub struct AppState {
    #[cfg(test)]
    pub test_providers: Arc<Mutex<std::collections::VecDeque<Box<dyn crate::providers::Provider>>>>,
    pub db: Database,
    pub automations: Arc<super::code_automation::AutomationHub>,
    pub mcp: Arc<super::code_mcp::McpHub>,
    pub checks: Arc<super::code_checks::Checks>,
    pub terminals: Arc<super::code_terminal::TerminalHub>,
    pub permissions: Arc<crate::transport::acp::PermissionBroker>,
    pub active: Arc<Mutex<HashMap<String, CancellationToken>>>,
    pub chats: Arc<Mutex<HashMap<String, super::chat::ActiveChat>>>,
    pub busy: Arc<AtomicBool>,
    chat_reservations: Arc<Mutex<HashSet<String>>>,
    metadata_operations: Arc<AtomicUsize>,
    pub import_tickets: Arc<Mutex<HashMap<String, PathBuf>>>,
}
impl AppState {
    pub fn new(db: Database) -> Self {
        Self {
            #[cfg(test)]
            test_providers: Default::default(),
            db,
            automations: Default::default(),
            mcp: Default::default(),
            checks: Default::default(),
            terminals: Default::default(),
            permissions: Arc::new(crate::transport::acp::PermissionBroker::default()),
            active: Arc::new(Mutex::new(HashMap::new())),
            chats: Arc::new(Mutex::new(HashMap::new())),
            busy: Arc::new(AtomicBool::new(false)),
            chat_reservations: Default::default(),
            metadata_operations: Default::default(),
            import_tickets: Arc::new(Mutex::new(HashMap::new())),
        }
    }
    pub fn session_has_active_request(&self, owner: &str) -> bool {
        self.chat_reservations
            .lock()
            .map(|chats| chats.contains(owner))
            .unwrap_or(true)
    }
    pub fn has_active_work(&self) -> bool {
        let Ok(chats) = self.chat_reservations.lock() else {
            return true;
        };
        self.busy.load(Ordering::SeqCst)
            || !chats.is_empty()
            || self.metadata_operations.load(Ordering::SeqCst) > 0
    }
    pub fn reserve_chat(&self, conversation: &str) -> Result<ChatExecutionGuard> {
        let mut chats = self
            .chat_reservations
            .lock()
            .map_err(|_| AppError::new("STATE", "Execution state is unavailable."))?;
        if self.busy.load(Ordering::SeqCst) || chats.len() >= 5 || chats.contains(conversation) {
            return Err(AppError::new("BUSY","This session is running, five sessions are active, or an exclusive operation is in progress."));
        }
        chats.insert(conversation.to_owned());
        Ok(ChatExecutionGuard {
            reservations: self.chat_reservations.clone(),
            conversation: conversation.to_owned(),
        })
    }
    pub fn reserve_metadata(&self) -> Result<MetadataGuard> {
        let _chats = self
            .chat_reservations
            .lock()
            .map_err(|_| AppError::new("STATE", "Execution state is unavailable."))?;
        if self.busy.load(Ordering::SeqCst) {
            return Err(AppError::new(
                "BUSY",
                "Wait for the exclusive operation to finish.",
            ));
        }
        self.metadata_operations.fetch_add(1, Ordering::SeqCst);
        Ok(MetadataGuard(self.metadata_operations.clone()))
    }
    pub fn reserve(&self) -> Result<ExecutionGuard> {
        let chats = self
            .chat_reservations
            .lock()
            .map_err(|_| AppError::new("STATE", "Execution state is unavailable."))?;
        if !chats.is_empty() || self.metadata_operations.load(Ordering::SeqCst) > 0 {
            return Err(AppError::new(
                "BUSY",
                "Stop active sessions before running this exclusive operation.",
            ));
        }
        if self
            .busy
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err(AppError::new(
                "BUSY",
                "Another operation is running. Stop it or wait.",
            ));
        }
        Ok(ExecutionGuard(self.busy.clone()))
    }
    pub fn cancel(&self, id: &str) -> Result<bool> {
        self.automations.cancel_execution(id);
        let active = self
            .active
            .lock()
            .map_err(|_| AppError::new("STATE", "Execution state is unavailable."))?;
        if id == "provider-sign-in" {
            let mut cancelled = false;
            for (_, token) in active
                .iter()
                .filter(|(key, _)| key.starts_with("provider-sign-in:"))
            {
                token.cancel();
                cancelled = true;
            }
            return Ok(cancelled);
        }
        if let Some(token) = active.get(id) {
            token.cancel();
            Ok(true)
        } else {
            Ok(false)
        }
    }
    pub fn provider_operations(&self) -> Result<Vec<ProviderOperation>> {
        let active = self
            .active
            .lock()
            .map_err(|_| AppError::new("STATE", "Execution state is unavailable."))?;
        Ok(active
            .keys()
            .filter_map(|id| {
                let (provider, account_id) =
                    id.strip_prefix("provider-sign-in:")?.split_once(':')?;
                Some(ProviderOperation {
                    execution_id: id.clone(),
                    provider: provider.into(),
                    account_id: account_id.into(),
                })
            })
            .collect())
    }
    pub fn reserve_provider_sign_in(
        &self,
        provider: &str,
        account_id: &str,
    ) -> Result<ProviderSignInGuard> {
        crate::security::provider(provider)?;
        crate::security::id(account_id)?;
        let reservation = self.reserve().map_err(|error| {
            if self.provider_operations().is_ok_and(|operations| !operations.is_empty()) {
                AppError::new("SIGN_IN_PENDING", "A browser sign-in is already open. Complete it or use Cancel sign-in in Providers.")
            } else { error }
        })?;
        let id = format!("provider-sign-in:{provider}:{account_id}");
        let cancel = CancellationToken::new();
        self.active
            .lock()
            .map_err(|_| AppError::new("STATE", "Execution state is unavailable."))?
            .insert(id.clone(), cancel.clone());
        Ok(ProviderSignInGuard {
            _reservation: reservation,
            active: self.active.clone(),
            id,
            cancel,
        })
    }
    pub fn cancel_all(&self) {
        self.automations.shutdown();
        self.terminals.shutdown();
        self.mcp.shutdown();
        if let Ok(active) = self.active.lock() {
            for token in active.values() {
                token.cancel();
            }
        }
    }
}
pub struct ProviderSignInGuard {
    _reservation: ExecutionGuard,
    active: Arc<Mutex<HashMap<String, CancellationToken>>>,
    id: String,
    pub cancel: CancellationToken,
}
impl Drop for ProviderSignInGuard {
    fn drop(&mut self) {
        self.cancel.cancel();
        if let Ok(mut active) = self.active.lock() {
            active.remove(&self.id);
        }
    }
}
pub struct MetadataGuard(Arc<AtomicUsize>);
impl Drop for MetadataGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}
pub struct ChatExecutionGuard {
    reservations: Arc<Mutex<HashSet<String>>>,
    conversation: String,
}
impl Drop for ChatExecutionGuard {
    fn drop(&mut self) {
        if let Ok(mut reservations) = self.reservations.lock() {
            reservations.remove(&self.conversation);
        }
    }
}
pub struct ExecutionGuard(Arc<AtomicBool>);
impl Drop for ExecutionGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn sign_in_is_discoverable_cancellable_and_releases_its_reservation() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("state.db")).await.unwrap();
        let state = AppState::new(db.clone());
        let guard = state.reserve_provider_sign_in("google", "default").unwrap();
        let operations = state.provider_operations().unwrap();
        assert_eq!(operations.len(), 1);
        assert_eq!(operations[0].provider, "google");
        assert_eq!(operations[0].account_id, "default");
        assert_eq!(
            state
                .reserve_provider_sign_in("claude", "default")
                .err()
                .unwrap()
                .code,
            "SIGN_IN_PENDING"
        );
        assert_eq!(state.reserve().err().unwrap().code, "BUSY");
        assert!(state.cancel(&operations[0].execution_id).unwrap());
        assert!(guard.cancel.is_cancelled());
        drop(guard);
        assert!(state.provider_operations().unwrap().is_empty());
        let next = state.reserve_provider_sign_in("claude", "default").unwrap();
        assert!(state.cancel("provider-sign-in").unwrap());
        assert!(next.cancel.is_cancelled());
        drop(next);
        assert!(state.reserve().is_ok());
        db.close().await;
    }

    #[tokio::test]
    async fn aborted_sign_in_cleans_up_the_operation_and_cancels_its_process() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("state.db")).await.unwrap();
        let state = AppState::new(db.clone());
        let guard = state.reserve_provider_sign_in("google", "default").unwrap();
        let cancel = guard.cancel.clone();
        let task = tokio::spawn(async move {
            let _guard = guard;
            std::future::pending::<()>().await;
        });
        task.abort();
        assert!(task.await.unwrap_err().is_cancelled());
        assert!(cancel.is_cancelled());
        assert!(state.provider_operations().unwrap().is_empty());
        assert!(state.reserve().is_ok());
        db.close().await;
    }
}

#[cfg(test)]
mod parallel_tests {
    use super::*;
    #[tokio::test]
    async fn independent_chats_run_together_but_not_twice_or_during_maintenance() {
        let root = tempfile::tempdir().unwrap();
        let state = AppState::new(Database::open(&root.path().join("state.db")).await.unwrap());
        let first = state.reserve_chat("first").unwrap();
        let second = state.reserve_chat("second").unwrap();
        assert!(state.reserve_chat("first").is_err());
        assert!(state.reserve().is_err());
        drop(first);
        drop(second);
        let exclusive = state.reserve().unwrap();
        assert!(state.reserve_chat("first").is_err());
        drop(exclusive);
        assert!(state.reserve_chat("first").is_ok());
    }
}

#[cfg(test)]
mod idle_tests {
    use super::*;
    #[tokio::test]
    async fn idle_detection_covers_background_chats_and_pending_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(Database::open(&dir.path().join("state.db")).await.unwrap());
        assert!(!state.has_active_work());
        let chat = state.reserve_chat("background").unwrap();
        assert!(state.has_active_work());
        drop(chat);
        let metadata = state.reserve_metadata().unwrap();
        assert!(state.has_active_work());
        drop(metadata);
        assert!(!state.has_active_work());
        let exclusive = state.reserve().unwrap();
        assert!(state.has_active_work());
        drop(exclusive);
        assert!(!state.has_active_work());
    }
}

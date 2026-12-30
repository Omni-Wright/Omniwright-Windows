use crate::{
    core::{actions, errors::Result, tasks},
    owner_state::OwnerState,
};

use crate::core::errors::AppError;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;

type Replies = Arc<Mutex<HashMap<String, (String, oneshot::Sender<Result<Value>>)>>>;
#[derive(Default)]
pub struct ExtensionReplies(Replies);

struct Pending {
    replies: Replies,
    ticket: String,
}
impl Drop for Pending {
    fn drop(&mut self) {
        if let Ok(mut replies) = self.replies.lock() {
            replies.remove(&self.ticket);
        }
    }
}

fn unavailable() -> AppError {
    AppError::new("ACTION_BLOCKED", "Extension worker unavailable.")
}

#[tauri::command]
pub fn agent_extension_connect(
    state: OwnerState,
    replies: tauri::State<'_, ExtensionReplies>,
    channel: tauri::ipc::Channel<Value>,
) -> Result<()> {
    let generation = state.db.generation()?;
    let pending = replies.0.clone();
    let owner = generation.clone();
    state.actions.extensions(
        generation,
        Arc::new(move |request| {
            let replies = pending.clone();
            let channel = channel.clone();
            let owner = owner.clone();
            Box::pin(async move {
                let ticket = uuid::Uuid::new_v4().to_string();
                let (send, receive) = oneshot::channel();
                {
                    let mut active = replies.lock().map_err(|_| unavailable())?;
                    if active.len() >= 8 {
                        return Err(unavailable());
                    }
                    active.insert(ticket.clone(), (owner, send));
                }
                let _guard = Pending {
                    replies,
                    ticket: ticket.clone(),
                };
                channel
                    .send(json!({"ticket":ticket,"request":request}))
                    .map_err(|_| unavailable())?;
                receive.await.map_err(|_| unavailable())?
            })
        }),
    )
}

#[tauri::command]
pub fn agent_extension_reply(
    state: OwnerState,
    replies: tauri::State<'_, ExtensionReplies>,
    ticket: String,
    result: Option<Value>,
    error: Option<String>,
) -> Result<()> {
    let mut active = replies.0.lock().map_err(|_| unavailable())?;
    let generation = state.db.generation()?;
    if !active
        .get(&ticket)
        .is_some_and(|(owner, _)| owner == &generation)
    {
        return Err(unavailable());
    }
    let (_, sender) = active.remove(&ticket).ok_or_else(unavailable)?;
    let response = match (result, error.as_deref()) {
        (Some(value), None) => Ok(value),
        (_, Some("timeout")) => Err(AppError::new(
            "ACTION_TIMEOUT",
            "Extension timed out. Review before retrying.",
        )),
        (_, Some("denied")) => Err(AppError::new(
            "ACTION_DENIED",
            "Extension unavailable or access revoked. Review its permissions.",
        )),
        _ => Err(unavailable()),
    };
    sender.send(response).map_err(|_| unavailable())
}

#[tauri::command]
pub async fn agent_catalog(state: OwnerState, conversation_id: String) -> Result<actions::Catalog> {
    state.actions.catalog(&state.db, &conversation_id).await
}
#[tauri::command]
pub async fn agent_invoke(
    state: OwnerState,
    conversation_id: String,
    request: actions::Request,
) -> Result<actions::Receipt> {
    state
        .actions
        .invoke(&state, &conversation_id, &request, None)
        .await
}
#[tauri::command]
pub async fn agent_tasks(state: OwnerState) -> Result<Vec<tasks::Summary>> {
    tasks::list(&state.db, None).await
}
#[tauri::command]
pub async fn agent_task_create(
    state: OwnerState,
    conversation_id: String,
    plan: tasks::Plan,
) -> Result<tasks::Task> {
    tasks::create(&state, &conversation_id, plan).await
}
#[tauri::command]
pub async fn agent_task_get(
    state: OwnerState,
    id: String,
    open_operation: Option<String>,
) -> Result<tasks::Task> {
    tasks::read_current(&state.db, &id, open_operation).await
}
#[tauri::command]
pub async fn agent_task_run(state: OwnerState, id: String) -> Result<tasks::Task> {
    tasks::run(&state, &id).await
}
#[tauri::command]
pub async fn agent_task_bind(
    state: OwnerState,
    id: String,
    revision: i64,
    step_id: String,
    conversation_id: String,
    expected_revision: Option<i64>,
) -> Result<tasks::Task> {
    tasks::bind(
        &state,
        &id,
        revision,
        &step_id,
        &conversation_id,
        expected_revision,
    )
    .await
}
#[tauri::command]
pub async fn agent_task_attach_png(
    state: OwnerState,
    id: String,
    revision: i64,
    step_id: String,
    artwork: tasks::Artwork,
    data: String,
) -> Result<tasks::Task> {
    tasks::attach_artwork(&state.db, &id, revision, &step_id, artwork, data).await
}

#[tauri::command]
pub async fn agent_task_skip(
    state: OwnerState,
    id: String,
    revision: i64,
    step_id: String,
) -> Result<tasks::Task> {
    tasks::skip(&state.db, &id, revision, &step_id).await
}
#[tauri::command]
pub async fn agent_task_cancel(
    state: OwnerState,
    id: String,
    revision: i64,
) -> Result<tasks::Task> {
    tasks::cancel(&state.db, &id, revision).await
}

use super::{
    errors::{AppError, Result},
    models::id,
    state::AppState,
};
use crate::database::Database;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::{Arc, RwLock};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plugin {
    pub id: String,
    pub version: String,
    pub available: bool,
    pub installed: bool,
}
type Source = dyn Fn() -> Vec<Plugin> + Send + Sync;
pub type ExtensionHandler = dyn Fn(
        Option<Request>,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value>> + Send>>
    + Send
    + Sync;
type ExtensionSource = Arc<RwLock<Option<(String, Arc<ExtensionHandler>)>>>;

#[derive(Clone)]
pub struct Registry(Arc<RwLock<Arc<Source>>>, ExtensionSource);
impl Default for Registry {
    fn default() -> Self {
        Self(
            Arc::new(RwLock::new(Arc::new(Vec::new))),
            Default::default(),
        )
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Action {
    pub schema_version: u32,
    pub id: String,
    pub plugin: String,
    pub plugin_version: String,
    pub workspace: String,
    pub input_schema: Value,
    pub output_schema: Value,
    pub required_grants: Vec<String>,
    pub scope: String,
    pub side_effects: String,
    pub cancellation: bool,
    pub verification: String,
    pub max_output_bytes: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unavailable {
    pub id: String,
    pub reason: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub schema_version: u32,
    pub task_protocol: String,
    pub available: Vec<Action>,
    pub unavailable: Vec<Unavailable>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub action_id: String,
    pub plugin_version: String,
    pub input: Value,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub schema_version: u32,
    pub operation_id: String,
    pub action_id: String,
    pub plugin_version: String,
    pub conversation_id: String,
    pub verification: String,
    pub output_digest: String,
    pub output: Value,
    pub completed_at: String,
    pub elapsed_ms: u64,
    pub cost_microunits: u64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    expected_revision: Option<i64>,
}
pub fn fingerprint(value: &Value) -> Result<String> {
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(value)?)))
}
pub fn known(action: &str) -> bool {
    matches!(
        action,
        "host.conversation.inspect"
            | "host.tasks.list"
            | "uiux.project.inspect"
            | "image.project.inspect"
            | "video.project.inspect"
            | "code.session.inspect"
    )
}
pub(super) fn code_session_snapshot(
    c: &rusqlite::Connection,
    context: &crate::core::models::ConversationContext,
    inspect_saved: bool,
) -> Result<Value> {
    use rusqlite::OptionalExtension;
    let saved: Option<String> = c
        .query_row(
            "SELECT state_json FROM code_agent_sessions WHERE conversation_id=?",
            [&context.conversation_id],
            |r| r.get(0),
        )
        .optional()?;
    let session: super::code_agent::CodeState = saved
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .unwrap_or_default();
    let status = session.result.as_ref().map(|result| &result.status);
    let mut recorded = Vec::new();
    if let Some(result) = session
        .result
        .as_ref()
        .filter(|r| matches!(r.status, super::code_agent::ProposalStatus::Applied))
    {
        let mut query = c.prepare(
            "SELECT target,detail FROM action_receipts WHERE conversation_id=? AND message_id=? AND kind='file_saved' ORDER BY target LIMIT 33"
        )?;
        let rows = query.query_map([&context.conversation_id, &result.message_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (target, digest) = row?;
            if recorded.len() >= 32 {
                return Err(AppError::new(
                    "ACTION_BLOCKED",
                    "Review the applied changes in Code.",
                ));
            }
            if inspect_saved {
                let stale = || {
                    AppError::new(
                        "ACTION_REVISION_CHANGED",
                        "A saved Code file changed or is unavailable. Review the project in Code.",
                    )
                };
                let root = context
                    .project_root
                    .as_deref()
                    .filter(|root| Some(*root) == session.root.as_deref())
                    .ok_or_else(stale)?;
                let base = std::path::Path::new(root);
                if base.canonicalize().map_err(|_| stale())?.to_string_lossy() != root {
                    return Err(stale());
                }
                let relative = std::path::Path::new(&target)
                    .strip_prefix(base)
                    .ok()
                    .and_then(|p| p.to_str())
                    .ok_or_else(stale)?;
                let file = super::code_files::read(base, relative).map_err(|_| stale())?;
                if file.hash.as_deref() != Some(digest.as_str()) {
                    return Err(stale());
                }
            }
            recorded.push((target, digest));
        }
    }
    let revision = fingerprint(&json!([
        context.project_root,
        session.result,
        session.proposals,
        recorded
    ]))?;
    Ok(json!({
        "id": context.conversation_id,
        "projectId": context.project_id,
        "workspace": context.workspace,
        "hasProject": context.project_root.is_some(),
        "proposalStatus":status, "savedFiles":recorded.len(), "sessionDigest":revision,
    }))
}

fn output_schema(action: &str) -> Value {
    let fields = match action {
        "host.conversation.inspect" => {
            json!({"id":{"type":"string"},"title":{"type":"string"},"workspace":{"type":"string"},"messages":{"type":"integer","minimum":0},"hasMore":{"type":"boolean"}})
        }
        "host.tasks.list" => {
            json!({"tasks":{"type":"array","maxItems":100,"items":{"type":"object","additionalProperties":false,"required":["id","conversationId","goal","revision","status","verified","total","updatedAt"],"properties":{"id":{"type":"string"},"conversationId":{"type":"string"},"goal":{"type":"string"},"revision":{"type":"integer","minimum":0},"status":{"enum":["ready","waiting_for_input","blocked","running","staged","verifying","verified","failed","cancelled","skipped"]},"verified":{"type":"integer","minimum":0},"total":{"type":"integer","minimum":1,"maximum":32},"updatedAt":{"type":"string"}}}}})
        }
        "code.session.inspect" => {
            json!({"id":{"type":"string"},"projectId":{"type":["string","null"]},"workspace":{"const":"code"},"hasProject":{"type":"boolean"},"proposalStatus":{"enum":[null,"review","applied","rejected","discarded"]},"savedFiles":{"type":"integer","minimum":0,"maximum":32},"sessionDigest":{"type":"string","pattern":"^[0-9a-f]{64}$"}})
        }
        _ => {
            json!({"id":{"type":"string"},"name":{"type":"string"},"kind":{"type":"string"},"revision":{"type":"integer","minimum":0},"documentDigest":{"type":"string","pattern":"^[0-9a-f]{64}$"}})
        }
    };
    json!({"type":"object","additionalProperties":false,"required":fields.as_object().unwrap().keys().cloned().collect::<Vec<_>>(),"properties":fields})
}
fn extension_id(id: &str) -> bool {
    let Some(tail) = id.strip_prefix("extension.") else {
        return false;
    };
    let parts: Vec<_> = tail.split('.').collect();
    parts.len() == 3
        && parts[0] != "omniwright"
        && parts.iter().all(|s| {
            (2..=48).contains(&s.len())
                && s.as_bytes()[0].is_ascii_lowercase()
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}

pub fn validate(request: &Request) -> Result<()> {
    if extension_id(&request.action_id) {
        let input = &request.input;
        if !request.plugin_version.is_empty()
            && request.plugin_version.len() <= 24
            && input.as_object().is_some_and(|v| v.len() == 2)
            && input["text"]
                .as_str()
                .is_some_and(|text| text.encode_utf16().count() <= 4096)
            && input.to_string().len() <= 8192
            && input["revision"]
                .as_str()
                .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Ok(());
        }
        return Err(AppError::new(
            "ACTION_SCHEMA",
            "Use the advertised extension revision and bounded text input.",
        ));
    }
    if !known(&request.action_id)
        || request.plugin_version.is_empty()
        || request.plugin_version.len() > 24
        || request.input.to_string().len() > 8192
    {
        return Err(AppError::new(
            "ACTION_SCHEMA",
            "Use a published action, its exact plugin version and bounded input.",
        ));
    }
    if !request.input.is_object()
        || request
            .input
            .get("expectedRevision")
            .is_some_and(Value::is_null)
    {
        return Err(AppError::new(
            "ACTION_SCHEMA",
            "Supply an object with only the fields declared for this action.",
        ));
    }
    let input: Input = serde_json::from_value(request.input.clone()).map_err(|_| {
        AppError::new(
            "ACTION_SCHEMA",
            "The input does not match this action's schema.",
        )
    })?;
    if input
        .expected_revision
        .is_some_and(|v| v < 0 || !request.action_id.ends_with(".project.inspect"))
    {
        return Err(AppError::new(
            "ACTION_SCHEMA",
            "Use a nonnegative saved revision only for a project inspection.",
        ));
    }
    Ok(())
}
impl Registry {
    pub fn extensions(&self, generation: String, handler: Arc<ExtensionHandler>) -> Result<()> {
        *self
            .1
            .write()
            .map_err(|_| AppError::new("ACTION_UNAVAILABLE", "Extension worker unavailable."))? =
            Some((generation, handler));
        Ok(())
    }

    fn worker(&self, db: &Database) -> Result<Option<Arc<ExtensionHandler>>> {
        let generation = db.generation()?;
        Ok(self
            .1
            .read()
            .map_err(|_| AppError::new("ACTION_UNAVAILABLE", "Extension worker unavailable."))?
            .as_ref()
            .filter(|(current, _)| current == &generation && db.has_access())
            .map(|(_, handler)| handler.clone()))
    }

    pub fn source(&self, source: Arc<Source>) -> Result<()> {
        *self.0.write().map_err(|_| {
            AppError::new("ACTION_UNAVAILABLE", "Action discovery is unavailable.")
        })? = source;
        Ok(())
    }
    pub async fn catalog(&self, db: &Database, conversation: &str) -> Result<Catalog> {
        self.catalog_for(db, conversation, true).await
    }
    async fn catalog_for(
        &self,
        db: &Database,
        conversation: &str,
        include_extensions: bool,
    ) -> Result<Catalog> {
        let db = db.pin()?;
        let scope = db.conversation_context(conversation).await?;
        let kind = if scope.workspace == "design" {
            Some(db.design_project(conversation.to_owned()).await?.info.kind)
        } else {
            None
        };
        let workspace = match kind.as_deref() {
            Some("images" | "image" | "photo" | "vector") => "image",
            Some("video") => "video",
            Some(_) => "uiux",
            None if scope.workspace == "code" => "code",
            _ => "chat",
        };
        let source = self
            .0
            .read()
            .map_err(|_| AppError::new("ACTION_UNAVAILABLE", "Action discovery is unavailable."))?
            .clone();
        let plugins = source();
        let mut catalog = Catalog {
            schema_version: 1,
            task_protocol: "Agent actions and durable tasks: return one application-tool envelope with name discover_actions to discover versioned actions for the current conversation. Extension reads require create_task and explicit review of the text, recipient and revision. Code inspections also require a reviewed task. They check the last applied file hashes and distinguish a pending proposal from a saved change. They do not verify test runs. Invoke a listed built-in read action with name invoke_action and request {actionId,pluginVersion,input}. Use the exact advertised pluginVersion and input schema. A saved-state read receipt verifies its recorded snapshot; creation, editing and export require their own editor and file evidence. Available checks are snapshot_exists, content_digest and matches_revision, with an expectedRevision for the latter. For a multi-step objective, create_task accepts plan {goal,steps:[{id,title,actionId,pluginVersion,input,dependsOn,checks}]}, up to 32 steps with no cycles. get_task, run_task and cancel_task take the returned task id. Reuse that id; preserve verified work. A skipped step is incomplete. A changed source invalidates its dependent checks. Task tools keep this conversation's scope. Project selection for another workspace requires the user's explicit selection on the Tasks page; a model cannot grant that authority. Membership is required for agent actions and tasks. If an action, grant, project, plugin or verification method is unavailable, preserve completed work, report the precise blocked state and direct the user to the required decision. Use ordinary chat and existing workspace tools for other authorized work.".into(),
            available: vec![],
            unavailable: vec![],
        };
        for (action, plugin, destination) in [
            ("host.conversation.inspect", "host", "any"),
            ("host.tasks.list", "host", "any"),
            ("uiux.project.inspect", "uiux", "uiux"),
            ("image.project.inspect", "image", "image"),
            ("video.project.inspect", "video", "video"),
            ("code.session.inspect", "code", "code"),
        ] {
            let installed = plugins.iter().find(|p| p.id == plugin);
            let reason = if !db.has_access() {
                Some("login_required")
            } else if plugin != "host" && !installed.is_some_and(|p| p.installed) {
                Some("plugin_missing_or_disabled")
            } else if plugin != "host" && !installed.is_some_and(|p| p.available) {
                Some("plugin_restart_required")
            } else if destination != "any" && destination != workspace {
                Some("workspace_selection_required")
            } else {
                None
            };
            if let Some(reason) = reason {
                catalog.unavailable.push(Unavailable {
                    id: action.into(),
                    reason: reason.into(),
                });
                continue;
            }
            catalog.available.push(Action{schema_version:1,id:action.into(),plugin:plugin.into(),
                plugin_version:installed.map(|p|p.version.clone()).unwrap_or_else(||env!("CARGO_PKG_VERSION").into()),
                workspace:destination.into(),input_schema:if action.ends_with(".project.inspect"){json!({"type":"object","additionalProperties":false,"properties":{"expectedRevision":{"type":"integer","minimum":0}}})}else{json!({"type":"object","additionalProperties":false,"properties":{}})},
                output_schema:output_schema(action),required_grants:vec!["membership".into(),"selected_conversation".into()],scope:"selected_conversation".into(),
                side_effects:"read".into(),cancellation:true,verification:"persisted_snapshot".into(),max_output_bytes:262144});
        }
        if let Some(worker) = if include_extensions {
            self.worker(&db)?
        } else {
            None
        } {
            let result =
                tokio::time::timeout(std::time::Duration::from_secs(11), worker(None)).await;
            if let Ok(Ok(value)) = result {
                let descriptors: Vec<Action> = serde_json::from_value(value)?;
                for action in descriptors {
                    if extension_id(&action.id)
                        && action.schema_version == 1
                        && action.side_effects == "none"
                        && action.verification == "worker_result"
                        && action.workspace == "extensions"
                        && action.scope == "owner_extension"
                        && action.max_output_bytes == 65536
                        && action.cancellation
                        && action
                            .required_grants
                            .iter()
                            .any(|g| g == "verified_publisher")
                        && action.required_grants.iter().any(|g| g == "membership")
                        && action
                            .id
                            .starts_with(&format!("extension.{}.", action.plugin))
                    {
                        catalog.available.push(action);
                    }
                }
            } else {
                catalog.unavailable.push(Unavailable {
                    id: "extension".into(),
                    reason: "extension_discovery_unavailable".into(),
                });
            }
            db.generation()?;
        }
        Ok(catalog)
    }
    pub async fn resolve(
        &self,
        db: &Database,
        conversation: &str,
        request: &Request,
    ) -> Result<Action> {
        validate(request)?;
        let catalog = self
            .catalog_for(db, conversation, extension_id(&request.action_id))
            .await?;
        let action = catalog
            .available
            .into_iter()
            .find(|a| a.id == request.action_id)
            .ok_or_else(|| {
                AppError::new(
                    "ACTION_BLOCKED",
                    catalog
                        .unavailable
                        .iter()
                        .find(|a| a.id == request.action_id)
                        .map(|a| a.reason.as_str())
                        .unwrap_or("unsupported_action"),
                )
            })?;
        if extension_id(&action.id)
            && action.input_schema["properties"]["revision"]["const"] != request.input["revision"]
        {
            return Err(AppError::new(
                "ACTION_REVISION_CHANGED",
                "Rediscover the extension after its package, grants or saved state changed.",
            ));
        }
        if action.plugin_version != request.plugin_version {
            return Err(AppError::new(
                "ACTION_VERSION_CHANGED",
                "Rediscover the current plugin version before dispatch.",
            ));
        }
        Ok(action)
    }
    pub async fn invoke(
        &self,
        state: &AppState,
        conversation: &str,
        request: &Request,
        operation: Option<String>,
    ) -> Result<Receipt> {
        let started = std::time::Instant::now();
        let state = state.pin()?;
        let action = self.resolve(&state.db, conversation, request).await?;
        let output = if extension_id(&action.id) {
            if operation.is_none() {
                return Err(AppError::new(
                    "TASK_REVIEW_REQUIRED",
                    "Create a task and review the extension input before running it.",
                ));
            }
            let worker = self
                .worker(&state.db)?
                .ok_or_else(|| AppError::new("ACTION_BLOCKED", "Extension worker unavailable."))?;
            let output = worker(Some(request.clone())).await?;
            if !output.as_object().is_some_and(|o| o.len() == 1) || !output["text"].is_string() {
                return Err(AppError::new(
                    "ACTION_SCHEMA",
                    "The extension returned an invalid result.",
                ));
            }
            output
        } else {
            let input: Input = serde_json::from_value(request.input.clone())?;
            match action.id.as_str() {
                "host.conversation.inspect" => {
                    let detail = state.db.detail(conversation).await?;
                    json!({"id":detail.conversation.id,"title":detail.conversation.title,"workspace":detail.conversation.workspace,"messages":detail.messages.len(),"hasMore":detail.has_more})
                }
                "host.tasks.list" => {
                    json!({"tasks":super::tasks::list(&state.db,Some(conversation)).await?})
                }
                "code.session.inspect" => {
                    if operation.is_none() {
                        return Err(AppError::new(
                            "TASK_REVIEW_REQUIRED",
                            "Review the selected Code project in Tasks first.",
                        ));
                    }
                    let id = conversation.to_owned();
                    state
                        .db
                        .call(move |c| {
                            let context = crate::database::scopes::context(c, &id)?;
                            code_session_snapshot(c, &context, true)
                        })
                        .await?
                }
                _ => {
                    let project = state.db.design_project(conversation.into()).await?;
                    if input
                        .expected_revision
                        .is_some_and(|r| r != project.revision)
                    {
                        return Err(AppError::new(
                            "ACTION_REVISION_CHANGED",
                            "The saved project changed. Review its current revision.",
                        ));
                    }
                    json!({"id":project.info.id,"name":project.info.name,"kind":project.info.kind,"revision":project.revision,"documentDigest":fingerprint(&project.document)?})
                }
            }
        };
        if serde_json::to_vec(&output)?.len() > action.max_output_bytes {
            return Err(AppError::new(
                "ACTION_OUTPUT_LIMIT",
                "The action result exceeds its declared bound.",
            ));
        }
        if !extension_id(&action.id) {
            self.resolve(&state.db, conversation, request).await?;
        } else if self.worker(&state.db)?.is_none() {
            return Err(AppError::new(
                "ACTION_BLOCKED",
                "Extension worker disconnected.",
            ));
        }
        Ok(Receipt {
            schema_version: 1,
            operation_id: operation.unwrap_or_else(id),
            action_id: action.id,
            plugin_version: action.plugin_version,
            conversation_id: conversation.into(),
            verification: action.verification,
            output_digest: fingerprint(&output)?,
            output,
            completed_at: super::models::now(),
            elapsed_ms: started.elapsed().as_millis().min(u64::MAX as u128) as u64,
            cost_microunits: 0,
        })
    }
}

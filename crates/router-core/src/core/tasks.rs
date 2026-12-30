use super::{
    actions::{self, Receipt, Request},
    errors::{AppError, Result},
    models::{id, now},
    state::AppState,
};
use crate::database::Database;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::HashSet, time::Duration};

fn fail(code: &str, message: &str) -> AppError {
    AppError::new(code, message)
}
fn member(db: &Database) -> Result<()> {
    if !db.has_access() {
        return Err(fail("LOGIN_REQUIRED", "Sign in to use agent tasks."));
    }
    db.path()?;
    Ok(())
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StepSpec {
    pub id: String,
    pub title: String,
    pub action_id: String,
    pub plugin_version: String,
    pub input: Value,
    #[serde(default)]
    pub depends_on: Vec<String>,
    pub checks: Vec<String>,
}
impl StepSpec {
    pub fn request(&self) -> Request {
        Request {
            action_id: self.action_id.clone(),
            plugin_version: self.plugin_version.clone(),
            input: self.input.clone(),
        }
    }
    fn digest(&self) -> Result<String> {
        actions::fingerprint(&json!({"request":self.request(),"checks":self.checks}))
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Plan {
    pub goal: String,
    pub steps: Vec<StepSpec>,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ready,
    WaitingForInput,
    Blocked,
    Running,
    Staged,
    Verifying,
    Verified,
    Failed,
    Cancelled,
    Skipped,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Binding {
    pub conversation_id: String,
    pub generation: String,
    pub input_digest: String,
    #[serde(default)]
    pub approved_at: i64,
}
const APPROVAL_SECONDS: i64 = 300;
fn timestamp() -> i64 {
    time::OffsetDateTime::now_utc().unix_timestamp()
}
fn approval_digest(
    task: &str,
    step: &Step,
    conversation: &str,
    generation: &str,
    approved_at: i64,
) -> Result<String> {
    actions::fingerprint(
        &json!({"task":task,"operation":step.operation_id,"spec":step.spec,
        "conversation":conversation,"generation":generation,"approvedAt":approved_at}),
    )
}
fn authorized(task: &str, step: &Step, generation: &str, at: i64) -> Result<bool> {
    let Some(b) = &step.binding else {
        return Ok(!step.review_required);
    };
    Ok(b.generation == generation
        && b.approved_at > 0
        && at >= b.approved_at
        && at - b.approved_at < APPROVAL_SECONDS
        && b.input_digest
            == approval_digest(task, step, &b.conversation_id, generation, b.approved_at)?)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Artwork {
    pub project: String,
    pub revision: i64,
    pub source_digest: String,
    pub digest: String,
    pub width: usize,
    pub height: usize,
    pub bytes: usize,
    pub thumbnail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub spec: StepSpec,
    pub operation_id: String,
    pub attempt_id: Option<String>,
    pub generation: Option<String>,
    pub attempts: u32,
    pub status: Status,
    pub reason: Option<String>,
    pub binding: Option<Binding>,
    #[serde(default)]
    pub review_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extension_grants: Option<Vec<String>>,
    pub receipt: Option<Receipt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artwork: Option<Artwork>,
    #[serde(default)]
    pub previous_receipts: Vec<Receipt>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    pub schema_version: u32,
    pub id: String,
    pub conversation_id: String,
    pub goal: String,
    pub revision: i64,
    pub status: Status,
    pub restored: bool,
    pub steps: Vec<Step>,
    pub created_at: String,
    pub updated_at: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    pub id: String,
    pub conversation_id: String,
    pub goal: String,
    pub revision: i64,
    pub status: Status,
    pub verified: usize,
    pub total: usize,
    pub updated_at: String,
}
// A model can monitor the plan without receiving private project selections,
// previous outputs, approval data or execution credentials.
pub fn model_view(task: &Task) -> Value {
    let steps:Vec<_>=task.steps.iter().map(|s|json!({
        "id":s.spec.id,"title":s.spec.title,"actionId":s.spec.action_id,
        "pluginVersion":s.spec.plugin_version,"dependsOn":s.spec.depends_on,
        "checks":s.spec.checks,"status":s.status,"attempts":s.attempts,
        "verified":s.status==Status::Verified && s.receipt.is_some(),
        "nextAction":match s.status {
            Status::WaitingForInput=>"review_or_skip_in_tasks",
            Status::Blocked if s.reason.as_deref()==Some("dependency_skipped")=>"review_dependency_in_tasks",
            Status::Blocked|Status::Failed=>"inspect_failure_in_tasks",
            Status::Ready=>"run_when_dependencies_verified",
            Status::Running|Status::Verifying=>"wait",
            _=>"none"
        }
    })).collect();
    json!({"id":task.id,"goal":task.goal,"revision":task.revision,"status":task.status,
        "restored":task.restored,"steps":steps})
}
pub(crate) fn validate(plan: &Plan) -> Result<()> {
    if plan.goal.trim().is_empty()
        || plan.goal.chars().count() > 16000
        || plan.steps.is_empty()
        || plan.steps.len() > 32
        || serde_json::to_vec(plan)?.len() > 262144
    {
        return Err(fail(
            "TASK_SCHEMA",
            "Use a goal and one to 32 bounded task steps.",
        ));
    }
    let ids: HashSet<_> = plan.steps.iter().map(|s| s.id.as_str()).collect();
    if ids.len() != plan.steps.len() {
        return Err(fail("TASK_SCHEMA", "Step IDs must be unique."));
    }
    for step in &plan.steps {
        if step.id.is_empty()
            || step.id.len() > 64
            || !step
                .id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"_-".contains(&c))
            || step.title.trim().is_empty()
            || step.title.chars().count() > 200
        {
            return Err(fail("TASK_SCHEMA", "Use short step IDs and titles."));
        }
        actions::validate(&step.request())?;
        if step.checks.is_empty()
            || step.checks.len() > 3
            || step.checks.iter().any(|c| {
                !matches!(
                    c.as_str(),
                    "snapshot_exists" | "content_digest" | "matches_revision"
                )
            })
            || (step.checks.iter().any(|c| c == "matches_revision")
                && (!step.action_id.ends_with(".project.inspect")
                    || step.input.get("expectedRevision").is_none()))
        {
            return Err(fail("TASK_CHECK_UNSUPPORTED","Choose published snapshot checks; project revision checks require an expected saved revision."));
        }
        if step.depends_on.len() > 32
            || step
                .depends_on
                .iter()
                .any(|d| !ids.contains(d.as_str()) || d == &step.id)
        {
            return Err(fail(
                "TASK_DEPENDENCY",
                "A step references a missing input or itself.",
            ));
        }
    }
    let mut ready = HashSet::new();
    loop {
        let before = ready.len();
        for s in &plan.steps {
            if s.depends_on.iter().all(|d| ready.contains(d)) {
                ready.insert(s.id.clone());
            }
        }
        if ready.len() == plan.steps.len() {
            return Ok(());
        }
        if ready.len() == before {
            return Err(fail(
                "TASK_DEPENDENCY",
                "Task dependencies contain a cycle.",
            ));
        }
    }
}
fn read(c: &Connection, task: &str) -> Result<Task> {
    let json: Option<String> = c
        .query_row(
            "SELECT state_json FROM agent_tasks WHERE id=?",
            [task],
            |r| r.get(0),
        )
        .optional()?;
    let value: Task = serde_json::from_str(
        &json.ok_or_else(|| fail("TASK_NOT_FOUND", "Task not found in this account."))?,
    )?;
    if value.schema_version != 1 || value.id != task {
        return Err(fail("TASK_SCHEMA", "Unsupported task record."));
    }
    Ok(value)
}
fn status(task: &mut Task) {
    if task.status == Status::Cancelled {
        return;
    }
    let values: Vec<_> = task.steps.iter().map(|s| s.status).collect();
    task.status = if values.iter().all(|s| *s == Status::Verified) {
        Status::Verified
    } else if values.contains(&Status::Running) {
        Status::Running
    } else if values.contains(&Status::WaitingForInput) {
        Status::WaitingForInput
    } else if values.contains(&Status::Blocked) {
        Status::Blocked
    } else if values.contains(&Status::Failed) {
        Status::Failed
    } else if values
        .iter()
        .all(|s| matches!(s, Status::Verified | Status::Skipped))
    {
        Status::Staged
    } else {
        Status::Ready
    };
}
fn require_restored_reviews(task: &mut Task) {
    if !task.restored || task.status == Status::Cancelled {
        return;
    }
    let mut pending = false;
    for step in &mut task.steps {
        if step.binding.is_some() || matches!(step.status, Status::Cancelled | Status::Skipped) {
            continue;
        }
        step.artwork = None;
        // A backup contains history, never current proof or permission to run.
        if let Some(record) = step.receipt.take() {
            step.previous_receipts.push(record);
            let expired = step.previous_receipts.len().saturating_sub(8);
            step.previous_receipts.drain(..expired);
        }
        step.attempt_id = None;
        step.review_required = true;
        step.generation = None;
        step.attempts = 0;
        step.status = Status::WaitingForInput;
        step.reason = Some("restored_task_requires_review".into());
        pending = true;
    }
    task.restored = pending;
}
fn write(c: &Connection, task: &mut Task, revision: i64) -> Result<()> {
    task.revision = revision
        .checked_add(1)
        .ok_or_else(|| fail("TASK_SCHEMA", "Invalid task revision."))?;
    task.updated_at = now();
    require_restored_reviews(task);
    status(task);
    if c.execute(
        "UPDATE agent_tasks SET revision=?,state_json=?,updated_at=? WHERE id=? AND revision=?",
        params![
            task.revision,
            serde_json::to_string(task)?,
            task.updated_at,
            task.id,
            revision
        ],
    )? != 1
    {
        return Err(fail(
            "TASK_CONFLICT",
            "The task changed. Refresh before retrying.",
        ));
    }
    Ok(())
}
async fn change<F>(db: &Database, task: &str, expected: Option<i64>, edit: F) -> Result<Task>
where
    F: FnOnce(&mut Task, &Connection) -> Result<()> + Send + 'static,
{
    member(db)?;
    crate::security::id(task)?;
    let task = task.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        let mut task = read(&tx, &task)?;
        let old = task.revision;
        if expected.is_some_and(|v| v != old) {
            return Err(fail(
                "TASK_CONFLICT",
                "The task changed. Refresh before retrying.",
            ));
        }
        edit(&mut task, &tx)?;
        write(&tx, &mut task, old)?;
        tx.commit()?;
        Ok(task)
    })
    .await
}
pub async fn create(state: &AppState, conversation: &str, plan: Plan) -> Result<Task> {
    let state = state.pin()?;
    member(&state.db)?;
    validate(&plan)?;
    state.db.conversation_context(conversation).await?;
    let timestamp = now();
    let mut task = Task {
        schema_version: 1,
        id: id(),
        conversation_id: conversation.into(),
        goal: plan.goal.trim().into(),
        revision: 0,
        status: Status::Ready,
        restored: false,
        steps: plan
            .steps
            .into_iter()
            .map(|spec| Step {
                spec,
                operation_id: id(),
                attempt_id: None,
                generation: None,
                attempts: 0,
                status: Status::Ready,
                reason: None,
                binding: None,
                review_required: false,
                extension_grants: None,
                receipt: None,
                artwork: None,
                previous_receipts: vec![],
            })
            .collect(),
        created_at: timestamp.clone(),
        updated_at: timestamp,
    };
    for step in &mut task.steps {
        if step.spec.action_id.starts_with("extension.") {
            step.review_required = true;
            step.status = Status::WaitingForInput;
            step.reason = Some("extension_review_required".into());
        }
        if step.spec.action_id == "code.session.inspect" {
            step.review_required = true;
            step.status = Status::WaitingForInput;
            step.reason = Some("code_review_required".into());
        }
        match state
            .actions
            .resolve(&state.db, conversation, &step.spec.request())
            .await
        {
            Ok(action) if step.spec.action_id.starts_with("extension.") => {
                step.extension_grants = Some(action.required_grants);
            }
            Ok(_) => {}
            Err(error) => {
                step.status = if error.message == "workspace_selection_required" {
                    step.review_required = true;
                    Status::WaitingForInput
                } else {
                    Status::Blocked
                };
                step.reason = Some(error.message);
            }
        }
    }
    status(&mut task);
    let stored = task.clone();
    state
        .db
        .call(move |c| {
            c.execute(
                "INSERT INTO agent_tasks VALUES(?,?,?,?,?)",
                params![
                    stored.id,
                    stored.conversation_id,
                    stored.revision,
                    serde_json::to_string(&stored)?,
                    stored.updated_at
                ],
            )?;
            Ok(())
        })
        .await?;
    Ok(task)
}
pub async fn get(db: &Database, task: &str) -> Result<Task> {
    read_current(db, task, None).await
}
pub async fn read_current(
    db: &Database,
    task: &str,
    open_operation: Option<String>,
) -> Result<Task> {
    member(db)?;
    crate::security::id(task)?;
    let task = task.to_owned();
    let generation = db.generation()?;
    db.call(move|c|{
        let tx=c.transaction()?;
        let mut task=read(&tx,&task)?;
        let old=task.revision;
        // Older restores could still display verified results after the
        // receipt table had been cleared. Repair them on first access.
        let mut changed = task.restored && task.status != Status::Cancelled
            && task.steps.iter().any(|s| s.status == Status::Verified);
        if changed {
            require_restored_reviews(&mut task);
        }
        for step in &mut task.steps {
            if step.binding.is_some() && matches!(step.status, Status::Ready | Status::Blocked | Status::WaitingForInput)
                && !authorized(&task.id, step, &generation, timestamp())? {
                step.binding=None;
                step.review_required=true;
                step.status=Status::WaitingForInput;
                step.reason=Some("project_review_required".into());
                changed=true;
            }
            if step.status!=Status::Running {continue;}
            let receipt:Option<String>=tx.query_row("SELECT receipt_json FROM agent_action_receipts WHERE task_id=? AND operation_id=? AND attempt_id=? AND input_digest=?",params![task.id,step.operation_id,step.attempt_id,step.spec.digest()?],|r|r.get(0)).optional()?;
            if let Some(receipt)=receipt {
                let receipt:Receipt=serde_json::from_str(&receipt)?;
                validate_receipt(step,&task.conversation_id,&receipt)?;
                step.receipt=Some(receipt);
                step.status=Status::Verified;
                step.reason=None;
                changed=true;
            }else if step.generation.as_ref()!=Some(&generation) {
                step.status=Status::Blocked;
                step.reason=Some("interrupted_before_receipt".into());
                if step.spec.action_id.starts_with("extension.") {
                    step.binding=None;
                    step.review_required=true;
                }
                changed=true;
            }
        }
        let mut invalid=Vec::new();
        for step in &task.steps {
            if task.status != Status::Cancelled && step.spec.action_id.ends_with(".project.inspect")
                && step.attempts == 0
                && matches!(step.status, Status::Ready | Status::WaitingForInput)
            {
                if let Some(binding) = &step.binding {
                    let revision: Option<i64> = tx.query_row(
                        "SELECT revision FROM design_projects WHERE id=?",
                        [&binding.conversation_id],
                        |row| row.get(0),
                    ).optional()?;
                    if revision.is_none() || revision != step.spec.input["expectedRevision"].as_i64() {
                        invalid.push(step.spec.id.clone());
                    }
                }
            }
            if step.status!=Status::Verified {continue;}
            let Some(receipt)=&step.receipt else{continue;};
            let opening = open_operation.as_deref() == Some(receipt.operation_id.as_str());
            if !source_current(&tx,receipt,opening)? {invalid.push(step.spec.id.clone());}
        }
        for step in invalid {
            invalidate(&mut task,&step);
            let entry=task.steps.iter_mut().find(|s|s.spec.id==step).unwrap();
            if task.status != Status::Cancelled {entry.status=Status::WaitingForInput;entry.review_required=true;}
            entry.reason=Some("source_revision_changed".into());changed=true;
        }
        if changed{write(&tx,&mut task,old)?;}
        tx.commit()?;
        Ok(task)
    }).await
}
pub async fn list(db: &Database, conversation: Option<&str>) -> Result<Vec<Summary>> {
    member(db)?;
    let conversation = conversation.map(str::to_owned);
    let ids:Vec<String>=db.call(move|c|{
        let mut q=c.prepare("SELECT id FROM agent_tasks WHERE (?1 IS NULL OR conversation_id=?1) ORDER BY updated_at DESC,id LIMIT 100")?;
        let values=q.query_map([conversation],|r|r.get(0))?.collect::<std::result::Result<Vec<_>,_>>()?;
        Ok(values)
    }).await?;
    let mut result = Vec::new();
    for id in ids {
        let task = get(db, &id).await?;
        result.push(Summary {
            id: task.id,
            conversation_id: task.conversation_id,
            goal: task.goal.chars().take(180).collect(),
            revision: task.revision,
            status: task.status,
            verified: task
                .steps
                .iter()
                .filter(|s| s.status == Status::Verified)
                .count(),
            total: task.steps.len(),
            updated_at: task.updated_at,
        });
    }
    Ok(result)
}
fn invalidate(task: &mut Task, step: &str) -> HashSet<String> {
    let mut affected = HashSet::from([step.to_owned()]);
    loop {
        let before = affected.len();
        for s in &task.steps {
            if s.spec.depends_on.iter().any(|d| affected.contains(d)) {
                affected.insert(s.spec.id.clone());
            }
        }
        if before == affected.len() {
            break;
        }
    }
    for s in &mut task.steps {
        if affected.contains(&s.spec.id) {
            s.review_required |= s.binding.is_some();
            s.status = if task.status == Status::Cancelled {
                Status::Cancelled
            } else if s.review_required {
                Status::WaitingForInput
            } else {
                Status::Ready
            };
            s.reason = s.review_required.then(|| "project_review_required".into());
            s.artwork = None;
            if let Some(receipt) = s.receipt.take() {
                s.previous_receipts.push(receipt);
                if s.previous_receipts.len() > 8 {
                    s.previous_receipts.remove(0);
                }
            }
            s.attempt_id = None;
            s.generation = None;
            s.binding = None;
            s.attempts = 0;
        }
    }
    affected
}
pub async fn bind(
    state: &AppState,
    task: &str,
    revision: i64,
    step: &str,
    conversation: &str,
    expected_revision: Option<i64>,
) -> Result<Task> {
    let state = state.pin()?;
    let current = get(&state.db, task).await?;
    if current.status == Status::Cancelled {
        return Err(fail(
            "TASK_CANCELLED",
            "Create a new plan to review a cancelled task.",
        ));
    }
    let entry = current
        .steps
        .iter()
        .find(|s| s.spec.id == step)
        .ok_or_else(|| fail("TASK_STEP", "Step not found."))?;
    let extension = entry.spec.action_id.starts_with("extension.");
    if (extension || entry.spec.action_id.starts_with("host."))
        && current.conversation_id != conversation
    {
        return Err(fail(
            "TASK_SCOPE",
            "Review the conversation that owns this task.",
        ));
    }
    let catalog = state.actions.catalog(&state.db, conversation).await?;
    let action = catalog
        .available
        .iter()
        .find(|a| a.id == entry.spec.action_id)
        .ok_or_else(|| {
            fail(
                "ACTION_BLOCKED",
                "Choose a matching project with its plugin installed and enabled.",
            )
        })?;
    let mut request = entry.spec.request();
    if extension
        && (entry.extension_grants.as_ref() != Some(&action.required_grants)
            || request.plugin_version != action.plugin_version
            || request.input["revision"] != action.input_schema["properties"]["revision"]["const"])
    {
        return Err(fail(
            "ACTION_REVISION_CHANGED",
            "Create a new step for the current extension revision.",
        ));
    }
    request.plugin_version = action.plugin_version.clone();
    let step = step.to_owned();
    let generation = state.db.generation()?;
    let conversation = conversation.to_owned();
    change(&state.db, task, Some(revision), move |task, connection| {
        if request.action_id.ends_with(".project.inspect") {
            let saved: i64 = connection.query_row(
                "SELECT revision FROM design_projects WHERE id=?",
                [&conversation],
                |row| row.get(0),
            )?;
            if expected_revision != Some(saved) {
                return Err(fail(
                    "TASK_SOURCE_CHANGED",
                    "Review the current saved revision before approving this check.",
                ));
            }
            request.input["expectedRevision"] = saved.into();
        }
        invalidate(task, &step);
        let entry = task.steps.iter_mut().find(|s| s.spec.id == step).unwrap();
        entry.spec.plugin_version = request.plugin_version;
        entry.spec.input = request.input;
        entry.status = Status::Ready;
        entry.reason = None;
        entry.review_required = true;
        let approved_at = timestamp();
        entry.binding = Some(Binding {
            approved_at,
            input_digest: approval_digest(
                &task.id,
                entry,
                &conversation,
                &generation,
                approved_at,
            )?,
            conversation_id: conversation,
            generation,
        });
        Ok(())
    })
    .await
}
pub async fn cancel(db: &Database, task: &str, revision: i64) -> Result<Task> {
    // Revocation remains valid while execution advances the same task's revision.
    change(db, task, None, move |task, _| {
        if revision > task.revision {
            return Err(fail("TASK_CONFLICT", "Refresh the task before cancelling."));
        }
        if task.status == Status::Verified {
            return Ok(());
        }
        task.status = Status::Cancelled;
        for step in &mut task.steps {
            if step.status != Status::Verified {
                step.status = Status::Cancelled;
                step.binding = None;
            }
        }
        Ok(())
    })
    .await
}
pub async fn skip(db: &Database, task: &str, revision: i64, step: &str) -> Result<Task> {
    let step = step.to_owned();
    change(db, task, Some(revision), move |task, _| {
        if task.status == Status::Cancelled {
            return Err(fail(
                "TASK_CANCELLED",
                "A cancelled task cannot be changed.",
            ));
        }
        if !task.steps.iter().any(|s| s.spec.id == step) {
            return Err(fail("TASK_STEP", "Step not found."));
        }
        let affected = invalidate(task, &step);
        for entry in &mut task.steps {
            if entry.spec.id == step {
                entry.status = Status::Skipped;
            } else if affected.contains(&entry.spec.id) {
                entry.status = Status::Blocked;
                entry.reason = Some("dependency_skipped".into());
            }
        }
        Ok(())
    })
    .await
}
fn validate_receipt(entry: &Step, conversation: &str, value: &Receipt) -> Result<()> {
    let selected = entry
        .binding
        .as_ref()
        .map_or(conversation, |b| b.conversation_id.as_str());
    if value.schema_version != 1
        || value.cost_microunits != 0
        || value.verification
            != if entry.spec.action_id.starts_with("extension.") {
                "worker_result"
            } else {
                "persisted_snapshot"
            }
        || value.conversation_id != selected
        || value.operation_id != entry.operation_id
        || value.action_id != entry.spec.action_id
        || value.plugin_version != entry.spec.plugin_version
        || value.output_digest != actions::fingerprint(&value.output)?
        || (entry.spec.action_id.ends_with(".project.inspect")
            && (value.output.get("id").and_then(Value::as_str) != Some(selected)
                || value
                    .output
                    .get("revision")
                    .and_then(Value::as_i64)
                    .is_none()
                || entry
                    .spec
                    .input
                    .get("expectedRevision")
                    .is_some_and(|r| Some(r) != value.output.get("revision"))))
    {
        return Err(fail(
            "TASK_RECEIPT",
            "The saved result does not match its check.",
        ));
    }
    Ok(())
}
fn source_current(c: &Connection, receipt: &Receipt, inspect_saved: bool) -> Result<bool> {
    if receipt.action_id == "code.session.inspect" {
        if receipt.output.get("sessionDigest").is_none() {
            return Ok(false);
        }
        return match crate::database::scopes::context(c, &receipt.conversation_id) {
            Ok(context) => match actions::code_session_snapshot(c, &context, inspect_saved) {
                Ok(snapshot) => Ok(receipt.output == snapshot),
                Err(error) if error.code == "ACTION_REVISION_CHANGED" => Ok(false),
                Err(error) => Err(error),
            },
            Err(error) if error.code == "NOT_FOUND" => Ok(false),
            Err(error) => Err(error),
        };
    }
    let Some(revision) = receipt.output.get("revision").and_then(Value::as_i64) else {
        return Ok(true);
    };
    let source: Option<(i64, String, String, String)> = c
        .query_row(
            "SELECT revision,document,name,kind FROM design_projects WHERE id=?",
            [&receipt.conversation_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    let Some((current, document, name, kind)) = source else {
        return Ok(false);
    };
    Ok(current == revision
        && receipt.output["name"] == name
        && receipt.output["kind"] == kind
        && receipt.output.get("documentDigest").and_then(Value::as_str)
            == Some(actions::fingerprint(&serde_json::from_str(&document)?)?.as_str()))
}
pub async fn attach_artwork(
    db: &Database,
    task: &str,
    revision: i64,
    step: &str,
    artwork: Artwork,
    data: String,
) -> Result<Task> {
    use base64::{engine::general_purpose::STANDARD, Engine as _};
    use sha2::{Digest, Sha256};
    let invalid = || {
        fail(
            "TASK_ARTWORK",
            "Choose a verified PNG from this saved Images revision.",
        )
    };
    if data.len() > 22_369_624
        || artwork.thumbnail.len() > 200_000
        || artwork.width == 0
        || artwork.height == 0
        || artwork.width > 8192
        || artwork.height > 8192
        || artwork.width * artwork.height > 16_777_216
    {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(data).map_err(|_| invalid())?;
    let preview = STANDARD.decode(&artwork.thumbnail).map_err(|_| invalid())?;
    if bytes.len() != artwork.bytes
        || bytes.len() > 16 * 1024 * 1024
        || format!("{:x}", Sha256::digest(&bytes)) != artwork.digest
        || !bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || !preview.starts_with(b"\x89PNG\r\n\x1a\n")
        || !imagesize::blob_size(&bytes)
            .is_ok_and(|s| s.width == artwork.width && s.height == artwork.height)
        || !imagesize::blob_size(&preview)
            .is_ok_and(|s| s.width > 0 && s.height > 0 && s.width <= 192 && s.height <= 192)
    {
        return Err(invalid());
    }
    let step = step.to_owned();
    change(db, task, Some(revision), move |task, connection| {
        if task.restored || task.status == Status::Cancelled {
            return Err(invalid());
        }
        let entry = task
            .steps
            .iter_mut()
            .find(|s| s.spec.id == step)
            .ok_or_else(invalid)?;
        let receipt = entry.receipt.as_ref().ok_or_else(invalid)?;
        if entry.status != Status::Verified
            || receipt.action_id != "image.project.inspect"
            || receipt.conversation_id != artwork.project
            || receipt.output["revision"] != artwork.revision
            || !source_current(connection, receipt, false)?
        {
            return Err(invalid());
        }
        let saved: String = connection.query_row(
            "SELECT document FROM design_projects WHERE id=?",
            [&artwork.project],
            |row| row.get(0),
        )?;
        let doc: Value = serde_json::from_str(&saved)?;
        let data = doc["studio"]["data"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(invalid)?;
        if doc["studio"]["engine"] != "images"
            || format!("{:x}", Sha256::digest(data.as_bytes())) != artwork.source_digest
        {
            return Err(invalid());
        }
        entry.artwork = Some(artwork);
        Ok(())
    })
    .await
}

async fn receipt(
    db: &Database,
    task: &str,
    step: &str,
    attempt: &str,
    value: Receipt,
) -> Result<Task> {
    let db = db.pin()?;
    member(&db)?;
    let owner = db.clone();
    let key = task.to_owned();
    let step = step.to_owned();
    let attempt = attempt.to_owned();
    db.call(move|c|{
        let tx=c.transaction()?;
        let mut task=read(&tx,&key)?;
        let revision=task.revision;
        let entry=task.steps.iter_mut().find(|s|s.spec.id==step).ok_or_else(||fail("TASK_STEP","Step not found."))?;
        let json=serde_json::to_string(&value)?;
        if entry.status==Status::Verified && entry.attempt_id.as_ref()==Some(&attempt) {
            if serde_json::to_string(&entry.receipt)?==json {return Ok(task);}
            return Err(fail("TASK_RECEIPT","A duplicate delivery changed its receipt."));
        }
        let generation=owner.generation()?;
        if task.status==Status::Cancelled || entry.status!=Status::Running
        || entry.attempt_id.as_ref()!=Some(&attempt) || entry.generation.as_ref()!=Some(&generation) {
            return Err(fail("TASK_STALE_RESULT","Discarded an outdated task result."));
        }
        validate_receipt(entry,&task.conversation_id,&value)?;
        let current=source_current(&tx,&value,true)?;
        if !current || !authorized(&key,entry,&generation,timestamp())? {
            invalidate(&mut task,&step);
            let entry=task.steps.iter_mut().find(|s|s.spec.id==step).unwrap();
            entry.review_required=true;
            entry.status=Status::WaitingForInput;
            entry.reason=Some(if current {"project_review_required"}else{"source_revision_changed"}.into());
        } else {
            // Publish proof and the verified state together or roll both back.
            let digest=entry.spec.digest()?;
            tx.execute("INSERT INTO agent_action_receipts(task_id,operation_id,attempt_id,input_digest,receipt_json) VALUES(?,?,?,?,?) ON CONFLICT(operation_id,attempt_id) DO NOTHING",params![key,entry.operation_id,attempt,digest,json])?;
            let stored:Option<String>=tx.query_row("SELECT receipt_json FROM agent_action_receipts WHERE task_id=? AND operation_id=? AND attempt_id=? AND input_digest=?",params![key,entry.operation_id,attempt,digest],|r|r.get(0)).optional()?;
            if stored.as_ref()!=Some(&json){return Err(fail("TASK_RECEIPT","The persisted result conflicts with this attempt."));}
            entry.receipt=Some(value);
            entry.status=Status::Verified;
            entry.reason=None;
        }
        write(&tx,&mut task,revision)?;
        member(&owner)?;
        tx.commit()?;
        Ok(task)
    }).await
}
pub async fn run(state: &AppState, task_id: &str) -> Result<Task> {
    let state = state.pin()?;
    member(&state.db)?;
    let generation = state.db.generation()?;
    let mut visited = HashSet::new();
    for _ in 0..32 {
        let task = get(&state.db, task_id).await?;
        if task.restored {
            return Err(fail(
                "TASK_REVIEW_REQUIRED",
                "Review a restored task and select its project before resuming.",
            ));
        }
        if matches!(
            task.status,
            Status::Cancelled | Status::Verified | Status::Running
        ) {
            return Ok(task);
        }
        let completed: HashSet<_> = task
            .steps
            .iter()
            .filter(|s| s.status == Status::Verified)
            .map(|s| s.spec.id.clone())
            .collect();
        let next = task.steps.iter().find(|s| {
            !visited.contains(&s.spec.id)
                && matches!(
                    s.status,
                    Status::Ready | Status::Blocked | Status::WaitingForInput
                )
                && s.attempts < 3
                && (!s.review_required || s.binding.is_some())
                && s.spec.depends_on.iter().all(|d| completed.contains(d))
        });
        let Some(step) = next.cloned() else {
            return Ok(task);
        };
        visited.insert(step.spec.id.clone());
        let context = step
            .binding
            .as_ref()
            .map(|b| b.conversation_id.clone())
            .unwrap_or_else(|| task.conversation_id.clone());
        let denied = !authorized(&task.id, &step, &generation, timestamp())?;
        let extension = step.spec.action_id.starts_with("extension.");
        let preflight = if denied {
            Err(fail(
                "TASK_PERMISSION_EXPIRED",
                "Review this step again. Approval lasts five minutes and ends when the input or account changes.",
            ))
        } else {
            state
                .actions
                .resolve(&state.db, &context, &step.spec.request())
                .await
                .map(|_| ())
        };
        if let Err(error) = preflight {
            if step.status == Status::WaitingForInput
                && step.reason.as_deref() == Some(&error.message)
            {
                continue;
            }
            let step_id = step.spec.id.clone();
            change(&state.db, task_id, Some(task.revision), move |t, _| {
                let s = t.steps.iter_mut().find(|s| s.spec.id == step_id).unwrap();
                s.status = Status::WaitingForInput;
                s.reason = Some(error.message);
                Ok(())
            })
            .await?;
            continue;
        }
        let attempt = id();
        let step_id = step.spec.id.clone();
        let attempt_copy = attempt.clone();
        let lease = generation.clone();
        change(&state.db, task_id, Some(task.revision), move |t, _| {
            let s = t.steps.iter_mut().find(|s| s.spec.id == step_id).unwrap();
            if t.status == Status::Cancelled || !authorized(&t.id, s, &lease, timestamp())? {
                return Err(fail(
                    "TASK_PERMISSION_EXPIRED",
                    "Review this step again before running.",
                ));
            }
            s.status = Status::Running;
            s.attempts += 1;
            s.attempt_id = Some(attempt_copy);
            s.generation = Some(lease);
            s.reason = None;
            Ok(())
        })
        .await?;
        let result = tokio::time::timeout(
            Duration::from_secs(15),
            state.actions.invoke(
                &state,
                &context,
                &step.spec.request(),
                Some(step.operation_id.clone()),
            ),
        )
        .await
        .unwrap_or_else(|_| {
            Err(fail(
                "ACTION_TIMEOUT",
                "The read action timed out. Review before retrying.",
            ))
        });
        match result {
            Ok(value) => {
                receipt(&state.db, task_id, &step.spec.id, &attempt, value).await?;
            }
            Err(error) => {
                let step_id = step.spec.id.clone();
                change(&state.db, task_id, None, move |t, _| {
                    let s = t.steps.iter_mut().find(|s| s.spec.id == step_id).unwrap();
                    if s.attempt_id.as_ref() != Some(&attempt) || s.status != Status::Running {
                        return Err(fail(
                            "TASK_STALE_RESULT",
                            "Discarded an outdated task result.",
                        ));
                    }
                    s.status = Status::Blocked;
                    if extension {
                        s.review_required = true;
                        s.binding = None;
                    }
                    s.reason = Some(error.code + ": " + &error.message);
                    Ok(())
                })
                .await?;
            }
        }
    }
    get(&state.db, task_id).await
}
pub fn restored(c: &Connection) -> Result<()> {
    let mut q = c.prepare("SELECT id,state_json FROM agent_tasks")?;
    let tasks = q
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    drop(q);
    for (id, json) in tasks {
        let mut task: Task = serde_json::from_str(&json)?;
        let revision = task.revision;
        task.restored = true;
        for step in &mut task.steps {
            step.binding = None;
        }
        write(c, &mut task, revision)?;
        if id != task.id {
            return Err(fail("TASK_SCHEMA", "Invalid restored task ID."));
        }
    }
    c.execute("DELETE FROM agent_action_receipts", [])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    type Plugins = Arc<Mutex<Vec<actions::Plugin>>>;
    async fn fixture() -> (tempfile::TempDir, AppState, String, Plugins) {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open_desktop(&root.path().join("profile"))
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let state = AppState::new(db);
        let conversation = state
            .db
            .create_conversation(Some("Task fixture"))
            .await
            .unwrap()
            .id;
        let plugins = Arc::new(Mutex::new(
            ["uiux", "image", "video", "code"]
                .into_iter()
                .map(|id| actions::Plugin {
                    id: id.into(),
                    version: "0.3.2".into(),
                    available: true,
                    installed: true,
                })
                .collect::<Vec<_>>(),
        ));
        let source = plugins.clone();
        state
            .actions
            .source(Arc::new(move || source.lock().unwrap().clone()))
            .unwrap();
        (root, state, conversation, plugins)
    }
    fn step(id: &str, dependencies: &[&str]) -> StepSpec {
        StepSpec {
            id: id.into(),
            title: id.into(),
            action_id: "host.conversation.inspect".into(),
            plugin_version: env!("CARGO_PKG_VERSION").into(),
            input: json!({}),
            depends_on: dependencies.iter().map(|v| v.to_string()).collect(),
            checks: vec!["snapshot_exists".into(), "content_digest".into()],
        }
    }
    fn plan(steps: Vec<StepSpec>) -> Plan {
        Plan {
            goal: "Inspect saved work with independent checks".into(),
            steps,
        }
    }
    #[tokio::test]
    async fn verified_png_attaches_once_to_its_own_revision_and_clears_when_stale() {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        use sha2::{Digest, Sha256};
        let (_root, state, conversation, _) = fixture().await;
        let image = state
            .db
            .create_design("Cover".into(), "".into(), "images".into())
            .await
            .unwrap();
        let archive = STANDARD.encode(b"PRGRAPHICS1:images\n{\"native\":\"editable\"}");
        let doc = json!({"version":1,"screens":[],"studio":{"engine":"images","data":archive}});
        let saved = state
            .db
            .save_design(image.info.id.clone(), 0, doc.clone())
            .await
            .unwrap();
        let mut inspect = step("image", &[]);
        inspect.action_id = "image.project.inspect".into();
        inspect.plugin_version = "0.3.2".into();
        let task = create(&state, &conversation, plan(vec![inspect]))
            .await
            .unwrap();
        bind(
            &state,
            &task.id,
            task.revision,
            "image",
            &saved.info.id,
            Some(saved.revision),
        )
        .await
        .unwrap();
        let checked = run(&state, &task.id).await.unwrap();
        let data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".to_owned();
        let bytes = STANDARD.decode(&data).unwrap();
        let artwork = Artwork {
            project: saved.info.id.clone(),
            revision: saved.revision,
            source_digest: format!("{:x}", Sha256::digest(archive.as_bytes())),
            digest: format!("{:x}", Sha256::digest(&bytes)),
            bytes: bytes.len(),
            width: 1,
            height: 1,
            thumbnail: data.clone(),
        };
        let attach = |artwork: Artwork| {
            attach_artwork(
                &state.db,
                &task.id,
                checked.revision,
                "image",
                artwork,
                data.clone(),
            )
        };
        let mut wrong = artwork.clone();
        wrong.digest = "0".repeat(64);
        assert!(attach(wrong).await.is_err());
        assert!(get(&state.db, &task.id).await.unwrap().steps[0]
            .artwork
            .is_none());
        let result = attach(artwork.clone()).await.unwrap();
        assert_eq!(result.steps[0].attempts, 1);
        assert_eq!(
            result.steps[0].artwork.as_ref().unwrap().digest,
            artwork.digest
        );
        assert!(attach(artwork.clone()).await.is_err());
        assert!(!model_view(&result).to_string().contains(&data));
        state
            .db
            .save_design(saved.info.id, saved.revision, doc)
            .await
            .unwrap();
        assert!(
            attach_artwork(&state.db, &task.id, result.revision, "image", artwork, data)
                .await
                .is_err()
        );
        let stale = get(&state.db, &task.id).await.unwrap();
        assert!(stale.steps[0].artwork.is_none());
        assert_eq!(stale.steps[0].status, Status::WaitingForInput);
    }

    #[tokio::test]
    async fn extension_requires_review_and_never_replays_a_worker_result() {
        let (_root, state, conversation, _) = fixture().await;
        let mut entry = step("greet", &[]);
        entry.action_id = "extension.example.tools.greet".into();
        entry.plugin_version = "0.2.0".into();
        entry.input = json!({"text":"Hello","revision":"a".repeat(64)});
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let count = calls.clone();
        state.actions.extensions(state.db.generation().unwrap(), Arc::new(move |request| {
            let count = count.clone();
            Box::pin(async move {
                if request.is_some() {
                    count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    return Ok(json!({"text":"Hello!"}));
            }
                Ok(json!([{"schemaVersion":1,"id":"extension.example.tools.greet","plugin":"example.tools",
                    "pluginVersion":"0.2.0","workspace":"extensions","inputSchema":{"properties":{"revision":{"const":"a".repeat(64)}}},
                    "outputSchema":{},"requiredGrants":["membership","verified_publisher"],"scope":"owner_extension",
                    "sideEffects":"none","cancellation":true,"verification":"worker_result","maxOutputBytes":65536}]))
            })
        })).unwrap();
        let task = create(&state, &conversation, plan(vec![entry]))
            .await
            .unwrap();
        assert_eq!(
            task.steps[0].extension_grants.as_ref().unwrap(),
            &["membership", "verified_publisher"]
        );
        assert_eq!(run(&state, &task.id).await.unwrap().steps[0].attempts, 0);
        assert!(state
            .actions
            .invoke(&state, &conversation, &task.steps[0].spec.request(), None)
            .await
            .is_err());
        bind(
            &state,
            &task.id,
            task.revision,
            "greet",
            &conversation,
            None,
        )
        .await
        .unwrap();
        let checked = run(&state, &task.id).await.unwrap();
        assert_eq!(checked.status, Status::Verified);
        assert_eq!(
            checked.steps[0].receipt.as_ref().unwrap().output["text"],
            "Hello!"
        );
        assert_eq!(
            run(&state, &task.id).await.unwrap().status,
            Status::Verified
        );
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
        let another = create(
            &state,
            &conversation,
            plan(vec![task.steps[0].spec.clone()]),
        )
        .await
        .unwrap();
        bind(
            &state,
            &another.id,
            another.revision,
            "greet",
            &conversation,
            None,
        )
        .await
        .unwrap();
        let catalog = state
            .actions
            .catalog(&state.db, &conversation)
            .await
            .unwrap();
        let descriptors = serde_json::to_value(
            catalog
                .available
                .into_iter()
                .filter(|a| a.id.starts_with("extension."))
                .collect::<Vec<_>>(),
        )
        .unwrap();
        state
            .actions
            .extensions(
                state.db.generation().unwrap(),
                Arc::new(move |request| {
                    let descriptors = descriptors.clone();
                    Box::pin(async move {
                        if request.is_some() {
                            return Err(fail("ACTION_TIMEOUT", "Worker timeout"));
                        }
                        Ok(descriptors)
                    })
                }),
            )
            .unwrap();
        let timed_out = run(&state, &another.id).await.unwrap();
        assert_eq!(timed_out.steps[0].status, Status::Blocked);
        assert!(timed_out.steps[0].binding.is_none());
        assert_eq!(run(&state, &another.id).await.unwrap().steps[0].attempts, 1);
        state.db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(!state
            .actions
            .catalog(
                &state.db,
                &state.db.create_conversation(None).await.unwrap().id
            )
            .await
            .unwrap()
            .available
            .iter()
            .any(|a| a.id.starts_with("extension.")));
    }
    #[tokio::test]
    async fn deleting_history_removes_tasks_and_their_private_receipts() {
        let (_root, state, conversation, _) = fixture().await;
        let task = create(&state, &conversation, plan(vec![step("a", &[])]))
            .await
            .unwrap();
        assert_eq!(
            run(&state, &task.id).await.unwrap().status,
            Status::Verified
        );
        state.db.clear_history().await.unwrap();
        assert!(list(&state.db, None).await.unwrap().is_empty());
        assert_eq!(
            state
                .db
                .call(|c| Ok(c.query_row(
                    "SELECT count(*) FROM agent_action_receipts",
                    [],
                    |r| r.get::<_, i64>(0)
                )?))
                .await
                .unwrap(),
            0
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn restored_steps_need_individual_review_before_any_check_can_resume() {
        let (_root, state, conversation, _) = fixture().await;
        let task = create(
            &state,
            &conversation,
            plan(vec![step("one", &[]), step("two", &[])]),
        )
        .await
        .unwrap();
        let done = run(&state, &task.id).await.unwrap();
        assert_eq!(done.status, Status::Verified);
        state.db.call(|c| restored(c)).await.unwrap();
        let pending = get(&state.db, &task.id).await.unwrap();
        assert_eq!(pending.status, Status::WaitingForInput);
        assert!(pending.steps.iter().all(|s| s.receipt.is_none()
            && s.binding.is_none()
            && s.attempt_id.is_none()
            && s.previous_receipts.len() == 1));
        assert_eq!(list(&state.db, None).await.unwrap()[0].verified, 0);
        let first = bind(
            &state,
            &task.id,
            pending.revision,
            "one",
            &conversation,
            None,
        )
        .await
        .unwrap();
        assert!(first.restored);
        assert_eq!(
            run(&state, &task.id).await.unwrap_err().code,
            "TASK_REVIEW_REQUIRED"
        );
        let second = bind(&state, &task.id, first.revision, "two", &conversation, None)
            .await
            .unwrap();
        assert!(!second.restored);
        let checked = run(&state, &task.id).await.unwrap();
        assert_eq!(checked.status, Status::Verified);
        for (new, old) in checked.steps.iter().zip(done.steps.iter()) {
            assert_ne!(new.attempt_id, old.attempt_id);
            assert_eq!(new.attempts, 1);
        }
        state.db.close().await;
    }

    #[tokio::test]
    async fn restored_tasks_require_review_and_cannot_replay_receipts() {
        let (_root, state, conversation, _) = fixture().await;
        let task = create(&state, &conversation, plan(vec![step("a", &[])]))
            .await
            .unwrap();
        run(&state, &task.id).await.unwrap();
        state
            .db
            .call(|c| {
                restored(c)?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(get(&state.db, &task.id).await.unwrap().restored);
        assert_eq!(
            run(&state, &task.id).await.unwrap_err().code,
            "TASK_REVIEW_REQUIRED"
        );
        assert_eq!(
            state
                .db
                .call(|c| Ok(c.query_row(
                    "SELECT count(*) FROM agent_action_receipts",
                    [],
                    |r| r.get::<_, i64>(0)
                )?))
                .await
                .unwrap(),
            0
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn rejects_cycles_missing_inputs_unsupported_actions_and_unverifiable_checks() {
        let (_root, state, conversation, _) = fixture().await;
        for candidate in [
            plan(vec![step("a", &["b"]), step("b", &["a"])]),
            plan(vec![step("a", &["absent"])]),
            plan(vec![step("a", &[]), step("a", &[])]),
            {
                let mut s = step("a", &[]);
                s.action_id = "arbitrary.native.invoke".into();
                plan(vec![s])
            },
            {
                let mut s = step("a", &[]);
                s.checks = vec!["looks_correct".into()];
                plan(vec![s])
            },
            {
                let mut s = step("a", &[]);
                s.input = json!({"filePath":"unapproved"});
                plan(vec![s])
            },
        ] {
            assert!(create(&state, &conversation, candidate).await.is_err());
        }
        assert!(list(&state.db, None).await.unwrap().is_empty());
        state.db.close().await;
    }
    #[tokio::test]
    async fn concurrent_run_waits_while_an_independent_step_is_running() {
        let (_root, state, conversation, _) = fixture().await;
        let task = create(
            &state,
            &conversation,
            plan(vec![step("a", &[]), step("b", &[])]),
        )
        .await
        .unwrap();
        let attempt = id();
        let running_attempt = attempt.clone();
        let generation = state.db.generation().unwrap();
        let running = change(&state.db, &task.id, Some(task.revision), move |t, _| {
            let first = &mut t.steps[0];
            first.status = Status::Running;
            first.attempts = 1;
            first.attempt_id = Some(running_attempt);
            first.generation = Some(generation);
            Ok(())
        })
        .await
        .unwrap();

        let concurrent = run(&state, &task.id).await.unwrap();
        assert_eq!(concurrent.revision, running.revision);
        assert_eq!(concurrent.steps[1].attempts, 0);

        let first = &running.steps[0];
        let value = state
            .actions
            .invoke(
                &state,
                &conversation,
                &first.spec.request(),
                Some(first.operation_id.clone()),
            )
            .await
            .unwrap();
        receipt(&state.db, &task.id, "a", &attempt, value)
            .await
            .unwrap();
        let completed = run(&state, &task.id).await.unwrap();
        assert_eq!(completed.status, Status::Verified);
        assert!(completed
            .steps
            .iter()
            .all(|step| step.attempts == 1 && step.receipt.is_some()));
        state.db.close().await;
    }
    #[tokio::test]
    async fn repeated_and_concurrent_runs_do_not_duplicate_completed_operations() {
        let (_root, state, conversation, _) = fixture().await;
        let task = create(
            &state,
            &conversation,
            plan(vec![step("a", &[]), step("b", &["a"])]),
        )
        .await
        .unwrap();
        let (first, second) = tokio::join!(run(&state, &task.id), run(&state, &task.id));
        assert!(first.is_ok() || second.is_ok());
        let completed = run(&state, &task.id).await.unwrap();
        assert_eq!(completed.status, Status::Verified);
        assert!(completed
            .steps
            .iter()
            .all(|s| s.attempts == 1 && s.receipt.is_some()));
        let attempts: Vec<_> = completed
            .steps
            .iter()
            .map(|s| s.attempt_id.clone())
            .collect();
        let repeated = run(&state, &task.id).await.unwrap();
        assert_eq!(
            repeated
                .steps
                .iter()
                .map(|s| s.attempt_id.clone())
                .collect::<Vec<_>>(),
            attempts
        );
        assert_eq!(
            state
                .db
                .call(|c| Ok(c.query_row(
                    "SELECT count(*) FROM agent_action_receipts",
                    [],
                    |r| r.get::<_, i64>(0)
                )?))
                .await
                .unwrap(),
            2
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn code_receipt_rechecks_only_an_applied_file_and_preserves_manual_edits() {
        let (root, state, chat, _) = fixture().await;
        let repo = root.path().join("verified");
        std::fs::create_dir(&repo).unwrap();
        let path = repo.join("index.html");
        std::fs::write(&path, "approved").unwrap();
        let conversation = state
            .db
            .create_scoped_conversation(None, "code", Some(repo.to_string_lossy().into_owned()))
            .await
            .unwrap();
        let id = conversation.id;
        let response = state
            .db
            .append(&id, "assistant", "Patch", "complete")
            .await
            .unwrap();
        let snapshot = crate::core::code_agent::state(&state.db, &id)
            .await
            .unwrap();
        let base = std::path::Path::new(snapshot.root.as_deref().unwrap());
        let file = crate::core::code_files::read(base, "index.html").unwrap();
        let output = base.join("index.html").to_string_lossy().into_owned();
        state
            .db
            .record_file_saved(&id, &response.id, output, file.hash.unwrap())
            .await
            .unwrap();
        let current = id.clone();
        state.db.call(move |c| {
            c.execute("UPDATE code_agent_sessions SET state_json=json_set(state_json,'$.result',json(?)) WHERE conversation_id=?",
                params![json!({"messageId":response.id,"status":"applied","error":null}).to_string(),current])?;
            Ok(())
        }).await.unwrap();
        let mut code = step("site", &[]);
        code.action_id = "code.session.inspect".into();
        code.plugin_version = "0.3.2".into();
        let task = create(&state, &chat, plan(vec![code, step("other", &[])]))
            .await
            .unwrap();
        bind(&state, &task.id, task.revision, "site", &id, None)
            .await
            .unwrap();
        let checked = run(&state, &task.id).await.unwrap();
        let receipt = checked.steps[0].receipt.as_ref().unwrap();
        assert_eq!(receipt.output["savedFiles"], 1);
        assert!(!receipt.output.to_string().contains("index.html"));
        assert!(!receipt.output.to_string().contains("approved"));
        let open = || read_current(&state.db, &task.id, Some(receipt.operation_id.clone()));
        assert_eq!(open().await.unwrap().revision, checked.revision);
        std::fs::write(&path, "a manual edit").unwrap();
        let updated = open().await.unwrap();
        assert_eq!(updated.steps[0].status, Status::WaitingForInput);
        assert_eq!(updated.steps[0].previous_receipts.len(), 1);
        assert_eq!(updated.steps[1].status, Status::Verified);
        assert_eq!(std::fs::read_to_string(path).unwrap(), "a manual edit");
        state.db.close().await;
    }

    #[tokio::test]
    async fn four_workspace_inspections_require_separate_reviews_and_preserve_partial_results() {
        let (root, state, conversation, plugins) = fixture().await;
        let mut projects = vec![];
        for kind in ["ui-ux", "images", "video"] {
            let project = state
                .db
                .create_design(kind.into(), "".into(), kind.into())
                .await
                .unwrap();
            let saved = state
                .db
                .save_design(project.info.id, project.revision, project.document)
                .await
                .unwrap();
            projects.push(saved.info.id);
        }
        let repo = root.path().join("site");
        std::fs::create_dir(&repo).unwrap();
        std::fs::write(repo.join("index.html"), "<h1>Original</h1>").unwrap();
        let code = state
            .db
            .create_scoped_conversation(None, "code", Some(repo.to_string_lossy().into_owned()))
            .await
            .unwrap();
        projects.push(code.id);
        let steps = ["uiux", "image", "video", "code"]
            .into_iter()
            .map(|plugin| {
                let mut item = step(plugin, &[]);
                item.plugin_version = "0.3.2".into();
                item.action_id = if plugin == "code" {
                    "code.session.inspect".into()
                } else {
                    format!("{plugin}.project.inspect")
                };
                item
            })
            .collect::<Vec<_>>();
        for partial in [true, false] {
            let task = create(&state, &conversation, plan(steps.clone()))
                .await
                .unwrap();
            let mut checked = run(&state, &task.id).await.unwrap();
            assert!(checked.steps.iter().all(|entry| entry.attempts == 0));
            for (i, project) in projects.iter().enumerate() {
                if partial && i >= 2 {
                    break;
                }
                let name = &steps[i].id;
                let bound = bind(
                    &state,
                    &task.id,
                    checked.revision,
                    name,
                    project,
                    (i < 3).then_some(1),
                )
                .await
                .unwrap();
                checked = run(&state, &task.id).await.unwrap();
                assert!(bound.steps[i].binding.is_some());
                let receipt = checked.steps[i].receipt.as_ref().unwrap();
                assert_eq!(&receipt.conversation_id, project);
                assert_eq!(
                    receipt.output_digest,
                    actions::fingerprint(&receipt.output).unwrap()
                );
                if i < 3 {
                    let saved = state.db.design_project(project.clone()).await.unwrap();
                    assert_eq!(receipt.output["revision"], saved.revision);
                    assert_eq!(
                        receipt.output["documentDigest"],
                        actions::fingerprint(&saved.document).unwrap()
                    );
                }
            }
            if partial {
                checked = skip(&state.db, &task.id, checked.revision, "video")
                    .await
                    .unwrap();
                assert_eq!(checked.steps[2].status, Status::Skipped);
                assert_eq!(checked.steps[3].status, Status::WaitingForInput);
                assert_ne!(checked.status, Status::Verified);
            } else {
                assert_eq!(checked.status, Status::Verified);
            }
            let repeated = run(&state, &task.id).await.unwrap();
            assert_eq!(repeated.revision, checked.revision);
            assert_eq!(
                repeated
                    .steps
                    .iter()
                    .filter(|s| s.receipt.is_some())
                    .count(),
                if partial { 2 } else { 4 }
            );
            assert!(repeated.steps.iter().all(|s| s.attempts <= 1));
            if !partial {
                let code_id = projects[3].clone();
                state
                    .db
                    .call(move |c| {
                        c.execute(
                            "UPDATE conversations SET project_id=NULL WHERE id=?",
                            [code_id],
                        )?;
                        Ok(())
                    })
                    .await
                    .unwrap();
                let changed = get(&state.db, &task.id).await.unwrap();
                assert_eq!(changed.steps[3].status, Status::WaitingForInput);
                assert_eq!(changed.steps[3].previous_receipts.len(), 1);
                assert!(changed.steps[..3]
                    .iter()
                    .all(|s| s.status == Status::Verified));
            }
        }
        let task = create(&state, &conversation, plan(steps.clone()))
            .await
            .unwrap();
        let mut reviewed = task;
        for (index, project) in projects.iter().enumerate() {
            reviewed = bind(
                &state,
                &reviewed.id,
                reviewed.revision,
                &steps[index].id,
                project,
                (index < 3).then_some(1),
            )
            .await
            .unwrap();
        }
        let video_plugin = {
            let mut registry = plugins.lock().unwrap();
            let index = registry
                .iter()
                .position(|plugin| plugin.id == "video")
                .unwrap();
            registry.remove(index)
        };
        let blocked = run(&state, &reviewed.id).await.unwrap();
        let video = &blocked.steps[2];
        assert_eq!(video.status, Status::WaitingForInput);
        assert_eq!(video.reason.as_deref(), Some("plugin_missing_or_disabled"));
        assert_eq!(video.attempts, 0);
        assert!(video.receipt.is_none());
        for index in [0, 1, 3] {
            assert_eq!(blocked.steps[index].status, Status::Verified);
            assert_eq!(blocked.steps[index].attempts, 1);
        }
        let cancelled = cancel(&state.db, &blocked.id, blocked.revision)
            .await
            .unwrap();
        plugins.lock().unwrap().push(video_plugin);
        let repeat = run(&state, &cancelled.id).await.unwrap();
        assert_eq!(repeat.revision, cancelled.revision);
        assert_eq!(repeat.steps[2].status, Status::Cancelled);
        assert!(repeat.steps[2].binding.is_none());
        for index in [0, 1, 3] {
            assert_eq!(
                repeat.steps[index].attempt_id,
                blocked.steps[index].attempt_id
            );
        }
        assert_eq!(
            std::fs::read_to_string(repo.join("index.html")).unwrap(),
            "<h1>Original</h1>"
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn waits_for_explicit_workspace_selection_but_finishes_independent_steps() {
        let (_root, state, conversation, _) = fixture().await;
        let project = state
            .db
            .create_design("Image fixture".into(), "".into(), "images".into())
            .await
            .unwrap();
        let mut image = step("image", &[]);
        image.action_id = "image.project.inspect".into();
        image.plugin_version = "0.3.2".into();
        let task = create(
            &state,
            &conversation,
            plan(vec![image, step("independent", &[])]),
        )
        .await
        .unwrap();
        let partial = run(&state, &task.id).await.unwrap();
        assert_eq!(partial.steps[0].status, Status::WaitingForInput);
        assert_eq!(partial.steps[0].attempts, 0);
        assert_eq!(partial.steps[1].status, Status::Verified);
        let selected = bind(
            &state,
            &task.id,
            partial.revision,
            "image",
            &project.info.id,
            Some(project.revision),
        )
        .await
        .unwrap();
        assert!(selected.steps[0].binding.is_some());
        let completed = run(&state, &task.id).await.unwrap();
        assert_eq!(completed.status, Status::Verified);
        assert_eq!(
            completed.steps[0].receipt.as_ref().unwrap().conversation_id,
            project.info.id
        );
        assert_eq!(completed.steps[1].attempt_id, partial.steps[1].attempt_id);
        state.db.close().await;
    }
    #[tokio::test]
    async fn plugin_discovery_and_dispatch_recheck_installation_version_and_membership() {
        let (_root, state, conversation, plugins) = fixture().await;
        let project = state
            .db
            .create_design("UI fixture".into(), "".into(), "ui-ux".into())
            .await
            .unwrap();
        let catalog = state
            .actions
            .catalog(&state.db, &project.info.id)
            .await
            .unwrap();
        let action = catalog
            .available
            .iter()
            .find(|a| a.id == "uiux.project.inspect")
            .unwrap();
        for required in [
            "create_task",
            "run_task",
            "cancel_task",
            "pluginVersion",
            "Membership is required",
        ] {
            assert!(
                catalog.task_protocol.contains(required),
                "Discovery must explain its task protocol and authority limits"
            );
        }
        let request = Request {
            action_id: action.id.clone(),
            plugin_version: action.plugin_version.clone(),
            input: json!({}),
        };
        assert_eq!(
            action.required_grants,
            ["membership", "selected_conversation"]
        );
        for invalid in [
            json!([]),
            json!({"expectedRevision":null}),
            json!({"owner":"A"}),
            json!({"grant":"selected_conversation"}),
        ] {
            assert_eq!(
                actions::validate(&Request {
                    input: invalid,
                    ..request.clone()
                })
                .unwrap_err()
                .code,
                "ACTION_SCHEMA"
            );
        }
        let unbound = state
            .actions
            .catalog(&state.db, &conversation)
            .await
            .unwrap();
        assert!(!unbound.available.iter().any(|a| a.id == request.action_id));
        assert!(unbound
            .unavailable
            .iter()
            .any(|a| a.id == request.action_id && a.reason == "workspace_selection_required"));
        assert_eq!(
            state
                .actions
                .invoke(&state, &conversation, &request, None)
                .await
                .unwrap_err()
                .code,
            "ACTION_BLOCKED"
        );
        let initial = state
            .actions
            .invoke(&state, &project.info.id, &request, None)
            .await
            .unwrap();
        for field in action.output_schema["required"].as_array().unwrap() {
            assert!(initial.output.get(field.as_str().unwrap()).is_some());
        }
        assert_eq!(action.output_schema["additionalProperties"], false);
        let host = crate::core::actions::Request {
            action_id: "host.conversation.inspect".into(),
            plugin_version: env!("CARGO_PKG_VERSION").into(),
            input: json!({"expectedRevision":0}),
        };
        assert_eq!(actions::validate(&host).unwrap_err().code, "ACTION_SCHEMA");
        plugins.lock().unwrap()[0].available = false;
        assert!(state
            .actions
            .catalog(&state.db, &project.info.id)
            .await
            .unwrap()
            .unavailable
            .iter()
            .any(|a| a.id == request.action_id && a.reason == "plugin_restart_required"));
        plugins.lock().unwrap()[0].available = true;
        plugins.lock().unwrap()[0].installed = false;
        assert!(state
            .actions
            .catalog(&state.db, &project.info.id)
            .await
            .unwrap()
            .unavailable
            .iter()
            .any(|a| a.id == request.action_id && a.reason == "plugin_missing_or_disabled"));
        assert_eq!(
            state
                .actions
                .invoke(&state, &project.info.id, &request, None)
                .await
                .unwrap_err()
                .code,
            "ACTION_BLOCKED"
        );
        plugins.lock().unwrap()[0].installed = true;
        plugins.lock().unwrap()[0].version = "0.3.3".into();
        let changed = state
            .actions
            .catalog(&state.db, &project.info.id)
            .await
            .unwrap();
        assert!(changed
            .available
            .iter()
            .any(|a| a.id == request.action_id && a.plugin_version == "0.3.3"));
        assert!(!changed
            .available
            .iter()
            .any(|a| a.id == request.action_id && a.plugin_version == request.plugin_version));
        assert_eq!(
            state
                .actions
                .invoke(&state, &project.info.id, &request, None)
                .await
                .unwrap_err()
                .code,
            "ACTION_VERSION_CHANGED"
        );
        assert!(state
            .actions
            .invoke(
                &state,
                &project.info.id,
                &Request {
                    plugin_version: "0.3.3".into(),
                    ..request
                },
                None
            )
            .await
            .is_ok());
        let pinned = state.db.pin().unwrap();
        state.db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(state
            .actions
            .catalog(&pinned, &project.info.id)
            .await
            .is_err());
        assert!(state
            .actions
            .catalog(&state.db, &project.info.id)
            .await
            .is_err());
        state.db.switch_owner(None, 0).await.unwrap();
        let guest = state.db.create_conversation(None).await.unwrap();
        assert!(state
            .actions
            .catalog(&state.db, &guest.id)
            .await
            .unwrap()
            .available
            .is_empty());
        assert!(create(&state, &guest.id, plan(vec![step("guest", &[])]))
            .await
            .is_err());
        state.db.close().await;
    }
    #[tokio::test]
    async fn a_review_cannot_be_reused_by_another_task_or_after_expiry() {
        let (_root, state, conversation, _) = fixture().await;
        let make = || plan(vec![step("check", &[])]);
        let first = create(&state, &conversation, make()).await.unwrap();
        let first = bind(
            &state,
            &first.id,
            first.revision,
            "check",
            &conversation,
            None,
        )
        .await
        .unwrap();
        let copied = first.steps[0].binding.clone();
        let second = create(&state, &conversation, make()).await.unwrap();
        change(&state.db, &second.id, None, move |t, _| {
            t.steps[0].binding = copied;
            Ok(())
        })
        .await
        .unwrap();
        let blocked = run(&state, &second.id).await.unwrap();
        assert_eq!(
            blocked.steps[0].attempts, 0,
            "another task reused an approval"
        );
        let key = first.id.clone();
        state.db.call(move |db| {
            db.execute("UPDATE agent_tasks SET state_json=json_remove(state_json,'$.steps[0].binding.approvedAt') WHERE id=?", [key])?;
            Ok(())
        }).await.unwrap();
        let expired = run(&state, &first.id).await.unwrap();
        assert_eq!(expired.status, Status::WaitingForInput);
        assert_eq!(expired.steps[0].attempts, 0);
        bind(
            &state,
            &first.id,
            expired.revision,
            "check",
            &conversation,
            None,
        )
        .await
        .unwrap();
        assert_eq!(
            run(&state, &first.id).await.unwrap().status,
            Status::Verified
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn edit_after_review_requires_fresh_approval_before_any_dispatch() {
        let (_root, state, conversation, _) = fixture().await;
        let project = state
            .db
            .create_design("Hero".into(), "".into(), "images".into())
            .await
            .unwrap();
        let mut inspect = step("art", &[]);
        inspect.action_id = "image.project.inspect".into();
        inspect.plugin_version = "0.3.2".into();
        let task = create(&state, &conversation, plan(vec![inspect]))
            .await
            .unwrap();
        let reviewed = bind(
            &state,
            &task.id,
            task.revision,
            "art",
            &project.info.id,
            Some(project.revision),
        )
        .await
        .unwrap();
        let updated = state
            .db
            .save_design(project.info.id.clone(), project.revision, project.document)
            .await
            .unwrap();
        let stale = run(&state, &task.id).await.unwrap();
        assert_eq!(stale.steps[0].attempts, 0);
        assert!(stale.steps[0].binding.is_none());
        assert_eq!(
            stale.steps[0].reason.as_deref(),
            Some("source_revision_changed")
        );
        assert!(stale.revision > reviewed.revision);
        assert_eq!(
            run(&state, &task.id).await.unwrap().revision,
            stale.revision
        );
        bind(
            &state,
            &task.id,
            stale.revision,
            "art",
            &project.info.id,
            Some(updated.revision),
        )
        .await
        .unwrap();
        let completed = run(&state, &task.id).await.unwrap();
        assert_eq!(completed.steps[0].attempts, 1);
        assert_eq!(completed.status, Status::Verified);
        state
            .db
            .manage_design(project.info.id, "Renamed hero".into(), false)
            .await
            .unwrap();
        let renamed = get(&state.db, &task.id).await.unwrap();
        assert_eq!(renamed.steps[0].status, Status::WaitingForInput);
        assert_eq!(renamed.steps[0].previous_receipts.len(), 1);
        state.db.close().await;
    }

    #[tokio::test]
    async fn owner_change_hides_tasks_and_expires_selected_project_authority() {
        let (_root, state, conversation, _) = fixture().await;
        let project = state
            .db
            .create_design("Image fixture".into(), "".into(), "images".into())
            .await
            .unwrap();
        let mut image = step("image", &[]);
        image.action_id = "image.project.inspect".into();
        image.plugin_version = "0.3.2".into();
        let task = create(&state, &conversation, plan(vec![image]))
            .await
            .unwrap();
        let selected = bind(
            &state,
            &task.id,
            task.revision,
            "image",
            &project.info.id,
            Some(project.revision),
        )
        .await
        .unwrap();
        let generation = selected.steps[0]
            .binding
            .as_ref()
            .unwrap()
            .generation
            .clone();
        let old = state.pin().unwrap();
        state.db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(get(&state.db, &task.id).await.is_err());
        assert!(list(&state.db, None).await.unwrap().is_empty());
        assert!(run(&old, &task.id).await.is_err());
        state.db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert_ne!(generation, state.db.generation().unwrap());
        let blocked = run(&state, &task.id).await.unwrap();
        assert_eq!(blocked.steps[0].status, Status::WaitingForInput);
        assert_eq!(blocked.steps[0].attempts, 0);
        bind(
            &state,
            &task.id,
            blocked.revision,
            "image",
            &project.info.id,
            Some(project.revision),
        )
        .await
        .unwrap();
        assert_eq!(
            run(&state, &task.id).await.unwrap().status,
            Status::Verified
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn changed_sources_invalidate_only_their_descendants_and_preserve_receipts() {
        let (_root, state, _conversation, _) = fixture().await;
        let project = state
            .db
            .create_design("UI fixture".into(), "".into(), "ui-ux".into())
            .await
            .unwrap();
        let mut source = step("source", &[]);
        source.action_id = "uiux.project.inspect".into();
        source.plugin_version = "0.3.2".into();
        source.input = json!({"expectedRevision":project.revision});
        let task = create(
            &state,
            &project.info.id,
            plan(vec![
                source,
                step("dependent", &["source"]),
                step("independent", &[]),
            ]),
        )
        .await
        .unwrap();
        let complete = run(&state, &task.id).await.unwrap();
        assert_eq!(complete.status, Status::Verified);
        let independent = complete.steps[2].attempt_id.clone();
        let project_id = project.info.id.clone();
        state
            .db
            .call(move |c| {
                c.execute(
                    "UPDATE design_projects SET revision=revision+1,document='{}' WHERE id=?",
                    [project_id],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        let changed = get(&state.db, &task.id).await.unwrap();
        assert_eq!(changed.steps[0].status, Status::WaitingForInput);
        assert_eq!(changed.steps[1].status, Status::Ready);
        assert_eq!(changed.steps[2].status, Status::Verified);
        assert_eq!(changed.steps[0].previous_receipts.len(), 1);
        for stale in [None, Some(project.revision)] {
            let error = bind(
                &state,
                &task.id,
                changed.revision,
                "source",
                &project.info.id,
                stale,
            )
            .await
            .unwrap_err();
            assert_eq!(error.code, "TASK_SOURCE_CHANGED");
            assert_eq!(
                get(&state.db, &task.id).await.unwrap().revision,
                changed.revision
            );
        }
        bind(
            &state,
            &task.id,
            changed.revision,
            "source",
            &project.info.id,
            Some(project.revision + 1),
        )
        .await
        .unwrap();
        let verified = run(&state, &task.id).await.unwrap();
        assert_eq!(verified.status, Status::Verified);
        assert_eq!(verified.steps[2].attempt_id, independent);
        assert_eq!(
            verified.steps[0].operation_id,
            complete.steps[0].operation_id
        );
        assert_ne!(verified.steps[0].attempt_id, complete.steps[0].attempt_id);
        let prior_attempt = complete.steps[0].attempt_id.as_deref().unwrap();
        let stale = complete.steps[0].receipt.clone().unwrap();
        assert_eq!(
            receipt(&state.db, &task.id, "source", prior_attempt, stale)
                .await
                .unwrap_err()
                .code,
            "TASK_STALE_RESULT"
        );
        let latest = verified.steps[0].receipt.clone().unwrap();
        let mut private = verified.clone();
        private.steps[0].reason = Some("sensitive-error".into());
        let view = model_view(&private);
        let serialized = view.to_string();
        for secret in [
            &project.info.id,
            &task.conversation_id,
            &latest.operation_id,
            &latest.output_digest,
            &state.db.generation().unwrap(),
            "sensitive-error",
        ] {
            assert!(!serialized.contains(secret));
        }
        assert_eq!(view["steps"][0]["verified"], true);
        assert_eq!(view["steps"][0]["nextAction"], "none");
        let attempt = verified.steps[0].attempt_id.as_deref().unwrap();
        receipt(&state.db, &task.id, "source", attempt, latest.clone())
            .await
            .unwrap();
        let stable = get(&state.db, &task.id).await.unwrap();
        assert_eq!(
            stable.revision, verified.revision,
            "duplicate result changed the revision"
        );
        assert_eq!(
            stable.steps[0].receipt.as_ref().unwrap().output_digest,
            latest.output_digest
        );
        assert_eq!(stable.steps[0].previous_receipts.len(), 1);
        assert_ne!(stable.steps[1].attempt_id, complete.steps[1].attempt_id);
        assert_eq!(stable.steps[2].attempt_id, complete.steps[2].attempt_id);
        state.db.close().await;
    }
    #[tokio::test]
    async fn skipped_dependencies_and_cancelled_tasks_never_become_verified() {
        let (_root, state, conversation, _) = fixture().await;
        let task = create(
            &state,
            &conversation,
            plan(vec![step("a", &[]), step("b", &["a"]), step("c", &[])]),
        )
        .await
        .unwrap();
        skip(&state.db, &task.id, task.revision, "a").await.unwrap();
        let partial = run(&state, &task.id).await.unwrap();
        assert_eq!(partial.steps[0].status, Status::Skipped);
        assert_eq!(partial.steps[1].status, Status::Blocked);
        assert_eq!(partial.steps[1].attempts, 0);
        assert_eq!(partial.steps[2].status, Status::Verified);
        let cancelled = cancel(&state.db, &task.id, partial.revision).await.unwrap();
        assert_eq!(
            run(&state, &task.id).await.unwrap().status,
            Status::Cancelled
        );
        assert_eq!(cancelled.steps[2].status, Status::Verified);
        assert_eq!(
            bind(
                &state,
                &task.id,
                cancelled.revision,
                "a",
                &conversation,
                None
            )
            .await
            .unwrap_err()
            .code,
            "TASK_CANCELLED"
        );
        assert_eq!(
            skip(&state.db, &task.id, cancelled.revision, "a")
                .await
                .unwrap_err()
                .code,
            "TASK_CANCELLED"
        );
        assert_eq!(
            run(&state, &task.id).await.unwrap().status,
            Status::Cancelled
        );
        state.db.close().await;
    }
    #[tokio::test]
    async fn cancel_or_expiry_before_commit_discards_the_result() {
        let (_root, state, conversation, _) = fixture().await;
        for cancelled in [true, false] {
            let task = create(&state, &conversation, plan(vec![step("a", &[])]))
                .await
                .unwrap();
            let task = bind(&state, &task.id, task.revision, "a", &conversation, None)
                .await
                .unwrap();
            let entry = &task.steps[0];
            let grant = entry.binding.as_ref().unwrap();
            for (age, valid) in [(-1, false), (0, true), (299, true), (300, false)] {
                assert_eq!(
                    authorized(&task.id, entry, &grant.generation, grant.approved_at + age)
                        .unwrap(),
                    valid
                );
            }
            let result = state
                .actions
                .invoke(
                    &state,
                    &conversation,
                    &entry.spec.request(),
                    Some(entry.operation_id.clone()),
                )
                .await
                .unwrap();
            let attempt = id();
            let copy = attempt.clone();
            let task = change(&state.db, &task.id, None, move |t, _| {
                let entry = &mut t.steps[0];
                entry.status = Status::Running;
                entry.attempt_id = Some(copy);
                let mut grant = entry.binding.take().unwrap();
                entry.generation = Some(grant.generation.clone());
                if !cancelled {
                    grant.approved_at -= 300;
                    grant.input_digest = approval_digest(
                        &t.id,
                        entry,
                        &grant.conversation_id,
                        &grant.generation,
                        grant.approved_at,
                    )?;
                }
                entry.binding = Some(grant);
                Ok(())
            })
            .await
            .unwrap();
            if cancelled {
                cancel(&state.db, &task.id, task.revision).await.unwrap();
            }
            let saved = receipt(&state.db, &task.id, "a", &attempt, result).await;
            if cancelled {
                assert_eq!(saved.unwrap_err().code, "TASK_STALE_RESULT");
            } else {
                assert_eq!(saved.unwrap().status, Status::WaitingForInput);
            }
            let count: i64 = state
                .db
                .call(|c| {
                    Ok(
                        c.query_row("SELECT count(*) FROM agent_action_receipts", [], |r| {
                            r.get(0)
                        })?,
                    )
                })
                .await
                .unwrap();
            assert_eq!(count, 0);
        }
        state.db.close().await;
    }
    #[tokio::test]
    async fn restart_reconciles_a_persisted_receipt_without_dispatching_again() {
        let (root, state, conversation, _) = fixture().await;
        let task = create(&state, &conversation, plan(vec![step("a", &[])]))
            .await
            .unwrap();
        let attempt = id();
        let attempt_copy = attempt.clone();
        let generation = state.db.generation().unwrap();
        let running = change(&state.db, &task.id, Some(task.revision), move |t, _| {
            let s = &mut t.steps[0];
            s.status = Status::Running;
            s.attempts = 1;
            s.attempt_id = Some(attempt_copy);
            s.generation = Some(generation);
            Ok(())
        })
        .await
        .unwrap();
        let entry = &running.steps[0];
        let value = state
            .actions
            .invoke(
                &state,
                &conversation,
                &entry.spec.request(),
                Some(entry.operation_id.clone()),
            )
            .await
            .unwrap();
        let operation = entry.operation_id.clone();
        let digest = entry.spec.digest().unwrap();
        let json = serde_json::to_string(&value).unwrap();
        let copied_attempt = attempt.clone();
        let owner_task = task.id.clone();
        state.db.call(move|c|{c.execute("INSERT INTO agent_action_receipts(task_id,operation_id,attempt_id,input_digest,receipt_json) VALUES(?,?,?,?,?)",params![owner_task,operation,copied_attempt,digest,json])?;Ok(())}).await.unwrap();
        state.db.close().await;
        let db = Database::open_desktop(&root.path().join("profile"))
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let restored = AppState::new(db);
        let recovered = get(&restored.db, &task.id).await.unwrap();
        assert_eq!(recovered.status, Status::Verified);
        assert_eq!(run(&restored, &task.id).await.unwrap().steps[0].attempts, 1);
        assert!(
            receipt(&restored.db, &task.id, "a", &attempt, value.clone())
                .await
                .is_ok()
        );
        let mut corrupt = value.clone();
        corrupt.output = json!({"changed":true});
        assert_eq!(
            receipt(&restored.db, &task.id, "a", &attempt, corrupt)
                .await
                .unwrap_err()
                .code,
            "TASK_RECEIPT"
        );
        assert_eq!(
            receipt(&restored.db, &task.id, "a", &id(), value)
                .await
                .unwrap_err()
                .code,
            "TASK_STALE_RESULT"
        );
        restored.db.close().await;
    }
    #[tokio::test]
    async fn task_commit_rolls_back_together_and_restart_keeps_verified_work() {
        let (root, state, conversation, _) = fixture().await;
        let make = || plan(vec![step("a", &[])]);
        let completed = create(&state, &conversation, make()).await.unwrap();
        let completed = run(&state, &completed.id).await.unwrap();
        let pending = create(&state, &conversation, make()).await.unwrap();
        let pending = bind(
            &state,
            &pending.id,
            pending.revision,
            "a",
            &conversation,
            None,
        )
        .await
        .unwrap();
        let interrupted = create(&state, &conversation, make()).await.unwrap();
        state
            .db
            .call(|c| {
                c.execute_batch(
                    "CREATE TEMP TRIGGER interrupt_save BEFORE UPDATE ON agent_tasks
                WHEN json_extract(NEW.state_json,'$.status')='verified'
                BEGIN SELECT RAISE(ABORT,'interrupted after receipt insert'); END;",
                )?;
                Ok(())
            })
            .await
            .unwrap();
        assert!(run(&state, &interrupted.id).await.is_err());
        state.db.close().await;
        let db = Database::open_desktop(&root.path().join("profile"))
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let state = AppState::new(db);
        let count: i64 = state
            .db
            .call(|c| {
                Ok(
                    c.query_row("SELECT count(*) FROM agent_action_receipts", [], |r| {
                        r.get(0)
                    })?,
                )
            })
            .await
            .unwrap();
        assert_eq!(count, 1);
        let saved = run(&state, &completed.id).await.unwrap();
        assert_eq!(saved.revision, completed.revision);
        assert_eq!(saved.steps[0].attempt_id, completed.steps[0].attempt_id);
        let pending = run(&state, &pending.id).await.unwrap();
        assert_eq!(pending.status, Status::WaitingForInput);
        assert_eq!(pending.steps[0].attempts, 0);
        assert!(pending.steps[0].binding.is_none());
        let interrupted = get(&state.db, &interrupted.id).await.unwrap();
        assert_eq!(interrupted.status, Status::Blocked);
        assert!(interrupted.steps[0].receipt.is_none());
        state.db.close().await;
    }
    #[tokio::test]
    async fn restart_preserves_editor_save_without_replaying_an_uncertain_step() {
        let (root, state, conversation, _) = fixture().await;
        let project = state
            .db
            .create_design("Hero fixture".into(), "".into(), "images".into())
            .await
            .unwrap();
        let mut image = step("image", &[]);
        image.action_id = "image.project.inspect".into();
        image.plugin_version = "0.3.2".into();
        let task = create(
            &state,
            &conversation,
            plan(vec![image, step("independent", &[])]),
        )
        .await
        .unwrap();
        let first = run(&state, &task.id).await.unwrap();
        let independent = first.steps[1].receipt.clone().unwrap();
        let reviewed = bind(
            &state,
            &task.id,
            first.revision,
            "image",
            &project.info.id,
            Some(project.revision),
        )
        .await
        .unwrap();
        let generation = state.db.generation().unwrap();
        change(
            &state.db,
            &task.id,
            Some(reviewed.revision),
            move |task, _| {
                let pending = &mut task.steps[0];
                pending.status = Status::Running;
                pending.attempt_id = Some(id());
                pending.attempts = 1;
                pending.generation = Some(generation);
                Ok(())
            },
        )
        .await
        .unwrap();
        let mut revised = project.document.clone();
        revised["title"] = "Edited after the task began".into();
        let saved = state
            .db
            .save_design(project.info.id.clone(), project.revision, revised)
            .await
            .unwrap();
        state.db.close().await;
        let db = Database::open_desktop(&root.path().join("profile"))
            .await
            .unwrap();
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(get(&db, &task.id).await.is_err());
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let recovered = AppState::new(db);
        let blocked = get(&recovered.db, &task.id).await.unwrap();
        assert_eq!(
            blocked.steps[0].reason.as_deref(),
            Some("interrupted_before_receipt")
        );
        assert!(blocked.steps[0].receipt.is_none());
        let after = recovered
            .db
            .design_project(saved.info.id.clone())
            .await
            .unwrap();
        assert_eq!(after.revision, saved.revision);
        assert_eq!(after.document, saved.document);
        let denied = run(&recovered, &task.id).await.unwrap();
        assert_eq!(denied.steps[0].attempts, 1);
        let plugins = vec![actions::Plugin {
            id: "image".into(),
            version: "0.3.2".into(),
            installed: true,
            available: true,
        }];
        recovered
            .actions
            .source(Arc::new(move || plugins.clone()))
            .unwrap();
        bind(
            &recovered,
            &task.id,
            denied.revision,
            "image",
            &saved.info.id,
            Some(saved.revision),
        )
        .await
        .unwrap();
        let verified = run(&recovered, &task.id).await.unwrap();
        assert_eq!(verified.status, Status::Verified);
        assert_eq!(verified.steps[0].attempts, 1);
        assert_ne!(verified.steps[0].attempt_id, blocked.steps[0].attempt_id);
        let receipt = verified.steps[0].receipt.as_ref().unwrap();
        assert_eq!(receipt.output["revision"], saved.revision);
        assert_eq!(
            receipt.output["documentDigest"],
            actions::fingerprint(&after.document).unwrap()
        );
        assert_eq!(
            verified.steps[1].receipt.as_ref().unwrap().output_digest,
            independent.output_digest
        );
        assert_eq!(verified.steps[1].attempts, 1);
        assert_eq!(
            recovered
                .db
                .design_project(saved.info.id)
                .await
                .unwrap()
                .revision,
            saved.revision
        );
        recovered.db.close().await;
    }
    #[tokio::test]
    async fn restart_without_a_receipt_requires_an_explicit_bounded_retry() {
        let (root, state, conversation, _) = fixture().await;
        let task = create(&state, &conversation, plan(vec![step("a", &[])]))
            .await
            .unwrap();
        let generation = state.db.generation().unwrap();
        change(&state.db, &task.id, Some(task.revision), move |t, _| {
            let s = &mut t.steps[0];
            s.status = Status::Running;
            s.attempts = 1;
            s.attempt_id = Some(id());
            s.generation = Some(generation);
            Ok(())
        })
        .await
        .unwrap();
        state.db.close().await;
        let db = Database::open_desktop(&root.path().join("profile"))
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let state = AppState::new(db);
        let recovered = get(&state.db, &task.id).await.unwrap();
        assert_eq!(recovered.steps[0].status, Status::Blocked);
        assert_eq!(
            recovered.steps[0].reason.as_deref(),
            Some("interrupted_before_receipt")
        );
        let complete = run(&state, &task.id).await.unwrap();
        assert_eq!(complete.status, Status::Verified);
        assert_eq!(complete.steps[0].attempts, 2);
        state.db.close().await;
    }
}

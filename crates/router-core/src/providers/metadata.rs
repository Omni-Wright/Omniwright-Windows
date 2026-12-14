//! Official runtime metadata only. These requests never send a user prompt.
use super::agents::{valid_model, AgentModel};
use crate::{
    core::errors::{AppError, Result},
    execution::runner,
    transport::acp::AcpClient,
};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

fn unavailable() -> AppError {
    AppError::new(
        "MODEL_CATALOG",
        "The provider did not return its model list. Refresh models after signing in.",
    )
}
fn model(id: &str, name: &str) -> Option<AgentModel> {
    valid_model(id).then(|| AgentModel {
        id: id.into(),
        name: name.chars().take(256).collect(),
        ..Default::default()
    })
}
pub fn context_window(value: &Value) -> Option<usize> {
    [
        "contextWindowTokens",
        "context_window_tokens",
        "contextWindow",
        "context_window",
        "inputTokenLimit",
        "maxInputTokens",
    ]
    .iter()
    .find_map(|key| value[*key].as_u64())
    .filter(|size| (8_192..=10_000_000).contains(size))
    .map(|size| size as usize)
}
pub fn effort_values(value: &Value, field: &str) -> Vec<String> {
    value
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|row| {
                    if field.is_empty() {
                        row.as_str()
                    } else {
                        row[field].as_str()
                    }
                })
                .filter(|v| {
                    !v.is_empty()
                        && v.len() <= 64
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
                })
                .take(20)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}
pub fn codex_page(value: &Value) -> Result<(Vec<AgentModel>, Option<String>, Option<String>)> {
    let rows = value["data"].as_array().ok_or_else(unavailable)?;
    let mut models = Vec::new();
    let mut current = None;
    for row in rows {
        let Some(id) = row["model"].as_str().or_else(|| row["id"].as_str()) else {
            continue;
        };
        let name = row["displayName"].as_str().unwrap_or(id);
        let name = if row["hidden"] == true {
            format!("{name} (provider hidden)")
        } else {
            name.into()
        };
        if let Some(mut item) = model(id, &name) {
            item.context_window_tokens = context_window(row);
            item.reasoning_efforts =
                effort_values(&row["supportedReasoningEfforts"], "reasoningEffort");
            item.recommended_effort = row["defaultReasoningEffort"]
                .as_str()
                .filter(|e| item.reasoning_efforts.iter().any(|v| v == e))
                .map(str::to_owned);
            if row["isDefault"] == true {
                current = Some(item.id.clone());
            }
            models.push(item);
        }
    }
    Ok((
        models,
        current,
        value["nextCursor"].as_str().map(str::to_owned),
    ))
}
pub async fn codex_models(path: &Path, cwd: &Path) -> Result<(Vec<AgentModel>, Option<String>)> {
    let args = [
        "app-server",
        "-c",
        "forced_login_method=\"chatgpt\"",
        "-c",
        "model_provider=\"openai\"",
        "-c",
        "analytics.enabled=false",
    ]
    .map(str::to_owned);
    let mut client = AcpClient::spawn_codex(path, &args, cwd)?;
    let cancel = CancellationToken::new();
    let emit = Arc::new(|_| {});
    let broker = Arc::new(crate::transport::acp::PermissionBroker::default());
    client.request("initialize", json!({"clientInfo":{"name":"omniwright","title":"Omniwright","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":false}}), emit.clone(), broker.clone(), cancel.clone(), Duration::from_secs(15)).await?;
    client.notify_initialized().await?;
    let mut models = Vec::new();
    let mut current = None;
    let mut cursor: Option<String> = None;
    let mut cursors = std::collections::HashSet::new();
    loop {
        let value = client
            .request(
                "model/list",
                json!({"limit":100,"includeHidden":true,"cursor":cursor}),
                emit.clone(),
                broker.clone(),
                cancel.clone(),
                Duration::from_secs(20),
            )
            .await?;
        let (page, default, next) = codex_page(&value)?;
        for model in page {
            if !models.iter().any(|m: &AgentModel| m.id == model.id) {
                models.push(model);
            }
        }
        if current.is_none() {
            current = default;
        }
        if models.len() > 1000 {
            return Err(unavailable());
        }
        let Some(next) = next else {
            break;
        };
        if !cursors.insert(next.clone()) || cursors.len() > 20 {
            return Err(unavailable());
        }
        cursor = Some(next);
    }
    if models.is_empty() {
        return Err(unavailable());
    }
    Ok((models, current))
}
pub async fn codex_usage(
    path: &Path,
    cwd: &Path,
) -> Result<(super::accounts::AccountUsage, Option<String>)> {
    let args = [
        "app-server",
        "-c",
        "forced_login_method=\"chatgpt\"",
        "-c",
        "analytics.enabled=false",
    ]
    .map(str::to_owned);
    let mut client = AcpClient::spawn_codex(path, &args, cwd)?;
    let emit = Arc::new(|_| {});
    let broker = Arc::new(crate::transport::acp::PermissionBroker::default());
    let cancel = CancellationToken::new();
    client.request("initialize",json!({"clientInfo":{"name":"omniwright","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":false}}),emit.clone(),broker.clone(),cancel.clone(),Duration::from_secs(15)).await?;
    client.notify_initialized().await?;
    let identity = client
        .request(
            "account/read",
            json!({"refreshToken":false}),
            emit.clone(),
            broker.clone(),
            cancel.clone(),
            Duration::from_secs(15),
        )
        .await
        .ok();
    let email = identity.as_ref().and_then(email_from);
    let value = client
        .request(
            "account/rateLimits/read",
            json!({}),
            emit,
            broker,
            cancel,
            Duration::from_secs(20),
        )
        .await
        .unwrap_or(Value::Null);
    Ok((super::accounts::codex_usage(&value), email))
}
/// The official CLI handles /usage as a read-only print command, not an agent turn.
pub async fn antigravity_usage(
    path: &Path,
    cwd: &Path,
    email: &str,
) -> Result<super::accounts::AccountUsage> {
    let log = cwd.join("antigravity-quota.log");
    let result = crate::execution::sign_in::antigravity_metadata(
        path,
        &[
            "-p".into(),
            "/usage".into(),
            "--output-format".into(),
            "json".into(),
            "--log-file".into(),
            log.to_string_lossy().into_owned(),
        ],
        cwd,
    )
    .await?;
    if !result.success {
        return Err(AppError::new(
            "QUOTA_CHECK",
            "Antigravity could not refresh its quota. Try Refresh status.",
        ));
    }
    if auth_log_email(&log).as_deref() != Some(email) {
        return Err(AppError::new(
            "QUOTA_IDENTITY",
            "The Google account changed. Refresh the connection before checking quota.",
        ));
    }
    super::accounts::antigravity_usage(&serde_json::from_str(&result.stdout)?)
}
pub fn claude_catalog(value: &Value) -> Result<Vec<AgentModel>> {
    let rows = value["models"].as_array().ok_or_else(unavailable)?;
    if rows.len() > 1000 {
        return Err(unavailable());
    }
    let models = rows
        .iter()
        .filter_map(|row| {
            let id = row["value"].as_str()?;
            let display = row["displayName"].as_str().unwrap_or(id);
            let name = match row["resolvedModel"].as_str() {
                Some(resolved) if resolved != id => format!("{display} ({resolved})"),
                _ => display.into(),
            };
            model(id, &name).map(|mut item| {
                item.context_window_tokens = context_window(row);
                item.reasoning_efforts = effort_values(&row["supportedEffortLevels"], "");
                item.recommended_effort = row["defaultEffort"]
                    .as_str()
                    .filter(|e| item.reasoning_efforts.iter().any(|v| v == e))
                    .map(str::to_owned);
                item
            })
        })
        .collect::<Vec<_>>();
    if models.is_empty() {
        return Err(unavailable());
    }
    Ok(models)
}
pub async fn claude_models(path: &Path, cwd: &Path) -> Result<(Vec<AgentModel>, Option<String>)> {
    let mut args = super::agents::claude_arguments(None, None);
    args.extend(["--input-format".into(), "stream-json".into()]);
    let input = format!(
        "{}\n",
        json!({"type":"control_request","request_id":"model-catalog","request":{"subtype":"initialize"}})
    );
    let captured = Mutex::new(None);
    // Stop as soon as the initialization response arrives, without a user message.
    let result = runner::run(
        path,
        &args,
        cwd,
        &input,
        Duration::from_secs(30),
        CancellationToken::new(),
        |line| {
            let value: Value = serde_json::from_str(&line)?;
            if value["type"] == "control_response"
                && value["response"]["request_id"] == "model-catalog"
            {
                if value["response"]["subtype"] != "success" {
                    return Err(unavailable());
                }
                let models = claude_catalog(&value["response"]["response"])?;
                *captured.lock().map_err(|_| unavailable())? = Some(models);
                return Err(AppError::new(
                    "METADATA_COMPLETE",
                    "Model metadata received.",
                ));
            }
            Ok(())
        },
    )
    .await;
    let models = captured.into_inner().map_err(|_| unavailable())?;
    match (result, models) {
        (_, Some(models)) => {
            let current = models
                .iter()
                .find(|m| m.id == "default")
                .or_else(|| models.first())
                .map(|m| m.id.clone());
            Ok((models, current))
        }
        (Err(error), None) => Err(error),
        _ => Err(unavailable()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn google_identity_uses_only_the_current_process_authentication_record() {
        let temp = tempfile::tempdir().unwrap();
        let logs = temp.path().join(".gemini/antigravity-cli/log");
        std::fs::create_dir_all(&logs).unwrap();
        std::fs::write(
            logs.join("acp-server-old-11.log"),
            "applyAuthResult: email=old@example.test, authMethod=consumer",
        )
        .unwrap();
        std::fs::File::options()
            .write(true)
            .open(logs.join("acp-server-old-11.log"))
            .unwrap()
            .set_times(
                std::fs::FileTimes::new()
                    .set_modified(std::time::SystemTime::now() - Duration::from_secs(10)),
            )
            .unwrap();
        let started = std::time::SystemTime::now();
        std::fs::write(logs.join("acp-server-current-22.log"), "token: secret@example.test\napplyAuthResult: email=current@example.test, authMethod=consumer\n").unwrap();
        assert_eq!(
            antigravity_log_email(temp.path(), 22, started).as_deref(),
            Some("current@example.test")
        );
        assert!(antigravity_log_email(temp.path(), 11, started).is_none());
        assert!(antigravity_log_email(temp.path(), 33, started).is_none());
        assert_eq!(
            antigravity_plan(&json!({"_meta":{"antigravity":{"tier":{"name":"Google AI Pro"}}}}))
                .as_deref(),
            Some("Google AI Pro")
        );
        assert!(antigravity_plan(&json!({"tier":{"name":"invented"}})).is_none());
    }
    #[test]
    fn reasoning_and_email_are_only_taken_from_reported_metadata() {
        let (models,_,_)=codex_page(&json!({"data":[{"model":"one","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"xhigh"}],"defaultReasoningEffort":"low"},{"model":"two"}]})).unwrap();
        assert_eq!(models[0].reasoning_efforts, vec!["low", "xhigh"]);
        assert_eq!(models[0].recommended_effort.as_deref(), Some("low"));
        assert!(models[1].reasoning_efforts.is_empty());
        let models=claude_catalog(&json!({"models":[{"value":"opus-fixture","supportedEffortLevels":["low","high","unsafe argument"]}]})).unwrap();
        assert_eq!(models[0].reasoning_efforts, vec!["low", "high"]);
        assert_eq!(
            email_from(
                &json!({"account":{"email":" person@example.test "},"token":"not-an-email"})
            )
            .as_deref(),
            Some("person@example.test")
        );
        assert!(email_from(&json!({"token":"private@example.test"})).is_none());
        assert!(clean_email("a@b\nforged").is_none());
    }
    #[test]
    fn codex_keeps_every_reported_model_and_pagination_cursor() {
        let value = json!({"data":[{"id":"one","model":"one","displayName":"One","isDefault":true},{"id":"hidden","model":"hidden","displayName":"Hidden","hidden":true}],"nextCursor":"page-two"});
        let (models, current, next) = codex_page(&value).unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(current.as_deref(), Some("one"));
        assert_eq!(next.as_deref(), Some("page-two"));
        assert!(models[1].name.contains("provider hidden"));
    }
    #[test]
    fn claude_uses_the_runtime_catalog_instead_of_fixed_aliases() {
        let value = json!({"models":[{"value":"default","displayName":"Account default","resolvedModel":"claude-fixture"},{"value":"new-family","displayName":"New family","resolvedModel":"claude-new-fixture"}]});
        let models = claude_catalog(&value).unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[1].id, "new-family");
        assert!(models[1].name.contains("claude-new-fixture"));
        assert!(claude_catalog(&json!({"models":[]})).is_err());
    }
}

pub fn clean_email(value: &str) -> Option<String> {
    let value = value.trim();
    (!value.is_empty()
        && value.len() <= 254
        && value.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && !domain.is_empty() && !domain.contains('@')
        })
        && !value.chars().any(|c| c.is_control() || c.is_whitespace()))
    .then(|| value.to_owned())
}
pub fn email_from(value: &Value) -> Option<String> {
    value["account"]["email"]
        .as_str()
        .or_else(|| value["user"]["email"].as_str())
        .or_else(|| value["email"].as_str())
        .and_then(clean_email)
}
pub fn antigravity_plan(value: &Value) -> Option<String> {
    value["_meta"]["antigravity"]["tier"]["name"]
        .as_str()
        .map(str::trim)
        .filter(|name| !name.is_empty() && name.len() <= 100 && !name.chars().any(char::is_control))
        .map(str::to_owned)
}
/// The pinned CLI reports no email over ACP. Read only its current process's
/// explicit authentication identity field, never an older session or token.
pub fn antigravity_log_email(
    profile: &Path,
    pid: u32,
    started: std::time::SystemTime,
) -> Option<String> {
    let logs = profile.join(".gemini/antigravity-cli/log");
    let suffix = format!("-{pid}.log");
    // Windows filesystem timestamps can be coarser than the process clock.
    let not_before = started
        .checked_sub(Duration::from_secs(1))
        .unwrap_or(started);
    let file = std::fs::read_dir(logs)
        .ok()?
        .filter_map(std::result::Result::ok)
        .filter(|entry| {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            name.starts_with("acp-server-")
                && name.ends_with(&suffix)
                && entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .is_ok_and(|modified| modified >= not_before)
        })
        .max_by_key(|entry| entry.metadata().and_then(|m| m.modified()).ok())?;
    auth_log_email(&file.path())
}
fn auth_log_email(path: &Path) -> Option<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let length = file.metadata().ok()?.len().min(65_536);
    file.seek(SeekFrom::End(-(length as i64))).ok()?;
    let mut bytes = Vec::new();
    file.take(65_536).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes);
    text.lines().rev().find_map(|line| {
        let email = line
            .split_once("applyAuthResult: email=")?
            .1
            .split(',')
            .next()?;
        clean_email(email)
    })
}
pub async fn claude_email(path: &Path, cwd: &Path) -> Result<Option<String>> {
    let result = runner::run(
        path,
        &["auth".into(), "status".into(), "--json".into()],
        cwd,
        "",
        Duration::from_secs(15),
        CancellationToken::new(),
        |_| Ok(()),
    )
    .await?;
    let value: Value = serde_json::from_str(&result.stdout)?;
    Ok(if result.success && value["loggedIn"] == true {
        email_from(&value)
    } else {
        None
    })
}

//! Five independently authenticated profiles per provider. No process-wide env mutation.
use super::agents::{self, AgentConnection};
use crate::{
    core::{
        errors::{AppError, Result},
        models::ProviderStatus,
    },
    database::Database,
    execution::runtime,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex, OnceLock, Weak},
};

type InspectionKey = (std::path::PathBuf, String, String, &'static str);
type InspectionLock = tokio::sync::Mutex<()>;
fn inspection_lock(
    db: &Database,
    account: &AccountRef,
    purpose: &'static str,
) -> Arc<InspectionLock> {
    static LOCKS: OnceLock<Mutex<HashMap<InspectionKey, Weak<InspectionLock>>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    locks.retain(|_, lock| lock.strong_count() > 0);
    let key = (
        db.path().unwrap_or_default(),
        account.provider.clone(),
        account.id.clone(),
        purpose,
    );
    if let Some(lock) = locks.get(&key).and_then(Weak::upgrade) {
        return lock;
    }
    let lock = Arc::new(InspectionLock::new(()));
    locks.insert(key, Arc::downgrade(&lock));
    lock
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountRef {
    pub provider: String,
    pub id: String,
}
tokio::task_local! { static ACCOUNT: (AccountRef, Option<std::path::PathBuf>); }
pub async fn within<T>(account: AccountRef, work: impl Future<Output = T>) -> T {
    let home = runtime::layout().ok().map(|layout| layout.home());
    ACCOUNT.scope((account, home), work).await
}
// Provider work can wait behind an earlier refresh or outlive the login UI.
// Select the CLI directory from the original store, never the global active window.
pub async fn within_owner<T>(
    db: &Database,
    account: AccountRef,
    work: impl Future<Output = Result<T>>,
) -> Result<T> {
    let original = db.pin()?;
    let home = original.provider_directory()?;
    let result = match home {
        Some(home) => ACCOUNT.scope((account, Some(home)), work).await,
        None => within(account, work).await,
    };
    original.generation()?;
    result
}

pub(crate) fn provider_home() -> Option<std::path::PathBuf> {
    ACCOUNT.try_with(|(_, home)| home.clone()).ok().flatten()
}
pub fn current(provider: &str) -> Option<AccountRef> {
    ACCOUNT
        .try_with(|(a, _)| (a.provider == provider).then(|| a.clone()))
        .ok()
        .flatten()
}
pub fn validate_id(id: &str) -> Result<()> {
    if id == "default" || uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id) {
        Ok(())
    } else {
        Err(AppError::new("ACCOUNT", "Invalid account reference."))
    }
}
pub fn key(provider: &str) -> String {
    match current(provider).filter(|a| a.id != "default") {
        Some(a) => format!("agent:{provider}:{}", a.id),
        None => format!("agent:{provider}"),
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct UsageWindow {
    pub id: String,
    pub label: String,
    pub used_percent: f64,
    pub remaining_percent: f64,
    pub resets_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub group_name: Option<String>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
    pub windows: Vec<UsageWindow>,
    pub credits: Option<String>,
    pub checked_at: Option<String>,
    pub note: String,
    pub requests: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
}
#[derive(Clone, Debug, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAccount {
    pub id: String,
    pub provider: String,
    pub label: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub email_source: Option<String>,
    pub selected: bool,
    pub signed_in: bool,
    pub status: ProviderStatus,
    pub connection: AgentConnection,
    pub usage: AccountUsage,
    pub checked_at: Option<String>,
}
fn empty(provider: &str, id: &str, label: &str, selected: bool) -> ProviderAccount {
    let mut status = super::external(provider);
    status.name = match provider {
        "openai" => "OpenAI Codex",
        "google" => "Antigravity",
        _ => "Claude Code",
    }
    .into();
    status.installed = runtime::binary(provider).is_some();
    status.state = if status.installed {
        "authentication_required"
    } else {
        "not_installed"
    }
    .into();
    status.detail = "Sign in to load this account's models and usage.".into();
    ProviderAccount {
        id: id.into(),
        provider: provider.into(),
        label: label.into(),
        email: None,
        email_source: None,
        selected,
        signed_in: false,
        status,
        connection: AgentConnection::empty(provider),
        usage: AccountUsage::default(),
        checked_at: None,
    }
}
pub async fn resolve(db: &Database, provider: &str, id: Option<&str>) -> Result<AccountRef> {
    db.check_provider_access(provider, id)?;
    let id = if db.has_access() { id } else { Some("default") };
    if provider == "orchestrator" {
        return super::orchestrators::resolve(db, id).await;
    }
    if provider == "api" {
        return super::api::resolve(db, id).await;
    }
    agents::validate_provider(provider)?;
    if let Some(id) = id {
        validate_id(id)?;
    }
    let provider = provider.to_owned();
    let requested = id.map(str::to_owned);
    db.call(move |c| {
        let id: Option<String> = if let Some(id) = requested {
            c.query_row(
                "SELECT id FROM provider_accounts WHERE provider=? AND id=?",
                params![provider, id],
                |r| r.get(0),
            )
            .optional()?
        } else {
            c.query_row(
                "SELECT id FROM provider_accounts WHERE provider=? AND selected=1",
                [&provider],
                |r| r.get(0),
            )
            .optional()?
        };
        let id = id.ok_or_else(|| {
            AppError::new(
                "ACCOUNT",
                "This account was not found for the selected provider.",
            )
        })?;
        validate_id(&id)?;
        Ok(AccountRef { provider, id })
    })
    .await
}
pub async fn epoch(db: &Database, account: &AccountRef) -> Result<i64> {
    let account = account.clone();
    db.call(move |c| {
        Ok(c.query_row(
            "SELECT epoch FROM provider_accounts WHERE provider=? AND id=?",
            params![account.provider, account.id],
            |r| r.get(0),
        )?)
    })
    .await
}

pub async fn list(db: &Database) -> Result<Vec<ProviderAccount>> {
    let mut rows = list_direct(db).await?;
    if db.has_access() {
        rows.extend(super::orchestrators::accounts(db).await?);
    }
    Ok(rows)
}
pub(super) async fn list_direct(db: &Database) -> Result<Vec<ProviderAccount>> {
    let mut rows = db.call(|c| {
        let mut query=c.prepare("SELECT provider,id,label,selected,snapshot FROM provider_accounts WHERE provider NOT IN ('api','orchestrator') ORDER BY provider,created_at,id")?;
        let rows=query.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,bool>(3)?,r.get::<_,Option<String>>(4)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out=Vec::new();
        for (provider,id,label,selected,snapshot) in rows {
            let mut account=snapshot.and_then(|v|serde_json::from_str::<ProviderAccount>(&v).ok()).unwrap_or_else(||empty(&provider,&id,&label,selected));
            account.label=label;account.selected=selected;
            if runtime::managed() {account.status.installed=runtime::binary(&provider).is_some();}
            if !account.status.installed { account.status.state="not_installed".into();account.status.eligible=false;account.signed_in=false; }
            else if account.status.state=="not_installed" {
                account.status.state="authentication_required".into();
                account.status.detail="Provider installed. Sign in to connect your account.".into();
            }
            if account.signed_in {
                let key=if id=="default" {format!("agent:{provider}")} else {format!("agent:{provider}:{id}")};
                let value:Option<String>=c.query_row("SELECT value FROM application_settings WHERE id=?",[key],|r|r.get(0)).optional()?;
                if let Some(value)=value { account.connection=serde_json::from_str(&value)?; }
            }
            if account.signed_in && account.email.is_none() {
                let key=format!("account-email:{provider}:{id}");
                let email:Option<String>=c.query_row("SELECT value FROM application_settings WHERE id=?",[key],|r|r.get(0)).optional()?;
                if let Some(email)=email.and_then(|v|super::metadata::clean_email(&v)){account.email=Some(email);account.email_source=Some("user".into());}
            }
            if account.signed_in && provider=="google" {
                let raw:Option<String>=c.query_row("SELECT value FROM application_settings WHERE id=?",[format!("usage:{provider}:{id}")],|r|r.get(0)).optional()?;
                account.usage=raw.and_then(|raw|cached_google_usage(&raw,account.email.as_deref())).unwrap_or_else(||AccountUsage {note:account.usage.note.clone(), ..Default::default()});
            }
            if !account.signed_in { account.email=None;account.email_source=None;account.connection.reported_email=None;account.connection.plan_name=None;account.connection.models.clear();account.connection.model=None;account.usage=AccountUsage::default(); }
            let (requests,input,output):(i64,i64,i64)=c.query_row("SELECT COUNT(*),COALESCE(SUM((COALESCE(json_extract(l.token_usage,'$.input_tokens'),0)+COALESCE(json_extract(l.token_usage,'$.cache_creation_input_tokens'),0)+COALESCE(json_extract(l.token_usage,'$.cache_read_input_tokens'),0))),0),COALESCE(SUM(COALESCE(json_extract(l.token_usage,'$.output_tokens'),0)),0) FROM execution_logs l JOIN account_executions a ON a.log_id=l.id JOIN provider_accounts p ON p.provider=a.provider AND p.id=a.account_id WHERE a.provider=? AND a.account_id=? AND a.account_epoch=p.epoch",params![provider,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
            account.usage.requests=requests;account.usage.input_tokens=input;account.usage.output_tokens=output;
            out.push(account);
        }
        Ok(out)
    }).await?;
    if db.has_access() {
        rows.extend(super::api::accounts(db).await?);
    } else {
        rows.retain(|account| account.id == "default");
        for account in &mut rows {
            account.selected = true;
        }
    }
    Ok(rows)
}
fn label(value: &str) -> Result<String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 60 || value.chars().any(char::is_control) {
        return Err(AppError::new(
            "ACCOUNT_LABEL",
            "Use an account name of 1 to 60 characters.",
        ));
    }
    Ok(value.into())
}
pub async fn add(db: &Database, provider: &str) -> Result<String> {
    if !db.has_access() {
        return Err(AppError::new(
            "LOGIN_REQUIRED",
            "Sign in to add another account.",
        ));
    }
    agents::validate_provider(provider)?;
    let provider = provider.to_owned();
    db.call(move |c| {
        let tx=c.transaction()?;
        let count:i64=tx.query_row("SELECT COUNT(*) FROM provider_accounts WHERE provider=?",[&provider],|r|r.get(0))?;
        if count>=5 { return Err(AppError::new("ACCOUNT_LIMIT","Each provider supports up to five accounts. Sign out of a slot to use a different account.")); }
        let id=uuid::Uuid::new_v4().to_string();
        tx.execute("INSERT INTO provider_accounts(provider,id,label,selected,created_at) VALUES(?,?,?,0,?)",params![provider,id,format!("Account {}",count+1),crate::core::models::now()])?;
        tx.commit()?;Ok(id)
    }).await
}
pub async fn rename(db: &Database, account: AccountRef, name: &str) -> Result<()> {
    let name = label(name)?;
    db.call(move |c| {
        c.execute(
            "UPDATE provider_accounts SET label=? WHERE provider=? AND id=?",
            params![name, account.provider, account.id],
        )?;
        Ok(())
    })
    .await
}
pub async fn select(db: &Database, account: &AccountRef) -> Result<()> {
    let account = resolve(db, &account.provider, Some(&account.id)).await?;
    db.call(move |c| {
        let tx = c.transaction()?;
        tx.execute(
            "UPDATE provider_accounts SET selected=0 WHERE provider=?",
            [&account.provider],
        )?;
        tx.execute(
            "UPDATE provider_accounts SET selected=1 WHERE provider=? AND id=?",
            params![account.provider, account.id],
        )?;
        tx.commit()?;
        Ok(())
    })
    .await
}
async fn store_at_epoch(
    db: &Database,
    account: &ProviderAccount,
    epoch: Option<i64>,
) -> Result<bool> {
    let provider = account.provider.clone();
    let id = account.id.clone();
    let snapshot = serde_json::to_string(account)?;
    db.call(move |c| {
        Ok(c.execute(
            "UPDATE provider_accounts SET snapshot=? WHERE provider=? AND id=? AND (? IS NULL OR epoch=?)",
            params![snapshot, provider, id, epoch, epoch],
        )? == 1)
    })
    .await
}
#[cfg(test)]
async fn store(db: &Database, account: &ProviderAccount) -> Result<()> {
    store_at_epoch(db, account, None).await.map(|_| ())
}
pub async fn inspect(db: &Database, account: AccountRef, refresh: bool) -> Result<ProviderAccount> {
    let db = &db.pin()?;
    if account.provider == "orchestrator" {
        return super::orchestrators::accounts(db)
            .await?
            .into_iter()
            .find(|row| row.id == account.id)
            .ok_or_else(|| AppError::new("ORCHESTRATOR", "Orchestrator not found."));
    }
    if account.provider == "api" {
        return super::api::accounts(db)
            .await?
            .into_iter()
            .find(|row| row.id == account.id)
            .ok_or_else(|| AppError::new("API_ACCOUNT", "API connection not found."));
    }
    let requested = time::OffsetDateTime::now_utc();
    let lock = inspection_lock(db, &account, "metadata");
    let mut coalesced = false;
    let _guard = match lock.try_lock() {
        Ok(guard) => guard,
        Err(_) => {
            coalesced = true;
            lock.lock().await
        }
    };
    let mut existing = list(db)
        .await?
        .into_iter()
        .find(|a| a.provider == account.provider && a.id == account.id)
        .ok_or_else(|| AppError::new("ACCOUNT", "Account not found."))?;
    if existing
        .checked_at
        .as_ref()
        .and_then(|v| {
            time::OffsetDateTime::parse(v, &time::format_description::well_known::Rfc3339).ok()
        })
        .is_some_and(|v| {
            (!refresh && (time::OffsetDateTime::now_utc() - v).whole_seconds() < 45)
                || (coalesced && v >= requested)
        })
    {
        return Ok(existing);
    }
    let reference = account.clone();
    let epoch = db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT epoch FROM provider_accounts WHERE provider=? AND id=?",
                params![reference.provider, reference.id],
                |r| r.get::<_, i64>(0),
            )?)
        })
        .await?;
    within_owner(db, account.clone(), async {
        if runtime::binary(&account.provider).is_some() {
            runtime::layout()?.prepare_provider(&account.provider)?;
        }
        let status = if account.provider == "openai" {
            super::codex::inspect(db).await?
        } else {
            agents::inspect(db, &account.provider).await?
        };
        existing.signed_in = status.eligible;
        existing.status = status;
        existing.connection = agents::connection(db, &account.provider).await?;
        existing.checked_at = Some(crate::core::models::now());
        if !existing.signed_in {
            existing.email = None;
            existing.email_source = None;
            existing.connection.reported_email = None;
            existing.connection.plan_name = None;
            existing.connection.models.clear();
            existing.connection.model = None;
            existing.usage = AccountUsage::default();
            agents::save(db, &existing.connection).await?;
        } else if account.provider == "openai" {
            let workspace = runtime::workspace(&account.provider)?;
            match super::metadata::codex_usage(
                runtime::binary("openai")
                    .as_ref()
                    .ok_or_else(|| AppError::new("CLI_MISSING", "Install Codex first."))?,
                workspace.path(),
            )
            .await
            {
                Ok((usage, email)) => {
                    existing.usage = usage;
                    existing.email = email;
                    existing.email_source = existing.email.as_ref().map(|_| "provider".into());
                }
                Err(_) => {
                    existing.usage.windows.clear();
                    existing.usage.credits = None;
                    existing.usage.note =
                        "The provider did not return current usage. Refresh to retry.".into();
                }
            }
        } else if account.provider == "google" {
            existing.usage = AccountUsage::default();
        } else if let Some(usage) = stored_usage(db, &account).await? {
            existing.usage = usage;
        } else {
            existing.usage.note = if account.provider == "claude" {
                "Claude Code has not reported a usage window yet. Usage may arrive with a reply."
            } else {
                "Antigravity does not report account-wide remaining quota through this connection."
            }
            .into();
        }
        if existing.signed_in && account.provider != "openai" {
            existing.email = if account.provider == "claude" {
                let workspace = runtime::workspace(&account.provider)?;
                super::metadata::claude_email(
                    &agents::binary(&existing.connection).ok_or_else(|| {
                        AppError::new("CLI_MISSING", "Install the provider first.")
                    })?,
                    workspace.path(),
                )
                .await
                .ok()
                .flatten()
            } else {
                existing.connection.reported_email.clone()
            };
            existing.email_source = existing.email.as_ref().map(|_| "provider".into());
            if account.provider == "google" {
                let key = format!("usage:{}:{}", account.provider, account.id);
                let raw = db
                    .call(move |c| {
                        Ok(c.query_row(
                            "SELECT value FROM application_settings WHERE id=?",
                            [key],
                            |r| r.get::<_, String>(0),
                        )
                        .optional()?)
                    })
                    .await?;
                existing.usage = raw
                    .and_then(|raw| cached_google_usage(&raw, existing.email.as_deref()))
                    .unwrap_or_default();
            }
        }
        if let Some((last, success)) = db.verification(&account.provider).await? {
            existing.status.last_successful_at = success;
            if existing.signed_in {
                match last.as_str() {
                    "connected" => existing.status.state = "connected".into(),
                    _ => {}
                }
            }
        }
        if !store_at_epoch(db, &existing, Some(epoch)).await? {
            return list(db)
                .await?
                .into_iter()
                .find(|row| row.provider == account.provider && row.id == account.id)
                .ok_or_else(|| AppError::new("ACCOUNT", "Account not found."));
        }
        Ok(existing)
    })
    .await
}
pub async fn active(db: &Database, provider: &str, refresh: bool) -> Result<ProviderAccount> {
    let account = match current(provider) {
        Some(a) => a,
        None => resolve(db, provider, None).await?,
    };
    inspect(db, account, refresh).await
}
fn cached_google_usage(raw: &str, email: Option<&str>) -> Option<AccountUsage> {
    let value: Value = serde_json::from_str(raw).ok()?;
    let owner = value["_email"].as_str()?;
    if Some(owner) != email {
        return None;
    }
    serde_json::from_value(value).ok()
}
/// Cached and coalesced read-only quota checks for settings and Auto preflight.
pub async fn refresh_google_usage(
    db: &Database,
    account: AccountRef,
    refresh: bool,
) -> Result<ProviderAccount> {
    refresh_google_usage_at_epoch(db, account, refresh, None).await
}
pub async fn refresh_google_usage_at_epoch(
    db: &Database,
    account: AccountRef,
    refresh: bool,
    expected_epoch: Option<i64>,
) -> Result<ProviderAccount> {
    let db = &db.pin()?;
    let requested = time::OffsetDateTime::now_utc();
    let lock = inspection_lock(db, &account, "quota");
    let mut coalesced = false;
    let _guard = match lock.try_lock() {
        Ok(guard) => guard,
        Err(_) => {
            coalesced = true;
            lock.lock().await
        }
    };
    let row = list(db)
        .await?
        .into_iter()
        .find(|row| row.provider == account.provider && row.id == account.id)
        .ok_or_else(|| AppError::new("ACCOUNT", "Account not found."))?;
    if account.provider != "google" || !row.signed_in || row.email.is_none() {
        return Ok(row);
    }
    if row
        .usage
        .checked_at
        .as_ref()
        .and_then(|time| {
            time::OffsetDateTime::parse(time, &time::format_description::well_known::Rfc3339).ok()
        })
        .is_some_and(|time| {
            (!refresh && (requested - time).whole_seconds() < 60)
                || (coalesced && time >= requested)
        })
    {
        return Ok(row);
    }
    let reference = account.clone();
    let epoch = db
        .call(move |c| {
            Ok(c.query_row(
                "SELECT epoch FROM provider_accounts WHERE provider=? AND id=?",
                params![reference.provider, reference.id],
                |r| r.get::<_, i64>(0),
            )?)
        })
        .await?;
    let email = row.email.unwrap();
    if expected_epoch.is_some_and(|expected| expected != epoch) {
        return list(db)
            .await?
            .into_iter()
            .find(|row| row.provider == account.provider && row.id == account.id)
            .ok_or_else(|| AppError::new("ACCOUNT", "Account not found."));
    }
    let usage = within_owner(db, account.clone(), async {
        let path = runtime::binary("google")
            .ok_or_else(|| AppError::new("CLI_MISSING", "Install Antigravity first."))?;
        let workspace = runtime::workspace("google")?;
        super::metadata::antigravity_usage(&path, workspace.path(), &email).await
    })
    .await
    .unwrap_or_else(|error| AccountUsage {
        checked_at: Some(crate::core::models::now()),
        note: error.message,
        ..Default::default()
    });
    save_google_usage(db, &account, &email, epoch, &usage).await?;
    list(db)
        .await?
        .into_iter()
        .find(|row| row.provider == account.provider && row.id == account.id)
        .ok_or_else(|| AppError::new("ACCOUNT", "Account not found."))
}
async fn save_google_usage(
    db: &Database,
    account: &AccountRef,
    email: &str,
    epoch: i64,
    usage: &AccountUsage,
) -> Result<bool> {
    let account = account.clone();
    let email = email.to_owned();
    let snapshot = serde_json::to_string(usage)?;
    let mut owned = serde_json::to_value(usage)?;
    owned["_email"] = Value::String(email.clone());
    let owned = serde_json::to_string(&owned)?;
    db.call(move |c| {
        let tx=c.transaction()?;
        let updated=tx.execute("UPDATE provider_accounts SET snapshot=json_set(snapshot,'$.usage',json(?)) WHERE provider=? AND id=? AND epoch=? AND json_extract(snapshot,'$.signedIn')=1 AND json_extract(snapshot,'$.email')=?",params![snapshot,account.provider,account.id,epoch,email])?==1;
        if updated {tx.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",params![format!("usage:{}:{}",account.provider,account.id),owned])?;}
        tx.commit()?;
        Ok(updated)
    }).await
}
pub fn antigravity_usage(value: &Value) -> Result<AccountUsage> {
    let unavailable = || {
        AppError::new(
            "QUOTA_CHECK",
            "Antigravity did not return current quota. Try Refresh status.",
        )
    };
    if value["status"] != "SUCCESS"
        || value["command"]["name"] != "usage"
        || value["num_turns"].as_u64() != Some(0)
        || value["usage"]["total_tokens"].as_u64() != Some(0)
        || value["conversation_id"].as_str() != Some("")
    {
        return Err(unavailable());
    }
    let groups = value["command"]["data"]["groups"]
        .as_array()
        .filter(|groups| groups.len() <= 50)
        .ok_or_else(unavailable)?;
    let mut out = AccountUsage {
        checked_at: Some(crate::core::models::now()),
        note: "Reported by Antigravity's read-only /usage command.".into(),
        ..Default::default()
    };
    for group in groups {
        let Some(name) = group["name"].as_str().map(str::trim).filter(|name| {
            !name.is_empty() && name.len() <= 160 && !name.chars().any(char::is_control)
        }) else {
            continue;
        };
        let Some(buckets) = group["buckets"].as_array() else {
            continue;
        };
        for bucket in buckets.iter().take(50) {
            if bucket["disabled"] == true {
                continue;
            }
            let Some(id) = bucket["id"].as_str().filter(|id| {
                !id.is_empty()
                    && id.len() <= 128
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            }) else {
                continue;
            };
            let Some(remaining) = bucket["remaining_fraction"]
                .as_f64()
                .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))
            else {
                continue;
            };
            let label = match bucket["window"].as_str() {
                Some("5h") => "5 hour",
                Some("weekly") => "7 day",
                _ => continue,
            };
            let id = format!("google:{id}");
            if out.windows.iter().any(|window| window.id == id) {
                continue;
            }
            out.windows.push(UsageWindow {
                id,
                label: label.into(),
                group_name: Some(name.into()),
                used_percent: 100.0 - remaining * 100.0,
                remaining_percent: remaining * 100.0,
                resets_at: bucket["reset_time"]
                    .as_str()
                    .and_then(|time| {
                        time::OffsetDateTime::parse(
                            time,
                            &time::format_description::well_known::Rfc3339,
                        )
                        .ok()
                    })
                    .map(|time| time.unix_timestamp())
                    .filter(|time| *time > 0),
            });
        }
    }
    if out.windows.is_empty() {
        return Err(unavailable());
    }
    Ok(out)
}
pub async fn completed_message_account(
    db: &Database,
    provider: &str,
    message: &str,
) -> Result<Option<AccountRef>> {
    let provider = provider.to_owned();
    let message = message.to_owned();
    db.call(move |c| {
        let mut q = c.prepare(
            "SELECT DISTINCT a.account_id FROM account_executions a
             JOIN execution_logs l ON l.id=a.log_id
             JOIN provider_accounts p ON p.provider=a.provider AND p.id=a.account_id
             WHERE l.message_id=? AND l.outcome='complete' AND a.provider=? AND a.account_epoch=p.epoch
             LIMIT 2",
        )?;
        let ids = q.query_map(params![message, provider], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(match ids.as_slice() {
            [id] => Some(AccountRef { provider, id: id.clone() }),
            _ => None,
        })
    })
    .await
}
pub async fn matches_message(
    db: &Database,
    account: &AccountRef,
    message: Option<&str>,
) -> Result<bool> {
    let Some(message) = message else {
        return Ok(false);
    };
    let account = account.clone();
    let message = message.to_owned();
    db.call(move|c|Ok(c.query_row("SELECT EXISTS(SELECT 1 FROM account_executions a JOIN execution_logs l ON l.id=a.log_id JOIN provider_accounts p ON p.provider=a.provider AND p.id=a.account_id WHERE l.message_id=? AND l.outcome='complete' AND a.provider=? AND a.account_id=? AND a.account_epoch=p.epoch)",params![message,account.provider,account.id],|r|r.get(0))?)).await
}
pub async fn invalidate(db: &Database, account: &AccountRef) -> Result<()> {
    let account = account.clone();
    db.call(move|c|{c.execute("UPDATE provider_accounts SET snapshot=json_set(snapshot,'$.checkedAt',NULL) WHERE provider=? AND id=?",params![account.provider,account.id])?;Ok(())}).await
}
pub async fn signed_out(db: &Database, account: &AccountRef) -> Result<()> {
    let account = account.clone();
    within_owner(db, account.clone(),async {
        let mut config=agents::connection(db,&account.provider).await?;
        config.models.clear();config.model=None;config.checked_at=None;config.reported_email=None;config.plan_name=None;
        agents::save(db,&config).await?;
        let account=account.clone();let key=format!("usage:{}:{}",account.provider,account.id);let email_key=format!("account-email:{}:{}",account.provider,account.id);
        db.call(move|c|{let tx=c.transaction()?;tx.execute("UPDATE provider_accounts SET snapshot=NULL,last_verified_status='unverified',last_successful_at=NULL,epoch=epoch+1 WHERE provider=? AND id=?",params![account.provider,account.id])?;tx.execute("DELETE FROM application_settings WHERE id IN (?,?)",params![key,email_key])?;tx.commit()?;Ok(())}).await
    }).await
}
pub async fn connections(db: &Database) -> Result<Vec<AgentConnection>> {
    Ok(list(db)
        .await?
        .into_iter()
        .filter(|a| a.selected)
        .map(|a| a.connection)
        .collect())
}
pub async fn record_usage(db: &Database, account: &AccountRef, usage: &AccountUsage) -> Result<()> {
    let mut merged = usage.clone();
    if let Some(old) = stored_usage(db, account).await? {
        for window in old.windows {
            if !merged.windows.iter().any(|w| w.id == window.id) {
                merged.windows.push(window);
            }
        }
    }
    let key = format!("usage:{}:{}", account.provider, account.id);
    let value = serde_json::to_string(&merged)?;
    db.call(move|c| {c.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",params![key,value])?;Ok(())}).await
}
async fn stored_usage(db: &Database, account: &AccountRef) -> Result<Option<AccountUsage>> {
    let key = format!("usage:{}:{}", account.provider, account.id);
    db.call(move |c| {
        let value: Option<String> = c
            .query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [key],
                |r| r.get(0),
            )
            .optional()?;
        Ok(value.and_then(|s| serde_json::from_str(&s).ok()))
    })
    .await
}
pub fn codex_usage(value: &Value) -> AccountUsage {
    let mut out = AccountUsage::default();
    let mut buckets = Vec::new();
    if let Some(map) = value["rateLimitsByLimitId"].as_object() {
        for (id, bucket) in map {
            buckets.push((id.as_str(), bucket));
        }
    }
    if buckets.is_empty() {
        buckets.push(("codex", &value["rateLimits"]));
    }
    for (id, bucket) in buckets {
        for (kind, label) in [("primary", "Session"), ("secondary", "Weekly")] {
            let window = &bucket[kind];
            let Some(used) = window["usedPercent"]
                .as_f64()
                .filter(|v| v.is_finite() && *v >= 0.0)
            else {
                continue;
            };
            let label = window["windowDurationMins"]
                .as_i64()
                .map(|mins| {
                    format!(
                        "{id} / {}",
                        if mins % 1440 == 0 {
                            format!("{} day", mins / 1440)
                        } else if mins % 60 == 0 {
                            format!("{} hour", mins / 60)
                        } else {
                            format!("{mins} min")
                        }
                    )
                })
                .unwrap_or_else(|| format!("{id} / {label}"));
            out.windows.push(UsageWindow {
                group_name: (!matches!(id, "codex" | "default")).then(|| id.to_owned()),
                id: format!("{id}:{kind}"),
                label,
                used_percent: used,
                remaining_percent: (100.0 - used).max(0.0),
                resets_at: window["resetsAt"].as_i64(),
            });
        }
        if let Some(credits) = bucket["credits"]["balance"].as_str() {
            out.credits = Some(credits.chars().take(100).collect());
        }
    }
    out.checked_at = Some(crate::core::models::now());
    out.note=if out.windows.is_empty(){"The provider did not report numerical quota windows."}else{"Provider-reported usage. Remaining percentage is 100 minus used; absolute token allowance is not reported."}.into();
    out
}
pub fn claude_usage(value: &Value) -> Option<AccountUsage> {
    let info = &value["rate_limit_info"];
    let used = info["utilization"]
        .as_f64()
        .filter(|v| v.is_finite() && (0.0..=1.0).contains(v))?
        * 100.0;
    let id = info["rateLimitType"]
        .as_str()
        .or_else(|| info["rate_limit_type"].as_str())
        .unwrap_or("reported");
    Some(AccountUsage {
        windows: vec![UsageWindow {
            group_name: if id.contains("opus") {
                Some("opus".into())
            } else if id.contains("sonnet") {
                Some("sonnet".into())
            } else {
                None
            },
            id: id.into(),
            label: id.replace('_', " "),
            used_percent: used,
            remaining_percent: (100.0 - used).max(0.0),
            resets_at: info["resetsAt"]
                .as_i64()
                .or_else(|| info["resets_at"].as_i64()),
        }],
        checked_at: Some(crate::core::models::now()),
        note: "Reported by Claude Code during an app request; refresh time is shown below.".into(),
        ..Default::default()
    })
}
#[cfg(test)]
mod tests {
    fn google_quota_fixture() -> serde_json::Value {
        serde_json::from_str(include_str!("../../../../fixtures/antigravity-usage.json")).unwrap()
    }
    #[test]
    fn google_quota_preserves_groups_windows_and_reported_resets() {
        let value = google_quota_fixture();
        let usage = super::antigravity_usage(&value).unwrap();
        assert_eq!(usage.windows.len(), 5);
        assert_eq!(
            usage.windows[0].group_name.as_deref(),
            Some("Gemini Models")
        );
        assert_eq!(usage.windows[0].label, "7 day");
        assert_eq!(usage.windows[0].used_percent, 60.0);
        assert_eq!(usage.windows[1].remaining_percent, 75.0);
        assert_eq!(usage.windows[3].remaining_percent, 0.4);
        assert!(usage.windows.iter().all(|w| w.resets_at.is_some()));
        assert_eq!(
            usage
                .windows
                .iter()
                .filter(|w| w.group_name.as_deref() == Some("Gemini 4 Argon"))
                .count(),
            1
        );
        let mut owned = serde_json::to_value(&usage).unwrap();
        owned["_email"] = serde_json::json!("one@example.test");
        let owned = owned.to_string();
        assert!(super::cached_google_usage(&owned, Some("one@example.test")).is_some());
        assert!(super::cached_google_usage(&owned, Some("two@example.test")).is_none());
        assert!(super::cached_google_usage(&owned, None).is_none());
    }
    #[test]
    fn google_quota_rejects_agent_turns_and_invalid_buckets() {
        for field in ["num_turns", "conversation_id", "status"] {
            let mut value = google_quota_fixture();
            value[field] = serde_json::json!(1);
            assert!(super::antigravity_usage(&value).is_err());
        }
        let mut value = google_quota_fixture();
        value["usage"]["total_tokens"] = serde_json::json!(1);
        assert!(super::antigravity_usage(&value).is_err());
        let mut value = google_quota_fixture();
        for group in value["command"]["data"]["groups"].as_array_mut().unwrap() {
            for bucket in group["buckets"].as_array_mut().unwrap() {
                bucket["remaining_fraction"] = serde_json::json!(1.1);
            }
        }
        assert!(super::antigravity_usage(&value).is_err());
        let mut value = google_quota_fixture();
        value["command"]["data"]["groups"][0]["buckets"][0]["disabled"] = serde_json::json!(true);
        value["command"]["data"]["groups"][1]["buckets"][0]["remaining_fraction"] =
            serde_json::Value::Null;
        assert_eq!(super::antigravity_usage(&value).unwrap().windows.len(), 3);
    }
    #[tokio::test]
    async fn provider_refresh_keeps_its_directory_and_discards_a_late_reply() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open_desktop(root.path())
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        let pinned = db.pin().unwrap();
        let account = super::AccountRef {
            provider: "google".into(),
            id: "default".into(),
        };
        let original = pinned.provider_directory().unwrap().unwrap();
        let late = super::within_owner(&pinned, account.clone(), async {
            assert_eq!(super::provider_home().as_ref(), Some(&original));
            db.switch_owner(Some("B"), u64::MAX).await.unwrap();
            assert_ne!(db.provider_directory().unwrap().as_ref(), Some(&original));
            assert_eq!(super::provider_home().as_ref(), Some(&original));
            db.switch_owner(Some("A"), u64::MAX).await.unwrap();
            Ok("stale provider result")
        })
        .await;
        assert!(late.is_err());
        assert!(super::provider_home().is_none());
        let mut dispatched = false;
        let queued = super::within_owner(&pinned, account.clone(), async {
            dispatched = true;
            Ok(())
        })
        .await;
        assert!(queued.is_err());
        assert!(!dispatched);
        let current = super::within_owner(&db.pin().unwrap(), account, async {
            Ok(super::provider_home())
        })
        .await
        .unwrap();
        assert_eq!(current, Some(original));
        db.close().await;
    }

    #[tokio::test]
    async fn google_quota_cannot_restore_a_signed_out_or_changed_identity() {
        let (_dir, db) = db().await;
        let account = super::resolve(&db, "google", None).await.unwrap();
        let mut row = super::empty("google", "default", "Account 1", true);
        row.signed_in = true;
        row.email = Some("one@example.test".into());
        super::store(&db, &row).await.unwrap();
        let usage = super::antigravity_usage(&google_quota_fixture()).unwrap();
        assert!(
            !super::save_google_usage(&db, &account, "two@example.test", 0, &usage)
                .await
                .unwrap()
        );
        assert!(
            super::save_google_usage(&db, &account, "one@example.test", 0, &usage)
                .await
                .unwrap()
        );
        super::signed_out(&db, &account).await.unwrap();
        assert!(
            !super::save_google_usage(&db, &account, "one@example.test", 0, &usage)
                .await
                .unwrap()
        );
        assert!(super::stored_usage(&db, &account).await.unwrap().is_none());
    }
    use super::*;
    async fn db() -> (tempfile::TempDir, Database) {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("accounts.db"))
            .await
            .unwrap();
        (dir, db)
    }
    #[tokio::test]
    async fn guest_access_keeps_one_slot_per_provider_and_restores_members_only_routes() {
        let (_dir, mut db) = db().await;
        db.require_desktop_login();
        let clone = db.clone();
        assert!(!db.has_access());
        for provider in ["openai", "google", "claude"] {
            assert!(add(&db, provider).await.is_err());
            assert_eq!(resolve(&db, provider, None).await.unwrap().id, "default");
        }
        db.set_access_until(u64::MAX);
        let second = add(&db, "openai").await.unwrap();
        select(&db, &resolve(&db, "openai", Some(&second)).await.unwrap())
            .await
            .unwrap();
        assert!(clone.has_access());
        db.set_access_until(1);
        assert!(!clone.has_access());
        assert!(resolve(&clone, "openai", Some(&second)).await.is_err());
        assert_eq!(resolve(&clone, "openai", None).await.unwrap().id, "default");
        for provider in ["api", "orchestrator"] {
            assert_eq!(
                resolve(&clone, provider, None).await.unwrap_err().code,
                "LOGIN_REQUIRED"
            );
        }
        let rows = list(&clone).await.unwrap();
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|row| row.id == "default" && row.selected));
        db.set_access_until(u64::MAX);
        assert_eq!(resolve(&clone, "openai", None).await.unwrap().id, second);
        assert_eq!(list(&clone).await.unwrap().len(), 4);
    }

    #[tokio::test]
    async fn five_account_limit_is_atomic_and_independent_for_each_provider() {
        let (_dir, db) = db().await;
        for provider in ["openai", "google", "claude"] {
            let (a, b, c, d, e) = tokio::join!(
                add(&db, provider),
                add(&db, provider),
                add(&db, provider),
                add(&db, provider),
                add(&db, provider)
            );
            assert_eq!([a, b, c, d, e].iter().filter(|r| r.is_ok()).count(), 4);
            assert_eq!(
                list(&db)
                    .await
                    .unwrap()
                    .iter()
                    .filter(|a| a.provider == provider)
                    .count(),
                5
            );
        }
        assert!(resolve(&db, "openai", Some("../other")).await.is_err());
        assert_eq!(add(&db, "claude").await.unwrap_err().code, "ACCOUNT_LIMIT");
    }
    #[tokio::test]
    async fn models_and_verification_are_isolated_and_signed_out_models_stay_hidden() {
        let (_dir, db) = db().await;
        let id = add(&db, "openai").await.unwrap();
        let account = resolve(&db, "openai", Some(&id)).await.unwrap();
        within(account.clone(), async {
            let mut config = AgentConnection::empty("openai");
            config.models = vec![agents::AgentModel {
                id: "private-model".into(),
                name: "Private model".into(),
                ..Default::default()
            }];
            config.model = Some("private-model".into());
            agents::save(&db, &config).await.unwrap();
            db.verify_provider("openai", "connected").await.unwrap();
            assert_eq!(
                agents::connection(&db, "openai")
                    .await
                    .unwrap()
                    .model
                    .as_deref(),
                Some("private-model")
            );
        })
        .await;
        assert!(agents::connection(&db, "openai")
            .await
            .unwrap()
            .models
            .is_empty());
        assert!(list(&db)
            .await
            .unwrap()
            .iter()
            .all(|a| a.connection.models.is_empty()));
        let other = resolve(&db, "openai", None).await.unwrap();
        within(other, async {
            assert_ne!(
                db.verification("openai").await.unwrap().unwrap().0,
                "connected"
            );
        })
        .await;
        signed_out(&db, &account).await.unwrap();
        within(account, async {
            assert!(agents::connection(&db, "openai")
                .await
                .unwrap()
                .models
                .is_empty());
        })
        .await;
    }
    #[tokio::test]
    async fn reported_usage_windows_merge_per_account_and_signout_discards_them() {
        let (_dir, db) = db().await;
        let id = add(&db, "claude").await.unwrap();
        let account = resolve(&db, "claude", Some(&id)).await.unwrap();
        for kind in ["five_hour", "seven_day"] {
            let usage = claude_usage(
                &serde_json::json!({"rate_limit_info":{"rateLimitType":kind,"utilization":0.4}}),
            )
            .unwrap();
            record_usage(&db, &account, &usage).await.unwrap();
        }
        assert_eq!(
            stored_usage(&db, &account)
                .await
                .unwrap()
                .unwrap()
                .windows
                .len(),
            2
        );
        assert!(
            stored_usage(&db, &resolve(&db, "claude", None).await.unwrap())
                .await
                .unwrap()
                .is_none()
        );
        signed_out(&db, &account).await.unwrap();
        assert!(stored_usage(&db, &account).await.unwrap().is_none());
    }
    #[tokio::test]
    async fn usage_and_native_sessions_never_cross_account_boundaries() {
        let (_dir, db) = db().await;
        let id = add(&db, "claude").await.unwrap();
        let account = resolve(&db, "claude", Some(&id)).await.unwrap();
        let chat = db.create_conversation(None).await.unwrap();
        let message = db
            .append(&chat.id, "assistant", "fixture", "complete")
            .await
            .unwrap();
        within(account.clone(), async {
            let log = db.start_log("claude", Some(&message.id)).await.unwrap();
            db.end_log(
                &log,
                "complete",
                10,
                None,
                Some(&serde_json::json!({"input_tokens":100,"output_tokens":30})),
            )
            .await
            .unwrap();
        })
        .await;
        let rows = list(&db).await.unwrap();
        let row = rows.iter().find(|a| a.id == id).unwrap();
        assert_eq!(row.usage.requests, 1);
        assert_eq!(row.usage.input_tokens, 100);
        assert_eq!(row.usage.output_tokens, 30);
        assert!(matches_message(&db, &account, Some(&message.id))
            .await
            .unwrap());
        assert!(!matches_message(
            &db,
            &resolve(&db, "claude", None).await.unwrap(),
            Some(&message.id)
        )
        .await
        .unwrap());
        select(&db, &account).await.unwrap();
        assert_eq!(resolve(&db, "claude", None).await.unwrap(), account);
        assert_eq!(
            list(&db)
                .await
                .unwrap()
                .iter()
                .filter(|a| a.provider == "claude" && a.selected)
                .count(),
            1
        );
        signed_out(&db, &account).await.unwrap();
        assert!(!matches_message(&db, &account, Some(&message.id))
            .await
            .unwrap());
        assert_eq!(
            list(&db)
                .await
                .unwrap()
                .iter()
                .find(|a| a.id == id)
                .unwrap()
                .usage
                .requests,
            0
        );
    }
    #[tokio::test]
    async fn account_emails_are_scoped_labeled_and_hidden_after_signout() {
        let (_dir, db) = db().await;
        let account = resolve(&db, "google", None).await.unwrap();
        let mut row = empty("google", "default", "Account 1", true);
        row.status.installed = true;
        row.signed_in = true;
        store(&db, &row).await.unwrap();
        set_email(&db, account.clone(), "user@example.test")
            .await
            .unwrap();
        let rows = list(&db).await.unwrap();
        let row = rows.iter().find(|a| a.provider == "google").unwrap();
        assert_eq!(row.email.as_deref(), Some("user@example.test"));
        assert_eq!(row.email_source.as_deref(), Some("user"));
        assert!(rows
            .iter()
            .filter(|a| a.provider != "google")
            .all(|a| a.email.is_none()));
        let mut row = row.clone();
        row.signed_in = false;
        row.connection.reported_email = Some("stale@example.test".into());
        store(&db, &row).await.unwrap();
        let rows = list(&db).await.unwrap();
        let row = rows.iter().find(|a| a.provider == "google").unwrap();
        assert!(row.email.is_none());
        assert!(row.email_source.is_none());
        assert!(row.connection.reported_email.is_none());
        assert!(set_email(&db, account, "@").await.is_err());
    }
    #[test]
    fn quota_windows_preserve_provider_values_and_missing_values_remain_unknown() {
        let scoped = codex_usage(
            &serde_json::json!({"rateLimitsByLimitId":{"gpt-6-fast":{"primary":{"usedPercent":100}}}}),
        );
        assert_eq!(scoped.windows[0].group_name.as_deref(), Some("gpt-6-fast"));
        let scoped=claude_usage(&serde_json::json!({"rate_limit_info":{"utilization":1.0,"rateLimitType":"seven_day_opus"}})).unwrap();
        assert_eq!(scoped.windows[0].group_name.as_deref(), Some("opus"));
        let result = codex_usage(
            &serde_json::json!({"rateLimitsByLimitId":{"codex":{"primary":{"usedPercent":35,"windowDurationMins":300,"resetsAt":2000000000},"secondary":{"usedPercent":12,"windowDurationMins":10080}}}}),
        );
        assert_eq!(result.windows.len(), 2);
        assert_eq!(result.windows[0].remaining_percent, 65.0);
        assert_eq!(result.windows[0].resets_at, Some(2000000000));
        assert!(codex_usage(&Value::Null).windows.is_empty());
        assert!(
            claude_usage(&serde_json::json!({"rate_limit_info":{"status":"allowed"}})).is_none()
        );
        let quota=claude_usage(&serde_json::json!({"rate_limit_info":{"utilization":0.25,"rateLimitType":"five_hour","resetsAt":2000000000}})).unwrap();
        assert_eq!(quota.windows[0].used_percent, 25.0);
        assert_eq!(quota.windows[0].remaining_percent, 75.0);
    }
    #[tokio::test]
    async fn a_stale_inspection_cannot_restore_identity_after_sign_out() {
        let (_temp, db) = db().await;
        let account = resolve(&db, "google", None).await.unwrap();
        let mut old = empty("google", "default", "Account 1", true);
        old.signed_in = true;
        old.email = Some("old@example.test".into());
        old.connection.plan_name = Some("Old plan".into());
        store(&db, &old).await.unwrap();
        signed_out(&db, &account).await.unwrap();
        assert!(!store_at_epoch(&db, &old, Some(0)).await.unwrap());
        let rows = list(&db).await.unwrap();
        let row = rows.iter().find(|row| row.provider == "google").unwrap();
        assert!(!row.signed_in);
        assert!(row.email.is_none());
        assert!(row.connection.plan_name.is_none());
    }
}

pub async fn set_email(db: &Database, account: AccountRef, email: &str) -> Result<()> {
    let email = super::metadata::clean_email(email)
        .ok_or_else(|| AppError::new("EMAIL", "Enter a valid email address."))?;
    let key = format!("account-email:{}:{}", account.provider, account.id);
    db.call(move|c|{c.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",params![key,email])?;Ok(())}).await
}

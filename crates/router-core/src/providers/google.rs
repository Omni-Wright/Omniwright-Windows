//! Publish browser-authenticated identity immediately; reuse its ACP process for
//! models while the official read-only quota command runs independently.
use super::{
    accounts::{self, AccountRef, AccountUsage},
    agents, metadata,
};
use crate::{
    core::errors::{AppError, Result},
    database::Database,
    execution::runtime,
    transport::acp::AcpClient,
};
use rusqlite::params;
use serde_json::json;
use std::{
    sync::Arc,
    time::{Duration, SystemTime},
};
use tokio_util::sync::CancellationToken;

pub struct Authenticated {
    pub agent: AcpClient,
    pub workspace: tempfile::TempDir,
    pub started: SystemTime,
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
fn changed() -> AppError {
    AppError::new(
        "ACCOUNT_CHANGED",
        "This account changed during sign-in. Try signing in again.",
    )
}
/// A successful authenticate response is sufficient to show Connected. Never
/// retain a previous identity's models, quota, or native session generation.
pub async fn confirm(
    db: &Database,
    account: &AccountRef,
    expected_epoch: i64,
    process_id: Option<u32>,
    started: SystemTime,
) -> Result<i64> {
    let account = account.clone();
    accounts::within(account.clone(), async {
        let profile=runtime::layout()?.profile("google");
        let email=process_id.and_then(|pid|metadata::antigravity_log_email(&profile,pid,started));
        let mut row=accounts::list(db).await?.into_iter().find(|row|row.provider==account.provider && row.id==account.id).ok_or_else(changed)?;
        row.signed_in=true; row.selected=true; row.email=email.clone(); row.email_source=email.as_ref().map(|_|"provider".into());
        row.checked_at=Some(crate::core::models::now());
        row.status.state="loading".into(); row.status.eligible=false;
        row.status.detail="Google sign-in complete. Loading models and quota...".into();
        row.connection=agents::connection(db,"google").await?;
        row.connection.models.clear(); row.connection.model=None; row.connection.plan_name=None;
        row.connection.reported_email=email; row.connection.checked_at=None;
        row.usage=AccountUsage {note:"Checking quota...".into(),..Default::default()};
        let snapshot=serde_json::to_string(&row)?;
        let config=serde_json::to_string(&row.connection)?;
        let key=accounts::key("google");
        db.call(move |c| {
            let tx=c.transaction()?;
            if tx.execute("UPDATE provider_accounts SET epoch=epoch+1,snapshot=?,last_verified_status='unverified',last_successful_at=NULL WHERE provider=? AND id=? AND epoch=?",params![snapshot,account.provider,account.id,expected_epoch])?!=1 {return Err(changed());}
            // SQLite checks the partial unique index per row, not at the end
            // of an UPDATE. Clear the old selection before selecting this slot.
            // The transaction keeps both changes atomic for other readers.
            tx.execute("UPDATE provider_accounts SET selected=0 WHERE provider=?",[&account.provider])?;
            tx.execute("UPDATE provider_accounts SET selected=1 WHERE provider=? AND id=?",params![account.provider,account.id])?;
            tx.execute("DELETE FROM application_settings WHERE id IN (?,?)",params![format!("usage:google:{}",account.id),format!("account-email:google:{}",account.id)])?;
            tx.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",params![key,config])?;
            tx.commit()?; Ok(expected_epoch+1)
        }).await
    }).await
}
async fn publish_models(
    db: &Database,
    account: &AccountRef,
    epoch: i64,
    result: Result<serde_json::Value>,
    email: Option<String>,
) -> Result<()> {
    let account = account.clone();
    accounts::within(account.clone(),async {
        let mut row=accounts::list(db).await?.into_iter().find(|row|row.provider==account.provider && row.id==account.id).ok_or_else(changed)?;
        let result=result.and_then(|session| if agents::antigravity_models(&session).0.is_empty() {Err(AppError::new("MODEL_CATALOG","Antigravity returned no models. Refresh status to retry."))} else {Ok(session)});
        match result {
            Ok(session)=> {
                let (models,current)=agents::antigravity_models(&session);
                row.connection.model=current.or_else(||models.first().map(|m|m.id.clone()));
                row.connection.models=models;
                row.connection.plan_name=metadata::antigravity_plan(&session);
                row.email=metadata::email_from(&session).or(email).or(row.email);
                row.email_source=row.email.as_ref().map(|_|"provider".into());
                row.connection.reported_email=row.email.clone();
                row.connection.checked_at=Some(crate::core::models::now());
                row.status.models=row.connection.models.iter().map(|m|m.id.clone()).collect();
                row.status.state="unverified".into();row.status.eligible=true;
                row.status.detail="Signed in with Google. Choose a model and start chatting.".into();
            },
            Err(error)=>{row.status.state="error".into();row.status.detail=error.message;row.status.eligible=false;}
        }
        if row.email.is_none() { row.usage.note="Quota could not be loaded. Refresh status to retry.".into(); }
        row.checked_at=Some(crate::core::models::now());
        let snapshot=serde_json::to_string(&row)?;
        let config=serde_json::to_string(&row.connection)?;
        let key=accounts::key("google");
        db.call(move|c|{
            let tx=c.transaction()?;
            if tx.execute("UPDATE provider_accounts SET snapshot=? WHERE provider=? AND id=? AND epoch=? AND json_extract(snapshot,'$.signedIn')=1",params![snapshot,account.provider,account.id,epoch])?==1 {
                tx.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",params![key,config])?;
            }
            tx.commit()?;Ok(())
        }).await
    }).await
}
pub async fn finish(
    db: Database,
    account: AccountRef,
    epoch: i64,
    mut authenticated: Authenticated,
    updated: Arc<dyn Fn() + Send + Sync>,
) {
    accounts::within(account.clone(), async {
        let profile = runtime::layout()
            .map(|layout| layout.profile("google"))
            .ok();
        let initial_email = profile.as_ref().and_then(|profile| {
            authenticated.agent.process_id().and_then(|pid| {
                metadata::antigravity_log_email(profile, pid, authenticated.started)
            })
        });
        let (sent, received) = tokio::sync::oneshot::channel::<()>();
        let models = async {
            let result = authenticated
                .agent
                .request(
                    "session/new",
                    json!({"cwd":authenticated.workspace.path(),"mcpServers":[]}),
                    Arc::new(|_| {}),
                    Arc::default(),
                    CancellationToken::new(),
                    Duration::from_secs(30),
                )
                .await;
            let email = profile.as_ref().and_then(|profile| {
                authenticated.agent.process_id().and_then(|pid| {
                    metadata::antigravity_log_email(profile, pid, authenticated.started)
                })
            });
            let _ = publish_models(&db, &account, epoch, result, email).await;
            let _ = sent.send(());
            updated();
        };
        let quota = async {
            if initial_email.is_none() {
                let _ = received.await;
            }
            let _ =
                accounts::refresh_google_usage_at_epoch(&db, account.clone(), true, Some(epoch))
                    .await;
            updated();
        };
        tokio::join!(models, quota);
    })
    .await;
}

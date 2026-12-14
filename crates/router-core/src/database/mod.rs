pub mod attachments;
pub mod backup;
pub mod designs;
pub mod interactions;
pub mod legacy;
pub mod scopes;
use crate::core::{
    errors::{AppError, Result},
    models::*,
};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::{mpsc, oneshot};
type Job = Box<dyn FnOnce(&mut Connection) + Send>;
enum Work {
    Run(Job),
    Close(oneshot::Sender<()>),
}
#[derive(Clone)]
pub struct Database {
    sender: Arc<mpsc::Sender<Work>>,
    pub path: PathBuf,
}
pub(crate) fn append_in(
    connection: &Connection,
    conversation: &str,
    role: &str,
    content: &str,
    status: &str,
) -> Result<Message> {
    let sequence = connection.query_row(
        "SELECT COALESCE(MAX(sequence),0)+1 FROM messages WHERE conversation_id=?",
        [conversation],
        |r| r.get(0),
    )?;
    let message = Message {
        id: id(),
        conversation_id: conversation.into(),
        role: role.into(),
        content: content.into(),
        status: status.into(),
        provider_id: None,
        model_id: None,
        category: None,
        routing_reason: None,
        error_code: None,
        provider_conversation_id: None,
        created_at: now(),
        sequence,
        blocks: vec![],
    };
    connection.execute("INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,?,?,?,?,?)", params![message.id,conversation,role,content,status,message.created_at,sequence])?;
    connection.execute(
        "UPDATE conversations SET updated_at=? WHERE id=?",
        params![message.created_at, conversation],
    )?;
    Ok(message)
}
impl Database {
    pub async fn open(path: &Path) -> Result<Self> {
        let path = path.to_path_buf();
        let worker_path = path.clone();
        let (sender, mut receiver) = mpsc::channel::<Work>(16);
        let (ready, wait) = oneshot::channel();
        std::thread::Builder::new().name("router-sqlite".into()).spawn(move || {
            let opened = (|| -> Result<Connection> {
                if let Some(parent) = worker_path.parent() { std::fs::create_dir_all(parent)?; }
                let mut connection = Connection::open(&worker_path)?;
                connection.busy_timeout(std::time::Duration::from_secs(10))?;
                connection.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA cache_size=-2048; PRAGMA temp_store=MEMORY;")?;
                let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='conversations')", [], |row| row.get(0))?;
                let version: i64 = connection.query_row("PRAGMA user_version", [], |row| row.get(0))?;
                if version > 15 { return Err(AppError::new("MIGRATION", "This database was created by a newer application.")); }
                if exists && version < 15 {
                    let backup = worker_path.with_file_name(format!("router-before-core-upgrade-{}.db", id()));
                    connection.execute("VACUUM INTO ?", [backup.to_string_lossy().as_ref()])?;
                }
                let transaction = connection.transaction()?;
                if !exists { transaction.execute_batch(include_str!("../../migrations/0001_initial.sql"))?; }
                transaction.execute_batch("CREATE TABLE IF NOT EXISTS message_blocks(message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, revision INTEGER NOT NULL DEFAULT 0, blocks_json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS attachments(hash TEXT PRIMARY KEY,path TEXT NOT NULL,bytes INTEGER NOT NULL,mime TEXT NOT NULL); CREATE TABLE IF NOT EXISTS routing_feedback(id TEXT PRIMARY KEY,category TEXT NOT NULL,provider TEXT NOT NULL,outcome TEXT NOT NULL,duration_ms INTEGER,created_at TEXT NOT NULL); PRAGMA user_version=2;")?;
                transaction.execute_batch("CREATE TABLE IF NOT EXISTS provider_accounts(provider TEXT NOT NULL,id TEXT NOT NULL,label TEXT NOT NULL,selected INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,snapshot TEXT,last_verified_status TEXT NOT NULL DEFAULT 'unverified',last_successful_at TEXT,epoch INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(provider,id)); CREATE UNIQUE INDEX IF NOT EXISTS provider_account_selected ON provider_accounts(provider) WHERE selected=1; CREATE TABLE IF NOT EXISTS account_executions(log_id TEXT PRIMARY KEY REFERENCES execution_logs(id) ON DELETE CASCADE,provider TEXT NOT NULL,account_id TEXT NOT NULL,account_epoch INTEGER NOT NULL DEFAULT 0,FOREIGN KEY(provider,account_id) REFERENCES provider_accounts(provider,id)); PRAGMA user_version=3;")?;
                transaction.execute_batch("CREATE TABLE IF NOT EXISTS conversation_compactions(conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,summary TEXT NOT NULL,through_sequence INTEGER NOT NULL,source_digest TEXT NOT NULL,covered_messages INTEGER NOT NULL,updated_at TEXT NOT NULL); PRAGMA user_version=4;")?;
                transaction.execute_batch("CREATE TABLE IF NOT EXISTS message_attempts(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,provider TEXT,account_id TEXT NOT NULL,model TEXT,content TEXT NOT NULL,error_code TEXT NOT NULL,created_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS message_attempts_message ON message_attempts(message_id);")?;
                transaction.execute_batch("CREATE TABLE IF NOT EXISTS design_projects(id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,name TEXT NOT NULL,description TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('app','website')),document TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL); PRAGMA user_version=5;")?;
                transaction.execute_batch(include_str!("../../migrations/0006_interactions.sql"))?;
                if version < 8 { transaction.execute_batch(include_str!("../../migrations/0008_design_types.sql"))?; }
                if version < 9 { transaction.execute_batch(include_str!("../../migrations/0009_supported_design_types.sql"))?; }
                if version < 10 { transaction.execute_batch(include_str!("../../migrations/0010_image_workspace.sql"))?; }
                // Rebuild the design table before installing the project scope triggers.
                if version < 15 { transaction.execute_batch(include_str!("../../migrations/0015_video_workspace.sql"))?; }
                scopes::migrate(&transaction)?;
                if version < 11 { transaction.execute_batch(include_str!("../../migrations/0011_indexed_message_search.sql"))?; }
                transaction.execute_batch(include_str!("../../migrations/0012_code_agent.sql"))?;
                transaction.execute_batch(include_str!("../../migrations/0013_code_workbench.sql"))?;
                transaction.execute_batch(include_str!("../../migrations/0014_code_checks.sql"))?;
                transaction.execute_batch("UPDATE code_checks SET status='interrupted' WHERE status='running'; PRAGMA user_version=15;")?;
                for provider in ["openai","google","claude"] {
                    transaction.execute("INSERT OR IGNORE INTO provider_accounts(provider,id,label,selected,created_at,last_verified_status,last_successful_at) SELECT provider_id,'default','Account 1',1,?,COALESCE(last_verified_status,'unverified'),last_successful_at FROM provider_settings WHERE provider_id=?",params![now(),provider])?;
                }
                transaction.execute("INSERT OR IGNORE INTO account_executions(log_id,provider,account_id) SELECT id,provider,'default' FROM execution_logs WHERE provider IN ('openai','google','claude')",[])?;
                transaction.execute("UPDATE messages SET status='error',error_code='INTERRUPTED',routing_reason='The application closed during execution. Retry explicitly.' WHERE status='running'", [])?;
                transaction.execute("UPDATE execution_logs SET outcome='interrupted',error_code='INTERRUPTED',ended_at=? WHERE outcome='running'", [now()])?;
                transaction.commit()?;
                Ok(connection)
            })();
            match opened {
                Ok(mut connection) => { let _=ready.send(Ok(())); while let Some(work)=receiver.blocking_recv() { match work { Work::Run(job)=>job(&mut connection), Work::Close(done)=> { let _=connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)"); drop(connection); let _=done.send(()); return; } } } }
                Err(error)=> { let _=ready.send(Err(error)); }
            }
        })?;
        wait.await
            .map_err(|_| AppError::new("DATABASE", "Database initialization stopped."))??;
        Ok(Self {
            sender: Arc::new(sender),
            path,
        })
    }
    pub async fn call<T, F>(&self, work: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        let (reply, result) = oneshot::channel();
        self.sender
            .send(Work::Run(Box::new(move |connection| {
                let _ = reply.send(work(connection));
            })))
            .await
            .map_err(|_| AppError::new("DATABASE_CLOSED", "Database is closed."))?;
        result
            .await
            .map_err(|_| AppError::new("DATABASE", "Database worker stopped."))?
    }
    pub async fn close(&self) {
        let (done, wait) = oneshot::channel();
        if self.sender.send(Work::Close(done)).await.is_ok() {
            let _ = wait.await;
        }
    }
    pub async fn conversations(&self, query: &str) -> Result<Vec<Conversation>> {
        let query = query.chars().take(200).collect::<String>();
        let fts = crate::security::fts_query(&query);
        self.call(move|connection| {
            let mut result=Vec::new();
            if query.is_empty() { let mut statement=connection.prepare_cached("SELECT * FROM conversations WHERE id NOT IN (SELECT id FROM design_projects) ORDER BY favorite DESC,updated_at DESC LIMIT 500")?; for row in statement.query_map([], conversation_row)? { result.push(row?); } }
            else { let mut statement=connection.prepare_cached(r"SELECT * FROM conversations WHERE id NOT IN (SELECT id FROM design_projects) AND (title LIKE ? ESCAPE '\' OR id IN (SELECT conversation_id FROM conversation_fts WHERE conversation_fts MATCH ?)) ORDER BY favorite DESC,updated_at DESC LIMIT 500")?; let like=format!("%{}%",query.replace('\\',"\\\\").replace('%',"\\%").replace('_',"\\_")); let fts=if fts.is_empty(){"\"___no_match___\"".into()}else{fts}; for row in statement.query_map(params![like,fts],conversation_row)? { result.push(row?); } }
            Ok(result)
        }).await
    }
    pub async fn create_conversation(&self, title: Option<&str>) -> Result<Conversation> {
        let title = title.unwrap_or("New conversation").to_owned();
        crate::security::text(&title, 100)?;
        self.create_scoped_conversation(Some(&title), "chat", None)
            .await
    }
    pub async fn detail(&self, id: &str) -> Result<ConversationDetail> {
        self.page(id, None, 80).await
    }
    pub async fn page(
        &self,
        id: &str,
        before: Option<i64>,
        limit: usize,
    ) -> Result<ConversationDetail> {
        crate::security::id(id)?;
        let id = id.to_owned();
        let limit = limit.clamp(1, 100);
        self.call(move|connection| {
            let conversation=connection.query_row("SELECT * FROM conversations WHERE id=?",[&id],conversation_row).optional()?.ok_or_else(||AppError::new("NOT_FOUND","Conversation not found."))?;
            let total_messages:i64=connection.query_row("SELECT COUNT(*) FROM messages WHERE conversation_id=?",[&id],|row|row.get(0))?;
            let mut statement=connection.prepare_cached("SELECT * FROM messages WHERE conversation_id=? AND sequence<? ORDER BY sequence DESC,id DESC LIMIT ?")?;
            let mut rows=statement.query(params![id,before.unwrap_or(i64::MAX),limit as i64+1])?;
            let mut messages=Vec::new(); let mut bytes=0usize; let mut has_more=false;
            while let Some(row)=rows.next()? { let mut message=message_row(row)?; if message.role=="assistant"&&message.status!="handoff"&&!message.content.is_empty(){ let cached:Option<String>=connection.query_row("SELECT blocks_json FROM message_blocks WHERE message_id=?",[&message.id],|r|r.get(0)).optional()?;message.blocks=cached.and_then(|v|serde_json::from_str(&v).ok()).unwrap_or_else(||crate::render::IncrementalDocument::parse(&message.content)); } if messages.len()>=limit || (!messages.is_empty() && bytes+message.content.len()>2_000_000) { has_more=true; break; } bytes+=message.content.len(); messages.push(message); }
            messages.reverse(); Ok(ConversationDetail{interaction_state:Some(interactions::load_state(connection,&id)?),conversation,messages,has_more,total_messages})
        }).await
    }
    pub async fn update_conversation(
        &self,
        id: &str,
        title: Option<&str>,
        favorite: Option<bool>,
    ) -> Result<Conversation> {
        crate::security::id(id)?;
        if let Some(title) = title {
            crate::security::text(title, 100)?;
        }
        let id = id.to_owned();
        let title = title.map(str::to_owned);
        self.call(move |connection| {
            let mut c = connection
                .query_row(
                    "SELECT * FROM conversations WHERE id=?",
                    [&id],
                    conversation_row,
                )
                .optional()?
                .ok_or_else(|| AppError::new("NOT_FOUND", "Conversation not found."))?;
            if let Some(title) = title {
                c.title = title;
            }
            if let Some(favorite) = favorite {
                c.favorite = favorite;
            }
            c.updated_at = now();
            connection.execute(
                "UPDATE conversations SET title=?,favorite=?,updated_at=? WHERE id=?",
                params![c.title, c.favorite, c.updated_at, id],
            )?;
            Ok(c)
        })
        .await
    }
    pub async fn delete_conversation(&self, id: &str) -> Result<()> {
        crate::security::id(id)?;
        let id = id.to_owned();
        self.call(move |connection| {
            connection.execute("DELETE FROM conversations WHERE id=?", [id])?;
            Ok(())
        })
        .await
    }
    pub async fn clear_history(&self) -> Result<()> {
        self.call(|connection| {
            connection.execute(
                "DELETE FROM conversations WHERE id NOT IN (SELECT id FROM design_projects)",
                [],
            )?;
            Ok(())
        })
        .await
    }
    pub async fn append(
        &self,
        conversation: &str,
        role: &str,
        content: &str,
        status: &str,
    ) -> Result<Message> {
        let conversation = conversation.to_owned();
        let role = role.to_owned();
        let content = content.to_owned();
        let status = status.to_owned();
        self.call(move |connection| {
            let tx = connection.transaction()?;
            let message = append_in(&tx, &conversation, &role, &content, &status)?;
            tx.commit()?;
            Ok(message)
        })
        .await
    }
    pub async fn save_message(&self, message: &Message) -> Result<()> {
        let m = message.clone();
        self.call(move |connection| {
            let tx = connection.transaction()?;
            tx.execute("DELETE FROM message_blocks WHERE message_id=? AND EXISTS(SELECT 1 FROM messages WHERE id=? AND content<>?)", params![m.id,m.id,m.content])?;
            tx.execute("UPDATE messages SET content=?,provider_id=?,model_id=?,category=?,routing_reason=?,status=?,error_code=?,provider_conversation_id=? WHERE id=?",params![m.content,m.provider_id,m.model_id,m.category,m.routing_reason,m.status,m.error_code,m.provider_conversation_id,m.id])?;
            tx.commit()?;
            Ok(())
        }).await
    }
    pub async fn save_blocks(
        &self,
        id: &str,
        revision: u64,
        blocks: &[crate::render::Block],
    ) -> Result<()> {
        let id = id.to_owned();
        let json = serde_json::to_string(blocks)?;
        self.call(move|c|{c.execute("INSERT INTO message_blocks(message_id,revision,blocks_json) VALUES(?,?,?) ON CONFLICT(message_id) DO UPDATE SET revision=excluded.revision,blocks_json=excluded.blocks_json",params![id,revision as i64,json])?;Ok(())}).await
    }
    pub async fn settings(&self) -> Result<Settings> {
        self.call(|connection| settings_from(connection)).await
    }
    pub async fn save_settings(&self, settings: &Settings) -> Result<()> {
        crate::security::settings(settings)?;
        let settings = settings.clone();
        self.call(move |connection| {
            let tx = connection.transaction()?;
            write_settings(&tx, &settings)?;
            tx.execute("DELETE FROM provider_sessions", [])?;
            tx.commit()?;
            Ok(())
        })
        .await
    }
    pub async fn start_log(&self, provider: &str, message: Option<&str>) -> Result<String> {
        let provider = provider.to_owned();
        let message = message.map(str::to_owned);
        let account = crate::providers::accounts::current(&provider);
        self.call(move|c|{let tx=c.transaction()?;let id=id();tx.execute("INSERT INTO execution_logs(id,provider,message_id,started_at,outcome) VALUES(?,?,?,?,'running')",params![id,provider,message,now()])?;if let Some(account)=account {tx.execute("INSERT INTO account_executions(log_id,provider,account_id,account_epoch) SELECT ?,provider,id,epoch FROM provider_accounts WHERE provider=? AND id=?",params![id,provider,account.id])?;}tx.commit()?;Ok(id)}).await
    }
    pub async fn end_log(
        &self,
        id: &str,
        outcome: &str,
        duration: i64,
        error: Option<&str>,
        usage: Option<&serde_json::Value>,
    ) -> Result<()> {
        let id = id.to_owned();
        let outcome = outcome.to_owned();
        let error = error.map(str::to_owned);
        let usage = usage.map(serde_json::Value::to_string);
        self.call(move|c|{let tx=c.transaction()?;tx.execute("UPDATE execution_logs SET outcome=?,ended_at=?,duration_ms=?,error_code=?,token_usage=? WHERE id=?",params![outcome,now(),duration,error,usage,id])?;tx.execute("INSERT OR REPLACE INTO routing_feedback(id,category,provider,outcome,duration_ms,created_at) SELECT l.id,COALESCE(m.category,'conversation'),l.provider,l.outcome,l.duration_ms,? FROM execution_logs l LEFT JOIN messages m ON m.id=l.message_id WHERE l.id=?",params![now(),id])?;tx.commit()?;Ok(())}).await
    }
    pub async fn verify_provider(&self, provider: &str, status: &str) -> Result<()> {
        if let Some(account) = crate::providers::accounts::current(provider) {
            let status = status.to_owned();
            return self.call(move|c| { c.execute("UPDATE provider_accounts SET last_verified_status=?,last_successful_at=CASE WHEN ?='connected' THEN ? ELSE last_successful_at END WHERE provider=? AND id=?",params![status,status,now(),account.provider,account.id])?;Ok(()) }).await;
        }
        let provider = provider.to_owned();
        let status = status.to_owned();
        self.call(move|c|{c.execute("UPDATE provider_settings SET last_verified_status=?,last_successful_at=CASE WHEN ?='connected' THEN ? ELSE last_successful_at END WHERE provider_id=?",params![status,status,now(),provider])?;Ok(())}).await
    }
    pub async fn verification(&self, provider: &str) -> Result<Option<(String, Option<String>)>> {
        if let Some(account) = crate::providers::accounts::current(provider) {
            return self.call(move|c| Ok(c.query_row("SELECT last_verified_status,last_successful_at FROM provider_accounts WHERE provider=? AND id=?",params![account.provider,account.id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)).await;
        }
        let provider = provider.to_owned();
        self.call(move|c|Ok(c.query_row("SELECT last_verified_status,last_successful_at FROM provider_settings WHERE provider_id=?",[provider],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)).await
    }
    pub async fn session(&self, conversation: &str) -> Result<Option<(String, String)>> {
        let conversation = conversation.to_owned();
        self.call(move|c|Ok(c.query_row("SELECT session_id,last_message_id FROM provider_sessions WHERE conversation_id=? AND provider_id='openai'",[conversation],|r|Ok((r.get(0)?,r.get(1)?))).optional()?)).await
    }
    pub async fn save_session(
        &self,
        conversation: &str,
        session: &str,
        message: &str,
    ) -> Result<()> {
        let conversation = conversation.to_owned();
        let session = session.to_owned();
        let message = message.to_owned();
        self.call(move|c|{c.execute("INSERT INTO provider_sessions(conversation_id,provider_id,session_id,last_message_id,updated_at) VALUES(?,'openai',?,?,?) ON CONFLICT(conversation_id,provider_id) DO UPDATE SET session_id=excluded.session_id,last_message_id=excluded.last_message_id,updated_at=excluded.updated_at",params![conversation,session,message,now()])?;Ok(())}).await
    }
    pub async fn clear_sessions(&self, conversation: Option<&str>) -> Result<()> {
        let conversation = conversation.map(str::to_owned);
        self.call(move |c| {
            if let Some(id) = conversation {
                c.execute(
                    "DELETE FROM provider_sessions WHERE conversation_id=?",
                    [id],
                )?;
            } else {
                c.execute("DELETE FROM provider_sessions", [])?;
            }
            Ok(())
        })
        .await
    }
    pub async fn link_memory(&self, memory: &str, message: &str) -> Result<()> {
        let memory = memory.to_owned();
        let message = message.to_owned();
        self.call(move |c| {
            c.execute(
                "INSERT OR IGNORE INTO memory_links(memory_id,message_id) VALUES(?,?)",
                params![memory, message],
            )?;
            Ok(())
        })
        .await
    }
    pub async fn usage(&self) -> Result<serde_json::Value> {
        self.call(|c|{let start=crate::core::models::utc_timestamp(time::OffsetDateTime::now_utc().replace_time(time::Time::MIDNIGHT));let mut s=c.prepare("SELECT provider,COUNT(*) FROM execution_logs WHERE started_at>=? GROUP BY provider")?;let today=s.query_map([start],|r|Ok(serde_json::json!({"provider":r.get::<_,String>(0)?,"_count":r.get::<_,i64>(1)?})))?.collect::<rusqlite::Result<Vec<_>>>()?;let mut s=c.prepare("SELECT * FROM execution_logs ORDER BY started_at DESC LIMIT 100")?;let history=s.query_map([],|r|Ok(serde_json::json!({"id":r.get::<_,String>("id")?,"provider":r.get::<_,String>("provider")?,"startedAt":r.get::<_,String>("started_at")?,"durationMs":r.get::<_,Option<i64>>("duration_ms")?,"outcome":r.get::<_,String>("outcome")?,"errorCode":r.get::<_,Option<String>>("error_code")?,"tokenUsage":r.get::<_,Option<String>>("token_usage")?})))?.collect::<rusqlite::Result<Vec<_>>>()?;Ok(serde_json::json!({"today":today,"history":history}))}).await
    }
    pub async fn snapshot(&self, destination: &Path) -> Result<()> {
        if destination.exists() {
            return Err(AppError::new(
                "BACKUP_EXISTS",
                "Backup destination already exists.",
            ));
        }
        let destination = destination.to_path_buf();
        self.call(move |c| {
            c.execute("VACUUM INTO ?", [destination.to_string_lossy().as_ref()])?;
            Ok(())
        })
        .await
    }
}
pub(crate) fn conversation_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Conversation> {
    Ok(Conversation {
        id: r.get("id")?,
        workspace: r.get("workspace")?,
        project_id: r.get("project_id")?,
        title: r.get("title")?,
        favorite: r.get("favorite")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}
pub(crate) fn message_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Message> {
    Ok(Message {
        id: r.get("id")?,
        conversation_id: r.get("conversation_id")?,
        role: r.get("role")?,
        content: r.get("content")?,
        provider_id: r.get("provider_id")?,
        model_id: r.get("model_id")?,
        category: r.get("category")?,
        routing_reason: r.get("routing_reason")?,
        status: r.get("status")?,
        error_code: r.get("error_code")?,
        provider_conversation_id: r.get("provider_conversation_id")?,
        created_at: r.get("created_at")?,
        sequence: r.get("sequence")?,
        blocks: vec![],
    })
}
pub(crate) fn memory_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Memory> {
    Ok(Memory {
        id: r.get("id")?,
        title: r.get("title")?,
        content: r.get("content")?,
        enabled: r.get("enabled")?,
        conversation_id: r.get("conversation_id")?,
        project_id: r.get("project_id")?,
        project: r.get("project")?,
        expires_at: r.get("expires_at")?,
        created_at: r.get("created_at")?,
        updated_at: r.get("updated_at")?,
    })
}
pub(crate) fn settings_from(c: &Connection) -> Result<Settings> {
    let saved: Option<String> = c
        .query_row(
            "SELECT value FROM application_settings WHERE id='local'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    let mut s = saved
        .map(|v| serde_json::from_str::<Settings>(&v))
        .transpose()?
        .unwrap_or_default();
    let mut q =
        c.prepare("SELECT provider_id,enabled FROM provider_settings ORDER BY provider_id")?;
    s.providers = q
        .query_map([], |r| {
            Ok(ProviderConfig {
                provider_id: r.get(0)?,
                enabled: r.get(1)?,
                daily_limit: 0,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut q = c.prepare("SELECT category,preferred_provider FROM routing_preferences")?;
    for pair in q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
        let (k, v) = pair?;
        s.rules.insert(k, v);
    }
    s.daily_limit = 0;
    s.restore_conversation = false;
    s.show_routing_details = true;
    Ok(s)
}
pub(crate) fn write_settings(c: &Connection, s: &Settings) -> Result<()> {
    c.execute("INSERT INTO application_settings(id,value) VALUES('local',?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",[serde_json::to_string(s)?])?;
    for p in &s.providers {
        c.execute(
            "UPDATE provider_settings SET enabled=?,daily_limit=0 WHERE provider_id=?",
            params![p.enabled, p.provider_id],
        )?;
    }
    for (category, provider) in &s.rules {
        c.execute("INSERT INTO routing_preferences(category,preferred_provider) VALUES(?,?) ON CONFLICT(category) DO UPDATE SET preferred_provider=excluded.preferred_provider",params![category,provider])?;
    }
    Ok(())
}

#[cfg(test)]
mod cache_tests {
    use super::*;

    #[tokio::test]
    async fn search_migration_preserves_history_and_uses_stable_indexed_keys_after_backup() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("search.db");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(include_str!("../../migrations/0001_initial.sql"))
                .unwrap();
            c.execute(
                "INSERT INTO conversations VALUES('c','History','now','now',0)",
                [],
            )
            .unwrap();
            c.execute("INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES('old','c','assistant','cerulean','complete','now',1)", []).unwrap();
            c.execute_batch("PRAGMA user_version=2;").unwrap();
        }
        let db = Database::open(&path).await.unwrap();
        assert_eq!(db.conversations("cerulean").await.unwrap().len(), 1);
        let mut message = db.detail("c").await.unwrap().messages[0].clone();
        let before = db.call(|c| Ok(c.total_changes())).await.unwrap();
        message.status = "error".into();
        db.save_message(&message).await.unwrap();
        let after = db.call(|c| Ok(c.total_changes())).await.unwrap();
        assert_eq!(
            after - before,
            1,
            "status-only writes must not rewrite the search index"
        );
        message.content = "violet".into();
        db.save_message(&message).await.unwrap();
        assert!(db.conversations("cerulean").await.unwrap().is_empty());
        assert_eq!(db.conversations("violet").await.unwrap().len(), 1);
        db.append("c", "assistant", "another indexed answer", "complete")
            .await
            .unwrap();
        db.call(|c| {
            c.execute("DELETE FROM messages WHERE id='old'", [])?;
            Ok(())
        })
        .await
        .unwrap();
        let backup = directory.path().join("backup.db");
        db.snapshot(&backup).await.unwrap();
        let saved = Database::open(&backup).await.unwrap();
        saved
            .append("c", "user", "new post-backup message", "complete")
            .await
            .unwrap();
        assert_eq!(saved.conversations("post-backup").await.unwrap().len(), 1);
        saved.delete_conversation("c").await.unwrap();
        saved
            .call(|c| {
                assert_eq!(
                    c.query_row("SELECT COUNT(*) FROM conversation_fts", [], |r| r
                        .get::<_, i64>(0))?,
                    0
                );
                assert_eq!(
                    c.query_row("SELECT COUNT(*) FROM message_search_keys", [], |r| r
                        .get::<_, i64>(0))?,
                    0
                );
                Ok(())
            })
            .await
            .unwrap();
        saved.close().await;
        db.close().await;
    }

    #[tokio::test]
    async fn changing_saved_message_text_invalidates_only_its_render_cache() {
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("cache.db"))
            .await
            .unwrap();
        let conversation = db.create_conversation(None).await.unwrap();
        let mut message = db
            .append(&conversation.id, "assistant", "Original answer", "complete")
            .await
            .unwrap();
        let blocks = crate::render::IncrementalDocument::parse(&message.content);
        db.save_blocks(&message.id, 1, &blocks).await.unwrap();
        let other = db
            .append(&conversation.id, "assistant", "Other answer", "complete")
            .await
            .unwrap();
        db.save_blocks(
            &other.id,
            1,
            &crate::render::IncrementalDocument::parse(&other.content),
        )
        .await
        .unwrap();
        message.status = "running".into();
        db.save_message(&message).await.unwrap();
        let cached: i64 = db
            .call(|c| Ok(c.query_row("SELECT COUNT(*) FROM message_blocks", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(cached, 2, "Status-only changes retain the cached rendering");
        message.content = "Replacement answer".into();
        db.save_message(&message).await.unwrap();
        let cached: i64 = db
            .call(|c| Ok(c.query_row("SELECT COUNT(*) FROM message_blocks", [], |r| r.get(0))?))
            .await
            .unwrap();
        assert_eq!(
            cached, 1,
            "Only the changed message loses its cached rendering"
        );
        let loaded = db.detail(&conversation.id).await.unwrap();
        assert_eq!(
            serde_json::to_value(&loaded.messages[0].blocks).unwrap(),
            serde_json::to_value(crate::render::IncrementalDocument::parse(
                "Replacement answer"
            ))
            .unwrap()
        );
        db.close().await;
    }
}

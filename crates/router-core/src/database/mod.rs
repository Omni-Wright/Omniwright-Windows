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
    // Standalone tools have no desktop session. Both desktop hosts enable this before sharing the database.
    desktop_access: Option<Arc<std::sync::atomic::AtomicU64>>,
    connection: Arc<std::sync::RwLock<Option<Store>>>,
    owner_transition: Option<Arc<tokio::sync::Mutex<()>>>,
    profile: Option<PathBuf>,
    project: String,
    session_generation: Arc<std::sync::RwLock<String>>,
}
#[derive(Clone)]
struct Store {
    sender: mpsc::Sender<Work>,
    generation: String,
    active: Arc<std::sync::atomic::AtomicBool>,
    path: PathBuf,
    member: bool,
}

fn unavailable() -> AppError {
    AppError::new(
        "DATABASE_CLOSED",
        "The account store is locked. Sign in again.",
    )
}

fn mapping_recovery() -> AppError {
    AppError::new(
        "OWNER_MAPPING_RECOVERY_REQUIRED",
        "Saved account data needs recovery. Keep this profile intact and restore its verified owner-index backup.",
    )
}

fn check_owner_entry(path: &Path) -> Result<()> {
    match path.symlink_metadata() {
        Ok(meta) => {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 {
                    return Err(mapping_recovery());
                }
            }
            if meta.is_symlink() {
                return Err(mapping_recovery());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
        Err(e) => return Err(e.into()),
    }
    Ok(())
}

fn owner_path(profile: &Path, project: &str, uid: Option<&str>) -> Result<PathBuf> {
    if !(6..=30).contains(&project.len())
        || !project
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
    {
        return Err(unavailable());
    }
    let owners = profile.join("owners");
    check_owner_entry(&owners)?;
    std::fs::create_dir_all(&owners)?;
    let key = match uid {
        None if project == "omniwright" => "guest".to_owned(),
        None => format!("guest-{project}"),
        Some(id) if !id.is_empty() && id.len() <= 128 => {
            let primary = owners.join("index.db");
            let recovery = owners.join("index.recovery.db");
            check_owner_entry(&primary)?;
            check_owner_entry(&recovery)?;
            if !primary.try_exists()? && recovery.try_exists()? {
                return Err(mapping_recovery());
            }
            let mut index = Connection::open(primary)?;
            index.busy_timeout(std::time::Duration::from_secs(5))?;
            // SQLite commits both files together using rollback journals. Never overwrite
            // a divergent recovery map with rows from a damaged primary.
            index.execute(
                "ATTACH DATABASE ? AS recovery",
                [recovery.to_str().ok_or_else(mapping_recovery)?],
            )?;
            index.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA main.synchronous=FULL; PRAGMA recovery.synchronous=FULL;")?;
            for pragma in ["PRAGMA main.journal_mode", "PRAGMA recovery.journal_mode"] {
                if index.query_row(pragma, [], |r| r.get::<_, String>(0))? != "delete" {
                    return Err(mapping_recovery());
                }
            }
            let tx = index.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS owners (
                project TEXT NOT NULL, uid TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE,
                PRIMARY KEY(project,uid)
            ) STRICT;",
            )?;
            let version: i64 = tx.query_row("PRAGMA main.user_version", [], |r| r.get(0))?;
            let saved: i64 = tx.query_row("PRAGMA recovery.user_version", [], |r| r.get(0))?;
            if (version, saved) == (0, 0) {
                let mut rows = tx.prepare("SELECT storage_key FROM main.owners")?;
                for row in rows.query_map([], |r| r.get::<_, String>(0))? {
                    let key = row?;
                    if !uuid::Uuid::parse_str(&key).is_ok_and(|v| v.to_string() == key) {
                        return Err(mapping_recovery());
                    }
                }
                tx.execute_batch(
                    "CREATE TABLE recovery.owners (
                       project TEXT NOT NULL, uid TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE,
                       PRIMARY KEY(project,uid)
                     ) STRICT;
                     INSERT INTO recovery.owners SELECT project,uid,storage_key FROM main.owners;
                     PRAGMA main.user_version=1; PRAGMA recovery.user_version=1;",
                )?;
            } else if (version, saved) != (1, 1) {
                return Err(mapping_recovery());
            }
            let existing: Option<String> = tx
                .query_row(
                    "SELECT storage_key FROM main.owners WHERE project=?1 AND uid=?2",
                    params![project, id],
                    |row| row.get(0),
                )
                .optional()?;
            let key = if let Some(key) = existing {
                let matches: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM recovery.owners WHERE project=? AND uid=? AND storage_key=?)",
                    params![project, id, key], |r| r.get(0),
                )?;
                if !matches {
                    return Err(mapping_recovery());
                }
                key
            } else {
                let mismatch: bool = tx.query_row(
                    "SELECT EXISTS(SELECT * FROM main.owners EXCEPT SELECT * FROM recovery.owners)
                         OR EXISTS(SELECT * FROM recovery.owners EXCEPT SELECT * FROM main.owners)",
                    [],
                    |r| r.get(0),
                )?;
                if mismatch {
                    return Err(mapping_recovery());
                }
                let mapped = tx
                    .prepare("SELECT storage_key FROM owners")?
                    .query_map([], |row| row.get::<_, String>(0))?
                    .collect::<std::result::Result<std::collections::HashSet<_>, _>>()?;
                // An orphaned private root may belong to this identity; never replace lost ownership with an empty store.
                for entry in std::fs::read_dir(&owners)? {
                    let entry = entry?;
                    let name = entry.file_name();
                    let Some(name) = name.to_str() else { continue };
                    if uuid::Uuid::parse_str(name).is_ok_and(|v| v.to_string() == name)
                        && entry.path().is_dir()
                        && !mapped.contains(name)
                    {
                        return Err(mapping_recovery());
                    }
                }
                let key = uuid::Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO main.owners VALUES (?1,?2,?3)",
                    params![project, id, key],
                )?;
                tx.execute(
                    "INSERT INTO recovery.owners VALUES (?1,?2,?3)",
                    params![project, id, key],
                )?;
                key
            };
            if !uuid::Uuid::parse_str(&key).is_ok_and(|v| v.to_string() == key) {
                return Err(unavailable());
            }
            tx.commit()?;
            key
        }
        _ => return Err(unavailable()),
    };
    let root = owners.join(key);
    check_owner_entry(&root)?;
    let db = root.join("router.db");
    check_owner_entry(&db)?;
    Ok(db)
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
    pub async fn open_desktop(profile: &Path) -> Result<Self> {
        Self::open_desktop_for_project(profile, "omniwright").await
    }

    pub async fn open_desktop_for_project(profile: &Path, project: &str) -> Result<Self> {
        let mut db = Self::open(&owner_path(profile, project, None)?).await?;
        db.profile = Some(profile.to_owned());
        db.project = project.to_owned();
        db.require_desktop_login();
        Ok(db)
    }

    fn store(&self) -> Result<Store> {
        let guard = self.connection.read().map_err(|_| unavailable())?;
        let store = guard.as_ref().ok_or_else(unavailable)?;
        if !store.active.load(std::sync::atomic::Ordering::Acquire) {
            return Err(unavailable());
        }
        if store.member && !self.lease_valid() {
            return Err(unavailable());
        }
        Ok(store.clone())
    }

    pub fn path(&self) -> Result<PathBuf> {
        Ok(self.store()?.path)
    }

    pub fn is_open(&self) -> bool {
        self.store().is_ok()
    }

    pub fn generation(&self) -> Result<String> {
        Ok(self.store()?.generation)
    }
    // Recovery metadata carries no data-store authority, even after an expired lease or failed open.
    pub fn transition_generation(&self) -> Result<String> {
        self.session_generation
            .read()
            .map(|v| v.clone())
            .map_err(|_| unavailable())
    }
    pub fn revoke_access(&self) {
        if self.owner_transition.is_none() {
            return;
        }
        self.set_access_until(0);
        // Guest stores have no lease. Invalidate every captured handle before
        // a window reset or a delayed worker can run during the handoff.
        if let Ok(slot) = self.connection.read() {
            if let Some(store) = slot.as_ref() {
                store
                    .active
                    .store(false, std::sync::atomic::Ordering::Release);
            }
        }
        if let Ok(mut generation) = self.session_generation.write() {
            *generation = id();
        }
    }

    // Long-lived jobs must keep their original connection. A switch closes
    // its worker, so a late callback cannot write to the next account.
    pub fn pin(&self) -> Result<Self> {
        let store = self.store()?;
        Ok(Self {
            connection: Arc::new(std::sync::RwLock::new(Some(store))),
            owner_transition: None,
            desktop_access: self.desktop_access.clone(),
            profile: self.profile.clone(),
            project: self.project.clone(),
            session_generation: self.session_generation.clone(),
        })
    }

    pub(crate) fn provider_directory(&self) -> Result<Option<PathBuf>> {
        let store = self.store()?;
        if self.profile.is_none() {
            return Ok(None);
        }
        Ok(Some(
            store
                .path
                .parent()
                .ok_or_else(unavailable)?
                .join("providers"),
        ))
    }

    pub fn has_legacy_store(&self) -> bool {
        self.profile
            .as_ref()
            .is_some_and(|root| root.join("router.db").is_file())
    }

    pub fn legacy_path(&self) -> Result<PathBuf> {
        self.profile
            .as_ref()
            .map(|root| root.join("router.db"))
            .filter(|path| path.is_file())
            .ok_or_else(unavailable)
    }

    pub async fn switch_owner(&self, uid: Option<&str>, deadline: u64) -> Result<()> {
        let _transition = self
            .owner_transition
            .as_ref()
            .ok_or_else(unavailable)?
            .lock()
            .await;
        let profile = self.profile.as_ref().ok_or_else(unavailable)?;
        self.revoke_access();
        self.close().await;
        self.set_access_until(0);
        let path = owner_path(profile, &self.project, uid)?;
        let mut next = Self::open(&path).await?.store()?;
        next.member = uid.is_some();
        crate::execution::runtime::activate_owner(path.parent().ok_or_else(unavailable)?)?;
        let mut guard = self.connection.write().map_err(|_| unavailable())?;
        if guard.is_some() {
            return Err(unavailable());
        }
        self.set_access_until(deadline);
        *self.session_generation.write().map_err(|_| unavailable())? = next.generation.clone();
        *guard = Some(next);
        Ok(())
    }

    pub fn require_desktop_login(&mut self) {
        self.desktop_access = Some(Arc::new(std::sync::atomic::AtomicU64::new(0)));
    }

    pub fn set_access_until(&self, deadline: u64) {
        if self.owner_transition.is_none() {
            return;
        }
        if let Some(access) = &self.desktop_access {
            access.store(deadline, std::sync::atomic::Ordering::Release);
        }
    }

    pub fn has_access(&self) -> bool {
        // The lease clock is shared across switches. An old pin must never
        // inherit a future member's permission, even for the same UID.
        self.lease_valid() && self.is_open()
    }

    fn lease_valid(&self) -> bool {
        self.has_access_at(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .ok()
                .map(|now| now.as_secs()),
        )
    }
    fn has_access_at(&self, timestamp: Option<u64>) -> bool {
        self.desktop_access.as_ref().is_none_or(|access| {
            timestamp.is_some_and(|now| now < access.load(std::sync::atomic::Ordering::Acquire))
        })
    }

    pub fn check_provider_access(&self, provider: &str, account: Option<&str>) -> Result<()> {
        if !self.has_access()
            && (!crate::security::guest_provider(provider)
                || account.is_some_and(|id| id != "default"))
        {
            return Err(AppError::new(
                "LOGIN_REQUIRED",
                "Sign in to Omniwright to use APIs, orchestrators or additional accounts.",
            ));
        }
        Ok(())
    }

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
                if version > 16 { return Err(AppError::new("MIGRATION", "This database was created by a newer application.")); }
                if exists && version < 16 {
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
                transaction.execute_batch(include_str!("../../migrations/0016_agent_tasks.sql"))?;
                scopes::migrate(&transaction)?;
                if version < 11 { transaction.execute_batch(include_str!("../../migrations/0011_indexed_message_search.sql"))?; }
                transaction.execute_batch(include_str!("../../migrations/0012_code_agent.sql"))?;
                transaction.execute_batch(include_str!("../../migrations/0013_code_workbench.sql"))?;
                transaction.execute_batch(include_str!("../../migrations/0014_code_checks.sql"))?;
                transaction.execute_batch("UPDATE code_checks SET status='interrupted' WHERE status='running'; PRAGMA user_version=16;")?;
                crate::core::code_automation::recover_connection(&transaction,"Account store reopened. Review work before resuming automation.")?;
                for provider in ["openai","google","claude"] {
                    transaction.execute("INSERT OR IGNORE INTO provider_accounts(provider,id,label,selected,created_at,last_verified_status,last_successful_at) SELECT provider_id,'default','Account 1',1,?,COALESCE(last_verified_status,'unverified'),last_successful_at FROM provider_settings WHERE provider_id=?",params![now(),provider])?;
                }
                transaction.execute("INSERT OR IGNORE INTO account_executions(log_id,provider,account_id) SELECT id,provider,'default' FROM execution_logs WHERE provider IN ('openai','google','claude')",[])?;
                transaction.execute("UPDATE messages SET status='error',error_code='INTERRUPTED',routing_reason='The application closed during execution. Retry explicitly.' WHERE status='running'", [])?;
                transaction.execute("UPDATE execution_logs SET outcome='interrupted',error_code='INTERRUPTED',ended_at=? WHERE outcome='running'", [now()])?;
                backup::recover_pending(&transaction, &worker_path)?;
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
        let generation = id();
        Ok(Self {
            desktop_access: None,
            connection: Arc::new(std::sync::RwLock::new(Some(Store {
                sender,
                generation: generation.clone(),
                path,
                member: false,
                active: Arc::new(std::sync::atomic::AtomicBool::new(true)),
            }))),
            owner_transition: Some(Arc::new(tokio::sync::Mutex::new(()))),
            profile: None,
            project: "omniwright".into(),
            session_generation: Arc::new(std::sync::RwLock::new(generation)),
        })
    }
    pub async fn call<T, F>(&self, work: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Connection) -> Result<T> + Send + 'static,
    {
        let (reply, result) = oneshot::channel();
        let owner = self.pin()?;
        let store = owner.store()?;
        store
            .sender
            .send(Work::Run(Box::new(move |connection| {
                let result = if owner.is_open() {
                    work(connection)
                } else {
                    Err(unavailable())
                };
                let result = if owner.is_open() {
                    result
                } else {
                    Err(unavailable())
                };
                let _ = reply.send(result);
            })))
            .await
            .map_err(|_| AppError::new("DATABASE_CLOSED", "Database is closed."))?;
        result
            .await
            .map_err(|_| AppError::new("DATABASE", "Database worker stopped."))?
    }
    pub async fn close(&self) {
        let Some(store) = self
            .connection
            .write()
            .ok()
            .and_then(|mut slot| slot.take())
        else {
            return;
        };
        store
            .active
            .store(false, std::sync::atomic::Ordering::Release);
        let (done, wait) = oneshot::channel();
        if store.sender.send(Work::Close(done)).await.is_ok() {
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
            let connection = connection.transaction()?;
            connection.execute(
                "DELETE FROM application_settings WHERE id=?",
                [format!("chat-draft:v1:conversation/{id}")],
            )?;
            connection.execute("DELETE FROM conversations WHERE id=?", [id])?;
            connection.commit()?;
            Ok(())
        })
        .await
    }
    pub async fn clear_history(&self) -> Result<()> {
        self.call(|connection| {
            let connection=connection.transaction()?;
            connection.execute("DELETE FROM application_settings WHERE id IN (SELECT 'chat-draft:v1:conversation/'||id FROM conversations WHERE id NOT IN (SELECT id FROM design_projects))",[])?;
            connection.execute(
                "DELETE FROM conversations WHERE id NOT IN (SELECT id FROM design_projects)",
                [],
            )?;
            connection.commit()?;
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
        self.check_provider_access(&settings.default_provider, None)?;
        for provider in settings.rules.values() {
            self.check_provider_access(provider, None)?;
        }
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
    #[test]
    fn owner_index_upgrades_existing_rows_and_fails_closed_if_recovery_disappears() {
        let root = tempfile::tempdir().unwrap();
        let owners = root.path().join("owners");
        std::fs::create_dir(&owners).unwrap();
        let key = uuid::Uuid::new_v4().to_string();
        let index = Connection::open(owners.join("index.db")).unwrap();
        index.execute_batch("CREATE TABLE owners (project TEXT NOT NULL, uid TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, PRIMARY KEY(project,uid)) STRICT;").unwrap();
        index
            .execute("INSERT INTO owners VALUES ('omniwright','A',?)", [&key])
            .unwrap();
        drop(index);
        assert_eq!(
            owner_path(root.path(), "omniwright", Some("A")).unwrap(),
            owners.join(key).join("router.db")
        );
        std::fs::remove_file(owners.join("index.recovery.db")).unwrap();
        for uid in ["A", "C"] {
            assert_eq!(
                owner_path(root.path(), "omniwright", Some(uid))
                    .unwrap_err()
                    .code,
                "OWNER_MAPPING_RECOVERY_REQUIRED"
            );
        }
        assert!(owner_path(root.path(), "omniwright", None).is_ok());
    }

    #[test]
    fn owner_index_rejects_remapping_and_retains_a_consistent_recovery_copy() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path();
        let a = owner_path(profile, "omniwright", Some("A")).unwrap();
        let b = owner_path(profile, "omniwright", Some("B")).unwrap();
        let index = profile.join("owners/index.db");
        let backup = profile.join("owners/index.recovery.db");
        for replacement in ["../guest".to_owned(), uuid::Uuid::new_v4().to_string()] {
            Connection::open(&index)
                .unwrap()
                .execute(
                    "UPDATE owners SET storage_key=? WHERE uid='A'",
                    [&replacement],
                )
                .unwrap();
            assert!(owner_path(profile, "omniwright", Some("A")).is_err());
            assert!(owner_path(profile, "omniwright", Some("new")).is_err());
            assert_eq!(owner_path(profile, "omniwright", Some("B")).unwrap(), b);
            std::fs::copy(&backup, &index).unwrap();
            assert_eq!(owner_path(profile, "omniwright", Some("A")).unwrap(), a);
        }
        std::fs::write(&index, b"broken index").unwrap();
        assert!(owner_path(profile, "omniwright", Some("A")).is_err());
        std::fs::copy(&backup, &index).unwrap();
        assert_eq!(owner_path(profile, "omniwright", Some("A")).unwrap(), a);
        assert_eq!(owner_path(profile, "omniwright", Some("B")).unwrap(), b);
    }

    #[tokio::test]
    async fn owner_markers_survive_restarts_and_stay_bound_to_project_and_uid() {
        for label in ["plain", "পৃথক-データ"] {
            let root = tempfile::tempdir().unwrap();
            let profile = root.path().join(label);
            let cases = [
                ("omniwright", None, "guest"),
                ("omniwright", Some("A"), "A-old-email"),
                ("omniwright", Some("B"), "B"),
                ("omniwright-stage", Some("A"), "other-project"),
                ("omniwright-stage", None, "other-guest"),
            ];
            let mut paths = std::collections::HashSet::new();
            for pass in 0..3 {
                for (project, uid, marker) in cases {
                    let db = Database::open_desktop_for_project(&profile, project)
                        .await
                        .unwrap();
                    if uid.is_some() {
                        db.switch_owner(uid, u64::MAX).await.unwrap();
                    }
                    if pass == 0 {
                        assert!(paths.insert(db.path().unwrap()));
                        db.call(move |c| {
                            c.execute("INSERT INTO conversations(id,title,created_at,updated_at,favorite) VALUES('same-id',?,'now','now',0)", [marker])?;
                            Ok(())
                        }).await.unwrap();
                    }
                    let rows = db.conversations("").await.unwrap();
                    assert_eq!(rows.len(), 1);
                    assert_eq!(rows[0].title, marker);
                    db.close().await;
                }
            }
        }
    }

    #[test]
    fn missing_owner_mappings_preserve_orphaned_stores_and_require_recovery() {
        for label in ["ordinary", "所有者-回復"] {
            for missing_index in [false, true] {
                let root = tempfile::tempdir().unwrap();
                let profile = root.path().join(label);
                let a = owner_path(&profile, "omniwright", Some("A")).unwrap();
                std::fs::create_dir_all(a.parent().unwrap()).unwrap();
                std::fs::write(&a, b"A must survive index recovery").unwrap();
                let b = owner_path(&profile, "omniwright", Some("B")).unwrap();
                std::fs::create_dir_all(b.parent().unwrap()).unwrap();
                std::fs::write(&b, b"B must remain separate").unwrap();
                let index = profile.join("owners/index.db");
                let backup = root.path().join("verified-owner-index.db");
                std::fs::copy(&index, &backup).unwrap();
                if missing_index {
                    std::fs::remove_file(&index).unwrap();
                } else {
                    Connection::open(&index)
                        .unwrap()
                        .execute("DELETE FROM owners WHERE uid='A'", [])
                        .unwrap();
                    assert_eq!(owner_path(&profile, "omniwright", Some("B")).unwrap(), b);
                }
                for uid in ["A", "C"] {
                    assert_eq!(
                        owner_path(&profile, "omniwright", Some(uid))
                            .unwrap_err()
                            .code,
                        "OWNER_MAPPING_RECOVERY_REQUIRED"
                    );
                }
                assert_eq!(std::fs::read(&a).unwrap(), b"A must survive index recovery");
                assert_eq!(std::fs::read(&b).unwrap(), b"B must remain separate");
                std::fs::copy(&backup, &index).unwrap();
                assert_eq!(owner_path(&profile, "omniwright", Some("A")).unwrap(), a);
                assert_eq!(owner_path(&profile, "omniwright", Some("B")).unwrap(), b);
                assert_ne!(owner_path(&profile, "omniwright", Some("C")).unwrap(), a);
            }
        }
    }
    #[tokio::test]
    async fn guest_policy_rejects_integrations_and_privileged_routes_without_writes() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open_desktop(root.path()).await.unwrap();
        let before = serde_json::to_value(db.settings().await.unwrap()).unwrap();
        for provider in crate::security::ACCOUNT_PROVIDERS {
            assert!(db.check_provider_access(provider, None).is_ok());
            assert!(db.check_provider_access(provider, Some("default")).is_ok());
            assert_eq!(
                db.check_provider_access(provider, Some("second"))
                    .unwrap_err()
                    .code,
                "LOGIN_REQUIRED"
            );
        }
        for provider in ["acp", "api", "orchestrator"] {
            assert_eq!(
                db.check_provider_access(provider, None).unwrap_err().code,
                "LOGIN_REQUIRED"
            );
            for default in [true, false] {
                let mut settings = Settings::default();
                if default {
                    settings.default_provider = provider.into();
                } else {
                    *settings.rules.values_mut().next().unwrap() = provider.into();
                }
                assert_eq!(
                    db.save_settings(&settings).await.unwrap_err().code,
                    "LOGIN_REQUIRED"
                );
                assert_eq!(
                    serde_json::to_value(db.settings().await.unwrap()).unwrap(),
                    before
                );
            }
        }
        db.switch_owner(Some("member"), u64::MAX).await.unwrap();
        for provider in ["acp", "api", "orchestrator"] {
            assert!(db.check_provider_access(provider, None).is_ok());
            let mut settings = Settings::default();
            settings.default_provider = provider.into();
            db.save_settings(&settings).await.unwrap();
        }
        db.revoke_access();
        assert_eq!(
            db.check_provider_access("acp", None).unwrap_err().code,
            "LOGIN_REQUIRED"
        );
        db.close().await;
    }
    #[tokio::test]
    async fn revoked_handles_never_inherit_the_next_owner_lease() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open_desktop(root.path()).await.unwrap();
        let guest = db.pin().unwrap();
        db.revoke_access();
        assert!(
            !guest.is_open(),
            "revoked guest stayed open during teardown"
        );
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert!(!guest.has_access());
        let former = db.pin().unwrap();
        assert!(former.has_access());
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert!(!former.has_access());
        former.revoke_access();
        former.set_access_until(0);
        assert!(former.check_provider_access("api", None).is_err());
        assert!(former.create_conversation(Some("stale")).await.is_err());
        assert!(db.has_access());
        assert!(db.conversations("stale").await.unwrap().is_empty());
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert!(!former.has_access());
        assert!(db.has_access());
        db.close().await;
    }

    #[tokio::test]
    async fn desktop_access_expires_at_its_exact_deadline_and_an_invalid_clock_stays_locked() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open_desktop(root.path()).await.unwrap();
        db.set_access_until(300);
        assert!(db.has_access_at(Some(299)));
        assert!(!db.has_access_at(Some(300)));
        assert!(!db.has_access_at(Some(301)));
        assert!(!db.has_access_at(None));
        db.set_access_until(0);
        assert!(!db.has_access_at(Some(0)));
        db.close().await;
    }

    #[tokio::test]
    async fn queued_database_and_file_effects_are_discarded_when_the_owner_closes() {
        for expire in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let db = Database::open_desktop(root.path()).await.unwrap();
            db.switch_owner(Some("A"), u64::MAX).await.unwrap();
            let a = db.pin().unwrap();
            let working = a.clone();
            let (started, ready) = tokio::sync::oneshot::channel();
            let (release, wait) = std::sync::mpsc::channel();
            let first = tokio::spawn(async move {
                working
                    .call(move |_| {
                        let _ = started.send(());
                        wait.recv().unwrap();
                        Ok(())
                    })
                    .await
            });
            ready.await.unwrap();
            let path = root.path().join("late-export.txt");
            let destination = path.clone();
            let queued=a.call(move|connection|{
            std::fs::write(destination,"private A export")?;
            connection.execute("INSERT INTO conversations(id,title,created_at,updated_at,favorite) VALUES('late','late','now','now',0)",[])?;
            Ok(())
        });
            tokio::pin!(queued);
            assert!(futures_util::poll!(queued.as_mut()).is_pending());
            let mut switching = (!expire).then(|| Box::pin(db.switch_owner(Some("B"), u64::MAX)));
            if let Some(switching) = switching.as_mut() {
                assert!(futures_util::poll!(switching.as_mut()).is_pending());
            } else {
                db.set_access_until(0);
            }
            assert!(!a.is_open());
            release.send(()).unwrap();
            assert!(first.await.unwrap().is_err());
            assert_eq!(queued.await.unwrap_err().code, "DATABASE_CLOSED");
            if let Some(switching) = switching {
                switching.await.unwrap();
            }
            assert!(!path.exists());
            db.switch_owner(Some("A"), u64::MAX).await.unwrap();
            assert!(db.conversations("").await.unwrap().is_empty());
            db.close().await;
        }
    }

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

use super::{settings_from, write_settings, Database};
use crate::core::{
    errors::{AppError, Result},
    models::{id, now},
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::Path,
};
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    #[serde(default)]
    pub restore: bool,
    pub ticket: String,
    pub source: String,
    pub fingerprint: String,
    pub conversations: i64,
    pub messages: i64,
    pub execution_logs: i64,
    pub already_imported: bool,
    pub warnings: Vec<String>,
}
#[derive(Debug, Default, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    #[serde(default)]
    pub journal: String,
    pub imported_conversations: u64,
    pub imported_messages: u64,
    pub imported_logs: u64,
    pub skipped: u64,
    pub source_backup: String,
    pub destination_backup: String,
    pub warnings: Vec<String>,
}

pub(super) fn journal_record(path: &Path, event: serde_json::Value, initial: bool) -> Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true);
    if initial {
        options.create_new(true);
    } else {
        options.append(true);
    }
    let mut file = options.open(path)?;
    serde_json::to_writer(&mut file, &event)?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    Ok(())
}
pub(super) fn source(path: &Path) -> Result<Connection> {
    if !path.is_file()
        || !matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("db" | "sqlite" | "sqlite3")
        )
    {
        return Err(AppError::new(
            "IMPORT_PATH",
            "Choose an existing SQLite database.",
        ));
    }
    Ok(Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?)
}
pub(super) fn fingerprint(path: &Path) -> Result<String> {
    let mut hash = Sha256::new();
    for file in [
        path.to_path_buf(),
        std::path::PathBuf::from(format!("{}-wal", path.to_string_lossy())),
    ] {
        if !file.exists() {
            continue;
        }
        let mut f = std::fs::File::open(file)?;
        let mut buffer = [0u8; 65536];
        loop {
            let bytes = f.read(&mut buffer)?;
            if bytes == 0 {
                break;
            }
            hash.update(&buffer[..bytes]);
        }
    }
    Ok(format!("{:x}", hash.finalize()))
}
fn inspect(connection: &Connection, path: &Path) -> Result<ImportPreview> {
    let integrity: String = connection.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
    if integrity != "ok" {
        return Err(AppError::new(
            "IMPORT_INTEGRITY",
            "The database failed its integrity check.",
        ));
    }
    if connection
        .prepare("PRAGMA foreign_key_check")?
        .query([])?
        .next()?
        .is_some()
    {
        return Err(AppError::new(
            "IMPORT_INTEGRITY",
            "The source contains broken data references. No records were changed.",
        ));
    }
    if connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='conversations')",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return super::backup::inspect(connection, path);
    }
    for (table, required) in [
        (
            "Conversation",
            vec!["id", "title", "favorite", "createdAt", "updatedAt"],
        ),
        (
            "Message",
            vec![
                "id",
                "conversationId",
                "role",
                "content",
                "status",
                "providerId",
                "modelId",
                "category",
                "routingReason",
                "errorCode",
                "providerConversationId",
                "createdAt",
            ],
        ),
        ("RoutingPreference", vec!["category", "preferredProvider"]),
        (
            "ProviderConfiguration",
            vec![
                "providerId",
                "enabled",
                "dailyLimit",
                "lastVerifiedStatus",
                "lastSuccessfulAt",
            ],
        ),
        (
            "ExecutionLog",
            vec![
                "id",
                "messageId",
                "provider",
                "startedAt",
                "endedAt",
                "durationMs",
                "outcome",
                "errorCode",
                "tokenUsage",
            ],
        ),
        (
            "AppSettings",
            vec![
                "id",
                "defaultProvider",
                "fallbackEnabled",
                "confirmFallback",
                "dailyLimit",
                "contextChars",
                "timeoutSeconds",
                "onboardingComplete",
            ],
        ),
    ] {
        let mut s = connection.prepare(&format!("PRAGMA table_info(\"{table}\")"))?;
        let names = s
            .query_map([], |r| r.get::<_, String>("name"))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if required
            .iter()
            .any(|column| !names.iter().any(|name| name == column))
        {
            return Err(AppError::new(
                "IMPORT_SCHEMA",
                "Unsupported legacy schema. No records were changed.",
            ));
        }
    }
    Ok(ImportPreview{restore:false,ticket:id(),source:path.to_string_lossy().into(),fingerprint:fingerprint(path)?,conversations:connection.query_row("SELECT COUNT(*) FROM Conversation",[],|r|r.get(0))?,messages:connection.query_row("SELECT COUNT(*) FROM Message",[],|r|r.get(0))?,execution_logs:connection.query_row("SELECT COUNT(*) FROM ExecutionLog",[],|r|r.get(0))?,already_imported:false,warnings:vec!["Provider credentials and native sessions are not imported. Previous preferences apply only when selected. Existing memory consent is retained.".into()]})
}
pub async fn preview(db: &Database, path: &Path) -> Result<ImportPreview> {
    let source_path = path.canonicalize()?;
    if source_path == db.path()?.canonicalize()? {
        return Err(AppError::new(
            "IMPORT_PATH",
            "Choose the previous database, not the active database.",
        ));
    }
    if let Some(profile) = &db.profile {
        if source_path.starts_with(profile.join("owners").canonicalize()?) {
            return Err(AppError::new(
                "IMPORT_PATH",
                "Choose an exported backup or the previous device database.",
            ));
        }
    }
    let path = source_path;
    db.call(move |c| {
        let legacy = source(&path)?;
        let mut p = inspect(&legacy, &path)?;
        p.already_imported = !p.restore
            && c.query_row(
                "SELECT EXISTS(SELECT 1 FROM imports WHERE fingerprint=?)",
                [&p.fingerprint],
                |r| r.get(0),
            )?;
        Ok(p)
    })
    .await
}
fn text(r: &Row<'_>, name: &str) -> Result<String> {
    Ok(r.get(name)?)
}
fn optional(r: &Row<'_>, name: &str) -> Option<String> {
    r.get(name).ok().flatten()
}
fn timestamp(r: &Row<'_>, name: &str) -> Result<String> {
    if let Ok(value) = r.get::<_, String>(name) {
        if let Ok(date) =
            time::OffsetDateTime::parse(&value, &time::format_description::well_known::Rfc3339)
        {
            return Ok(crate::core::models::utc_timestamp(date));
        }
        if value.contains(' ') {
            if let Ok(date) = time::OffsetDateTime::parse(
                &format!("{}Z", value.replacen(' ', "T", 1)),
                &time::format_description::well_known::Rfc3339,
            ) {
                return Ok(crate::core::models::utc_timestamp(date));
            }
        }
    }
    if let Ok(value) = r.get::<_, i64>(name) {
        if let Ok(date) =
            time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(value) * 1_000_000)
        {
            return Ok(crate::core::models::utc_timestamp(date));
        }
    }
    Err(AppError::new(
        "IMPORT_RECORD",
        "A legacy timestamp is invalid. Import rolled back.",
    ))
}

#[cfg(test)]
mod timestamp_tests {
    use super::*;
    fn legacy_fixture(path: &Path) -> Connection {
        let c = Connection::open(path).unwrap();
        c.execute_batch(include_str!("../../../../fixtures/legacy-schema.sql"))
            .unwrap();
        c.execute("INSERT INTO Conversation(id,title,createdAt,updatedAt) VALUES('legacy','Legacy',1700000000000,1700000000000)",[]).unwrap();
        c.execute("INSERT INTO Message(id,conversationId,role,content,status,createdAt,providerConversationId) VALUES('message','legacy','user','original','complete',1700000000000,'old-remote-session')",[]).unwrap();
        c
    }
    fn journal_events(path: &Path) -> Vec<serde_json::Value> {
        std::fs::read_to_string(path)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
    #[tokio::test]
    async fn collisions_abort_without_merging_foreign_history_or_losing_current_work() {
        for (table, key) in [
            ("conversations", "legacy"),
            ("messages", "message"),
            ("execution_logs", "log"),
        ] {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("legacy.db");
            let source = legacy_fixture(&path);
            source.execute("INSERT INTO ExecutionLog(id,messageId,provider,startedAt,outcome) VALUES('log','message','openai',1700000000000,'complete')",[]).unwrap();
            drop(source);
            let hash = fingerprint(&path).unwrap();
            let db = Database::open(&root.path().join("current.db"))
                .await
                .unwrap();
            let current = db.create_conversation(Some("Keep me")).await.unwrap();
            let current_id = current.id.clone();
            let kind = table.to_owned();
            let id = key.to_owned();
            db.call(move|c|{
                match kind.as_str(){
                    "conversations"=>{c.execute("INSERT INTO conversations(id,title,created_at,updated_at,favorite) VALUES(?,'Current','now','now',0)",[id])?;},
                    "messages"=>{c.execute("INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,'user','current','complete','now',1)",params![id,current_id])?;},
                    _=>{c.execute("INSERT INTO execution_logs(id,provider,started_at,outcome) VALUES(?,'openai','now','complete')",[id])?;}
                }
                Ok(())
            }).await.unwrap();
            let before = db
                .call(|c| {
                    Ok(c.query_row("SELECT count(*) FROM conversations", [], |r| {
                        r.get::<_, i64>(0)
                    })?)
                })
                .await
                .unwrap();
            assert_eq!(
                import(&db, &path, &hash, false).await.unwrap_err().code,
                "IMPORT_CONFLICT"
            );
            assert_eq!(
                db.call(
                    |c| Ok(c.query_row("SELECT count(*) FROM conversations", [], |r| r
                        .get::<_, i64>(0))?)
                )
                .await
                .unwrap(),
                before
            );
            assert_eq!(
                db.call(|c| Ok(
                    c.query_row("SELECT count(*) FROM imports", [], |r| r.get::<_, i64>(0))?
                ))
                .await
                .unwrap(),
                0
            );
            assert!(db.detail(&current.id).await.is_ok());
            let journals: Vec<_> = std::fs::read_dir(root.path().join("backups"))
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .filter(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
                .collect();
            assert_eq!(journals.len(), 1);
            let events = journal_events(&journals[0]);
            assert_eq!(events[0]["phase"], "started");
            assert_eq!(events[1]["phase"], "snapshots_ready");
            assert_eq!(events.last().unwrap()["phase"], "rolled_back");
            assert_eq!(events.last().unwrap()["code"], "IMPORT_CONFLICT");
            assert_eq!(fingerprint(&path).unwrap(), hash);
            db.close().await;
        }
    }
    #[tokio::test]
    async fn committed_wal_import_restarts_without_replay_and_drops_remote_session_ids() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("legacy.db");
        let source = legacy_fixture(&path);
        source
            .execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
            .unwrap();
        source
            .execute("UPDATE Message SET content='committed WAL marker'", [])
            .unwrap();
        let hash = fingerprint(&path).unwrap();
        let destination = root.path().join("current.db");
        let db = Database::open(&destination).await.unwrap();
        let existing = db
            .create_conversation(Some("original destination"))
            .await
            .unwrap();
        db.append(&existing.id, "user", "pre-migration content", "complete")
            .await
            .unwrap();
        let invalid = import_with_inventory(&db, &path, &hash, false, Some("bad".into())).await;
        assert_eq!(invalid.unwrap_err().code, "IMPORT_INVENTORY");
        let editor = "a".repeat(64);
        let report = import_with_inventory(&db, &path, &hash, false, Some(editor.clone()))
            .await
            .unwrap();
        assert_eq!(report.imported_messages, 1);
        let events = journal_events(Path::new(&report.journal));
        assert_eq!(
            events
                .iter()
                .map(|event| event["phase"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["started", "snapshots_ready", "validated", "committed"]
        );
        assert_eq!(
            events[1]["sourceDigest"],
            fingerprint(Path::new(&report.source_backup)).unwrap()
        );
        assert_eq!(
            events[1]["destinationDigest"],
            fingerprint(Path::new(&report.destination_backup)).unwrap()
        );
        assert_eq!(events[0]["counts"]["messages"], 1);
        assert_eq!(events[1]["editorInventorySha256"], editor);
        assert!(!std::fs::read_to_string(&report.journal)
            .unwrap()
            .contains("committed WAL marker"));
        assert_eq!(fingerprint(&path).unwrap(), hash);
        db.close().await;
        let sandbox = tempfile::tempdir().unwrap();
        let restored = sandbox.path().join("restored.db");
        let original = sandbox.path().join("source.db");
        std::fs::copy(&report.destination_backup, &restored).unwrap();
        std::fs::copy(&report.source_backup, &original).unwrap();
        assert_eq!(
            events[1]["destinationDigest"],
            fingerprint(&restored).unwrap()
        );
        assert_eq!(events[1]["sourceDigest"], fingerprint(&original).unwrap());
        let snapshot = Connection::open(&original).unwrap();
        assert_eq!(
            snapshot
                .query_row("SELECT count(*) FROM Conversation", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            snapshot
                .query_row("SELECT count(*) FROM Message", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            snapshot
                .query_row("SELECT content FROM Message", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "committed WAL marker"
        );
        for _ in 0..2 {
            let prior = Database::open(&restored).await.unwrap();
            assert_eq!(prior.conversations("").await.unwrap().len(), 1);
            let messages = prior.detail(&existing.id).await.unwrap().messages;
            assert_eq!(messages.len(), 1);
            assert_eq!(messages[0].content, "pre-migration content");
            assert!(prior.detail("legacy").await.is_err());
            prior.close().await;
            let db = Database::open(&destination).await.unwrap();
            assert_eq!(db.conversations("").await.unwrap().len(), 2);
            let detail = db.detail("legacy").await.unwrap();
            assert_eq!(detail.messages.len(), 1);
            assert_eq!(detail.messages[0].content, "committed WAL marker");
            assert!(detail.messages[0].provider_conversation_id.is_none());
            assert_eq!(
                import(&db, &path, &hash, false).await.unwrap_err().code,
                "ALREADY_IMPORTED"
            );
            db.close().await;
        }
    }
    #[tokio::test]
    async fn dangling_legacy_records_and_changed_sources_fail_before_import() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("legacy.db");
        let source = legacy_fixture(&path);
        let db = Database::open(&root.path().join("current.db"))
            .await
            .unwrap();
        let initial = preview(&db, &path).await.unwrap();
        source
            .execute("UPDATE Message SET content='changed'", [])
            .unwrap();
        assert_eq!(
            import(&db, &path, &initial.fingerprint, false)
                .await
                .unwrap_err()
                .code,
            "IMPORT_CHANGED"
        );
        source.execute_batch("PRAGMA foreign_keys=OFF;").unwrap();
        source
            .execute("UPDATE Message SET conversationId='absent'", [])
            .unwrap();
        assert_eq!(
            preview(&db, &path).await.unwrap_err().code,
            "IMPORT_INTEGRITY"
        );
        assert!(db.conversations("").await.unwrap().is_empty());
        db.close().await;
    }
    #[tokio::test]
    async fn failed_validation_retains_recoverable_snapshots_and_a_rollback_journal() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("legacy.db");
        let legacy = legacy_fixture(&path);
        legacy
            .execute("UPDATE Message SET createdAt=?", [i64::MAX])
            .unwrap();
        drop(legacy);
        let digest = fingerprint(&path).unwrap();
        let destination = root.path().join("current.db");
        let db = Database::open(&destination).await.unwrap();
        let existing = db
            .create_conversation(Some("Keep this destination"))
            .await
            .unwrap();
        db.append(&existing.id, "user", "destination original", "complete")
            .await
            .unwrap();
        assert_eq!(
            import(&db, &path, &digest, false).await.unwrap_err().code,
            "IMPORT_RECORD"
        );
        let journal = std::fs::read_dir(root.path().join("backups"))
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .find(|path| path.extension().is_some_and(|ext| ext == "jsonl"))
            .unwrap();
        let events = journal_events(&journal);
        assert_eq!(events.last().unwrap()["phase"], "rolled_back");
        assert!(!events.iter().any(|event| event["phase"] == "committed"));
        let before = Path::new(events[0]["destinationBackup"].as_str().unwrap());
        assert_eq!(
            fingerprint(before).unwrap(),
            events[1]["destinationDigest"].as_str().unwrap()
        );
        let recovered = Database::open(&root.path().join("recovery.db"))
            .await
            .unwrap();
        let preview = preview(&recovered, before).await.unwrap();
        super::super::backup::restore(&recovered, before, &preview.fingerprint)
            .await
            .unwrap();
        let detail = recovered.detail(&existing.id).await.unwrap();
        assert_eq!(detail.messages.len(), 1);
        assert_eq!(detail.messages[0].content, "destination original");
        assert!(recovered.detail("legacy").await.is_err());
        assert_eq!(fingerprint(&path).unwrap(), digest);
        recovered.close().await;
        db.close().await;
        for _ in 0..2 {
            let reopened = Database::open(&destination).await.unwrap();
            assert_eq!(
                reopened.detail(&existing.id).await.unwrap().messages.len(),
                1
            );
            assert!(reopened.detail("legacy").await.is_err());
            reopened.close().await;
        }
    }
    #[test]
    fn preserves_legacy_timestamp_formats_offsets_and_milliseconds() {
        use rusqlite::types::Value;
        let connection = Connection::open_in_memory().unwrap();
        for (input, expected) in [
            (
                Value::Text("2026-11-22 14:48:13".into()),
                "2026-11-22T14:48:13.000Z",
            ),
            (
                Value::Text("2026-11-22 14:48:13.123456".into()),
                "2026-11-22T14:48:13.123Z",
            ),
            (
                Value::Text("2026-11-22T20:18:13.123456+05:30".into()),
                "2026-11-22T14:48:13.123Z",
            ),
            (Value::Integer(-1), "1969-12-31T23:59:59.999Z"),
        ] {
            let actual = connection
                .query_row("SELECT ? AS value", [input], |row| {
                    Ok(timestamp(row, "value"))
                })
                .unwrap()
                .unwrap();
            assert_eq!(actual, expected);
        }
        for input in [
            Value::Integer(i64::MAX),
            Value::Text("2026-02-30 00:00:00".into()),
        ] {
            assert!(connection
                .query_row("SELECT ? AS value", [input], |row| Ok(timestamp(
                    row, "value"
                )))
                .unwrap()
                .is_err());
        }
    }
}
fn check_destination_ids(
    source: &Connection,
    destination: &Connection,
    fingerprint: &str,
) -> Result<()> {
    if destination.query_row(
        "SELECT EXISTS(SELECT 1 FROM imports WHERE fingerprint=?)",
        [fingerprint],
        |r| r.get::<_, bool>(0),
    )? {
        return Err(AppError::new(
            "ALREADY_IMPORTED",
            "This snapshot was already imported.",
        ));
    }
    for (old, new) in [
        ("Conversation", "conversations"),
        ("Message", "messages"),
        ("ExecutionLog", "execution_logs"),
    ] {
        let mut query = source.prepare(&format!("SELECT id FROM {old}"))?;
        let mut ids = query.query([])?;
        let mut exists =
            destination.prepare(&format!("SELECT EXISTS(SELECT 1 FROM {new} WHERE id=?)"))?;
        while let Some(row) = ids.next()? {
            let id: String = row.get(0)?;
            if exists.query_row([id], |r| r.get::<_, bool>(0))? {
                return Err(AppError::new("IMPORT_CONFLICT","This source shares record identifiers with existing work. Import into an empty destination or recover the original snapshot; no existing records were changed."));
            }
        }
    }
    Ok(())
}
pub async fn import(
    db: &Database,
    path: &Path,
    expected: &str,
    preferences: bool,
) -> Result<ImportReport> {
    import_with_inventory(db, path, expected, preferences, None).await
}

pub async fn import_with_inventory(
    db: &Database,
    path: &Path,
    expected: &str,
    preferences: bool,
    editor_sha256: Option<String>,
) -> Result<ImportReport> {
    if editor_sha256
        .as_ref()
        .is_some_and(|hash| hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err(AppError::new(
            "IMPORT_INVENTORY",
            "The editor inventory checksum is invalid.",
        ));
    }
    let owner = db.pin()?;
    if !owner.has_access() {
        return Err(super::unavailable());
    }
    let db = &owner;
    let p = preview(db, path).await?;
    if p.restore {
        return super::backup::restore_checked(db, path, expected, editor_sha256, |_| Ok(())).await;
    }
    if p.already_imported {
        return Err(AppError::new(
            "ALREADY_IMPORTED",
            "This snapshot was already imported.",
        ));
    }
    if p.fingerprint != expected {
        return Err(AppError::new(
            "IMPORT_CHANGED",
            "The source changed. Preview it again.",
        ));
    }
    let path = path.to_path_buf();
    let backup_dir = db
        .path()?
        .parent()
        .ok_or_else(|| AppError::new("IMPORT_PATH", "Missing application data directory."))?
        .join("backups");
    let expected = expected.to_owned();
    let active = owner.clone();
    db.call(move|connection|{
super::check_owner_entry(&backup_dir)?;
std::fs::create_dir_all(&backup_dir)?;
let tag=id();
let source_backup=backup_dir.join(format!("legacy-{tag}.db"));
let destination_backup=backup_dir.join(format!("desktop-before-import-{tag}.db"));
let journal=backup_dir.join(format!("migration-{tag}.jsonl"));
journal_record(&journal,serde_json::json!({
"schema":1,"phase":"started","at":now(),"source":path,"fingerprint":expected,"sourceBackup":source_backup,"destinationBackup":destination_backup,"counts":{
"conversations":p.conversations,"messages":p.messages,"executionLogs":p.execution_logs}
}
),true)?;
let result=(|| -> Result<ImportReport> {
{
let legacy=source(&path)?;
legacy.execute("VACUUM INTO ?",[source_backup.to_string_lossy().as_ref()])?;
}
if fingerprint(&path)?!=expected{
return Err(AppError::new("IMPORT_CHANGED","The source changed while creating its snapshot. Preview it again."));
}
connection.execute("VACUUM INTO ?",[destination_backup.to_string_lossy().as_ref()])?;
let legacy=source(&source_backup)?;
let snapshot=inspect(&legacy,&source_backup)?;
if snapshot.conversations!=p.conversations||snapshot.messages!=p.messages||snapshot.execution_logs!=p.execution_logs{
return Err(AppError::new("IMPORT_CHANGED","The source counts changed. No records were imported."));
}
journal_record(&journal,serde_json::json!({
"phase":"snapshots_ready","at":now(),"editorInventorySha256":editor_sha256,"sourceDigest":fingerprint(&source_backup)?,"destinationDigest":fingerprint(&destination_backup)?,"counts":{
"conversations":snapshot.conversations,"messages":snapshot.messages,"executionLogs":snapshot.execution_logs}
}
),false)?;
let mut report=ImportReport{
journal:journal.to_string_lossy().into(),source_backup:source_backup.to_string_lossy().into(),destination_backup:destination_backup.to_string_lossy().into(),warnings:p.warnings,..Default::default()}
;
let tx=connection.transaction()?;
check_destination_ids(&legacy,&tx,&expected)?;

{
let mut q=legacy.prepare("SELECT * FROM Conversation ORDER BY createdAt,id")?;
let mut rows=q.query([])?;
while let Some(row)=rows.next()?{
let id=text(row,"id")?;
let title=text(row,"title")?;
if crate::security::id(&id).is_err()||title.chars().count()>1000{
report.skipped+=1;
continue;
}
let count=tx.execute("INSERT OR IGNORE INTO conversations(id,title,favorite,created_at,updated_at) VALUES(?,?,?,?,?)",params![id,title,row.get::<_,bool>("favorite")?,timestamp(row,"createdAt")?,timestamp(row,"updatedAt")?])?;
report.imported_conversations+=count as u64;
if count==0{
report.skipped+=1;
}
}
}

{
let mut q=legacy.prepare("SELECT rowid AS legacy_order,* FROM Message ORDER BY createdAt,legacy_order")?;
let mut rows=q.query([])?;
let mut sequence=0i64;
while let Some(row)=rows.next()?{
sequence+=1;
let mid=text(row,"id")?;
let conversation=text(row,"conversationId")?;
let role=text(row,"role")?;
let content=text(row,"content")?;
let parent:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?)",[&conversation],|r|r.get(0))?;
if !parent||!["user","assistant"].contains(&role.as_str())||crate::security::id(&mid).is_err()||content.len()>2_000_000{
report.skipped+=1;
continue;
}
let old=text(row,"status")?;
let status=if old=="running"{
"error"}
else{
old.as_str()}
;
let count=tx.execute("INSERT OR IGNORE INTO messages(id,conversation_id,role,content,provider_id,model_id,category,routing_reason,status,error_code,provider_conversation_id,created_at,sequence) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",params![mid,conversation,role,content,optional(row,"providerId"),optional(row,"modelId"),optional(row,"category"),optional(row,"routingReason"),status,optional(row,"errorCode"),Option::<String>::None,timestamp(row,"createdAt")?,sequence])?;
report.imported_messages+=count as u64;
if count==0{
report.skipped+=1;
}
}
}

{
let mut q=legacy.prepare("SELECT * FROM ExecutionLog ORDER BY startedAt,id")?;
let mut rows=q.query([])?;
while let Some(row)=rows.next()?{
let mid=optional(row,"messageId");
let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=?)",[&mid],|r|r.get(0))?;
let ended=if !matches!(row.get_ref("endedAt")?,rusqlite::types::ValueRef::Null){
Some(timestamp(row,"endedAt")?)}
else{
None}
;
let old=text(row,"outcome")?;
let count=tx.execute("INSERT OR IGNORE INTO execution_logs(id,message_id,provider,started_at,ended_at,duration_ms,outcome,error_code,token_usage) VALUES(?,?,?,?,?,?,?,?,?)",params![text(row,"id")?,if exists{
mid}
else{
None}
,text(row,"provider")?,timestamp(row,"startedAt")?,ended,row.get::<_,Option<i64>>("durationMs")?,if old=="running"{
"interrupted"}
else{
&old}
,optional(row,"errorCode"),optional(row,"tokenUsage")])?;
report.imported_logs+=count as u64;
if count==0{
report.skipped+=1;
}
}
}

if preferences{
let mut s=settings_from(&tx)?;
if let Some((default,fallback,confirm,limit,context,timeout))=legacy.query_row("SELECT defaultProvider,fallbackEnabled,confirmFallback,dailyLimit,contextChars,timeoutSeconds FROM AppSettings WHERE id='local'",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,bool>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?))).optional()?{
s.default_provider=default;
s.fallback_enabled=fallback;
s.confirm_fallback=confirm;
s.daily_limit=limit;
s.context_chars=context.max(17000)as usize;
s.timeout_seconds=timeout as u64;
}

let mut q=legacy.prepare("SELECT category,preferredProvider FROM RoutingPreference")?;
for row in q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?{
let(category,provider)=row?;
if crate::routing::categories().contains(&category.as_str())&&crate::security::provider(&provider).is_ok(){
s.rules.insert(category,provider);
}
}

let mut q=legacy.prepare("SELECT * FROM ProviderConfiguration")?;
let mut rows=q.query([])?;
while let Some(row)=rows.next()?{
let provider=text(row,"providerId")?;
if let Some(p)=s.providers.iter_mut().find(|p|p.provider_id==provider){
p.enabled=row.get("enabled")?;
p.daily_limit=row.get("dailyLimit")?;
tx.execute("UPDATE provider_settings SET last_verified_status='unverified',last_successful_at=? WHERE provider_id=?",params![timestamp(row,"lastSuccessfulAt").ok(),provider])?;
}
}

crate::security::settings(&s)?;
write_settings(&tx,&s)?;
}

if tx.prepare("PRAGMA foreign_key_check")?.query([])?.next()?.is_some()||tx.query_row("PRAGMA quick_check",[],|r|r.get::<_,String>(0))?!="ok"{
return Err(AppError::new("IMPORT_INTEGRITY","Imported records failed validation. No records were changed."));
}
journal_record(&journal,serde_json::json!({
"phase":"validated","at":now(),"imported":{
"conversations":report.imported_conversations,"messages":report.imported_messages,"executionLogs":report.imported_logs}
,"skipped":report.skipped}
),false)?;

tx.execute("INSERT INTO imports(fingerprint,imported_at,report) VALUES(?,?,?)",params![expected,now(),serde_json::to_string(&report)?])?;
let generation = active.session_generation.read().map_err(|_|super::unavailable())?;
if *generation!=active.generation()? {return Err(super::unavailable());}
tx.commit()?;
Ok(report)}
)();
match result{
Ok(mut report)=>{
if journal_record(&journal,serde_json::json!({
"phase":"committed","at":now(),"fingerprint":expected,"imported":{
"conversations":report.imported_conversations,"messages":report.imported_messages,"executionLogs":report.imported_logs}
,"skipped":report.skipped}
),false).is_err(){
report.warnings.push("Import committed, but its journal could not be finalized. The imports table and retained backups are the recovery record; do not repeat the import.".into());
}
Ok(report)}
,Err(error)=>{
let _=journal_record(&journal,serde_json::json!({
"phase":"rolled_back","at":now(),"code":error.code}
),false);
Err(error)}
}
}
).await
}

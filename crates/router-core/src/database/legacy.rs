use super::{settings_from, write_settings, Database};
use crate::core::{
    errors::{AppError, Result},
    models::{id, now},
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path};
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
    pub imported_conversations: u64,
    pub imported_messages: u64,
    pub imported_logs: u64,
    pub skipped: u64,
    pub source_backup: String,
    pub destination_backup: String,
    pub warnings: Vec<String>,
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
    if path.canonicalize()? == db.path.canonicalize()? {
        return Err(AppError::new(
            "IMPORT_PATH",
            "Choose the previous database, not the active database.",
        ));
    }
    let path = path.to_path_buf();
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
pub async fn import(
    db: &Database,
    path: &Path,
    expected: &str,
    preferences: bool,
) -> Result<ImportReport> {
    let p = preview(db, path).await?;
    if p.restore {
        return super::backup::restore(db, path, expected).await;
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
        .path
        .parent()
        .ok_or_else(|| AppError::new("IMPORT_PATH", "Missing application data directory."))?
        .join("backups");
    let expected = expected.to_owned();
    db.call(move|connection|{std::fs::create_dir_all(&backup_dir)?;let tag=id();let source_backup=backup_dir.join(format!("legacy-{tag}.db"));let destination_backup=backup_dir.join(format!("desktop-before-import-{tag}.db"));{let legacy=source(&path)?;legacy.execute("VACUUM INTO ?",[source_backup.to_string_lossy().as_ref()])?;}if fingerprint(&path)?!=expected{return Err(AppError::new("IMPORT_CHANGED","The source changed while creating its snapshot. Preview it again."));}connection.execute("VACUUM INTO ?",[destination_backup.to_string_lossy().as_ref()])?;let legacy=source(&source_backup)?;let mut report=ImportReport{source_backup:source_backup.to_string_lossy().into(),destination_backup:destination_backup.to_string_lossy().into(),warnings:p.warnings,..Default::default()};let tx=connection.transaction()?;
{let mut q=legacy.prepare("SELECT * FROM Conversation ORDER BY createdAt,id")?;let mut rows=q.query([])?;while let Some(row)=rows.next()?{let id=text(row,"id")?;let title=text(row,"title")?;if crate::security::id(&id).is_err()||title.chars().count()>1000{report.skipped+=1;continue;}let count=tx.execute("INSERT OR IGNORE INTO conversations(id,title,favorite,created_at,updated_at) VALUES(?,?,?,?,?)",params![id,title,row.get::<_,bool>("favorite")?,timestamp(row,"createdAt")?,timestamp(row,"updatedAt")?])?;report.imported_conversations+=count as u64;if count==0{report.skipped+=1;}}}
{let mut q=legacy.prepare("SELECT rowid AS legacy_order,* FROM Message ORDER BY createdAt,legacy_order")?;let mut rows=q.query([])?;let mut sequence=0i64;while let Some(row)=rows.next()?{sequence+=1;let mid=text(row,"id")?;let conversation=text(row,"conversationId")?;let role=text(row,"role")?;let content=text(row,"content")?;let parent:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?)",[&conversation],|r|r.get(0))?;if !parent||!["user","assistant"].contains(&role.as_str())||crate::security::id(&mid).is_err()||content.len()>2_000_000{report.skipped+=1;continue;}let old=text(row,"status")?;let status=if old=="running"{"error"}else{old.as_str()};let count=tx.execute("INSERT OR IGNORE INTO messages(id,conversation_id,role,content,provider_id,model_id,category,routing_reason,status,error_code,provider_conversation_id,created_at,sequence) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",params![mid,conversation,role,content,optional(row,"providerId"),optional(row,"modelId"),optional(row,"category"),optional(row,"routingReason"),status,optional(row,"errorCode"),optional(row,"providerConversationId"),timestamp(row,"createdAt")?,sequence])?;report.imported_messages+=count as u64;if count==0{report.skipped+=1;}}}
{let mut q=legacy.prepare("SELECT * FROM ExecutionLog ORDER BY startedAt,id")?;let mut rows=q.query([])?;while let Some(row)=rows.next()?{let mid=optional(row,"messageId");let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=?)",[&mid],|r|r.get(0))?;let ended=if !matches!(row.get_ref("endedAt")?,rusqlite::types::ValueRef::Null){Some(timestamp(row,"endedAt")?)}else{None};let old=text(row,"outcome")?;let count=tx.execute("INSERT OR IGNORE INTO execution_logs(id,message_id,provider,started_at,ended_at,duration_ms,outcome,error_code,token_usage) VALUES(?,?,?,?,?,?,?,?,?)",params![text(row,"id")?,if exists{mid}else{None},text(row,"provider")?,timestamp(row,"startedAt")?,ended,row.get::<_,Option<i64>>("durationMs")?,if old=="running"{"interrupted"}else{&old},optional(row,"errorCode"),optional(row,"tokenUsage")])?;report.imported_logs+=count as u64;if count==0{report.skipped+=1;}}}
if preferences{let mut s=settings_from(&tx)?;if let Some((default,fallback,confirm,limit,context,timeout))=legacy.query_row("SELECT defaultProvider,fallbackEnabled,confirmFallback,dailyLimit,contextChars,timeoutSeconds FROM AppSettings WHERE id='local'",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,bool>(1)?,r.get::<_,bool>(2)?,r.get::<_,i64>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?))).optional()?{s.default_provider=default;s.fallback_enabled=fallback;s.confirm_fallback=confirm;s.daily_limit=limit;s.context_chars=context.max(17000)as usize;s.timeout_seconds=timeout as u64;}
let mut q=legacy.prepare("SELECT category,preferredProvider FROM RoutingPreference")?;for row in q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?)))?{let(category,provider)=row?;if crate::routing::categories().contains(&category.as_str())&&crate::security::provider(&provider).is_ok(){s.rules.insert(category,provider);}}
let mut q=legacy.prepare("SELECT * FROM ProviderConfiguration")?;let mut rows=q.query([])?;while let Some(row)=rows.next()?{let provider=text(row,"providerId")?;if let Some(p)=s.providers.iter_mut().find(|p|p.provider_id==provider){p.enabled=row.get("enabled")?;p.daily_limit=row.get("dailyLimit")?;tx.execute("UPDATE provider_settings SET last_verified_status='unverified',last_successful_at=? WHERE provider_id=?",params![timestamp(row,"lastSuccessfulAt").ok(),provider])?;}}
crate::security::settings(&s)?;write_settings(&tx,&s)?;}
tx.execute("INSERT INTO imports(fingerprint,imported_at,report) VALUES(?,?,?)",params![expected,now(),serde_json::to_string(&report)?])?;tx.commit()?;Ok(report)}).await
}

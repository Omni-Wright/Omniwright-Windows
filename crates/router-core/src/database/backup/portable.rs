use super::{legacy, sanitize, AppError, Connection, Database, Result};
use crate::database::{check_owner_entry, designs};
use rusqlite::params;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::TempPath;

const PAYLOAD: &str =
    "CREATE TABLE portable_attachments(hash TEXT PRIMARY KEY, data BLOB NOT NULL) STRICT";
fn invalid() -> AppError {
    AppError::new("BACKUP_ATTACHMENT", "An attachment is missing, unsupported or damaged. Keep the original profile and choose a complete backup.")
}

fn file(root: &Path, hash: &str, bytes: i64, mime: &str) -> Result<PathBuf> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        || !(0..=16 * 1024 * 1024).contains(&bytes)
        || !matches!(
            mime,
            "text/plain" | "application/json" | "image/png" | "image/jpeg" | "application/pdf"
        )
    {
        return Err(invalid());
    }
    let dir = root.join("attachments");
    check_owner_entry(&dir)?;
    let path = dir.join(hash);
    check_owner_entry(&path)?;
    Ok(path)
}

fn read(path: &Path, hash: &str, size: i64) -> Result<Vec<u8>> {
    let meta = path.metadata().map_err(|_| invalid())?;
    if !meta.is_file() || meta.len() != size as u64 {
        return Err(invalid());
    }
    let bytes = std::fs::read(path)?;
    verify(&bytes, hash, size)?;
    Ok(bytes)
}

fn verify(data: &[u8], hash: &str, size: i64) -> Result<()> {
    if data.len() as i64 != size || format!("{:x}", Sha256::digest(data)) != hash {
        return Err(invalid());
    }
    Ok(())
}

fn rows(c: &Connection) -> Result<Vec<(String, i64, String)>> {
    let mut q = c.prepare("SELECT hash,bytes,mime FROM attachments ORDER BY hash")?;
    let rows = q
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

pub(super) fn inventory(c: &Connection) -> Result<serde_json::Value> {
    let mut projects = Vec::new();
    let mut q = c.prepare("SELECT id,document FROM design_projects ORDER BY id")?;
    let mut entries = q.query([])?;
    while let Some(row) = entries.next()? {
        let id: String = row.get(0)?;
        let document: String = row.get(1)?;
        let project = designs::project(c, &id)?;
        crate::design::validate(&project.document)?;
        designs::check_editor(&project.info.kind, &project.document)?;
        if project.revision < 0
            || !project.document.is_object()
            || !matches!(
                project.info.kind.as_str(),
                "app"
                    | "website"
                    | "ui-ux"
                    | "pixel-graphics"
                    | "vector-graphics"
                    | "images"
                    | "video"
            )
        {
            return Err(AppError::new(
                "BACKUP_PROJECT",
                "A saved project could not be reopened. Check the original before restoring.",
            ));
        }
        let archive = match project.document.get("studio") {
            Some(studio) => {
                use base64::Engine as _;
                let engine = studio["engine"].as_str().unwrap_or("ui-ux");
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(studio["data"].as_str().ok_or_else(invalid)?)
                    .map_err(|_| invalid())?;
                Some(serde_json::json!({
                    "engine":engine,
                    "format":if engine=="ui-ux" {"zip"} else {"PRGRAPHICS1"},
                    "bytes":bytes.len(),
                    "sha256":format!("{:x}",Sha256::digest(&bytes)),
                    "mediaRelinkMayBeRequired":engine=="video"
                }))
            }
            None => None,
        };
        projects.push(
            serde_json::json!({"id":id,"kind":project.info.kind,"revision":project.revision,
            "documentVersion":project.document["version"],"archive":archive,
            "digest": format!("{:x}",Sha256::digest(document.as_bytes()))}),
        );
    }
    let counts = c.query_row("SELECT (SELECT count(*) FROM conversations), (SELECT count(*) FROM messages), (SELECT count(*) FROM execution_logs), (SELECT count(*) FROM message_images)",[],|r|Ok(serde_json::json!({
        "conversations":r.get::<_,i64>(0)?,"messages":r.get::<_,i64>(1)?,"logs":r.get::<_,i64>(2)?,"images":r.get::<_,i64>(3)?
    })))?;
    let attachments = rows(c)?;
    let mut local_references = Vec::new();
    let mut references = c.prepare(
        "SELECT p.id,s.value FROM agent_projects p
         JOIN application_settings s ON s.id='restore-code-root:v1:'||p.id
         WHERE p.workspace='code' ORDER BY p.id",
    )?;
    for entry in references.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })? {
        let (project, root) = entry?;
        let reference = Sha256::digest(serde_json::to_vec(&[&project, &root])?);
        local_references.push(serde_json::json!({
            "project": project,
            "referenceDigest": format!("{reference:x}"),
            "kind": "code-project",
            "requiresLocalApproval": true
        }));
    }
    let mut counts = counts;
    counts["projects"] = projects.len().into();
    counts["attachments"] = attachments.len().into();
    counts["localReferences"] = local_references.len().into();
    let schema: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    Ok(
        serde_json::json!({"counts":counts,"projects":projects,"attachments":attachments,
        "localReferences":local_references,"preparedSchemaVersion":schema,"hostVersion":env!("CARGO_PKG_VERSION"),
        "externalMediaIncluded":false}),
    )
}

fn pack(c: &Connection, root: &Path) -> Result<()> {
    let entries = rows(c)?;
    if entries.is_empty() {
        return Ok(());
    }
    c.execute(PAYLOAD, [])?;
    for (hash, size, mime) in entries {
        // A database path is never authority to read a file. Derive it from the current owner.
        let bytes = read(&file(root, &hash, size, &mime)?, &hash, size)?;
        c.execute(
            "INSERT INTO portable_attachments VALUES(?,?)",
            params![hash, bytes],
        )?;
        c.execute(
            "UPDATE attachments SET path=? WHERE hash=?",
            params![format!("attachments/{hash}"), hash],
        )?;
    }
    Ok(())
}

pub async fn export(db: &Database, destination: &Path) -> Result<()> {
    let owner = db.pin()?;
    let root = owner.path()?.parent().ok_or_else(invalid)?.to_owned();
    let destination = destination.to_owned();
    let generation = owner.generation()?;
    if !owner.has_access() {
        return Err(crate::database::unavailable());
    }
    owner
        .clone()
        .call(move |c| {
            let parent = destination.parent().ok_or_else(invalid)?.canonicalize()?;
            if let Some(profile) = &owner.profile {
                if parent.starts_with(profile.join("owners").canonicalize()?) {
                    return Err(AppError::new(
                        "BACKUP_PATH",
                        "Choose a folder outside private account storage.",
                    ));
                }
            }
            if destination.try_exists()? {
                return Err(AppError::new("BACKUP_EXISTS", "Choose a new backup file."));
            }
            // Raw bytes stay in the owner's private directory. Repack after scrubbing
            // so free pages and the temporary journal never reach the chosen folder.
            let work = tempfile::tempdir_in(&root)?;
            let raw = work.path().join("snapshot.db");
            c.execute("VACUUM INTO ?", [raw.to_string_lossy().as_ref()])?;
            let mut snapshot = Connection::open(&raw)?;
            snapshot.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
            let tx = snapshot.transaction()?;
            sanitize(&tx, 0)?;
            pack(&tx, &root)?;
            inventory(&tx)?;
            tx.commit()?;
            let output = tempfile::Builder::new()
                .suffix(".db")
                .tempfile_in(&parent)?
                .into_temp_path();
            snapshot.execute("VACUUM INTO ?", [output.to_string_lossy().as_ref()])?;
            let check = legacy::source(&output)?;
            if check.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? != "ok"
                || check.prepare("PRAGMA foreign_key_check")?.exists([])?
            {
                return Err(AppError::new(
                    "BACKUP_INTEGRITY",
                    "The export failed validation. No backup was published.",
                ));
            }
            drop(check);
            let active = owner
                .session_generation
                .read()
                .map_err(|_| crate::database::unavailable())?;
            if *active != generation || !owner.is_open() || !owner.has_access() {
                return Err(crate::database::unavailable());
            }
            output.persist_noclobber(destination).map_err(|e| e.error)?;
            Ok(())
        })
        .await
}

// The SQLite backup can roll back on process exit even after files have been
// published. Keep a locked list of *new* content hashes across this interval.
fn pending_path(db: &Path) -> PathBuf {
    let mut name = db.as_os_str().to_owned();
    name.push(".restore-pending");
    name.into()
}

const MAX_PENDING: u64 = 16 * 1024 * 1024;

fn lock_marker(handle: &std::fs::File) -> Result<()> {
    handle.try_lock().map_err(|_| {
        AppError::new(
            "RESTORE_BUSY",
            "Another process is restoring this workspace. Wait for it to finish and reopen.",
        )
    })
}

pub(crate) fn recover_pending(c: &Connection, db: &Path) -> Result<()> {
    let marker = pending_path(db);
    check_owner_entry(&marker)?;
    if !marker.try_exists()? {
        return Ok(());
    }
    let root = db.parent().ok_or_else(invalid)?;
    let mut handle = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(&marker)?;
    lock_marker(&handle)?;
    let mut manifest = Vec::new();
    (&mut handle)
        .take(MAX_PENDING + 1)
        .read_to_end(&mut manifest)?;
    if manifest.len() as u64 > MAX_PENDING {
        return Err(invalid());
    }
    let items: Vec<(String, i64, String)> =
        serde_json::from_slice(&manifest).map_err(|_| invalid())?;
    let mut referenced = c.prepare("SELECT 1 FROM attachments WHERE hash=?")?;
    let mut orphaned = Vec::new();
    for (hash, size, mime) in items {
        // Never accept paths from the journal or the imported database.
        let target = file(root, &hash, size, &mime)?;
        if referenced.exists([&hash])? || !target.try_exists()? {
            continue;
        }
        read(&target, &hash, size)?;
        orphaned.push((target, hash));
    }
    if !orphaned.is_empty() {
        // Retain interrupted payloads separately for recovery. Never delete a
        // user's file, or overwrite a backup with the same content hash.
        let backups = root.join("backups");
        check_owner_entry(&backups)?;
        std::fs::create_dir_all(&backups)?;
        let recovered = tempfile::Builder::new()
            .prefix("interrupted-attachments-")
            .tempdir_in(&backups)?
            .keep();
        for (target, hash) in orphaned {
            std::fs::rename(target, recovered.join(hash))?;
        }
    }
    drop(handle);
    std::fs::remove_file(marker)?;
    Ok(())
}

// Keep all new files temporary until the database and every payload have passed validation.
#[derive(Default)]
pub(super) struct Files {
    pending: Vec<(TempPath, PathBuf)>,
    created: Vec<PathBuf>,
    manifest: Vec<(String, i64, String)>,
    marker: Option<(std::fs::File, PathBuf)>,
}
impl Files {
    pub(super) fn stage(
        c: &Connection,
        root: &Path,
        legacy_root: Option<&Path>,
        scratch: &Path,
    ) -> Result<Self> {
        let mut files = Self::default();
        let packed = c.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='portable_attachments' AND sql=?")?.exists([PAYLOAD])?;
        let entries = rows(c)?;
        if packed
            && c.query_row("SELECT count(*) FROM portable_attachments", [], |r| {
                r.get::<_, i64>(0)
            })? != entries.len() as i64
        {
            return Err(invalid());
        }
        for (hash, size, mime) in entries {
            let target = file(root, &hash, size, &mime)?;
            let data = if packed {
                let bytes: Vec<u8> = c
                    .query_row(
                        "SELECT data FROM portable_attachments WHERE hash=? AND length(data)=?",
                        params![hash, size],
                        |r| r.get(0),
                    )
                    .map_err(|_| invalid())?;
                verify(&bytes, &hash, size)?;
                Some(bytes)
            } else if let Some(previous) = legacy_root {
                Some(read(&file(previous, &hash, size, &mime)?, &hash, size)?)
            } else {
                None
            };
            if target.try_exists()? {
                read(&target, &hash, size)?;
            } else {
                let data = data.ok_or_else(invalid)?;
                let directory = target.parent().ok_or_else(invalid)?;
                std::fs::create_dir_all(directory)?;
                let mut temp = tempfile::NamedTempFile::new_in(scratch)?;
                temp.write_all(&data)?;
                temp.as_file().sync_all()?;
                files.manifest.push((hash.clone(), size, mime));
                files.pending.push((temp.into_temp_path(), target.clone()));
            }
            c.execute(
                "UPDATE attachments SET path=? WHERE hash=?",
                params![target.to_string_lossy(), hash],
            )?;
        }
        if packed {
            c.execute("DROP TABLE portable_attachments", [])?;
        }
        Ok(files)
    }
    pub(super) fn publish(&mut self, db: &Path) -> Result<()> {
        if self.pending.is_empty() {
            return Ok(());
        }
        let marker = pending_path(db);
        let mut temp = tempfile::NamedTempFile::new_in(db.parent().ok_or_else(invalid)?)?;
        serde_json::to_writer(&mut temp, &self.manifest).map_err(|_| invalid())?;
        if temp.as_file().metadata()?.len() > MAX_PENDING {
            return Err(invalid());
        }
        temp.as_file().sync_all()?;
        lock_marker(temp.as_file())?;
        let handle = temp.persist_noclobber(&marker).map_err(|e| e.error)?;
        self.marker = Some((handle, marker));
        for (temp, path) in self.pending.drain(..) {
            temp.persist_noclobber(&path).map_err(|e| e.error)?;
            self.created.push(path);
        }
        Ok(())
    }
    pub(super) fn committed(&mut self) {
        self.created.clear();
    }
}
impl Drop for Files {
    fn drop(&mut self) {
        let mut cleaned = true;
        for path in &self.created {
            cleaned &= std::fs::remove_file(path).is_ok();
        }
        if let Some((handle, path)) = self.marker.take() {
            drop(handle);
            if cleaned {
                let _ = std::fs::remove_file(path);
            }
        }
    }
}

use super::Database;
use crate::core::errors::{AppError, Result};
use sha2::{Digest, Sha256};
use std::io::Write;
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub hash: String,
    pub bytes: usize,
    pub mime: String,
}
pub async fn store(db: &Database, bytes: Vec<u8>, mime: &str) -> Result<Attachment> {
    if bytes.len() > 16 * 1024 * 1024 {
        return Err(AppError::new(
            "ATTACHMENT_LIMIT",
            "Attachments are limited to 16 MiB.",
        ));
    }
    if ![
        "text/plain",
        "application/json",
        "image/png",
        "image/jpeg",
        "application/pdf",
    ]
    .contains(&mime)
    {
        return Err(AppError::new(
            "ATTACHMENT_TYPE",
            "This attachment type is unsupported.",
        ));
    }
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let mime = mime.to_owned();
    let directory = db
        .path()?
        .parent()
        .ok_or_else(|| AppError::new("ATTACHMENT_PATH", "Application data path unavailable."))?
        .join("attachments");
    db.call(move |c| {
        std::fs::create_dir_all(&directory)?;
        let path = directory.join(&hash);
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
        {
            Ok(mut file) => {
                file.write_all(&bytes)?;
                file.sync_all()?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                if std::fs::metadata(&path)?.len() != bytes.len() as u64
                    || format!("{:x}", Sha256::digest(std::fs::read(&path)?)) != hash
                {
                    return Err(AppError::new(
                        "ATTACHMENT_INTEGRITY",
                        "Stored attachment size does not match its hash.",
                    ));
                }
            }
            Err(error) => return Err(error.into()),
        }
        c.execute(
            "INSERT OR IGNORE INTO attachments(hash,path,bytes,mime) VALUES(?,?,?,?)",
            rusqlite::params![hash, path.to_string_lossy(), bytes.len() as i64, mime],
        )?;
        Ok(Attachment {
            hash,
            bytes: bytes.len(),
            mime,
        })
    })
    .await
}

use super::errors::{AppError, Result};
use crate::database::Database;
use rusqlite::{Connection, OptionalExtension};

fn key(connection: &Connection, key: &str) -> Result<String> {
    if let Some(id) = key.strip_prefix("conversation/") {
        crate::security::id(id)?;
        if !connection.query_row(
            "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?)",
            [id],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(AppError::new(
                "NOT_FOUND",
                "The draft conversation is not in this account.",
            ));
        }
    } else if !matches!(
        key,
        "new/home"
            | "new/code"
            | "new/code/brief"
            | "new/design/ui-ux"
            | "new/design/images"
            | "new/design/video"
    ) {
        return Err(AppError::new(
            "DRAFT_SCOPE",
            "Choose a current chat workspace.",
        ));
    }
    Ok(format!("chat-draft:v1:{key}"))
}
pub async fn read(db: &Database, id: &str) -> Result<Option<String>> {
    let id = id.to_owned();
    db.call(move |c| {
        let key = key(c, &id)?;
        Ok(c.query_row(
            "SELECT value FROM application_settings WHERE id=?",
            [key],
            |r| r.get(0),
        )
        .optional()?)
    })
    .await
}
pub async fn save(db: &Database, id: &str, text: String) -> Result<()> {
    let limit = if id.starts_with("new/design/") || id == "new/code/brief" {
        64000
    } else {
        16000
    };
    if text.chars().count() > limit || text.contains('\0') {
        return Err(AppError::new(
            "DRAFT_LIMIT",
            &format!("Keep this draft under {limit} characters without null characters."),
        ));
    }
    let id = id.to_owned();
    db.call(move|c|{let key=key(c,&id)?;if text.is_empty(){c.execute("DELETE FROM application_settings WHERE id=?",[key])?;}else{c.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",[key,text])?;}Ok(())}).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn text_drafts_stay_with_their_owner_and_survive_reopen_without_sending() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open_desktop(root.path()).await.unwrap();
        save(&db, "new/home", "Guest unsent prompt".into())
            .await
            .unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert_eq!(read(&db, "new/home").await.unwrap(), None);
        save(&db, "new/home", "A private draft".into())
            .await
            .unwrap();
        let chat = db.create_conversation(Some("A saved chat")).await.unwrap();
        let key = format!("conversation/{}", chat.id);
        save(&db, &key, "A follow-up".into()).await.unwrap();
        db.switch_owner(Some("B"), u64::MAX).await.unwrap();
        assert_eq!(read(&db, "new/home").await.unwrap(), None);
        assert!(read(&db, &key).await.is_err());
        db.switch_owner(None, 0).await.unwrap();
        assert_eq!(
            read(&db, "new/home").await.unwrap().as_deref(),
            Some("Guest unsent prompt")
        );
        db.close().await;
        let db = Database::open_desktop(root.path()).await.unwrap();
        db.switch_owner(Some("A"), u64::MAX).await.unwrap();
        assert_eq!(
            read(&db, &key).await.unwrap().as_deref(),
            Some("A follow-up")
        );
        assert!(db.detail(&chat.id).await.unwrap().messages.is_empty());
        db.delete_conversation(&chat.id).await.unwrap();
        assert_eq!(db.call(|c|Ok(c.query_row("SELECT count(*) FROM application_settings WHERE id LIKE 'chat-draft:v1:conversation/%'",[],|r|r.get::<_,i64>(0))?)).await.unwrap(),0);
        assert!(save(&db, "../../other", "no".into()).await.is_err());
        assert!(save(&db, "new/home", "x".repeat(16001)).await.is_err());
        db.close().await;
    }
}

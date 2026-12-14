//! Validated image inputs, durable message ownership and provider-local image delivery.
use super::{
    errors::{AppError, Result},
    models::{id, Message},
};
use crate::database::Database;
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    future::Future,
    path::{Path, PathBuf},
    sync::Arc,
};
#[derive(Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ImageAttachment {
    pub name: String,
    pub mime: String,
    pub data: String,
}
impl std::fmt::Debug for ImageAttachment {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ImageAttachment")
            .field("name", &self.name)
            .field("mime", &self.mime)
            .field("encoded_bytes", &self.data.len())
            .finish()
    }
}
fn fail(message: &str) -> AppError {
    AppError::new("IMAGE_ATTACHMENT", message)
}
fn bytes(image: &ImageAttachment) -> Result<Vec<u8>> {
    if image.name.is_empty()
        || image.name.chars().count() > 200
        || image.name.chars().any(char::is_control)
        || image.name.contains(['/', '\\'])
        || image.data.len() > 6_700_000
    {
        return Err(fail(
            "Choose a PNG, JPEG or WebP image up to 5 MB with a valid file name.",
        ));
    }
    let data = STANDARD
        .decode(&image.data)
        .map_err(|_| fail("The image encoding is invalid."))?;
    if data.len() > 5_000_000 {
        return Err(fail("Images must be 5 MB or smaller."));
    }
    let kind = imagesize::image_type(&data)
        .map_err(|_| fail("The attachment is not a supported image."))?;
    let mime = match kind {
        imagesize::ImageType::Png => "image/png",
        imagesize::ImageType::Jpeg => "image/jpeg",
        imagesize::ImageType::Webp => "image/webp",
        _ => return Err(fail("Use PNG, JPEG or WebP images.")),
    };
    if image.mime != mime {
        return Err(fail("The image MIME type does not match its contents."));
    }
    let size = imagesize::blob_size(&data).map_err(|_| fail("The image header is invalid."))?;
    if size.width == 0
        || size.height == 0
        || size.width > 16384
        || size.height > 16384
        || size.width.saturating_mul(size.height) > 64_000_000
    {
        return Err(fail(
            "Use an image under 64 megapixels and 16,384 pixels per side.",
        ));
    }
    Ok(data)
}
pub fn validate(images: &[ImageAttachment]) -> Result<()> {
    if images.len() > 3 {
        return Err(fail("Attach up to three images per message."));
    }
    for image in images {
        bytes(image)?;
    }
    Ok(())
}
pub fn marker(images: &[ImageAttachment]) -> String {
    images
        .iter()
        .map(|image| format!("\n[Image attachment: {}]", image.name))
        .collect()
}
pub async fn save(db: &Database, message: &Message, images: &[ImageAttachment]) -> Result<()> {
    validate(images)?;
    if images.is_empty() {
        return Ok(());
    }
    let owner = message.conversation_id.clone();
    let message = message.id.clone();
    let images = images.to_vec();
    db.call(move|c|{let tx=c.transaction()?;let valid:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND role='user')",params![message,owner],|r|r.get(0))?;if !valid{return Err(fail("Images must belong to this session's user message."));}
 for(ordinal,image)in images.iter().enumerate(){tx.execute("INSERT INTO message_images(message_id,ordinal,name,mime,data) VALUES(?,?,?,?,?)",params![message,ordinal as i64,image.name,image.mime,image.data])?;}tx.commit()?;Ok(())}).await
}
pub async fn for_message(
    db: &Database,
    owner: &str,
    message: &str,
) -> Result<Vec<ImageAttachment>> {
    crate::security::id(owner)?;
    crate::security::id(message)?;
    let owner = owner.to_owned();
    let message = message.to_owned();
    db.call(move|c|{let mut q=c.prepare("SELECT i.name,i.mime,i.data FROM message_images i JOIN messages m ON m.id=i.message_id WHERE m.conversation_id=? AND m.id=? AND m.role='user' ORDER BY i.ordinal LIMIT 3")?;let result=q.query_map(params![owner,message],|r|Ok(ImageAttachment{name:r.get(0)?,mime:r.get(1)?,data:r.get(2)?}))?.collect::<std::result::Result<Vec<_>,_>>()?;Ok(result)}).await
}
pub async fn recent(db: &Database, owner: &str, through: i64) -> Result<Vec<ImageAttachment>> {
    let owner = owner.to_owned();
    let images=db.call(move|c|{let mut q=c.prepare("SELECT name,mime,data FROM message_images WHERE message_id=(SELECT m.id FROM messages m WHERE m.conversation_id=? AND m.role='user' AND m.sequence<=? AND EXISTS(SELECT 1 FROM message_images i WHERE i.message_id=m.id) ORDER BY m.sequence DESC LIMIT 1) ORDER BY ordinal LIMIT 3")?;let result=q.query_map(params![owner,through],|r|Ok(ImageAttachment{name:r.get(0)?,mime:r.get(1)?,data:r.get(2)?}))?.collect::<std::result::Result<Vec<_>,_>>()?;Ok(result)}).await?;
    validate(&images)?;
    Ok(images)
}
pub fn estimated_tokens(images: &[ImageAttachment]) -> usize {
    images
        .iter()
        .map(|image| {
            let size = bytes(image)
                .ok()
                .and_then(|data| imagesize::blob_size(&data).ok());
            size.map(|s| {
                s.width
                    .div_ceil(512)
                    .saturating_mul(s.height.div_ceil(512))
                    .saturating_mul(170)
                    + 85
            })
            .unwrap_or(8192)
        })
        .sum()
}
tokio::task_local! {static IMAGES:Arc<Vec<ImageAttachment>>;}
pub async fn within<T>(images: Arc<Vec<ImageAttachment>>, future: impl Future<Output = T>) -> T {
    IMAGES.scope(images, future).await
}
pub fn current() -> Arc<Vec<ImageAttachment>> {
    IMAGES.try_with(Arc::clone).unwrap_or_default()
}
pub async fn materialize(directory: &Path) -> Result<Vec<PathBuf>> {
    let mut paths = vec![];
    for image in current().iter() {
        let extension = match image.mime.as_str() {
            "image/png" => "png",
            "image/jpeg" => "jpg",
            _ => "webp",
        };
        let path = directory.join(format!("omniwright-image-{}.{}", id(), extension));
        tokio::fs::write(&path, bytes(image)?).await?;
        paths.push(path);
    }
    Ok(paths)
}
pub fn acp_prompt(text: &str) -> Vec<Value> {
    let mut content = vec![json!({"type":"text","text":text})];
    for image in current().iter() {
        content.push(json!({"type":"image","mimeType":image.mime,"data":image.data}));
    }
    content
}
pub fn claude_prompt(text: &str) -> Option<String> {
    let images = current();
    if images.is_empty() {
        return None;
    }
    let mut content = vec![json!({"type":"text","text":text})];
    for image in images.iter() {
        content.push(json!({"type":"image","source":{"type":"base64","media_type":image.mime,"data":image.data}}));
    }
    Some(format!(
        "{}\n",
        json!({"type":"user","session_id":"","message":{"role":"user","content":content},"parent_tool_use_id":null})
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    pub fn image() -> ImageAttachment {
        ImageAttachment{name:"sample.png".into(),mime:"image/png".into(),data:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a18kAAAAASUVORK5CYII=".into()}
    }
    #[test]
    fn validation_rejects_spoofed_formats_paths_and_oversized_batches() {
        let value = image();
        validate(std::slice::from_ref(&value)).unwrap();
        let mut wrong = value.clone();
        wrong.mime = "image/jpeg".into();
        assert!(validate(&[wrong]).is_err());
        let mut wrong = value.clone();
        wrong.name = "../outside.png".into();
        assert!(validate(&[wrong]).is_err());
        assert!(validate(&[value.clone(), value.clone(), value.clone(), value]).is_err());
    }
    #[tokio::test]
    async fn images_are_owned_persisted_and_delivered_as_images_in_fresh_provider_scopes() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("state.db")).await.unwrap();
        let first = db.create_conversation(None).await.unwrap();
        let other = db.create_conversation(None).await.unwrap();
        let message = db
            .append(&first.id, "user", "inspect image", "complete")
            .await
            .unwrap();
        save(&db, &message, &[image()]).await.unwrap();
        assert!(for_message(&db, &other.id, &message.id)
            .await
            .unwrap()
            .is_empty());
        let loaded = recent(&db, &first.id, message.sequence).await.unwrap();
        assert_eq!(loaded.len(), 1);
        assert!(recent(&db, &first.id, message.sequence - 1)
            .await
            .unwrap()
            .is_empty());
        let directory = tempfile::tempdir().unwrap();
        within(Arc::new(loaded), async {
            let files = materialize(directory.path()).await.unwrap();
            assert_eq!(files.len(), 1);
            assert!(files[0].starts_with(directory.path()));
            assert!(std::fs::read(&files[0]).unwrap().starts_with(b"\x89PNG"));
            let acp = acp_prompt("Inspect");
            assert_eq!(acp[1]["type"], "image");
            let claude: Value = serde_json::from_str(&claude_prompt("Inspect").unwrap()).unwrap();
            assert_eq!(
                claude["message"]["content"][1]["source"]["media_type"],
                "image/png"
            );
        })
        .await;
        assert!(current().is_empty());
        db.delete_conversation(&first.id).await.unwrap();
        assert!(for_message(&db, &first.id, &message.id)
            .await
            .unwrap()
            .is_empty());
    }
}

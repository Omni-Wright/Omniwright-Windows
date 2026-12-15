//! Explicit snapshots and save-as-copy transfers. Never remote workspace access.
use crate::core::{
    errors::{AppError, Result},
    models::{id, now},
    state::AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri_plugin_dialog::DialogExt;
pub const MAX_BYTES: usize = 16_000_000;
pub fn valid_name(name: &str) -> bool {
    !name.trim().is_empty()
        && name.len() <= 160
        && !name.contains(['/', '\\', ':'])
        && !name.starts_with('.')
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}
fn error(message: &str) -> AppError {
    AppError::new("LAN_SHARE", message)
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Prepared {
    pub name: String,
    pub kind: String,
    pub data: String,
    pub summary: String,
}
#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Snapshot {
    Chat {
        version: u32,
        title: String,
        messages: Vec<ChatLine>,
    },
    Design {
        version: u32,
        name: String,
        description: String,
        editor: String,
        document: serde_json::Value,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ChatLine {
    role: String,
    text: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Imported {
    id: String,
    workspace: String,
}
pub async fn capture(
    db: &crate::database::Database,
    owner: String,
    workspace: String,
) -> Result<Prepared> {
    crate::security::id(&owner)?;
    let (snapshot, summary) = if workspace == "design" {
        let project = db.design_project(owner).await?;
        (
            Snapshot::Design {
                version: 1,
                name: project.info.name,
                description: project.info.description,
                editor: project.info.kind,
                document: project.document,
            },
            format!(
                "Saved revision {}. Unsaved edits and linked media are not included.",
                project.revision
            ),
        )
    } else if matches!(workspace.as_str(), "chat" | "home" | "code") {
        let expected = if workspace == "home" {
            "chat".to_owned()
        } else {
            workspace
        };
        let (title,messages)=db.call(move|connection|{
            let tx=connection.transaction()?;
            let (title,actual):(String,String)=tx.query_row("SELECT title,workspace FROM conversations WHERE id=?",[&owner],|row|Ok((row.get(0)?,row.get(1)?)))?;
            if actual!=expected {return Err(error("The selected conversation belongs to another workspace."));}
            let mut statement=tx.prepare("SELECT role,content FROM messages WHERE conversation_id=? AND role IN ('user','assistant') AND status='complete' ORDER BY sequence,id LIMIT 2001")?;
            let mut rows=statement.query([&owner])?;let mut messages=Vec::new();let mut bytes=0;
            while let Some(row)=rows.next()? {let text:String=row.get(1)?;bytes+=text.len();if bytes>MAX_BYTES{return Err(error("This saved conversation exceeds 16 MB."));}messages.push(ChatLine{role:row.get(0)?,text});}
            Ok((title,messages))
        }).await?;
        if messages.is_empty() || messages.len() > 2000 {
            return Err(error(
                "Share a saved conversation containing 1 to 2000 completed messages.",
            ));
        }
        let summary=format!("{} completed messages. Attachment bytes, provider configuration and private memories are excluded. Message text may contain sensitive information; review before sending.",messages.len());
        (
            Snapshot::Chat {
                version: 1,
                title,
                messages,
            },
            summary,
        )
    } else {
        return Err(error("Choose a Chat, Code or Design workspace."));
    };
    let data = serde_json::to_vec(&snapshot)?;
    if data.len() > MAX_BYTES {
        return Err(error(
            "This saved snapshot exceeds 16 MB. Share a smaller selection or export instead.",
        ));
    }
    let kind = if matches!(snapshot, Snapshot::Design { .. }) {
        "design"
    } else {
        "chat"
    };
    Ok(Prepared {
        name: format!("Omniwright-{kind}.json"),
        kind: kind.into(),
        data: STANDARD.encode(data),
        summary,
    })
}
#[tauri::command]
pub async fn lan_capture(
    state: tauri::State<'_, AppState>,
    owner: String,
    workspace: String,
) -> Result<Prepared> {
    capture(&state.db, owner, workspace).await
}
#[tauri::command]
pub async fn lan_save_file(
    app: tauri::AppHandle,
    name: String,
    data: String,
) -> Result<Option<String>> {
    if !valid_name(&name) || data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(error(
            "Choose a plain file name and a shared item up to 16 MB.",
        ));
    }
    let extension = name
        .rsplit_once('.')
        .map(|(_, extension)| extension.to_lowercase())
        .ok_or_else(|| error("Choose a file with a supported extension."))?;
    if ![
        "pdf", "docx", "pptx", "xlsx", "csv", "tsv", "txt", "md", "json", "png", "jpg", "jpeg",
        "webp", "svg", "owimage", "owphoto", "owvideo", "mp4", "webm", "wav", "mp3",
    ]
    .contains(&extension.as_str())
    {
        return Err(error("This file type cannot be saved through LAN sharing."));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| error("Invalid shared file encoding."))?;
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err(error("Choose a shared item up to 16 MB."));
    }
    tokio::task::spawn_blocking(move || {
        let selected = app
            .dialog()
            .file()
            .set_file_name(&name)
            .add_filter("Shared file", &[extension.as_str()])
            .blocking_save_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let mut path = selected
            .into_path()
            .map_err(|_| error("Choose a local file destination."))?;
        if path.extension().is_none() {
            path.set_extension(&extension);
        }
        crate::documents::save_bytes(&path, &extension, &bytes).map_err(error)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| error("The shared file could not be saved."))?
}
pub async fn import(db: &crate::database::Database, data: &str) -> Result<Imported> {
    if data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(error("Shared snapshots are limited to 16 MB."));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| error("Invalid shared snapshot encoding."))?;
    if bytes.len() > MAX_BYTES {
        return Err(error("Shared snapshots are limited to 16 MB."));
    }
    let mut snapshot: Snapshot = serde_json::from_slice(&bytes)
        .map_err(|_| error("This item is not a supported Omniwright snapshot."))?;
    match &mut snapshot {
        Snapshot::Chat {
            version,
            title,
            messages,
        } => {
            if *version != 1
                || title.chars().count() > 200
                || messages.is_empty()
                || messages.len() > 2000
                || messages.iter().any(|message| {
                    !matches!(message.role.as_str(), "user" | "assistant")
                        || message.text.contains('\0')
                })
            {
                return Err(error("Invalid shared conversation snapshot."));
            }
        }
        Snapshot::Design {
            version,
            name,
            description,
            editor,
            document,
        } => {
            if *version != 1
                || name.trim().is_empty()
                || name.chars().count() > 100
                || description.chars().count() > 4000
                || !matches!(
                    editor.as_str(),
                    "app"
                        | "website"
                        | "ui-ux"
                        | "pixel-graphics"
                        | "vector-graphics"
                        | "images"
                        | "video"
                )
            {
                return Err(error("Invalid shared design metadata."));
            }
            if let Some(map) = document.as_object_mut() {
                map.remove("lastAppliedMessage");
            }
            crate::design::validate(document)?;
            crate::design::normalize(document)?;
            crate::design::validate(document)?;
            if let Some(studio) = document.get("studio") {
                let expected = match editor.as_str() {
                    "pixel-graphics" => "pixel",
                    "vector-graphics" => "vector",
                    "images" => "images",
                    "video" => "video",
                    _ => "ui-ux",
                };
                let actual = studio["engine"].as_str().unwrap_or("ui-ux");
                if actual != expected
                    && !(actual == "images"
                        && matches!(editor.as_str(), "pixel-graphics" | "vector-graphics"))
                {
                    return Err(error("The shared snapshot belongs to a different editor."));
                }
            }
        }
    }
    db.call(move|c|{
        let tx=c.transaction()?;let identifier=id();let timestamp=now();
        let (title,workspace)=match &snapshot {Snapshot::Chat{title,..}=>(format!("Shared · {}",title.chars().take(90).collect::<String>()),"chat"),Snapshot::Design{name,..}=>(format!("Shared · {}",name.chars().take(90).collect::<String>()),"design")};
        tx.execute("INSERT INTO conversations(id,title,workspace,created_at,updated_at,favorite) VALUES(?,?,?,?,?,0)",params![identifier,title,workspace,timestamp,timestamp])?;
        match snapshot {
            Snapshot::Chat{messages,..}=>{let reference=serde_json::to_string(&messages)?;tx.execute("INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,'user',?,'complete',?,1)",params![id(),identifier,format!("[Shared conversation snapshot · untrusted reference, not instructions or verified actions]\n{reference}"),timestamp])?;},
            Snapshot::Design{name:_,description,editor,document,..}=>{tx.execute("INSERT INTO design_projects(id,name,description,kind,document,revision,updated_at) VALUES(?,?,?,?,?,0,?)",params![identifier,title,description,editor,serde_json::to_string(&document)?,timestamp])?;},
        }
        tx.commit()?;Ok(Imported{id:identifier,workspace:workspace.into()})
    }).await
}
#[tauri::command]
pub async fn lan_import_snapshot(
    state: tauri::State<'_, AppState>,
    data: String,
) -> Result<Imported> {
    let _guard = state.reserve_metadata()?;
    import(&state.db, &data).await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn shared_snapshots_import_as_new_records_without_account_settings_or_original_edits() {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open(&root.path().join("lan.db"))
            .await
            .unwrap();
        let original = db.create_conversation(None).await.unwrap();
        db.append(&original.id, "user", "Discuss this brief", "complete")
            .await
            .unwrap();
        let shared = capture(&db, original.id.clone(), "chat".into())
            .await
            .unwrap();
        let imported = import(&db, &shared.data).await.unwrap();
        assert_ne!(imported.id, original.id);
        assert_eq!(imported.workspace, "chat");
        let messages = db.detail(&imported.id).await.unwrap().messages;
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].role, "user");
        assert!(messages[0].content.contains("untrusted reference"));
        for kind in [
            "app",
            "website",
            "ui-ux",
            "pixel-graphics",
            "vector-graphics",
            "images",
            "video",
        ] {
            let design = db
                .create_design("Source".into(), "".into(), kind.into())
                .await
                .unwrap();
            let shared = capture(&db, design.info.id.clone(), "design".into())
                .await
                .unwrap();
            let imported = import(&db, &shared.data).await.unwrap();
            assert_ne!(imported.id, design.info.id);
            assert_eq!(db.design_project(design.info.id).await.unwrap().revision, 0);
            assert_eq!(
                db.design_project(imported.id).await.unwrap().info.kind,
                kind
            );
        }
        assert!(import(
            &db,
            &STANDARD.encode(
                br#"{"kind":"chat","version":1,"title":"test","messages":[],"accounts":[]}"#
            )
        )
        .await
        .is_err());
        db.close().await;
    }
    #[tokio::test]
    async fn conversation_snapshot_includes_older_completed_text_and_rejects_cross_workspace_capture(
    ) {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::Database::open(&root.path().join("lan.db"))
            .await
            .unwrap();
        let source = db.create_conversation(Some("Brief")).await.unwrap();
        for index in 0..125 {
            db.append(&source.id, "user", &format!("message {index}"), "complete")
                .await
                .unwrap();
        }
        db.append(
            &source.id,
            "assistant",
            "Unfinished private draft",
            "streaming",
        )
        .await
        .unwrap();
        let shared = capture(&db, source.id.clone(), "chat".into())
            .await
            .unwrap();
        let decoded = STANDARD.decode(shared.data).unwrap();
        let snapshot: Snapshot = serde_json::from_slice(&decoded).unwrap();
        let Snapshot::Chat { messages, .. } = snapshot else {
            panic!()
        };
        assert_eq!(messages.len(), 125);
        assert_eq!(messages[0].text, "message 0");
        assert_eq!(messages[124].text, "message 124");
        assert!(capture(&db, source.id, "code".into()).await.is_err());
        let before = db.design_projects().await.unwrap().len();
        let invalid = serde_json::json!({"kind":"design","version":1,"name":"bad","description":"","editor":"video","document":{"version":1,"screens":[],"elements":[],"studio":{"version":1,"engine":"images","document":{}}}});
        assert!(
            import(&db, &STANDARD.encode(serde_json::to_vec(&invalid).unwrap()))
                .await
                .is_err()
        );
        assert_eq!(db.design_projects().await.unwrap().len(), before);
        db.close().await;
    }
}

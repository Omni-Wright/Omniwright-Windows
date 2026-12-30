use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DesignProjectInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub kind: String,
    pub updated_at: String,
}

#[derive(Serialize)]
pub struct DesignProjectSummary {
    #[serde(flatten)]
    pub info: DesignProjectInfo,
    pub revision: i64,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DesignProject {
    #[serde(flatten)]
    pub info: DesignProjectInfo,
    pub document: serde_json::Value,
    pub revision: i64,
}

fn info(row: &rusqlite::Row<'_>) -> rusqlite::Result<DesignProjectInfo> {
    Ok(DesignProjectInfo {
        id: row.get(0)?,
        name: row.get(1)?,
        description: row.get(2)?,
        kind: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

pub(super) fn project(connection: &Connection, id: &str) -> Result<DesignProject> {
    let value = connection.query_row("SELECT id,name,description,kind,updated_at,document,revision FROM design_projects WHERE id=?", [id], |row| {
        Ok((info(row)?, row.get::<_, String>(5)?, row.get::<_, i64>(6)?))
    }).optional()?.ok_or_else(|| AppError::new("NOT_FOUND", "Design project not found."))?;
    Ok(DesignProject {
        info: value.0,
        document: serde_json::from_str(&value.1)?,
        revision: value.2,
    })
}

pub(super) fn check_editor(kind: &str, document: &serde_json::Value) -> Result<()> {
    if kind != "video" && document.get("videoDelivery").is_some() {
        return Err(AppError::new(
            "INVALID_DESIGN",
            "Video delivery requirements need a Video project.",
        ));
    }
    if let Some(studio) = document.get("studio") {
        let expected = match kind {
            "vector-graphics" => "vector",
            "pixel-graphics" => "pixel",
            "images" => "images",
            "video" => "video",
            _ => "ui-ux",
        };
        let actual = studio
            .get("engine")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("ui-ux");
        if actual != expected
            && !(actual == "images" && matches!(kind, "vector-graphics" | "pixel-graphics"))
        {
            return Err(AppError::new(
                "INVALID_DESIGN",
                "The saved document belongs to a different graphics editor.",
            ));
        }
    }
    Ok(())
}

impl Database {
    pub async fn design_projects(&self) -> Result<Vec<DesignProjectInfo>> {
        Ok(self
            .design_project_summaries()
            .await?
            .into_iter()
            .map(|p| p.info)
            .collect())
    }

    pub async fn design_project_summaries(&self) -> Result<Vec<DesignProjectSummary>> {
        self.call(|connection| {
            let mut statement = connection.prepare("SELECT id,name,description,kind,updated_at,revision FROM design_projects ORDER BY updated_at DESC,id")?;
            let rows = statement.query_map([], |row| Ok(DesignProjectSummary {
                info: info(row)?,
                revision: row.get(5)?,
            }))?.collect::<std::result::Result<Vec<_>, _>>()?;
            Ok(rows)
        }).await
    }

    pub async fn create_design(
        &self,
        name: String,
        description: String,
        kind: String,
    ) -> Result<DesignProject> {
        let name = name.trim().to_owned();
        if name.is_empty()
            || name.chars().count() > 100
            || description.chars().count() > 4000
            || !matches!(
                kind.as_str(),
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
                "INVALID_DESIGN",
                "Enter a project name, a description under 4,000 characters, and a valid design type.",
            ));
        }
        self.call(move |connection| {
            let transaction = connection.transaction()?;
            let id = id();
            let timestamp = now();
            transaction.execute("INSERT INTO conversations(id,title,created_at,updated_at,favorite) VALUES(?,?,?,?,0)", params![id,name,timestamp,timestamp])?;
            let document = serde_json::json!({"version":1,"screens":[],"elements":[]}).to_string();
            transaction.execute("INSERT INTO design_projects(id,name,description,kind,document,revision,updated_at) VALUES(?,?,?,?,?,0,?)", params![id,name,description,kind,document,timestamp])?;
            let result = project(&transaction, &id)?;
            transaction.commit()?;
            Ok(result)
        }).await
    }

    pub async fn design_project(&self, id: String) -> Result<DesignProject> {
        self.with_design_project(id, Ok).await
    }

    pub async fn with_design_project<T: Send + 'static>(
        &self,
        id: String,
        work: impl FnOnce(DesignProject) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        self.call(move |connection| work(project(connection, &id)?))
            .await
    }

    pub async fn manage_design(
        &self,
        source: String,
        name: String,
        duplicate: bool,
    ) -> Result<String> {
        let name = name.trim().to_owned();
        if name.is_empty() || name.chars().count() > 100 {
            return Err(AppError::new(
                "INVALID_DESIGN",
                "Enter a project name up to 100 characters.",
            ));
        }
        self.call(move |connection| {
            let tx = connection.transaction()?;
            let timestamp = now();
            let target = if duplicate { id() } else { source.clone() };
            if duplicate {
                let mut original = project(&tx, &source)?;
                if let Some(doc) = original.document.as_object_mut() {
                    doc.remove("lastAppliedMessage");
                }
                tx.execute("INSERT INTO conversations(id,title,created_at,updated_at,favorite) VALUES(?,?,?,?,0)",params![target,name,timestamp,timestamp])?;
                tx.execute("INSERT INTO design_projects(id,name,description,kind,document,revision,updated_at) VALUES(?,?,?,?,?,0,?)",
                    params![target,name,original.info.description,original.info.kind,original.document.to_string(),timestamp])?;
            } else {
                if tx.execute("UPDATE design_projects SET name=?,updated_at=? WHERE id=?",params![name,timestamp,source])? != 1 {
                    return Err(AppError::new("NOT_FOUND", "Design project not found."));
                }
                tx.execute("UPDATE conversations SET title=?,updated_at=? WHERE id=?",params![name,timestamp,source])?;
            }
            tx.commit()?;
            Ok(target)
        }).await
    }

    pub async fn save_design(
        &self,
        id: String,
        revision: i64,
        mut document: serde_json::Value,
    ) -> Result<DesignProject> {
        crate::design::validate(&document)?;
        crate::design::normalize(&mut document)?;
        crate::design::validate(&document)?;
        let encoded = serde_json::to_string(&document)?;
        self.call(move |connection| {
            let transaction = connection.transaction()?;
            if document.get("studio").is_some() || document.get("videoDelivery").is_some() {
                let kind: String = transaction.query_row("SELECT kind FROM design_projects WHERE id=?", [&id], |row| row.get(0))?;
                check_editor(&kind,&document)?;
            }
            let changed = transaction.execute("UPDATE design_projects SET document=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?", params![encoded,now(),id,revision])?;
            if changed != 1 { return Err(AppError::new("DESIGN_CONFLICT", "This project changed in another window. Your edits are still on this canvas. Reopen the project to load its saved version.")); }
            if let Some(message) = document.get("lastAppliedMessage").and_then(serde_json::Value::as_str) {
                let verified: bool = transaction.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND role='assistant' AND status='complete')", params![message,id], |r|r.get(0))?;
                if verified { super::interactions::record_receipt(&transaction,&id,message,"design_saved",&id,&format!("Saved design revision {}",revision+1))?; }
            }
            let saved=project(&transaction, &id)?;
            transaction.commit()?;
            Ok(saved)
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn full_or_read_only_database_preserves_design_until_retry() {
        use base64::Engine as _;
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("design.db")).await.unwrap();
        let source = db
            .create_design("QA".into(), "".into(), "images".into())
            .await
            .unwrap();
        let id = source.info.id;
        let archive = format!(
            "PRGRAPHICS1:images\n{{\"native\":\"{}\"}}",
            "x".repeat(512_000)
        );
        let data = base64::engine::general_purpose::STANDARD.encode(archive);
        let edit =
            serde_json::json!({"version":1,"screens":[],"studio":{"engine":"images","data":data}});
        for limit in [
            "PRAGMA max_page_count=1",
            "PRAGMA max_page_count=1000000; PRAGMA query_only=ON",
        ] {
            db.call(move |c| Ok(c.execute_batch(limit)?)).await.unwrap();
            let error = db
                .save_design(id.clone(), 0, edit.clone())
                .await
                .unwrap_err();
            assert_eq!(error.code, "DATABASE");
            let unchanged = db.design_project(id.clone()).await.unwrap();
            assert_eq!(unchanged.revision, 0);
            assert_eq!(unchanged.document, source.document);
        }
        let recovery_started = std::time::Instant::now();
        db.call(|c| Ok(c.execute_batch("PRAGMA query_only=OFF")?))
            .await
            .unwrap();
        let saved = db.save_design(id.clone(), 0, edit.clone()).await.unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(saved.document["studio"], edit["studio"]);
        db.close().await;
        let reopened = Database::open(&dir.path().join("design.db")).await.unwrap();
        let durable = reopened.design_project(id).await.unwrap();
        assert_eq!(durable.revision, 1);
        assert_eq!(durable.document, saved.document);
        reopened.close().await;
        println!(
            "SQLite storage recovery os={} duration_ms={} prior_revision=0 saved_revision={}",
            std::env::consts::OS,
            recovery_started.elapsed().as_millis(),
            durable.revision,
        );
    }

    #[tokio::test]
    async fn design_duplicate_is_an_independent_document_without_the_chat() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("design.db")).await.unwrap();
        let source = db
            .create_design("Source".into(), "Details".into(), "images".into())
            .await
            .unwrap()
            .info
            .id;
        db.append(&source, "user", "Private", "complete")
            .await
            .unwrap();
        db.manage_design(source.clone(), "Copy".into(), true)
            .await
            .unwrap();
        let copy = db
            .design_projects()
            .await
            .unwrap()
            .into_iter()
            .find(|x| x.name == "Copy")
            .unwrap();
        assert_ne!(copy.id, source);
        assert!(db.detail(&copy.id).await.unwrap().messages.is_empty());
        db.manage_design(copy.id.clone(), "New".into(), false)
            .await
            .unwrap();
        db.delete_conversation(&source).await.unwrap();
        assert_eq!(db.design_project(copy.id).await.unwrap().info.name, "New");
        db.close().await;
    }
    #[tokio::test]
    async fn video_delivery_preserves_approved_cue_bounds() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("router.db"))
            .await
            .unwrap();
        let video = db
            .create_design("Preview".into(), "".into(), "video".into())
            .await
            .unwrap();
        let image = db
            .create_design("Cover".into(), "".into(), "images".into())
            .await
            .unwrap();
        let mut document = video.document;
        document["videoDelivery"] = serde_json::json!({
            "durationSeconds": 15, "aspectRatio": "9:16", "frameRate": 25,
            "audio": "source", "captions": "approved-transcript",
            "captionCues": [{"start": 2000, "end": 3000, "text": "Hello"}]
        });
        assert!(db
            .save_design(image.info.id, image.revision, document.clone())
            .await
            .is_err());
        let saved = db
            .save_design(video.info.id.clone(), video.revision, document)
            .await
            .unwrap();
        let mut outside = saved.document.clone();
        outside["videoDelivery"]["captionCues"][0]["end"] = 15_001.into();
        assert!(db
            .save_design(video.info.id.clone(), saved.revision, outside)
            .await
            .is_err());
        db.close().await;
        let db = Database::open(&root.path().join("router.db"))
            .await
            .unwrap();
        assert_eq!(
            db.design_project(video.info.id).await.unwrap().document,
            saved.document
        );
        db.close().await;
    }

    #[tokio::test]
    async fn images_keep_legacy_projects_and_reject_cross_workspace_archives() {
        use base64::Engine as _;
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("images.db");
        let db = Database::open(&path).await.unwrap();
        let legacy = db
            .create_design("Photo".into(), "Original".into(), "pixel-graphics".into())
            .await
            .unwrap();
        db.append(
            &legacy.info.id,
            "user",
            "Keep this conversation",
            "complete",
        )
        .await
        .unwrap();
        db.close().await;
        let connection = Connection::open(&path).unwrap();
        connection.execute_batch("PRAGMA user_version=9;").unwrap();
        drop(connection);
        let db = Database::open(&path).await.unwrap();
        let original = db.design_project(legacy.info.id.clone()).await.unwrap();
        assert_eq!(original.info.description, "Original");
        assert_eq!(db.detail(&legacy.info.id).await.unwrap().messages.len(), 1);
        let data = base64::engine::general_purpose::STANDARD
            .encode(b"PRGRAPHICS1:images\n{\"native\":\"mixed editable artwork\"}");
        let document =
            serde_json::json!({"version":1,"screens":[],"studio":{"engine":"images","data":data}});
        let converted = db
            .save_design(legacy.info.id, 0, document.clone())
            .await
            .unwrap();
        assert_eq!(converted.info.kind, "pixel-graphics");
        let image = db
            .create_design("Mixed".into(), "".into(), "images".into())
            .await
            .unwrap();
        db.save_design(image.info.id.clone(), 0, document.clone())
            .await
            .unwrap();
        assert_eq!(
            db.save_design(image.info.id, 0, document.clone())
                .await
                .unwrap_err()
                .code,
            "DESIGN_CONFLICT"
        );
        let ui = db
            .create_design("UI".into(), "".into(), "ui-ux".into())
            .await
            .unwrap();
        assert_eq!(
            db.save_design(ui.info.id, 0, document)
                .await
                .unwrap_err()
                .code,
            "INVALID_DESIGN"
        );
        db.close().await;
    }
    #[tokio::test]
    async fn retired_designs_are_backed_up_and_removed_without_touching_supported_projects() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("retired.db");
        let db = Database::open(&path).await.unwrap();
        let retired = db
            .create_design("Retired".into(), "".into(), "vector-graphics".into())
            .await
            .unwrap();
        let kept = db
            .create_design("Keep".into(), "".into(), "pixel-graphics".into())
            .await
            .unwrap();
        let chat = db.create_conversation(Some("Keep chat")).await.unwrap();
        db.append(&retired.info.id, "user", "Old artwork", "complete")
            .await
            .unwrap();
        db.close().await;

        let connection = Connection::open(&path).unwrap();
        // Model an existing v8 project whose editor is no longer supported.
        connection
            .execute_batch("PRAGMA ignore_check_constraints=ON; PRAGMA user_version=8;")
            .unwrap();
        connection
            .execute(
                "UPDATE design_projects SET kind='motion-graphics' WHERE id=?",
                [&retired.info.id],
            )
            .unwrap();
        connection.execute("INSERT INTO memories(id,title,content,project_id,created_at,updated_at) VALUES('retired-memory','Old','Old artwork',?,'now','now')", [&retired.info.id]).unwrap();
        drop(connection);

        let upgraded = Database::open(&path).await.unwrap();
        assert!(upgraded
            .design_project(retired.info.id.clone())
            .await
            .is_err());
        assert!(upgraded.detail(&retired.info.id).await.is_err());
        assert_eq!(upgraded.design_projects().await.unwrap().len(), 1);
        assert_eq!(
            upgraded
                .design_project(kept.info.id)
                .await
                .unwrap()
                .info
                .kind,
            "pixel-graphics"
        );
        assert!(upgraded.detail(&chat.id).await.is_ok());
        assert_eq!(
            upgraded
                .create_design("Removed".into(), "".into(), "motion-graphics".into())
                .await
                .unwrap_err()
                .code,
            "INVALID_DESIGN"
        );
        upgraded
            .call(|c| {
                assert_eq!(
                    c.query_row(
                        "SELECT COUNT(*) FROM memories WHERE id='retired-memory'",
                        [],
                        |r| r.get::<_, i64>(0)
                    )?,
                    0
                );
                assert_eq!(
                    c.query_row(
                        "SELECT COUNT(*) FROM agent_projects WHERE name='Retired'",
                        [],
                        |r| r.get::<_, i64>(0)
                    )?,
                    0
                );
                assert_eq!(
                    c.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))?,
                    16
                );
                assert!(!c
                    .prepare("PRAGMA foreign_key_check")?
                    .query([])?
                    .next()?
                    .is_some());
                Ok(())
            })
            .await
            .unwrap();
        upgraded.close().await;

        let backups: Vec<_> = std::fs::read_dir(directory.path())
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .filter(|file| {
                file.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("router-before-core-upgrade-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        let backup = Connection::open(&backups[0]).unwrap();
        assert_eq!(
            backup
                .query_row(
                    "SELECT kind FROM design_projects WHERE id=?",
                    [&retired.info.id],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            "motion-graphics"
        );
        assert_eq!(
            backup
                .query_row(
                    "SELECT COUNT(*) FROM memories WHERE id='retired-memory'",
                    [],
                    |r| r.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        drop(backup);
        let reopened = Database::open(&path).await.unwrap();
        assert_eq!(reopened.design_projects().await.unwrap().len(), 1);
        reopened.close().await;
    }

    #[tokio::test]
    async fn graphics_archives_stay_with_their_selected_editor() {
        use base64::Engine as _;
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("engines.db"))
            .await
            .unwrap();
        for (kind, engine) in [
            ("video", "video"),
            ("vector-graphics", "vector"),
            ("pixel-graphics", "pixel"),
        ] {
            let item = db
                .create_design(kind.into(), "".into(), kind.into())
                .await
                .unwrap();
            let data = base64::engine::general_purpose::STANDARD.encode(format!(
                "PRGRAPHICS1:{engine}\n{{\"native\":\"document data\"}}"
            ));
            let document = serde_json::json!({"version":1,"screens":[],"studio":{"engine":engine,"data":data}});
            let saved = db
                .save_design(item.info.id.clone(), 0, document.clone())
                .await
                .unwrap();
            assert_eq!(saved.document, document);
            let mut wrong = document;
            wrong["studio"]["engine"] = serde_json::json!(if engine == "vector" {
                "pixel"
            } else {
                "vector"
            });
            assert!(db
                .save_design(item.info.id.clone(), 1, wrong)
                .await
                .is_err());
            let ui = db
                .create_design("UI".into(), "".into(), "ui-ux".into())
                .await
                .unwrap();
            assert_eq!(
                db.save_design(ui.info.id, 0, saved.document)
                    .await
                    .unwrap_err()
                    .code,
                "INVALID_DESIGN"
            );
        }
        db.close().await;
    }
    #[tokio::test]
    async fn design_types_survive_reopen_and_reject_unknown_values() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("types.db");
        let db = Database::open(&path).await.unwrap();
        let mut projects = Vec::new();
        for kind in ["video", "ui-ux", "pixel-graphics", "vector-graphics"] {
            let item = db
                .create_design(kind.into(), "".into(), kind.into())
                .await
                .unwrap();
            projects.push((item.info.id, kind));
        }
        assert_eq!(
            db.create_design("Invalid".into(), "".into(), "unknown".into())
                .await
                .unwrap_err()
                .code,
            "INVALID_DESIGN"
        );
        db.close().await;
        let reopened = Database::open(&path).await.unwrap();
        for (id, kind) in projects {
            assert_eq!(
                reopened.design_project(id.clone()).await.unwrap().info.kind,
                kind
            );
            assert_eq!(
                reopened.conversation_context(&id).await.unwrap().workspace,
                "design"
            );
        }
        reopened.close().await;
    }

    #[tokio::test]
    async fn version_seven_upgrade_preserves_designs_and_scoped_data() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("upgrade-types.db");
        let db = Database::open(&path).await.unwrap();
        let item = db
            .create_design("Existing".into(), "Keep me".into(), "app".into())
            .await
            .unwrap();
        let saved = db
            .save_design(
                item.info.id.clone(),
                0,
                serde_json::json!({"version":1,"screens":[]}),
            )
            .await
            .unwrap();
        db.close().await;
        let connection = Connection::open(&path).unwrap();
        connection.execute_batch("CREATE TABLE old_design_projects(id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,name TEXT NOT NULL,description TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('app','website')),document TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 0,updated_at TEXT NOT NULL);
            INSERT INTO old_design_projects SELECT * FROM design_projects;
            DROP TABLE design_projects;
            ALTER TABLE old_design_projects RENAME TO design_projects;
            PRAGMA user_version=7;").unwrap();
        drop(connection);
        let upgraded = Database::open(&path).await.unwrap();
        let restored = upgraded
            .design_project(saved.info.id.clone())
            .await
            .unwrap();
        assert_eq!(restored.info.kind, "app");
        assert_eq!(restored.info.description, "Keep me");
        assert_eq!(restored.document, saved.document);
        assert_eq!(restored.revision, saved.revision);
        assert_eq!(
            upgraded
                .conversation_context(&saved.info.id)
                .await
                .unwrap()
                .project_id
                .as_deref(),
            Some(saved.info.id.as_str())
        );
        let new = upgraded
            .create_design("New".into(), "".into(), "vector-graphics".into())
            .await
            .unwrap();
        assert_eq!(
            upgraded
                .conversation_context(&new.info.id)
                .await
                .unwrap()
                .workspace,
            "design"
        );
        upgraded.delete_conversation(&saved.info.id).await.unwrap();
        assert!(upgraded.design_project(saved.info.id).await.is_err());
        assert_eq!(upgraded.design_projects().await.unwrap().len(), 1);
        upgraded.close().await;
    }

    #[tokio::test]
    async fn deleting_a_design_removes_its_conversation_and_scoped_data_but_keeps_other_projects() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("delete.db");
        let db = Database::open(&path).await.unwrap();
        let deleted = db
            .create_design("Delete".into(), "".into(), "website".into())
            .await
            .unwrap();
        let kept = db
            .create_design("Keep".into(), "".into(), "app".into())
            .await
            .unwrap();
        let chat = db.create_conversation(Some("Ordinary chat")).await.unwrap();
        let assistant = db
            .append(&deleted.info.id, "assistant", "Saved design", "complete")
            .await
            .unwrap();
        let mut document = deleted.document;
        document["lastAppliedMessage"] = serde_json::json!(assistant.id);
        db.save_design(deleted.info.id.clone(), 0, document)
            .await
            .unwrap();
        let question = db
            .append(&deleted.info.id, "assistant", "Question", "running")
            .await
            .unwrap();
        db.request_interaction(
            &deleted.info.id,
            &question.id,
            crate::core::interaction::ApplicationTool::RequestUserInput {
                decision: None,
                question: "Continue?".into(),
                why: "Choose a direction".into(),
                options: vec![],
            },
        )
        .await
        .unwrap();
        let id = deleted.info.id.clone();
        db.call(move|c|{ c.execute("INSERT INTO memories(id,title,content,project,conversation_id,created_at,updated_at) VALUES('design-memory','Title','Content','Project',?,?,?)",params![id,now(),now()])?; Ok(()) }).await.unwrap();
        db.delete_conversation(&deleted.info.id).await.unwrap();
        let id = deleted.info.id.clone();
        db.call(move |c| {
            for table in [
                "messages",
                "memories",
                "interaction_requests",
                "action_receipts",
            ] {
                let count: i64 = c.query_row(
                    &format!("SELECT count(*) FROM {table} WHERE conversation_id=?"),
                    [&id],
                    |r| r.get(0),
                )?;
                assert_eq!(count, 0, "{table}");
            }
            Ok(())
        })
        .await
        .unwrap();
        db.close().await;
        let reopened = Database::open(&path).await.unwrap();
        assert!(reopened
            .design_project(deleted.info.id.clone())
            .await
            .is_err());
        assert!(reopened.detail(&deleted.info.id).await.is_err());
        assert_eq!(
            reopened.design_projects().await.unwrap()[0].id,
            kept.info.id
        );
        assert_eq!(reopened.conversations("").await.unwrap()[0].id, chat.id);
    }
    #[tokio::test]
    async fn design_receipts_require_a_saved_completed_proposal_in_this_project() {
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("receipts.db"))
            .await
            .unwrap();
        let project = db
            .create_design("Canvas".into(), "".into(), "website".into())
            .await
            .unwrap();
        let other = db.create_conversation(None).await.unwrap();
        db.append(&project.info.id, "user", "Create a card", "complete")
            .await
            .unwrap();
        let wrong = db
            .append(&other.id, "assistant", "Created a card", "complete")
            .await
            .unwrap();
        let mut document = project.document;
        document["lastAppliedMessage"] = serde_json::json!(wrong.id);
        let saved = db
            .save_design(project.info.id.clone(), 0, document)
            .await
            .unwrap();
        assert!(db
            .interaction_state(&project.info.id)
            .await
            .unwrap()
            .receipts
            .is_empty());
        let proposal = db
            .append(&project.info.id, "assistant", "Created a card", "complete")
            .await
            .unwrap();
        assert!(db
            .interaction_state(&project.info.id)
            .await
            .unwrap()
            .receipts
            .is_empty());
        let mut document = saved.document;
        document["lastAppliedMessage"] = serde_json::json!(proposal.id);
        assert!(db
            .save_design(project.info.id.clone(), 0, document.clone())
            .await
            .is_err());
        assert!(db
            .interaction_state(&project.info.id)
            .await
            .unwrap()
            .receipts
            .is_empty());
        db.save_design(project.info.id.clone(), 1, document)
            .await
            .unwrap();
        let state = db.interaction_state(&project.info.id).await.unwrap();
        assert_eq!(state.receipts.len(), 1);
        assert_eq!(state.receipts[0].message_id, proposal.id);
        assert_eq!(state.receipts[0].detail, "Saved design revision 2");
    }
    #[tokio::test]
    async fn studio_archives_round_trip_with_revision_checks() {
        use base64::Engine as _;
        let directory = tempfile::tempdir().unwrap();
        let db = Database::open(&directory.path().join("studio.db"))
            .await
            .unwrap();
        let project = db
            .create_design("Studio".into(), "".into(), "website".into())
            .await
            .unwrap();
        let data = base64::engine::general_purpose::STANDARD.encode(b"PK\x03\x04synthetic archive");
        let plan: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/design-plan-batch.json"
        ))
        .unwrap();
        let document = serde_json::json!({"version":1,"screens":[],"elements":[],"studio":{"data":data},"lastAppliedMessage":"agent-1","designPlan":plan["designBrief"]});
        let saved = db
            .save_design(project.info.id.clone(), 0, document.clone())
            .await
            .unwrap();
        assert_eq!(saved.document, document);
        assert!(db
            .save_design(project.info.id.clone(), 0, document.clone())
            .await
            .is_err());
        assert_eq!(
            db.design_project(project.info.id.clone())
                .await
                .unwrap()
                .document,
            document
        );
        let mut invalid = document;
        invalid["studio"]["data"] = serde_json::json!("not an archive");
        assert!(db.save_design(project.info.id, 1, invalid).await.is_err());
    }

    #[tokio::test]
    async fn manual_image_document_round_trips_beyond_the_old_text_only_limit() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("images.db");
        let db = Database::open(&path).await.unwrap();
        let item = db
            .create_design("Manual".into(), "".into(), "app".into())
            .await
            .unwrap();
        assert_eq!(
            item.document,
            serde_json::json!({"version":1,"screens":[],"elements":[]})
        );
        let mut document = item.document.clone();
        document["elements"] = serde_json::json!([{"id":"image","name":"Image","type":"image","x":0,"y":0,"width":100,"height":100,"fill":"transparent","imageData":format!("data:image/png;base64,{}", "A".repeat(2_000_004)),"locked":true,"rotation":15}]);
        let saved = db
            .save_design(item.info.id.clone(), 0, document.clone())
            .await
            .unwrap();
        assert_eq!(saved.document, document);
        db.close().await;
        let reopened = Database::open(&path).await.unwrap();
        assert_eq!(
            reopened
                .design_project(item.info.id)
                .await
                .unwrap()
                .document,
            document
        );
        reopened.close().await;
    }
    #[tokio::test]
    async fn version_four_upgrade_keeps_chats_and_backs_up_before_adding_design_storage() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("upgrade.db");
        let db = Database::open(&path).await.unwrap();
        let chat = db.create_conversation(Some("Existing chat")).await.unwrap();
        db.close().await;
        let connection = Connection::open(&path).unwrap();
        connection
            .execute_batch("DROP TABLE design_projects; PRAGMA user_version=4;")
            .unwrap();
        drop(connection);
        let upgraded = Database::open(&path).await.unwrap();
        assert_eq!(upgraded.conversations("").await.unwrap()[0].id, chat.id);
        assert!(upgraded.design_projects().await.unwrap().is_empty());
        assert!(std::fs::read_dir(directory.path())
            .unwrap()
            .flatten()
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with("router-before-core-upgrade-")));
        upgraded.close().await;
    }
    #[tokio::test]
    async fn project_survives_reopen_is_separate_from_chats_and_rejects_stale_saves() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("design.db");
        let db = Database::open(&path).await.unwrap();
        let item = db
            .create_design(
                "Reading app".into(),
                "Quiet typography".into(),
                "app".into(),
            )
            .await
            .unwrap();
        assert!(db.conversations("").await.unwrap().is_empty());
        assert!(db.conversations("Reading").await.unwrap().is_empty());
        db.create_conversation(Some("Normal chat")).await.unwrap();
        db.clear_history().await.unwrap();
        assert_eq!(db.design_projects().await.unwrap().len(), 1);
        let document = serde_json::json!({"version":1,"screens":[]});
        let saved = db
            .save_design(item.info.id.clone(), 0, document.clone())
            .await
            .unwrap();
        assert_eq!(saved.revision, 1);
        assert_eq!(
            db.save_design(item.info.id.clone(), 0, document)
                .await
                .unwrap_err()
                .code,
            "DESIGN_CONFLICT"
        );
        db.close().await;
        let reopened = Database::open(&path).await.unwrap();
        assert_eq!(reopened.design_projects().await.unwrap().len(), 1);
        assert_eq!(
            reopened
                .design_project(item.info.id)
                .await
                .unwrap()
                .revision,
            1
        );
        reopened.close().await;
    }
}

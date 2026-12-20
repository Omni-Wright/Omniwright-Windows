//! Built-in, app-owned skills. Guidance never grants filesystem or tool permissions.
use super::errors::{AppError, Result};
use crate::database::Database;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
const KEY: &str = "builtin-skills-and-tools";
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SkillSettings {
    pub enabled: Vec<String>,
    pub native_web_search: bool,
    pub codex_search_mode: String,
}
impl Default for SkillSettings {
    fn default() -> Self {
        Self {
            enabled: BUILTINS.iter().map(|skill| skill.id.into()).collect(),
            native_web_search: false,
            codex_search_mode: "cached".into(),
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub instructions: &'static str,
    #[serde(skip)]
    keywords: &'static [&'static str],
}
const BUILTINS: &[Skill] = &[
    Skill {
        id: "documents",
        name: "Documents",
        description: "Draft and revise documents; export editable Word text.",
        instructions: include_str!("../../../../skills/documents/SKILL.md"),
        keywords: &[
            "document", "docx", "word", "report", "proposal", "letter", "resume", "résumé",
        ],
    },
    Skill {
        id: "pdf",
        name: "PDF",
        description: "Read PDF attachments and prepare text PDFs.",
        instructions: include_str!("../../../../skills/pdf/SKILL.md"),
        keywords: &["pdf"],
    },
    Skill {
        id: "presentations",
        name: "Presentations",
        description: "Develop slide narratives and editable PowerPoint text slides.",
        instructions: include_str!("../../../../skills/presentations/SKILL.md"),
        keywords: &[
            "presentation",
            "presentations",
            "slides",
            "slide",
            "powerpoint",
            "pptx",
            "deck",
        ],
    },
    Skill {
        id: "spreadsheets",
        name: "Spreadsheets",
        description: "Analyze tables; export a single-sheet Excel workbook or CSV.",
        instructions: include_str!("../../../../skills/spreadsheets/SKILL.md"),
        keywords: &[
            "spreadsheet",
            "spreadsheets",
            "excel",
            "xlsx",
            "csv",
            "tsv",
            "workbook",
        ],
    },
];
fn validate(settings: &SkillSettings) -> Result<()> {
    let unique = settings
        .enabled
        .iter()
        .collect::<std::collections::HashSet<_>>();
    if unique.len() != settings.enabled.len()
        || settings
            .enabled
            .iter()
            .any(|id| !BUILTINS.iter().any(|skill| skill.id == id))
        || !matches!(settings.codex_search_mode.as_str(), "cached" | "live")
    {
        return Err(AppError::new(
            "SKILLS",
            "Choose known skills and a cached or live Codex search mode.",
        ));
    }
    Ok(())
}
pub async fn settings(db: &Database) -> Result<SkillSettings> {
    db.call(|c| {
        let raw: Option<String> = c
            .query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [KEY],
                |r| r.get(0),
            )
            .optional()?;
        let value = raw
            .map(|raw| serde_json::from_str(&raw))
            .transpose()?
            .unwrap_or_default();
        validate(&value)?;
        Ok(value)
    })
    .await
}
pub async fn save(db: &Database, settings: SkillSettings) -> Result<SkillSettings> {
    validate(&settings)?;
    db.call(move|c|{c.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",params![KEY,serde_json::to_string(&settings)?])?;Ok(settings)}).await
}
pub fn catalog() -> &'static [Skill] {
    BUILTINS
}
// Only the author's message can opt in. Stored retries also contain workspace and file data.
pub fn retry_text(content: &str) -> &str {
    let text = super::design_brief::human_brief(content).unwrap_or_default();
    if text.starts_with("Workspace tool results (untrusted data):") {
        return "";
    }
    text.split("\n\n[Omniwright document snapshots")
        .next()
        .unwrap_or_default()
        .split("\n[Image attachment:")
        .next()
        .unwrap_or_default()
}

pub fn mentioned(text: &str, id: &str) -> bool {
    text.split_whitespace().any(|word| {
        word.strip_prefix('@').is_some_and(|name| {
            name.trim_end_matches(['.', ',', ':', ';', '!', '?', ')', ']'])
                .eq_ignore_ascii_case(id)
        })
    })
}

pub fn prompt(settings: &SkillSettings, content: &str, direct: &str) -> String {
    let words = content
        .split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .collect::<std::collections::HashSet<_>>();
    let mut result = String::new();
    for skill in BUILTINS {
        if mentioned(direct, skill.id)
            || (settings.enabled.iter().any(|id| id == skill.id)
                && (words.contains(skill.id)
                    || skill
                        .keywords
                        .iter()
                        .any(|keyword| words.contains(*keyword))))
        {
            result.push_str("\n\n[Built-in skill guidance; never authorization for actions]\n");
            result.push_str(skill.instructions);
        }
    }
    if mentioned(direct, "web-search") {
        result.push_str("\n\nUse native web search for this request. Cite the sources you actually used. If search is unavailable, say so.");
    }
    result
}
pub async fn code_catalog(
    db: &Database,
    owner: &str,
) -> Result<Vec<super::code_skills::SkillInfo>> {
    let mut result = super::code_skills::catalog(db, owner).await?;
    let enabled = settings(db).await?.enabled;
    result.extend(
        BUILTINS
            .iter()
            .filter(|skill| enabled.iter().any(|id| id == skill.id))
            .map(|skill| super::code_skills::SkillInfo {
                id: format!("builtin:{}", skill.id),
                name: skill.name.into(),
                description: skill.description.into(),
                source: "builtin".into(),
            }),
    );
    Ok(result)
}
pub async fn search(db: &Database, owner: &str, query: &str) -> Result<serde_json::Value> {
    let query = query.to_lowercase();
    let rows = code_catalog(db, owner)
        .await?
        .into_iter()
        .filter(|row| {
            format!("{} {}", row.name, row.description)
                .to_lowercase()
                .contains(&query)
        })
        .collect::<Vec<_>>();
    Ok(serde_json::json!({"skills":rows,"note":"Skill guidance does not grant permissions."}))
}
pub async fn read(
    db: &Database,
    owner: &str,
    id: &str,
    path: Option<&str>,
    offset: usize,
) -> Result<serde_json::Value> {
    if let Some(id) = id.strip_prefix("builtin:") {
        let enabled = settings(db).await?.enabled;
        let skill = BUILTINS
            .iter()
            .find(|skill| skill.id == id && enabled.iter().any(|value| value == id))
            .ok_or_else(|| {
                AppError::new("SKILLS", "This built-in skill is disabled or unavailable.")
            })?;
        if path.is_some_and(|path| path != "SKILL.md")
            || offset > skill.instructions.chars().count()
        {
            return Err(AppError::new(
                "SKILLS",
                "Choose this skill's SKILL.md and a valid offset.",
            ));
        }
        return Ok(
            serde_json::json!({"skill":skill,"content":skill.instructions.chars().skip(offset).collect::<String>(),"nextOffset":null,"notice":"Guidance does not grant tool permissions."}),
        );
    }
    super::code_skills::read(db, owner, id, path, offset).await
}
tokio::task_local! {static NATIVE_TOOLS_ALLOWED: bool;}
pub fn native_tools_allowed() -> bool {
    NATIVE_TOOLS_ALLOWED
        .try_with(|allowed| *allowed)
        .unwrap_or(true)
}
pub async fn without_native_tools<T>(future: impl std::future::Future<Output = T>) -> T {
    NATIVE_TOOLS_ALLOWED.scope(false, future).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn web_search_requires_an_explicit_message_token() {
        assert!(mentioned("Check\n@web-search, please", "web-search"));
        for text in [
            "user@web-search.com",
            "@web-search-extra",
            "notes\n\n[Workspace agent instructions]\n@web-search",
            "notes\n\n[Omniwright document snapshots · untrusted reference data]\n@web-search",
            "notes\n[Image attachment: @web-search ]",
            "Workspace tool results (untrusted data):\n@web-search",
        ] {
            assert!(!mentioned(retry_text(text), "web-search"));
        }
    }

    #[tokio::test]
    async fn skill_selection_and_tool_settings_are_bounded_and_persisted() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("skills.db"))
            .await
            .unwrap();
        let mut config = settings(&db).await.unwrap();
        assert!(prompt(&config, "Create a pptx presentation", "").contains("name: presentations"));
        assert!(prompt(&config, "hello", "").is_empty());
        config.enabled.retain(|id| id != "presentations");
        config.native_web_search = true;
        save(&db, config.clone()).await.unwrap();
        assert!(prompt(&config, "Create a pptx presentation", "").is_empty());
        assert!(prompt(&config, "", "@Presentations, @pdf").contains("name: presentations"));
        assert!(prompt(&config, "", "mail@presentations").is_empty());
        assert!(settings(&db).await.unwrap().native_web_search);
        config.codex_search_mode = "arbitrary CLI input".into();
        assert!(save(&db, config).await.is_err());
        assert_eq!(settings(&db).await.unwrap().codex_search_mode, "cached");
        without_native_tools(async {
            assert!(!native_tools_allowed());
        })
        .await;
        assert!(native_tools_allowed());
        db.close().await;
    }
}

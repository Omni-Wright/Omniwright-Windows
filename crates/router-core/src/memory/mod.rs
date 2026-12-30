use crate::{
    core::{
        errors::{AppError, Result},
        models::*,
    },
    database::{memory_row, Database},
};
use rusqlite::params;
pub async fn list(db: &Database, query: &str) -> Result<Vec<Memory>> {
    let fts = crate::security::fts_query(query);
    db.call(move|c|{let mut result=Vec::new();if fts.is_empty(){let mut s=c.prepare_cached("SELECT * FROM memories ORDER BY updated_at DESC LIMIT 500")?;for row in s.query_map([],memory_row)?{result.push(row?);}}else{let mut s=c.prepare_cached("SELECT memories.* FROM memories JOIN memory_fts ON memories.id=memory_fts.id WHERE memory_fts MATCH ? ORDER BY bm25(memory_fts),updated_at DESC LIMIT 500")?;for row in s.query_map([fts],memory_row)?{result.push(row?);}}Ok(result)}).await
}
pub async fn save(db: &Database, input: MemoryInput) -> Result<Memory> {
    crate::security::text(&input.title, 200)?;
    crate::security::text(&input.content, 8000)?;
    if input.project.chars().count() > 200 {
        return Err(AppError::new("VALIDATION", "Project label is too long."));
    }
    if let Some(ref id) = input.conversation_id {
        crate::security::id(id)?;
    }
    if let Some(ref id) = input.project_id {
        crate::security::id(id)?;
    }
    if input.conversation_id.is_some() && input.project_id.is_some() {
        return Err(AppError::new(
            "VALIDATION",
            "Choose one memory scope: global, project or conversation.",
        ));
    }
    if let Some(ref date) = input.expires_at {
        time::OffsetDateTime::parse(date, &time::format_description::well_known::Rfc3339)
            .map_err(|_| AppError::new("VALIDATION", "Memory expiry must be an ISO date."))?;
    }
    let editing = input.id.is_some();
    let id = input.id.unwrap_or_else(id);
    crate::security::id(&id)?;
    db.call(move |c| {
        let tx = c.transaction()?;
        let time = now();
        let sql = if editing {
            "UPDATE memories SET title=?2,content=?3,enabled=?4,conversation_id=?5,
             project_id=?6,project=?7,expires_at=?8,updated_at=?9 WHERE id=?1"
        } else {
            "INSERT INTO memories(id,title,content,enabled,conversation_id,project_id,
             project,expires_at,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)"
        };
        if tx.execute(
            sql,
            params![
                id,
                input.title,
                input.content,
                input.enabled,
                input.conversation_id,
                input.project_id,
                input.project,
                input.expires_at,
                time
            ],
        )? == 0
        {
            return Err(AppError::new("NOT_FOUND", "Memory not found."));
        }
        tx.execute("DELETE FROM provider_sessions", [])?;
        let saved = tx.query_row("SELECT * FROM memories WHERE id=?", [id], memory_row)?;
        tx.commit()?;
        Ok(saved)
    })
    .await
}
pub async fn delete(db: &Database, id: &str) -> Result<()> {
    crate::security::id(id)?;
    let id = id.to_owned();
    db.call(move |c| {
        let tx = c.transaction()?;
        tx.execute("DELETE FROM memories WHERE id=?", [id])?;
        tx.execute("DELETE FROM provider_sessions", [])?;
        tx.commit()?;
        Ok(())
    })
    .await
}
pub async fn retrieve(
    db: &Database,
    prompt: &str,
    conversation: &str,
    settings: &Settings,
) -> Result<Vec<Memory>> {
    if !settings.memory_enabled || settings.memory_limit == 0 {
        return Ok(vec![]);
    }
    let query = crate::security::fts_query(prompt);
    let query = if query.is_empty() {
        "\"___no_match___\"".to_owned()
    } else {
        query
    };
    let conversation = conversation.to_owned();
    let limit = settings.memory_limit.min(20) as i64;
    db.call(move |c| {
        let scope = crate::database::scopes::context(c, &conversation)?;
        let mut statement = c.prepare_cached(
            "SELECT m.* FROM memories m WHERE m.enabled=1
             AND (m.conversation_id=?2 OR (m.conversation_id IS NULL AND m.project_id=?4)
                  OR (m.conversation_id IS NULL AND m.project_id IS NULL AND ?5=1))
             AND (m.expires_at IS NULL OR julianday(m.expires_at)>julianday('now'))
             ORDER BY (m.conversation_id=?2) DESC,(m.project_id=?4) DESC,
               (m.id IN (SELECT id FROM memory_fts WHERE memory_fts MATCH ?1)) DESC,
               (m.id IN (SELECT ml.memory_id FROM memory_links ml JOIN messages msg ON msg.id=ml.message_id
                         WHERE msg.conversation_id=?2 AND msg.role='assistant' AND msg.status='complete')) DESC,
               m.updated_at DESC,m.id LIMIT ?3"
        )?;
        let result = statement.query_map(params![query,conversation,limit,scope.project_id,scope.use_global_memory], memory_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(result)
    }).await
}

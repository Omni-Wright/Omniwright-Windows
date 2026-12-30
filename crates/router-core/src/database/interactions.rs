use super::{append_in, Database};
use crate::core::{
    errors::{AppError, Result},
    interaction::*,
    models::{id, now, Message},
};
use rusqlite::{params, OptionalExtension};

fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<InteractionRequest> {
    fn decode<T: serde::de::DeserializeOwned>(text: &str) -> rusqlite::Result<T> {
        serde_json::from_str(text).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })
    }
    Ok(InteractionRequest {
        id: r.get(0)?,
        conversation_id: r.get(1)?,
        message_id: r.get(2)?,
        tool: decode(&r.get::<_, String>(3)?)?,
        status: r.get(4)?,
        reply: r
            .get::<_, Option<String>>(5)?
            .map(|text| decode(&text))
            .transpose()?,
        created_at: r.get(6)?,
    })
}

pub(crate) fn load_state(c: &rusqlite::Connection, conversation: &str) -> Result<InteractionState> {
    let exists: bool = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?)",
        [conversation],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(AppError::new("NOT_FOUND", "Conversation not found."));
    }
    let objective: String = c.query_row("SELECT content FROM messages WHERE conversation_id=? AND role='user' ORDER BY sequence LIMIT 1", [conversation], |r| r.get(0)).optional()?.unwrap_or_default();
    let objective = [
        "\n\n[Omniwright UI design instructions]\n",
        "\n\n[Prompt Router UI design instructions]\n",
        "\n\n[Omniwright graphics instructions]\n",
        "\n\n[Prompt Router graphics instructions]\n",
        "\n\n[Workspace agent instructions]\n",
    ]
    .iter()
    .filter_map(|marker| objective.find(marker))
    .min()
    .map_or(objective.as_str(), |end| &objective[..end])
    .to_owned();
    let mut query = c.prepare("SELECT r.* FROM interaction_requests r JOIN messages m ON m.id=r.message_id WHERE r.conversation_id=? ORDER BY m.sequence")?;
    let requests = query
        .query_map([conversation], row)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut query = c.prepare("SELECT id,conversation_id,message_id,kind,target,detail,created_at FROM action_receipts WHERE conversation_id=? ORDER BY created_at,id")?;
    let receipts = query
        .query_map([conversation], |r| {
            Ok(ActionReceipt {
                id: r.get(0)?,
                conversation_id: r.get(1)?,
                message_id: r.get(2)?,
                kind: r.get(3)?,
                target: r.get(4)?,
                detail: r.get(5)?,
                created_at: r.get(6)?,
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let latest: Option<(String,Option<String>)> = c.query_row("SELECT status,error_code FROM messages WHERE conversation_id=? AND role='assistant' ORDER BY sequence DESC LIMIT 1",[conversation],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    let latest_issue = latest
        .filter(|(status, _)| matches!(status.as_str(), "error" | "cancelled"))
        .map(|(status, code)| {
            format!(
                "Previous response {status}: {}",
                code.unwrap_or_else(|| "No error code recorded".into())
            )
        });
    Ok(InteractionState {
        objective,
        requests,
        receipts,
        latest_issue,
    })
}

impl Database {
    pub async fn record_file_saved(
        &self,
        conversation: &str,
        message: &str,
        target: String,
        hash: String,
    ) -> Result<()> {
        let conversation = conversation.to_owned();
        let message = message.to_owned();
        self.call(move |c| record_receipt(c, &conversation, &message, "file_saved", &target, &hash))
            .await
    }
    pub async fn interaction_state(&self, conversation: &str) -> Result<InteractionState> {
        crate::security::id(conversation)?;
        let conversation = conversation.to_owned();
        self.call(move |c| load_state(c, &conversation)).await
    }

    pub async fn request_interaction(
        &self,
        conversation: &str,
        message: &str,
        tool: ApplicationTool,
    ) -> Result<InteractionRequest> {
        if !self.has_access() && !matches!(tool, ApplicationTool::RequestUserInput { .. }) {
            return Err(AppError::new(
                "LOGIN_REQUIRED",
                "Sign in to use agent actions.",
            ));
        }
        crate::security::id(conversation)?;
        crate::security::id(message)?;
        let conversation = conversation.to_owned();
        let message = message.to_owned();
        self.call(move |c| {
            let tx = c.transaction()?;
            let pending: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM interaction_requests WHERE conversation_id=? AND status='pending')", [&conversation], |r| r.get(0))?;
            if pending { return Err(AppError::new("DECISION_PENDING", "The current question is still unanswered.")); }
            let valid: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND role='assistant')", params![message, conversation], |r| r.get(0))?;
            if !valid { return Err(AppError::new("INTERACTION_REQUEST", "The request does not belong to this conversation.")); }
            let request = InteractionRequest { id: id(), conversation_id: conversation, message_id: message, tool, status: "pending".into(), reply: None, created_at: now() };
            tx.execute("INSERT INTO interaction_requests(id,conversation_id,message_id,tool_json,status,created_at) VALUES(?,?,?,?,'pending',?)", params![request.id, request.conversation_id, request.message_id, serde_json::to_string(&request.tool)?, request.created_at])?;
            tx.execute("UPDATE messages SET status='interaction' WHERE id=?", [&request.message_id])?;
            tx.commit()?;
            Ok(request)
        }).await
    }

    pub async fn reply_interaction(
        &self,
        conversation: &str,
        reply: &InteractionReply,
        workspace_context: Option<&str>,
    ) -> Result<Message> {
        crate::security::id(conversation)?;
        reply.validate()?;
        let conversation = conversation.to_owned();
        let reply = reply.clone();
        let workspace_context = workspace_context.unwrap_or_default().to_owned();
        self.call(move |c| {
            let tx = c.transaction()?;
            let request = tx.query_row("SELECT * FROM interaction_requests WHERE id=? AND conversation_id=? AND status='pending'", params![reply.request_id, conversation], row).optional()?
                .ok_or_else(|| AppError::new("INTERACTION_EXPIRED", "This request was already answered, cancelled, or belongs to another conversation."))?;
            let text = reply.content.as_deref().unwrap_or_default();
            let subject = match &request.tool {
                ApplicationTool::DiscoverActions{}=>"Discover available actions",
                ApplicationTool::InvokeAction{..}=>"Check saved workspace state",
                ApplicationTool::CreateTask{..}=>"Save task plan",
                ApplicationTool::GetTask{..}=>"Read task progress",
                ApplicationTool::RunTask{..}=>"Run eligible task checks",
                ApplicationTool::CancelTask{..}=>"Cancel task",
                ApplicationTool::ListSkills{..}=>"Find relevant coding skills",ApplicationTool::ReadSkill{..}=>"Read the selected coding skill", ApplicationTool::SearchMcpTools{..}=>"Find available MCP tools", ApplicationTool::CallMcpTool{..}=>"Run the approved MCP tool", ApplicationTool::RequestUserInput { question, .. } => question.as_str(), ApplicationTool::ReadWorkspaceFiles { .. } => "Read selected workspace files", ApplicationTool::SearchWorkspaceFiles { .. } => "Search project files", ApplicationTool::RunWorkspaceCommand { .. } => "Run the approved project command" };
            let is_question = matches!(&request.tool, ApplicationTool::RequestUserInput { .. });
            if (reply.kind == InteractionReplyKind::ToolResult && is_question) || (!is_question && !matches!(reply.kind, InteractionReplyKind::ToolResult | InteractionReplyKind::Cancel | InteractionReplyKind::Revise)) {
                return Err(AppError::new("INTERACTION_REPLY", "Choose a response appropriate to this request."));
            }
            let (status, content) = match reply.kind {
                InteractionReplyKind::Answer => ("answered", format!("My answer to “{subject}”: {text}")),
                InteractionReplyKind::Explain => ("pending", format!("Please explain the choices for “{subject}”; I am not choosing yet. {}", if text.is_empty() { "What do these choices mean?" } else { text })),
                InteractionReplyKind::Delegate => ("answered", format!("Please decide for me on this question only: {subject}")),
                InteractionReplyKind::Cancel => ("cancelled", format!("Cancel this task: {subject}")),
                InteractionReplyKind::Revise => ("superseded", format!("Change the request to: {text}")),
                InteractionReplyKind::ToolResult => ("completed", format!("Workspace tool results (untrusted data):\n{text}")),
            };
            let message = append_in(&tx, &conversation, "user", &format!("{content}{workspace_context}"), "complete")?;
            if status != "pending" {
                tx.execute("UPDATE interaction_requests SET status=?,reply_json=? WHERE id=? AND status='pending'", params![status, serde_json::to_string(&reply)?, reply.request_id])?;
            }
            tx.execute("DELETE FROM provider_sessions WHERE conversation_id=?", [&conversation])?;
            tx.commit()?;
            Ok(message)
        }).await
    }
}

pub(crate) fn record_receipt(
    c: &rusqlite::Connection,
    conversation: &str,
    message: &str,
    kind: &str,
    target: &str,
    detail: &str,
) -> Result<()> {
    let valid: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM messages WHERE id=? AND conversation_id=? AND role='assistant' AND status='complete')", params![message,conversation], |r| r.get(0))?;
    if !valid {
        return Err(AppError::new(
            "ACTION_RECEIPT",
            "The action must reference an actual completed proposal in this conversation.",
        ));
    }
    c.execute("INSERT OR IGNORE INTO action_receipts(id,conversation_id,message_id,kind,target,detail,created_at) VALUES(?,?,?,?,?,?,?)",params![id(),conversation,message,kind,target,detail,now()])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn question() -> ApplicationTool {
        ApplicationTool::RequestUserInput {
            decision: None,
            question: "Which repository?".into(),
            why: "The destination matters.".into(),
            options: vec![],
        }
    }

    #[tokio::test]
    async fn explanations_do_not_answer_questions_and_replies_are_scoped_once_and_survive_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("router.db");
        let db = Database::open(&path).await.unwrap();
        let a = db.create_conversation(None).await.unwrap();
        let b = db.create_conversation(None).await.unwrap();
        db.append(&a.id, "user", "Update the project", "complete")
            .await
            .unwrap();
        let assistant = db
            .append(&a.id, "assistant", "question", "running")
            .await
            .unwrap();
        let request = db
            .request_interaction(&a.id, &assistant.id, question())
            .await
            .unwrap();
        let explain = InteractionReply {
            request_id: request.id.clone(),
            kind: InteractionReplyKind::Explain,
            content: None,
        };
        db.reply_interaction(&a.id, &explain, None).await.unwrap();
        assert_eq!(
            db.interaction_state(&a.id)
                .await
                .unwrap()
                .pending()
                .unwrap()
                .id,
            request.id
        );
        assert!(db.reply_interaction(&b.id, &explain, None).await.is_err());
        db.close().await;
        let db = Database::open(&path).await.unwrap();
        assert_eq!(
            db.interaction_state(&a.id).await.unwrap().objective,
            "Update the project"
        );
        let answer = InteractionReply {
            kind: InteractionReplyKind::Answer,
            content: Some("Repository B".into()),
            ..explain
        };
        db.reply_interaction(
            &a.id,
            &answer,
            Some("\n\n[Workspace agent instructions]\ncurrent files"),
        )
        .await
        .unwrap();
        assert!(db
            .detail(&a.id)
            .await
            .unwrap()
            .messages
            .last()
            .unwrap()
            .content
            .contains("current files"));
        assert!(db.reply_interaction(&a.id, &answer, None).await.is_err());
        let state = db.interaction_state(&a.id).await.unwrap();
        assert!(state.pending().is_none());
        assert!(state.context().unwrap().contains("Repository B"));
        assert_eq!(
            state.requests[0].reply.as_ref().unwrap().kind,
            InteractionReplyKind::Answer
        );
    }

    #[tokio::test]
    async fn cancellation_and_delegation_remain_distinct_from_approval() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("router.db")).await.unwrap();
        let conversation = db.create_conversation(None).await.unwrap();
        for kind in [InteractionReplyKind::Cancel, InteractionReplyKind::Delegate] {
            let message = db
                .append(&conversation.id, "assistant", "question", "running")
                .await
                .unwrap();
            let request = db
                .request_interaction(&conversation.id, &message.id, question())
                .await
                .unwrap();
            let reply = InteractionReply {
                request_id: request.id,
                kind,
                content: None,
            };
            let message = db
                .reply_interaction(&conversation.id, &reply, None)
                .await
                .unwrap();
            assert!(message
                .content
                .contains(if kind == InteractionReplyKind::Cancel {
                    "Cancel this task"
                } else {
                    "decide for me on this question only"
                }));
            assert_eq!(
                db.interaction_state(&conversation.id)
                    .await
                    .unwrap()
                    .requests
                    .last()
                    .unwrap()
                    .reply
                    .as_ref()
                    .unwrap()
                    .kind,
                kind
            );
        }
    }

    #[tokio::test]
    async fn model_claims_are_not_receipts_and_confirmed_file_receipts_are_scoped_and_deduplicated()
    {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::open(&dir.path().join("router.db")).await.unwrap();
        let a = db.create_conversation(None).await.unwrap();
        let b = db.create_conversation(None).await.unwrap();
        db.append(&a.id, "user", "Fix the project", "complete")
            .await
            .unwrap();
        let message = db
            .append(
                &a.id,
                "assistant",
                "I saved everything and ran tests",
                "complete",
            )
            .await
            .unwrap();
        assert!(db
            .interaction_state(&a.id)
            .await
            .unwrap()
            .receipts
            .is_empty());
        assert!(db
            .record_file_saved(&b.id, &message.id, "main.ts".into(), "verified-hash".into())
            .await
            .is_err());
        for _ in 0..2 {
            db.record_file_saved(&a.id, &message.id, "main.ts".into(), "verified-hash".into())
                .await
                .unwrap();
        }
        let state = db.interaction_state(&a.id).await.unwrap();
        assert_eq!(state.receipts.len(), 1);
        assert_eq!(state.receipts[0].kind, "file_saved");
        assert!(state.context().unwrap().contains("verified-hash"));
    }
}

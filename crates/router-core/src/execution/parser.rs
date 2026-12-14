use crate::core::errors::{normalize, AppError, Result};
use serde_json::Value;
#[derive(Default)]
pub struct CodexParser {
    pub content: String,
    pub session: Option<String>,
    pub usage: Option<Value>,
    pub completed: bool,
    pub model: Option<String>,
}
impl CodexParser {
    pub fn line(&mut self, line: &str) -> Result<bool> {
        let event: Value = serde_json::from_str(line)?;
        match event["type"].as_str() {
            Some("thread.started") => {
                self.session = event["thread_id"].as_str().map(str::to_string)
            }
            Some("item.completed") if event["item"]["type"] == "agent_message" => {
                let text = event["item"]["text"].as_str().ok_or_else(|| {
                    AppError::new("MALFORMED_OUTPUT", "Codex returned a message without text.")
                })?;
                if !self.content.is_empty() {
                    self.content.push_str("\n\n");
                }
                self.content.push_str(text);
                return Ok(true);
            }
            Some("turn.completed") => {
                self.completed = true;
                if event["usage"].is_object() {
                    self.usage = Some(event["usage"].clone());
                }
            }
            Some("turn.failed") | Some("error") => {
                return Err(normalize(
                    event["error"]["message"]
                        .as_str()
                        .or(event["message"].as_str())
                        .unwrap_or("Provider error"),
                ))
            }
            _ => {}
        }
        Ok(false)
    }
    pub fn validate(&self) -> Result<()> {
        if !self.completed || self.content.trim().is_empty() {
            Err(AppError::new(
                "MALFORMED_OUTPUT",
                "Codex did not report a completed turn with an answer.",
            ))
        } else {
            Ok(())
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn structured_events() {
        let mut p = CodexParser::default();
        assert!(p.line("not json").is_err());
        p.line(r#"{"type":"item.completed","item":{"type":"agent_message","text":"Actual"}}"#)
            .unwrap();
        assert!(p.validate().is_err());
        p.line(r#"{"type":"turn.completed","usage":{"input_tokens":4}}"#)
            .unwrap();
        assert!(p.validate().is_ok());
        assert!(p.model.is_none());
        assert_eq!(p.content, "Actual");
    }
    #[test]
    fn failed_turn() {
        let mut p = CodexParser::default();
        assert_eq!(
            p.line(r#"{"type":"turn.failed","error":{"message":"quota exceeded private"}}"#)
                .unwrap_err()
                .code,
            "QUOTA"
        );
    }
}

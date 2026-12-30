use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ActiveChatInfo {
    pub execution_id: String,
    pub conversation_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
    pub id: String,
    #[serde(default = "chat_workspace")]
    pub workspace: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub project_id: Option<String>,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub favorite: bool,
}
fn chat_workspace() -> String {
    "chat".into()
}

#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversationContext {
    pub conversation_id: String,
    pub workspace: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub project_root: Option<String>,
    pub instructions: String,
    pub project_instructions: String,
    pub use_global_context: bool,
    pub use_global_memory: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    pub id: String,
    pub conversation_id: String,
    pub role: String,
    pub content: String,
    pub provider_id: Option<String>,
    pub model_id: Option<String>,
    pub category: Option<String>,
    pub routing_reason: Option<String>,
    pub status: String,
    pub error_code: Option<String>,
    pub provider_conversation_id: Option<String>,
    pub created_at: String,
    pub sequence: i64,
    #[serde(default)]
    pub blocks: Vec<crate::render::Block>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ConversationDetail {
    #[serde(flatten)]
    pub conversation: Conversation,
    pub messages: Vec<Message>,
    pub has_more: bool,
    pub total_messages: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub interaction_state: Option<super::interaction::InteractionState>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProviderConfig {
    pub provider_id: String,
    pub enabled: bool,
    // Read old settings/backups without restoring the retired request cap.
    #[serde(default, skip_serializing)]
    #[ts(skip)]
    pub daily_limit: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    #[serde(skip)]
    #[ts(skip)]
    pub context_token_mode: bool,
    #[serde(skip)]
    #[ts(skip)]
    pub context_overhead_tokens: usize,
    pub default_provider: String,
    pub fallback_enabled: bool,
    pub confirm_fallback: bool,
    #[serde(default, skip_serializing)]
    #[ts(skip)]
    pub daily_limit: i64,
    pub context_chars: usize,
    pub timeout_seconds: u64,
    pub onboarding_complete: bool,
    pub rules: BTreeMap<String, String>,
    pub providers: Vec<ProviderConfig>,
    #[serde(default)]
    pub memory_enabled: bool,
    #[serde(default = "memory_limit")]
    pub memory_limit: usize,
    #[serde(default)]
    pub project_context: String,
    #[serde(default = "default_mode")]
    pub default_mode: String,
    // Legacy preferences are accepted on import, but never exposed or applied.
    #[serde(default, skip_serializing)]
    #[ts(skip)]
    pub restore_conversation: bool,
    #[serde(default = "default_true", skip_serializing)]
    #[ts(skip)]
    pub show_routing_details: bool,
    #[serde(default = "retry_limit")]
    pub retry_limit: u8,
    #[serde(default = "warm_minutes")]
    pub window_warm_minutes: u64,
    #[serde(default = "default_true")]
    pub compaction_enabled: bool,
    #[serde(default = "compaction_trigger")]
    pub compaction_trigger_percent: u8,
    #[serde(default = "compaction_target")]
    pub compaction_target_chars: usize,
    #[serde(default = "compaction_keep")]
    pub compaction_keep_messages: usize,
}
fn compaction_trigger() -> u8 {
    80
}
fn compaction_target() -> usize {
    4000
}
fn compaction_keep() -> usize {
    8
}
fn warm_minutes() -> u64 {
    2
}
fn memory_limit() -> usize {
    5
}
fn default_mode() -> String {
    "auto".into()
}
fn default_true() -> bool {
    true
}
fn retry_limit() -> u8 {
    1
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            context_token_mode: false,
            context_overhead_tokens: 0,
            default_provider: "openai".into(),
            fallback_enabled: true,
            confirm_fallback: true,
            daily_limit: 0,
            context_chars: 24000,
            timeout_seconds: 180,
            onboarding_complete: false,
            rules: crate::routing::categories()
                .iter()
                .map(|c| (c.to_string(), "openai".into()))
                .collect(),
            providers: ["openai", "google", "claude"]
                .iter()
                .map(|p| ProviderConfig {
                    provider_id: p.to_string(),
                    enabled: true,
                    daily_limit: 0,
                })
                .collect(),
            memory_enabled: false,
            memory_limit: 5,
            project_context: String::new(),
            default_mode: "auto".into(),
            restore_conversation: false,
            show_routing_details: true,
            retry_limit: 1,
            window_warm_minutes: 2,
            compaction_enabled: true,
            compaction_trigger_percent: 80,
            compaction_target_chars: 4000,
            compaction_keep_messages: 8,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub id: String,
    pub name: String,
    pub state: String,
    pub detail: String,
    pub enabled: bool,
    pub installed: bool,
    pub eligible: bool,
    pub last_successful_at: Option<String>,
    pub capabilities: Vec<String>,
    pub models: Vec<String>,
    pub quota: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub id: String,
    pub title: String,
    pub content: String,
    pub enabled: bool,
    pub conversation_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub project_id: Option<String>,
    pub project: String,
    pub expires_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MemoryInput {
    pub id: Option<String>,
    pub title: String,
    pub content: String,
    pub enabled: bool,
    pub conversation_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project: String,
    pub expires_at: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DocumentInput {
    pub name: String,
    pub text: String,
    pub description: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChatInput {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub documents: Vec<DocumentInput>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<super::attachments::ImageAttachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub workspace_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub design_has_artwork: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub interaction_reply: Option<super::interaction::InteractionReply>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub workspace: Option<String>,
    pub conversation_id: String,
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_context: Option<String>,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub model_id: Option<String>,
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub reasoning_effort: Option<String>,
    pub retry_message_id: Option<String>,
    #[serde(default)]
    pub confirm_fallback: bool,
    pub confirmed_provider: Option<String>,
}
#[derive(Debug, Clone, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct ExecutionEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub owner_generation: Option<String>,
    pub execution_id: String,
    pub conversation_id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub data: serde_json::Value,
}
pub fn now() -> String {
    utc_timestamp(time::OffsetDateTime::now_utc())
}
pub(crate) fn utc_timestamp(value: time::OffsetDateTime) -> String {
    value
        .to_offset(time::UtcOffset::UTC)
        .format(time::macros::format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .expect("The fixed UTC timestamp format supports every stored date")
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}

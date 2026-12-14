//! Internal model-aware context policy. Stored legacy tuning is never consulted.
use crate::{
    core::{errors::Result, models::Settings},
    database::Database,
    providers::{
        accounts,
        agents::{self, AgentModel},
    },
};
pub const COMPACT_PERCENT: u8 = 80;
pub fn tokens(text: &str) -> usize {
    use sha2::{Digest, Sha256};
    use std::{
        collections::HashMap,
        sync::{Mutex, OnceLock},
    };
    static COUNTS: OnceLock<Mutex<HashMap<[u8; 32], usize>>> = OnceLock::new();
    let digest: [u8; 32] = Sha256::digest(text.as_bytes()).into();
    let cache = COUNTS.get_or_init(Default::default);
    if let Some(count) = cache
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .get(&digest)
        .copied()
    {
        return count;
    }
    let count = tiktoken_rs::o200k_base_singleton()
        .encode_ordinary(text)
        .len();
    let mut cache = cache.lock().unwrap_or_else(|error| error.into_inner());
    if cache.len() >= 8192 {
        cache.clear();
    }
    cache.insert(digest, count);
    count
}
pub fn window(provider: &str, model: Option<&AgentModel>) -> usize {
    if let Some(size) = model.and_then(|model| model.context_window_tokens) {
        return size.clamp(8192, 10_000_000);
    }
    let id = model
        .map(|model| model.id.to_ascii_lowercase())
        .unwrap_or_default();
    if id.contains("[1m]") {
        return 1_000_000;
    }
    if id.starts_with("gemini-") {
        return 1_048_576;
    }
    if id.starts_with("gpt-5.4-mini") || id.starts_with("gpt-5.4-nano") {
        return 400_000;
    }
    if id.starts_with("gpt-6")
        || ["gpt-5.4", "gpt-5.5", "gpt-5.6"]
            .iter()
            .any(|prefix| id.starts_with(prefix))
    {
        return 1_000_000;
    }
    if id.starts_with("claude-") || provider == "claude" {
        if [
            "claude-opus-5",
            "claude-sonnet-5",
            "claude-haiku-5",
            "claude-fable-5",
            "claude-mythos-5",
            "-4-7",
            "-4-8",
            "-4.7",
            "-4.8",
        ]
        .iter()
        .any(|family| id.contains(family))
        {
            return 1_000_000;
        }
        return 200_000;
    }
    if id.starts_with("gpt-5") {
        return 400_000;
    }
    128_000
}
pub fn apply(settings: &Settings, provider: &str, model: Option<&AgentModel>) -> Settings {
    let mut settings = settings.clone();
    settings.context_token_mode = true;
    settings.context_chars = window(provider, model);
    settings.compaction_enabled = true;
    settings.compaction_trigger_percent = COMPACT_PERCENT;
    settings.compaction_target_chars = (settings.context_chars / 32).clamp(4_000, 32_000);
    settings.compaction_keep_messages = 8;
    settings
}
pub fn input_budget(settings: &Settings) -> usize {
    if !settings.context_token_mode {
        return settings.context_chars;
    }
    settings
        .context_chars
        .saturating_sub((settings.context_chars / 10).clamp(2048, 65536))
}
pub async fn settings_for(
    db: &Database,
    settings: &Settings,
    provider: &str,
    model: Option<&str>,
    account: Option<&str>,
) -> Result<Settings> {
    if provider == "acp" {
        return Ok(apply(settings, provider, None));
    }
    let account = accounts::resolve(db, provider, account).await?;
    accounts::within(account, async {
        let config = agents::connection(db, provider).await?;
        let selected = model.or(config.model.as_deref());
        let found = config
            .models
            .iter()
            .find(|entry| Some(entry.id.as_str()) == selected);
        let fallback = selected.map(|id| AgentModel {
            id: id.into(),
            ..Default::default()
        });
        Ok(apply(settings, provider, found.or(fallback.as_ref())))
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn model_windows_override_legacy_tuning_and_keep_eighty_percent_automatic() {
        let old = Settings {
            context_chars: 17000,
            compaction_enabled: false,
            compaction_trigger_percent: 50,
            ..Default::default()
        };
        let large = apply(
            &old,
            "google",
            Some(&AgentModel {
                id: "gemini-4-argon".into(),
                ..Default::default()
            }),
        );
        assert_eq!(large.context_chars, 1_048_576);
        assert!(large.compaction_enabled);
        assert_eq!(large.compaction_trigger_percent, 80);
        let smaller = apply(
            &old,
            "google",
            Some(&AgentModel {
                id: "gemini-4-argon".into(),
                context_window_tokens: Some(256_000),
                ..Default::default()
            }),
        );
        assert_eq!(smaller.context_chars, 256_000);
        assert!(input_budget(&smaller) < 256_000);
        assert_eq!(
            window(
                "claude",
                Some(&AgentModel {
                    id: "claude-sonnet-4-6".into(),
                    ..Default::default()
                })
            ),
            200_000
        );
        assert_eq!(
            window(
                "claude",
                Some(&AgentModel {
                    id: "claude-sonnet-4-6[1m]".into(),
                    ..Default::default()
                })
            ),
            1_000_000
        );
    }
    #[test]
    fn counts_multilingual_tokens_instead_of_characters() {
        assert!(tokens("hello world") < "hello world".len());
        assert!(tokens("বাংলা বাংলা हिन्दी 日本語") > 0);
    }
}

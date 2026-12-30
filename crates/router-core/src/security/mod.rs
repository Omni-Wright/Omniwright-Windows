use crate::core::{
    errors::{AppError, Result},
    models::Settings,
};
pub fn text(value: &str, max: usize) -> Result<()> {
    if value.trim().is_empty() || value.chars().count() > max || value.contains('\0') {
        Err(AppError::new(
            "VALIDATION",
            "A required text field is empty or exceeds its size limit.",
        ))
    } else {
        Ok(())
    }
}
pub fn id(value: &str) -> Result<()> {
    if value.is_empty()
        || value.len() > 100
        || !value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Err(AppError::new("VALIDATION", "Invalid record identifier."))
    } else {
        Ok(())
    }
}
pub const ACCOUNT_PROVIDERS: [&str; 3] = ["openai", "google", "claude"];
pub fn guest_provider(value: &str) -> bool {
    value == "auto" || ACCOUNT_PROVIDERS.contains(&value)
}
pub fn provider(value: &str) -> Result<()> {
    if ACCOUNT_PROVIDERS.contains(&value) || ["acp", "api", "orchestrator"].contains(&value) {
        Ok(())
    } else {
        Err(AppError::new(
            "UNSUPPORTED",
            "This provider is unsupported. No command was executed.",
        ))
    }
}
pub fn settings(s: &Settings) -> Result<()> {
    provider(&s.default_provider)?;
    if !["auto", "openai", "google", "claude"].contains(&s.default_mode.as_str())
        || !(17000..=100000).contains(&s.context_chars)
        || !(10..=600).contains(&s.timeout_seconds)
        || s.memory_limit > 20
        || s.project_context.chars().count() > 8000
        || s.retry_limit > 1
        || s.window_warm_minutes > 30
        || !(50..=95).contains(&s.compaction_trigger_percent)
        || !(500..=8000).contains(&s.compaction_target_chars)
        || !(2..=40).contains(&s.compaction_keep_messages)
    {
        return Err(AppError::new(
            "VALIDATION",
            "Settings are outside the supported limits.",
        ));
    }
    if s.providers.len() != ACCOUNT_PROVIDERS.len()
        || s.providers
            .iter()
            .any(|provider| !ACCOUNT_PROVIDERS.contains(&provider.provider_id.as_str()))
        || s.providers
            .iter()
            .map(|p| &p.provider_id)
            .collect::<std::collections::HashSet<_>>()
            .len()
            != ACCOUNT_PROVIDERS.len()
    {
        return Err(AppError::new(
            "VALIDATION",
            "Every provider must appear exactly once.",
        ));
    }
    for p in &s.providers {
        provider(&p.provider_id)?;
    }
    if s.rules.len() != 10 {
        return Err(AppError::new(
            "VALIDATION",
            "All ten routing categories are required.",
        ));
    }
    for category in crate::routing::categories() {
        provider(
            s.rules
                .get(*category)
                .ok_or_else(|| AppError::new("VALIDATION", "Missing routing rule."))?,
        )?;
    }
    Ok(())
}
pub fn fts_query(query: &str) -> String {
    query
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| s.len() > 1)
        .take(12)
        .map(|s| format!("\"{}\"*", s))
        .collect::<Vec<_>>()
        .join(" OR ")
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates() {
        assert!(id("../secret").is_err());
        assert!(provider("cmd.exe").is_err());
        assert!(settings(&Settings::default()).is_ok());
        assert_eq!(
            fts_query("hello OR \"world\""),
            "\"hello\"* OR \"OR\"* OR \"world\"*"
        );
    }
    #[test]
    fn optional_acp_cannot_replace_a_required_account_provider() {
        let mut settings = Settings::default();
        settings.providers[2].provider_id = "acp".into();
        assert!(super::settings(&settings).is_err());
    }
    #[test]
    fn canonical_guest_providers_do_not_create_alias_slots() {
        assert!(guest_provider("auto"));
        for provider in ACCOUNT_PROVIDERS {
            assert!(guest_provider(provider));
            assert!(super::provider(provider).is_ok());
        }
        for provider in ["acp", "api", "orchestrator"] {
            assert!(!guest_provider(provider));
            assert!(super::provider(provider).is_ok());
        }
        for alias in [
            "gpt",
            "codex",
            "chatgpt",
            "OpenAI",
            "gemini",
            "antigravity",
            "anthropic",
            "claude-code",
            "openai:default",
        ] {
            assert!(!guest_provider(alias));
            assert!(super::provider(alias).is_err());
        }
    }
}

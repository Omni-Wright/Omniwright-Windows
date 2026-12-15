use crate::core::{
    errors::{AppError, Result},
    models::{ProviderStatus, Settings},
};
use regex::Regex;
use serde::Serialize;
use std::sync::OnceLock;
pub mod automatic;
pub fn categories() -> &'static [&'static str] {
    &[
        "mathematics",
        "science",
        "coding",
        "debugging",
        "reasoning",
        "writing",
        "summarization",
        "research",
        "data_analysis",
        "conversation",
    ]
}
pub fn classify(prompt: &str, previous: Option<&str>) -> String {
    static RULES: OnceLock<Vec<(&str, Regex)>> = OnceLock::new();
    let rules=RULES.get_or_init(||[
 ("debugging",r"(?i)\b(debug|bug|error|exception|stacktrace|fix|crash|failing)\b"),
 ("summarization",r"(?i)\b(summari[sz]e|summary|tldr|condense|key points)\b"),
 ("data_analysis",r"(?i)\b(csv|dataset|data analysis|dataframe|spreadsheet|regression|correlation)\b"),
 ("mathematics",r"(?i)\b(math|equation|integral|derivative|algebra|calculus|probability|theorem|solve|calculate)\b|\d\s*[+*/=^]\s*\d"),
 ("science",r"(?i)\b(physics|quantum|gravity|thermodynamic\w*|chemistry|molecule|scientific|relativity|biology)\b"),
 ("coding",r"(?i)\b(code|implement|function|typescript|python|javascript|react|algorithm|binary search|sql|program|software|api)\b"),
 ("writing",r"(?i)\b(write|rewrite|draft|edit|proofread|essay|poem|email|story|tone)\b"),
 ("research",r"(?i)\b(research|sources|citations|investigate|literature|look up|find studies)\b"),
 ("reasoning",r"(?i)\b(reason|logic|compare|trade.?offs|analy[sz]e|why|evaluate|decision|plan)\b")].into_iter().filter_map(|(c,r)|Regex::new(r).ok().map(|r|(c,r))).collect());
    if let Some((category, _)) = rules.iter().find(|(_, r)| r.is_match(prompt)) {
        return category.to_string();
    }
    if ["continue", "go on", "explain more", "what about", "and "]
        .iter()
        .any(|p| prompt.trim().to_lowercase().starts_with(p))
    {
        if let Some(previous) = previous {
            return classify(previous, None);
        }
    }
    "conversation".into()
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    pub provider: String,
    pub category: String,
    pub reason: String,
    pub fallbacks: Vec<String>,
    pub automatic: bool,
    pub confirmation_required: bool,
    pub alternatives: Vec<String>,
    pub model: Option<String>,
}
pub fn decide(
    prompt: &str,
    mode: &str,
    available: &[ProviderStatus],
    settings: &Settings,
    previous: Option<&str>,
) -> Result<Decision> {
    let category = classify(prompt, previous);
    let automatic = mode == "auto";
    if !automatic {
        crate::security::provider(mode)?;
    }
    let desired = if automatic {
        if category == "conversation" {
            &settings.default_provider
        } else {
            settings
                .rules
                .get(&category)
                .unwrap_or(&settings.default_provider)
        }
    } else {
        mode
    };
    let enabled = |id: &str| {
        settings
            .providers
            .iter()
            .find(|p| p.provider_id == id)
            .map(|p| p.enabled)
            .unwrap_or(false)
    };
    let alternatives = available
        .iter()
        .filter(|p| p.enabled)
        .map(|p| p.id.clone())
        .collect::<Vec<_>>();
    if !automatic && desired == "api" {
        if !available
            .iter()
            .any(|p| p.id == "api" && p.enabled && p.eligible)
        {
            return Err(AppError::new(
                "API_ACCOUNT",
                "Add an enabled API connection and configure its credentials in Providers.",
            ));
        }
        return Ok(Decision {
            provider: "api".into(),
            category,
            reason:
                "You selected a direct API model. This request uses your API provider's billing."
                    .into(),
            fallbacks: vec![],
            automatic: false,
            confirmation_required: false,
            alternatives,
            model: None,
        });
    }
    if !automatic && desired == "orchestrator" {
        if !available
            .iter()
            .any(|p| p.id == "orchestrator" && p.enabled && p.eligible)
        {
            return Err(AppError::new(
                "ORCHESTRATOR",
                "Choose an enabled orchestrator whose exact models are available.",
            ));
        }
        return Ok(Decision {provider:"orchestrator".into(),category,reason:"You selected a named orchestrator. Its exact orchestrator and executor models are fixed in Settings; each stage uses its selected account's billing.".into(),fallbacks:vec![],automatic:false,confirmation_required:false,alternatives,model:None});
    }
    if !automatic && desired == "acp" {
        if !available
            .iter()
            .any(|p| p.id == "acp" && p.enabled && p.eligible)
        {
            return Err(AppError::new(
                "ACP_DISABLED",
                "Configure an authorized ACP agent first.",
            ));
        }
        return Ok(Decision {
            provider: "acp".into(),
            category,
            reason: "Run the locally configured agent? Its own billing and tool permissions apply."
                .into(),
            fallbacks: vec![],
            automatic: false,
            confirmation_required: true,
            alternatives,
            model: None,
        });
    }
    if !automatic && desired != "openai" {
        if !enabled(desired) {
            return Err(AppError::new(
                "PROVIDER_DISABLED",
                "This provider is disabled in settings.",
            ));
        }
        if let Some(provider) = available
            .iter()
            .find(|p| p.id == desired && p.capabilities.iter().any(|c| c == "native-agent"))
        {
            if !provider.eligible {
                return Err(AppError::new(
                    "PROVIDER_UNAVAILABLE",
                    "Finish signing in to this agent in Providers before sending.",
                ));
            }
            return Ok(Decision {
                provider: desired.into(),
                category,
                reason: "You selected this official agent runtime. Its account allowance applies."
                    .into(),
                fallbacks: vec![],
                automatic: false,
                confirmation_required: false,
                alternatives,
                model: None,
            });
        }
        return Err(AppError::new(
            "PROVIDER_UNAVAILABLE",
            "Set up this official agent in Providers before sending.",
        ));
    }
    let direct = available
        .iter()
        .filter(|p| {
            p.eligible
                && p.enabled
                && enabled(&p.id)
                && !p.capabilities.iter().any(|v| v == "manual-only")
        })
        .map(|p| p.id.clone())
        .collect::<Vec<_>>();
    if direct.iter().any(|p| p == desired) {
        return Ok(Decision {
            provider: desired.into(),
            reason: if automatic {
                format!("Selected {desired} for {category} using your routing preferences and eligible connections.")
            } else {
                "Manual selection overrides automatic routing.".into()
            },
            category,
            fallbacks: if settings.fallback_enabled {
                direct
                    .iter()
                    .filter(|p| p.as_str() != desired)
                    .cloned()
                    .collect()
            } else {
                vec![]
            },
            automatic,
            confirmation_required: false,
            alternatives,
            model: None,
        });
    }
    if !automatic {
        return Err(AppError::new(
            "PROVIDER_UNAVAILABLE",
            "This agent is not ready. Open Providers to install, sign in and test it.",
        ));
    }
    if settings.fallback_enabled {
        if let Some(next) = direct.first() {
            return Ok(Decision{provider:next.clone(),category,reason:format!("Your preferred provider {desired} is unavailable. {next} is an eligible account-backed alternative."),fallbacks:vec![],automatic,confirmation_required:settings.confirm_fallback,alternatives,model:None});
        }
    }
    Err(AppError::new("NO_PROVIDER","No account-backed agent is ready. Open Providers to set up Codex, Antigravity or Claude Code."))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_categories() {
        for (p, c) in [
            ("Solve equation", "mathematics"),
            ("quantum physics", "science"),
            ("implement Python", "coding"),
            ("debug crash", "debugging"),
            ("compare choices", "reasoning"),
            ("draft email", "writing"),
            ("summarize text", "summarization"),
            ("research citations", "research"),
            ("csv dataset", "data_analysis"),
            ("hello", "conversation"),
        ] {
            assert_eq!(classify(p, None), c);
        }
        assert_eq!(classify("Continue", Some("debug crash")), "debugging");
    }
    #[test]
    fn missing_native_agent_does_not_silently_handoff() {
        let s = Settings::default();
        assert!(decide("Hello", "google", &[], &s, None).is_err());
        assert!(decide("Hello", "auto", &[], &s, None).is_err());
        assert!(decide("Hello", "openai", &[], &s, None).is_err());
    }
    fn ready(id: &str, capabilities: &[&str]) -> ProviderStatus {
        ProviderStatus {
            id: id.into(),
            name: id.into(),
            state: "unverified".into(),
            detail: "Fixture".into(),
            enabled: true,
            installed: true,
            eligible: true,
            last_successful_at: None,
            capabilities: capabilities.iter().map(|s| s.to_string()).collect(),
            models: vec![],
            quota: "Fixture".into(),
        }
    }
    #[test]
    fn native_agent_manual_selection_and_auto_opt_in_are_distinct() {
        let mut settings = Settings::default();
        settings.default_provider = "google".into();
        let mut providers = vec![
            ready("openai", &["text"]),
            ready("google", &["text", "native-agent", "manual-only"]),
        ];
        let manual = decide("Hello", "google", &providers, &settings, None).unwrap();
        assert!(!manual.automatic);
        assert_eq!(manual.provider, "google");
        assert!(!manual.reason.contains("handoff"));
        let automatic = decide("Hello", "auto", &providers, &settings, None).unwrap();
        assert_eq!(automatic.provider, "openai");
        providers[1].capabilities.retain(|c| c != "manual-only");
        let automatic = decide("Hello", "auto", &providers, &settings, None).unwrap();
        assert_eq!(automatic.provider, "google");
    }
    #[test]
    fn native_agent_fallback_respects_confirmation_preference() {
        let mut settings = Settings::default();
        settings.confirm_fallback = true;
        let providers = vec![ready("claude", &["text", "native-agent"])];
        let decision = decide("Hello", "auto", &providers, &settings, None).unwrap();
        assert_eq!(decision.provider, "claude");
        assert!(decision.confirmation_required);
        settings.confirm_fallback = false;
        assert!(
            !decide("Hello", "auto", &providers, &settings, None)
                .unwrap()
                .confirmation_required
        );
    }
    #[test]
    fn signed_out_native_agent_never_silently_becomes_an_external_handoff() {
        let settings = Settings::default();
        let mut provider = ready("google", &["native-agent"]);
        provider.eligible = false;
        assert_eq!(
            decide("Hello", "google", &[provider], &settings, None)
                .unwrap_err()
                .code,
            "PROVIDER_UNAVAILABLE"
        );
    }
}

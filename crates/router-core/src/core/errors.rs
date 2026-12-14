use serde::Serialize;
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{message}")]
pub struct AppError {
    pub code: String,
    pub message: String,
}
pub type Result<T> = std::result::Result<T, AppError>;
impl AppError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }
}
impl From<rusqlite::Error> for AppError {
    fn from(e: rusqlite::Error) -> Self {
        tracing::warn!(kind="database",error_type=?std::mem::discriminant(&e),"Database operation failed");
        Self::new("DATABASE","The local database operation failed. The transaction was rolled back where applicable.")
    }
}
impl From<std::io::Error> for AppError {
    fn from(_: std::io::Error) -> Self {
        Self::new(
            "IO",
            "A local file or provider process could not be accessed.",
        )
    }
}
impl From<serde_json::Error> for AppError {
    fn from(_: serde_json::Error) -> Self {
        Self::new("MALFORMED_OUTPUT", "Unrecognized structured data.")
    }
}
pub fn normalize(text: &str) -> AppError {
    let t = text.to_lowercase();
    if t.contains("quota")
        || t.contains("429")
        || t.contains("rate limit")
        || t.contains("usage limit")
        || t.contains("usage_limit_reached")
    {
        AppError::new(
            "QUOTA",
            "The provider reported a usage limit. No automatic paid fallback is permitted.",
        )
    } else if t.contains("model")
        && [
            "not available",
            "not found",
            "not supported",
            "does not exist",
            "not have access",
            "not entitled",
        ]
        .iter()
        .any(|s| t.contains(s))
    {
        AppError::new(
            "MODEL_UNAVAILABLE",
            "This account cannot currently use the requested model.",
        )
    } else if t.contains("api key") || t.contains("api_key") {
        AppError::new(
            "API_KEY_BLOCKED",
            "Separately billed API-key authentication is blocked. Use official ChatGPT sign-in.",
        )
    } else if ["auth", "401", "403", "login", "credential"]
        .iter()
        .any(|p| t.contains(p))
    {
        AppError::new(
            "AUTH_REQUIRED",
            "Sign in through the official Codex runtime and test the connection again.",
        )
    } else if t.contains("session") || t.contains("thread") {
        AppError::new("SESSION_INVALID","The provider session could not be resumed. Retry explicitly to rebuild context from your saved messages.")
    } else if ["network", "connect", "socket", "dns"]
        .iter()
        .any(|p| t.contains(p))
    {
        AppError::new(
            "NETWORK",
            "The provider could not connect. Check your network and retry.",
        )
    } else {
        AppError::new("PROVIDER_ERROR","The official provider runtime failed. Check it directly for diagnostics, then retry explicitly.")
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts_diagnostics() {
        assert!(!normalize("private-token secret").message.contains("secret"));
        assert_eq!(normalize("quota exceeded").code, "QUOTA");
        assert_eq!(
            normalize("You've hit your usage limit. Upgrade or try again later").code,
            "QUOTA"
        );
        assert_eq!(normalize("usage_limit_reached").code, "QUOTA");
        assert_eq!(normalize("API key secret").code, "API_KEY_BLOCKED");
        assert_eq!(
            normalize("You do not have access to this model").code,
            "MODEL_UNAVAILABLE"
        );
        assert_eq!(normalize("authentication failed").code, "AUTH_REQUIRED");
    }
}

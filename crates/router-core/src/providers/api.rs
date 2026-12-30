//! User-selected, separately billed model endpoints. Never an automatic CLI fallback.
use super::{
    accounts::{AccountRef, AccountUsage, ProviderAccount},
    agents::{AgentConnection, AgentModel},
    Provider, ProviderReply,
};
use crate::{
    core::{
        errors::{AppError, Result},
        models::ProviderStatus,
    },
    database::Database,
};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    path::Path,
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
#[path = "api_tests.rs"]
mod tests;
#[path = "api_transport.rs"]
mod transport;
const CONFIG: &str = "api-model-connections";
const KEYS: &str = "api-model-keys";
const STORED: &str = "${stored}";
#[derive(Serialize, Deserialize)]
struct StoredKey {
    ciphertext: String,
    origin: String,
}
type Keys = BTreeMap<String, StoredKey>;
fn origin(connection: &Connection) -> Result<String> {
    Ok(
        reqwest::Url::parse(&connection.url.replace("{model}", "model"))
            .map_err(|_| invalid("Invalid API endpoint URL."))?
            .origin()
            .ascii_serialization(),
    )
}
fn enabled() -> bool {
    true
}
fn record_id() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn output_limit() -> u32 {
    4096
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Format {
    OpenaiChat,
    OpenaiResponses,
    Anthropic,
    Gemini,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApiModel {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub context_window: usize,
    #[serde(default = "output_limit")]
    pub max_output_tokens: u32,
    #[serde(default)]
    pub vision: bool,
    #[serde(default)]
    pub reasoning_efforts: Vec<String>,
    #[serde(default)]
    pub native_tools: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Connection {
    #[serde(default = "record_id")]
    pub id: String,
    pub name: String,
    pub format: Format,
    pub url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "enabled")]
    pub enabled: bool,
    pub models: Vec<ApiModel>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Config {
    pub schema_version: u32,
    pub connections: Vec<Connection>,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            schema_version: 1,
            connections: vec![],
        }
    }
}
fn invalid(message: &str) -> AppError {
    AppError::new("API_CONFIG", message)
}
fn env_name(value: &str) -> Option<&str> {
    value.strip_prefix("${env:")?.strip_suffix('}')
}
fn validate(config: &Config) -> Result<()> {
    if config.schema_version != 1 || config.connections.len() > 50 {
        return Err(invalid(
            "Use schemaVersion 1 and at most 50 API connections.",
        ));
    }
    let mut ids = HashSet::new();
    let mut total = 0;
    for connection in &config.connections {
        if !uuid::Uuid::parse_str(&connection.id).is_ok_and(|id| id.to_string() == connection.id)
            || !ids.insert(&connection.id)
        {
            return Err(invalid(
                "Connection IDs must be distinct UUIDs. Omit id when adding a new connection.",
            ));
        }
        if connection.name.trim().is_empty()
            || connection.name.len() > 100
            || connection.name.chars().any(char::is_control)
        {
            return Err(invalid(
                "Connection names must contain 1 to 100 characters.",
            ));
        }
        let url = reqwest::Url::parse(&connection.url.replace("{model}", "model"))
            .map_err(|_| invalid("Enter a valid full API endpoint URL."))?;
        let local = url.host_str().is_some_and(|host| {
            host == "localhost"
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
        if !(url.scheme() == "https" || (url.scheme() == "http" && local))
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
            || url.query_pairs().any(|(key, _)| {
                matches!(
                    key.to_ascii_lowercase().as_str(),
                    "key" | "api_key" | "apikey" | "token" | "access_token"
                )
            })
        {
            return Err(invalid("Use HTTPS (or HTTP on localhost), without credentials, API keys or fragments in the endpoint URL."));
        }
        if connection.format == Format::Gemini {
            let probe = reqwest::Url::parse(&connection.url.replace("{model}", "another-model"))
                .map_err(|_| invalid("Invalid Gemini endpoint URL."))?;
            if connection.url.matches("{model}").count() != 1
                || url.origin() != probe.origin()
                || url.query() != probe.query()
                || url.path() == probe.path()
            {
                return Err(invalid("Gemini endpoint URLs must contain {model} once in the path, for example /models/{model}:streamGenerateContent?alt=sse."));
            }
        }
        if connection.format != Format::Gemini && connection.url.contains("{model}") {
            return Err(invalid(
                "Only Gemini endpoint URLs use a {model} placeholder.",
            ));
        }
        if connection.api_key.len() > 8192 || connection.api_key.chars().any(char::is_control) {
            return Err(invalid("Invalid API key. Keys must be a single line."));
        }
        if let Some(name) = env_name(&connection.api_key) {
            if name.is_empty()
                || name.len() > 128
                || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
            {
                return Err(invalid(
                    "Use ${env:VARIABLE_NAME} for an environment-variable API key.",
                ));
            }
        } else if connection.api_key.starts_with("${") && connection.api_key != STORED {
            return Err(invalid(
                "Unknown API key reference. Use ${stored} or ${env:VARIABLE_NAME}.",
            ));
        }
        if connection.models.is_empty() || connection.models.len() > 200 {
            return Err(invalid("Each API connection needs 1 to 200 models."));
        }
        total += connection.models.len();
        let mut models = HashSet::new();
        for model in &connection.models {
            if model.native_tools.len() > 1
                || model.native_tools.iter().any(|tool| tool != "web-search")
                || (!model.native_tools.is_empty()
                    && !matches!(
                        connection.format,
                        Format::OpenaiResponses | Format::Anthropic
                    ))
            {
                return Err(invalid("nativeTools currently supports only web-search on OpenAI Responses or Anthropic Messages endpoints."));
            }
            if !super::agents::valid_model(&model.id)
                || model.id.split('/').any(|part| matches!(part, "." | ".."))
                || !models.insert(&model.id)
                || model.name.len() > 200
            {
                return Err(invalid(
                    "Models need distinct valid IDs and names of at most 200 characters.",
                ));
            }
            if connection.format == Format::Gemini
                && model.id.trim_start_matches("models/").contains('/')
            {
                return Err(invalid(
                    "Use a Gemini model ID without additional path segments.",
                ));
            }
            if !(8192..=10_000_000).contains(&model.context_window)
                || model.max_output_tokens == 0
                || model.max_output_tokens > 128_000
                || model.max_output_tokens as usize >= model.context_window
            {
                return Err(invalid("Set contextWindow to 8192–10000000 and maxOutputTokens to 1–128000, below the context window."));
            }
            if model.reasoning_efforts.len() > 8
                || model.reasoning_efforts.iter().any(|effort| {
                    !matches!(
                        effort.as_str(),
                        "none" | "minimal" | "low" | "medium" | "high" | "xhigh"
                    )
                })
                || (!model.reasoning_efforts.is_empty()
                    && !matches!(
                        connection.format,
                        Format::OpenaiChat | Format::OpenaiResponses
                    ))
            {
                return Err(invalid("Reasoning efforts are optional OpenAI-format settings: none, minimal, low, medium, high or xhigh."));
            }
        }
    }
    if total > 1000 {
        return Err(invalid("Configure at most 1000 API models in total."));
    }
    Ok(())
}
pub async fn config(db: &Database) -> Result<Config> {
    db.call(|c| {
        let value: Option<String> = c
            .query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [CONFIG],
                |r| r.get(0),
            )
            .optional()?;
        let config = match value {
            Some(value) => serde_json::from_str(&value)?,
            None => Config::default(),
        };
        validate(&config)?;
        Ok(config)
    })
    .await
}
pub async fn json(db: &Database) -> Result<String> {
    Ok(serde_json::to_string_pretty(&config(db).await?)?)
}
pub async fn save(db: &Database, json: &str) -> Result<String> {
    if json.len() > 512_000 {
        return Err(invalid("API model JSON must be smaller than 512 KB."));
    }
    let mut config: Config = serde_json::from_str(json).map_err(|error| {
        invalid(&format!(
            "Invalid API model JSON at line {}, column {}. Check the schema and field types.",
            error.line(),
            error.column()
        ))
    })?;
    validate(&config)?;
    db.call(move |c| {
        let tx = c.transaction()?;
        let old: Option<String> = tx.query_row("SELECT value FROM application_settings WHERE id=?", [KEYS], |r|r.get(0)).optional()?;
        let mut keys: Keys = old.map(|value| serde_json::from_str(&value)).transpose()?.unwrap_or_default();
        for connection in &mut config.connections {
            if connection.api_key == STORED {
                let existing = keys.get(&connection.id).ok_or_else(||invalid("No saved key exists for this connection. Enter its API key or an environment variable reference."))?;
                if existing.origin != origin(connection)? { return Err(invalid("The API endpoint's host changed. Enter its API key again or use an environment variable reference.")); }
            } else if !connection.api_key.is_empty() && env_name(&connection.api_key).is_none() {
                keys.insert(connection.id.clone(), StoredKey {ciphertext:super::api_keys::protect(&connection.api_key)?,origin:origin(connection)?});
                connection.api_key = STORED.into();
            } else { keys.remove(&connection.id); }
        }
        keys.retain(|id,_| config.connections.iter().any(|connection| &connection.id == id));
        let serialized = serde_json::to_string(&config)?;
        tx.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value", params![CONFIG,serialized])?;
        tx.execute("INSERT INTO application_settings(id,value) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value", params![KEYS,serde_json::to_string(&keys)?])?;
        tx.execute("UPDATE provider_accounts SET selected=0 WHERE provider='api'", [])?;
        for (index, connection) in config.connections.iter().enumerate() {
            tx.execute("INSERT INTO provider_accounts(provider,id,label,selected,created_at) VALUES('api',?,?,?,?) ON CONFLICT(provider,id) DO UPDATE SET label=excluded.label,selected=excluded.selected", params![connection.id,connection.name,index==0,crate::core::models::now()])?;
        }
        tx.commit()?;
        Ok(serde_json::to_string_pretty(&config)?)
    }).await
}
async fn snapshot(db: &Database) -> Result<(Config, Keys)> {
    db.call(|c| {
        let config: Option<String> = c
            .query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [CONFIG],
                |r| r.get(0),
            )
            .optional()?;
        let keys: Option<String> = c
            .query_row(
                "SELECT value FROM application_settings WHERE id=?",
                [KEYS],
                |r| r.get(0),
            )
            .optional()?;
        let config: Config = config
            .map(|value| serde_json::from_str(&value))
            .transpose()?
            .unwrap_or_default();
        validate(&config)?;
        Ok((
            config,
            keys.map(|value| serde_json::from_str(&value))
                .transpose()?
                .unwrap_or_default(),
        ))
    })
    .await
}
// Keep a private, in-memory fingerprint. A connection ID alone survives URL and key edits.
pub(super) async fn recipient_revision(db: &Database, id: &str) -> Result<String> {
    let (config, keys) = snapshot(db).await?;
    let connection = config
        .connections
        .iter()
        .find(|c| c.id == id && c.enabled)
        .ok_or_else(|| {
            AppError::new(
                "API_ACCOUNT",
                "This API connection was removed or disabled.",
            )
        })?;
    crate::core::actions::fingerprint(&serde_json::json!([connection, keys.get(id)]))
}
fn key(connection: &Connection, keys: &Keys) -> Result<String> {
    if let Some(name) = env_name(&connection.api_key) {
        let value = std::env::var(name).map_err(|_| {
            AppError::new(
                "API_KEY",
                "This connection's API key environment variable is missing.",
            )
        })?;
        if value.trim().is_empty() || value.len() > 8192 || value.chars().any(char::is_control) {
            return Err(AppError::new(
                "API_KEY",
                "The API key environment variable is empty or invalid.",
            ));
        }
        return Ok(value);
    }
    if connection.api_key != STORED {
        return Ok(String::new());
    }
    let saved = keys
        .get(&connection.id)
        .ok_or_else(|| AppError::new("API_KEY", "Enter this connection's API key again."))?;
    if saved.origin != origin(connection)? {
        return Err(AppError::new(
            "API_KEY",
            "The endpoint host changed. Enter this connection's API key again.",
        ));
    }
    super::api_keys::unprotect(&saved.ciphertext)
}
pub async fn accounts(db: &Database) -> Result<Vec<ProviderAccount>> {
    let (config, keys) = snapshot(db).await?;
    let mut result = Vec::new();
    for connection in config.connections {
        let ready = connection.enabled && key(&connection, &keys).is_ok();
        let mut agent = AgentConnection::empty("api");
        agent.model = connection.models.first().map(|model| model.id.clone());
        agent.models = connection
            .models
            .iter()
            .map(|model| AgentModel {
                id: model.id.clone(),
                name: if model.name.is_empty() {
                    model.id.clone()
                } else {
                    model.name.clone()
                },
                reasoning_efforts: model.reasoning_efforts.clone(),
                recommended_effort: None,
                context_window_tokens: Some(model.context_window),
            })
            .collect();
        let status = ProviderStatus {
            id: "api".into(),
            name: "API models".into(),
            state: if ready {
                "unverified"
            } else if connection.enabled {
                "authentication_required"
            } else {
                "disabled"
            }
            .into(),
            detail: if ready {
                "API connection configured. Requests use this endpoint's billing."
            } else {
                "Enable this connection and configure its API key."
            }
            .into(),
            enabled: connection.enabled,
            installed: true,
            eligible: ready,
            last_successful_at: None,
            capabilities: vec!["text".into(), "manual-only".into(), "api".into()],
            models: agent.models.iter().map(|model| model.id.clone()).collect(),
            quota: "Billed by your API provider.".into(),
        };
        result.push(ProviderAccount {
            id: connection.id,
            provider: "api".into(),
            label: connection.name,
            email: None,
            email_source: None,
            selected: result.is_empty(),
            signed_in: ready,
            status,
            connection: agent,
            usage: AccountUsage {
                note: "API usage is billed directly by your provider.".into(),
                ..Default::default()
            },
            checked_at: None,
        });
    }
    Ok(result)
}
pub async fn status(db: &Database) -> Result<ProviderStatus> {
    let rows = accounts(db).await?;
    Ok(ProviderStatus {
        id: "api".into(),
        name: "API models".into(),
        state: if rows.iter().any(|a| a.status.eligible) {
            "unverified"
        } else {
            "setup_required"
        }
        .into(),
        detail: "Add your API connections and select a model in Advanced.".into(),
        enabled: true,
        installed: true,
        eligible: rows.iter().any(|a| a.status.eligible),
        last_successful_at: None,
        capabilities: vec!["text".into(), "manual-only".into(), "api".into()],
        models: rows.iter().flat_map(|a| a.status.models.clone()).collect(),
        quota: "Billed by your API provider.".into(),
    })
}
pub async fn resolve(db: &Database, id: Option<&str>) -> Result<AccountRef> {
    let rows = accounts(db).await?;
    let row = match id {
        Some(id) => rows.iter().find(|row| row.id == id),
        None => rows.iter().find(|row| row.signed_in),
    }
    .ok_or_else(|| AppError::new("API_ACCOUNT", "Choose a configured API connection."))?;
    Ok(AccountRef {
        provider: "api".into(),
        id: row.id.clone(),
    })
}
pub struct Api {
    connection: Connection,
    model: ApiModel,
    key: zeroize::Zeroizing<String>,
    effort: Option<String>,
    web_search: bool,
}
impl Api {
    pub async fn for_chat(
        db: &Database,
        model: Option<&str>,
        effort: Option<&str>,
    ) -> Result<Self> {
        let account = match super::accounts::current("api") {
            Some(account) => account,
            None => resolve(db, None).await?,
        };
        let (config, keys) = snapshot(db).await?;
        let connection = config
            .connections
            .into_iter()
            .find(|row| row.id == account.id && row.enabled)
            .ok_or_else(|| {
                AppError::new(
                    "API_ACCOUNT",
                    "This API connection was removed or disabled.",
                )
            })?;
        let selected = match model {
            Some(id) => connection.models.iter().find(|model| model.id == id),
            None => connection.models.first(),
        }
        .cloned()
        .ok_or_else(|| {
            AppError::new(
                "MODEL_UNAVAILABLE",
                "Choose a model configured for this API connection.",
            )
        })?;
        if effort.is_some_and(|effort| {
            !selected
                .reasoning_efforts
                .iter()
                .any(|value| value == effort)
        }) {
            return Err(AppError::new(
                "REASONING_UNAVAILABLE",
                "This thinking level is not configured for the API model.",
            ));
        }
        let key = key(&connection, &keys)?;
        let web_search = crate::core::skills::native_tools_allowed()
            && crate::core::skills::settings(db).await?.native_web_search
            && selected
                .native_tools
                .iter()
                .any(|tool| tool == "web-search");
        Ok(Self {
            connection,
            model: selected,
            key: zeroize::Zeroizing::new(key),
            effort: effort.map(str::to_owned),
            web_search,
        })
    }
}
#[async_trait::async_trait]
impl Provider for Api {
    fn enable_web_search(&mut self, _mode: &str) -> bool {
        self.web_search = self
            .model
            .native_tools
            .iter()
            .any(|tool| tool == "web-search");
        self.web_search
    }
    async fn detect(&self) -> ProviderStatus {
        ProviderStatus {
            id: "api".into(),
            name: self.connection.name.clone(),
            state: "unverified".into(),
            detail: "API model configured.".into(),
            enabled: true,
            installed: true,
            eligible: true,
            last_successful_at: None,
            capabilities: vec!["text".into(), "manual-only".into()],
            models: vec![self.model.id.clone()],
            quota: "Billed by your API provider.".into(),
        }
    }
    async fn execute(
        &self,
        prompt: &str,
        _session: Option<&str>,
        _cwd: &Path,
        timeout: Duration,
        cancel: CancellationToken,
        on_text: Box<dyn Fn(String) + Send + Sync>,
    ) -> Result<ProviderReply> {
        tokio::select! {
            _ = cancel.cancelled() => Err(AppError::new("CANCELLED","Generation stopped.")),
            result = tokio::time::timeout(timeout,self.request(prompt,on_text)) => result.map_err(|_|AppError::new("TIMEOUT","The API provider exceeded the request time limit."))?,
        }
    }
}

//! Request-local routing over authenticated catalogs with bounded read-only
//! preflight. Provider defaults and selected accounts are never changed.
use super::{classify, Decision};
use crate::{
    core::{
        errors::{AppError, Result},
        models::Settings,
    },
    database::Database,
    providers::{
        accounts::{self, AccountRef, ProviderAccount, UsageWindow},
        agents::AgentModel,
    },
};

pub struct Route {
    pub decision: Decision,
    pub account: AccountRef,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub epoch: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Difficulty {
    Simple,
    Standard,
    Complex,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Workload {
    General,
    Design,
    DesignEdit,
}
fn task_profile(prompt: &str, previous: Option<&str>, workload: Workload) -> (String, Difficulty) {
    let category = classify(prompt, previous);
    let level = difficulty(prompt, previous, &category);
    match workload {
        Workload::Design => ("design".into(), Difficulty::Complex),
        Workload::DesignEdit => (
            "design".into(),
            if level == Difficulty::Simple {
                Difficulty::Standard
            } else {
                level
            },
        ),
        Workload::General => (category, level),
    }
}
fn difficulty(prompt: &str, previous: Option<&str>, category: &str) -> Difficulty {
    let lower = prompt.trim().to_lowercase();
    if ["continue", "go on", "explain more", "what about", "and "]
        .iter()
        .any(|s| lower.starts_with(s))
    {
        if let Some(previous) = previous {
            return difficulty(previous, None, category);
        }
    }
    let complex = [
        "prove",
        "proof",
        "production",
        "architecture",
        "distributed",
        "race condition",
        "security audit",
        "rigorous",
        "optimize",
        "comprehensive",
        "multi-step",
        "deep analysis",
        "thorough",
        "best possible",
    ];
    if complex.iter().any(|s| lower.contains(s))
        || prompt.len() > 4000
        || prompt.lines().filter(|l| !l.trim().is_empty()).count() > 25
    {
        return Difficulty::Complex;
    }
    let simple = ["hello", "hi", "thanks", "thank you"];
    let transform = [
        "translate",
        "rephrase",
        "spell",
        "capitalize",
        "convert",
        "format",
        "what is",
        "what's",
        "define",
    ];
    if simple.contains(&lower.trim_end_matches(['!', '.', '?']))
        || (prompt.len() < 240 && transform.iter().any(|s| lower.starts_with(s)))
    {
        return Difficulty::Simple;
    }
    if category == "conversation" && prompt.len() < 100 {
        return Difficulty::Simple;
    }
    Difficulty::Standard
}
fn effort(model: &AgentModel, difficulty: Difficulty) -> Option<String> {
    let choices: &[&str] = match difficulty {
        Difficulty::Simple => &["low", "minimal", "medium", "none", "high", "xhigh", "max"],
        Difficulty::Standard => &["medium", "high", "low", "minimal", "xhigh", "max", "none"],
        Difficulty::Complex => &["high", "xhigh", "max", "medium", "low", "minimal", "none"],
    };
    choices
        .iter()
        .find(|choice| model.reasoning_efforts.iter().any(|e| e == **choice))
        .map(|s| (*s).to_owned())
        .or_else(|| {
            model
                .recommended_effort
                .clone()
                .filter(|e| model.reasoning_efforts.contains(e))
        })
}
// Family hints are conservative policy heuristics, not measured benchmarks.
// Unrecognized models remain usable at the standard tier.
fn suitability(model: &AgentModel, difficulty: Difficulty) -> i32 {
    let words = format!("{} {}", model.id, model.name).to_lowercase();
    let words: Vec<_> = words.split(|c: char| !c.is_alphanumeric()).collect();
    let fast = ["mini", "nano", "flash", "haiku", "lite"]
        .iter()
        .any(|s| words.contains(s));
    let premium = ["opus", "pro", "mythos", "hydrogen"]
        .iter()
        .any(|s| words.contains(s));
    match difficulty {
        Difficulty::Simple => {
            if fast {
                3
            } else if premium {
                1
            } else {
                2
            }
        }
        Difficulty::Standard => {
            if fast {
                1
            } else if premium {
                2
            } else {
                3
            }
        }
        Difficulty::Complex => {
            if fast {
                1
            } else if premium {
                3
            } else {
                2
            }
        }
    }
}

fn applies(window: &UsageWindow, model: &AgentModel) -> bool {
    let Some(group) = &window.group_name else {
        return true;
    };
    let group = group.to_lowercase();
    let name = format!("{} {}", model.id, model.name).to_lowercase();
    if group.contains("argon") {
        name.contains("argon")
    } else if group.contains("claude") && group.contains("gpt") {
        name.contains("claude") || name.contains("gpt")
    } else if matches!(group.as_str(), "gemini" | "gemini models") {
        name.contains("gemini")
    } else if matches!(group.as_str(), "all" | "all models" | "account") {
        true
    } else {
        let normalize = |s: &str| {
            s.split(|c: char| !c.is_alphanumeric())
                .filter(|w| !w.is_empty() && *w != "models" && *w != "model")
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        let group = normalize(&group);
        let name = normalize(&name);
        !group.is_empty() && group.iter().all(|word| name.contains(word))
    }
}

fn remaining(account: &ProviderAccount, model: &AgentModel, now: i64) -> Option<f64> {
    // Unknown or stale usage is neutral, never a fabricated allowance.
    let checked = time::OffsetDateTime::parse(
        account.usage.checked_at.as_deref()?,
        &time::format_description::well_known::Rfc3339,
    )
    .ok()?
    .unix_timestamp();
    let age = now - checked;
    if age < 0 {
        return None;
    }
    account
        .usage
        .windows
        .iter()
        .filter(|w| applies(w, model) && w.resets_at.is_none_or(|reset| reset > now))
        .filter(|w| w.remaining_percent.is_finite() && (0.0..=100.0).contains(&w.remaining_percent))
        // A reported zero remains exhausted until its known reset. Positive
        // headroom ages out; an unknown reset is retried after a short cooldown.
        .filter(|w| age <= 600 || (w.remaining_percent == 0.0 && w.resets_at.is_some()))
        .map(|w| w.remaining_percent)
        .reduce(f64::min)
}

pub fn rank(
    prompt: &str,
    previous: Option<&str>,
    accounts: &[ProviderAccount],
    settings: &Settings,
    now: i64,
) -> Vec<Route> {
    rank_for_task(prompt, previous, accounts, settings, now, Workload::General)
}
fn rank_for_task(
    prompt: &str,
    previous: Option<&str>,
    accounts: &[ProviderAccount],
    settings: &Settings,
    now: i64,
    workload: Workload,
) -> Vec<Route> {
    let (category, difficulty) = task_profile(prompt, previous, workload);
    let preferred = settings
        .rules
        .get(&category)
        .unwrap_or(&settings.default_provider);
    let mut ranked = Vec::new();
    for account in accounts.iter().filter(|a| {
        a.signed_in
            && a.status.installed
            && a.status.eligible
            && matches!(a.provider.as_str(), "openai" | "google" | "claude")
            && settings
                .providers
                .iter()
                .any(|p| p.provider_id == a.provider && p.enabled)
    }) {
        for model in &account.connection.models {
            if matches!(
                model.id.as_str(),
                "default" | "codex-auto-review" | "gpt-reserve"
            ) {
                continue;
            }
            let quota = remaining(account, model, now);
            if quota == Some(0.0) {
                continue;
            }
            let name = format!("{} {}", model.id, model.name).to_lowercase();
            let fit = suitability(model, difficulty);
            // Quality/task fit is lexicographic: quota and account preference
            // break ties, never promote an unsuitable small model over a fit one.
            let mut balance = quota.map(|left| (left / 5.0) as i32).unwrap_or(10);
            if account.provider == *preferred {
                balance += 2;
            }
            if account.selected {
                balance += 1;
            }
            if account.connection.model.as_deref() == Some(model.id.as_str()) {
                balance += 1;
            }
            let reasoning = effort(model, difficulty);
            let target = match difficulty {
                Difficulty::Simple => "low",
                Difficulty::Standard => "medium",
                Difficulty::Complex => "high",
            };
            let variant = model.id.rsplit('-').next().unwrap_or("");
            let variant_fit = if ["low", "medium", "high", "xhigh"].contains(&variant) {
                if variant == target {
                    3
                } else if variant == "medium" {
                    2
                } else {
                    1
                }
            } else {
                3
            };
            let specialty = i32::from(
                matches!(category.as_str(), "coding" | "debugging")
                    && (name.contains("codex") || name.contains("sonnet")),
            );
            let score = (fit, variant_fit, specialty, balance);
            let usage = quota
                .map(|q| format!("{q:.0}% reported remaining in the limiting applicable window"))
                .unwrap_or_else(|| "quota unknown or stale".into());
            let fallback = if workload == Workload::Design
                && (fit < 3
                    || variant == "low"
                    || reasoning
                        .as_deref()
                        .is_some_and(|e| matches!(e, "low" | "minimal" | "none")))
            {
                " A less suitable design tier is being used because higher-ranked candidates are unavailable; review the result carefully."
            } else {
                ""
            };
            let reason = format!("Auto chose {} on {} for a {:?} {} task{}; {}. Task fit is prioritized before account headroom. Plan names do not imply model entitlement or quota.{}", model.name, account.label, difficulty, category,
                reasoning.as_ref().map(|e| format!(" with {e} thinking")).unwrap_or_default(), usage, fallback);
            ranked.push((
                score,
                Route {
                    decision: Decision {
                        provider: account.provider.clone(),
                        category: category.clone(),
                        reason,
                        fallbacks: vec![],
                        automatic: true,
                        confirmation_required: false,
                        alternatives: vec![],
                        model: Some(model.id.clone()),
                    },
                    account: AccountRef {
                        provider: account.provider.clone(),
                        id: account.id.clone(),
                    },
                    model: Some(model.id.clone()),
                    effort: reasoning,
                    epoch: None,
                },
            ));
        }
    }
    ranked.sort_by(|a, b| b.0.cmp(&a.0));
    let mut identities = std::collections::HashSet::new();
    ranked
        .into_iter()
        .map(|(_, route)| route)
        .filter(|route| {
            let row = accounts
                .iter()
                .find(|a| a.provider == route.account.provider && a.id == route.account.id)
                .unwrap();
            let identity = row
                .email
                .as_ref()
                .map(|e| e.trim().to_lowercase())
                .filter(|e| !e.is_empty())
                .unwrap_or_else(|| format!("slot:{}", row.id));
            identities.insert((row.provider.clone(), identity, route.model.clone()))
        })
        .collect()
}

pub fn quota_group(provider: &str, model: Option<&str>) -> &'static str {
    if provider != "google" {
        return "account";
    }
    let model = model.unwrap_or_default().to_lowercase();
    if model.contains("argon") {
        "argon"
    } else if model.contains("gemini") {
        "gemini"
    } else {
        "claude-gpt"
    }
}

#[cfg(test)]
pub async fn candidates(
    db: &Database,
    prompt: &str,
    previous: Option<&str>,
    settings: &Settings,
) -> Result<Vec<Route>> {
    candidates_for_context(db, prompt, previous, settings, 0).await
}
pub async fn candidates_for_context(
    db: &Database,
    prompt: &str,
    previous: Option<&str>,
    settings: &Settings,
    context_tokens: usize,
) -> Result<Vec<Route>> {
    candidates_for_task(
        db,
        prompt,
        previous,
        settings,
        context_tokens,
        Workload::General,
    )
    .await
}
pub async fn candidates_for_task(
    db: &Database,
    prompt: &str,
    previous: Option<&str>,
    settings: &Settings,
    context_tokens: usize,
    workload: Workload,
) -> Result<Vec<Route>> {
    use futures_util::{stream, StreamExt};
    let cached = accounts::list(db).await?;
    // Reuse provider caches and coalescing. Bound preflight time so a slow
    // provider cannot stall routing across otherwise healthy accounts.
    let refresh_accounts: Vec<AccountRef> = cached
        .into_iter()
        .filter(|a| {
            a.signed_in
                && a.status.installed
                && settings
                    .providers
                    .iter()
                    .any(|p| p.provider_id == a.provider && p.enabled)
        })
        .map(|a| AccountRef {
            provider: a.provider,
            id: a.id,
        })
        .collect();
    let refresh = stream::iter(refresh_accounts)
        .map(|account| {
            let db = db.clone();
            async move {
                if account.provider == "google" {
                    let _ = accounts::refresh_google_usage(&db, account, false).await;
                } else {
                    let _ = accounts::inspect(&db, account, false).await;
                }
            }
        })
        .buffer_unordered(3)
        .collect::<Vec<_>>();
    let _ = tokio::time::timeout(std::time::Duration::from_secs(3), refresh).await;
    let rows = accounts::list(db).await?;
    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let mut routes = rank_for_task(prompt, previous, &rows, settings, now, workload);
    let required = crate::context::policy::tokens(prompt)
        .saturating_add(crate::context::policy::tokens(&settings.project_context))
        .saturating_add(4096);
    routes.retain(|r| model_capacity(&rows, r) >= required);
    // Within the same task-fit tier, avoid needless compaction when another
    // account/model can retain the complete conversation.
    let (_, level) = task_profile(prompt, previous, workload);
    routes.sort_by_key(|r| {
        let model = rows
            .iter()
            .find(|a| a.provider == r.account.provider && a.id == r.account.id)
            .and_then(|a| {
                a.connection
                    .models
                    .iter()
                    .find(|m| Some(&m.id) == r.model.as_ref())
            });
        (
            std::cmp::Reverse(model.map(|m| suitability(m, level)).unwrap_or(0)),
            model_capacity(&rows, r) < context_tokens.saturating_add(required),
        )
    });
    let (epochs, health): (Vec<(String, String, i64)>, Vec<Health>) = db
        .call(|c| {
            let mut q = c.prepare("SELECT provider,id,epoch FROM provider_accounts")?;
            let epochs = q
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut q = c.prepare(
                "SELECT value FROM application_settings WHERE id LIKE 'auto-route-health:%'",
            )?;
            let health = q
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .into_iter()
                .filter_map(|v| serde_json::from_str(&v).ok())
                .collect();
            Ok((epochs, health))
        })
        .await?;
    for route in &mut routes {
        route.epoch = epochs
            .iter()
            .find(|(p, id, _)| p == &route.account.provider && id == &route.account.id)
            .map(|(_, _, epoch)| *epoch);
    }
    routes.retain(|r| {
        !health.iter().any(|h| {
            h.provider == r.account.provider
                && h.account == r.account.id
                && Some(h.epoch) == r.epoch
                && h.until > now
                && (h.scope == "account"
                    || h.scope == format!("model:{}", r.model.as_deref().unwrap_or_default())
                    || h.scope
                        == format!(
                            "quota:{}",
                            quota_group(&r.account.provider, r.model.as_deref())
                        ))
        })
    });
    if routes.is_empty() {
        return Err(AppError::new("NO_PROVIDER", "No connected model is available for Auto. Connect an account, refresh its models, or wait for its usage limit to reset."));
    }
    Ok(routes)
}

fn model_capacity(rows: &[ProviderAccount], route: &Route) -> usize {
    let model = rows
        .iter()
        .find(|a| a.provider == route.account.provider && a.id == route.account.id)
        .and_then(|a| {
            a.connection
                .models
                .iter()
                .find(|m| Some(&m.id) == route.model.as_ref())
        });
    crate::context::policy::window(&route.account.provider, model) * 7 / 10
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Health {
    provider: String,
    account: String,
    epoch: i64,
    scope: String,
    until: i64,
}

pub async fn record_failure(
    db: &Database,
    account: &AccountRef,
    model: Option<&str>,
    epoch: i64,
    code: &str,
) -> Result<()> {
    let (scope, seconds) = match code {
        "AUTH_REQUIRED" | "PROVIDER_UNAVAILABLE" => ("account".into(), 120),
        "QUOTA" => (
            format!("quota:{}", quota_group(&account.provider, model)),
            120,
        ),
        "MODEL_UNAVAILABLE" | "REASONING_UNAVAILABLE" => {
            (format!("model:{}", model.unwrap_or_default()), 300)
        }
        "NETWORK" | "TIMEOUT" | "PROVIDER_ERROR" => {
            (format!("model:{}", model.unwrap_or_default()), 30)
        }
        _ => return Ok(()),
    };
    let health = Health {
        provider: account.provider.clone(),
        account: account.id.clone(),
        epoch,
        scope,
        until: time::OffsetDateTime::now_utc().unix_timestamp() + seconds,
    };
    let key = format!(
        "auto-route-health:{}:{}:{}",
        health.provider, health.account, health.scope
    );
    let value = serde_json::to_string(&health)?;
    db.call(move |c| {
        c.execute("INSERT INTO application_settings(id,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM provider_accounts WHERE provider=? AND id=? AND epoch=?) ON CONFLICT(id) DO UPDATE SET value=excluded.value",rusqlite::params![key,value,health.provider,health.account,epoch])?;
        Ok(())
    }).await
}

pub fn retryable(code: &str, _has_text: bool) -> bool {
    matches!(
        code,
        "QUOTA"
            | "AUTH_REQUIRED"
            | "MODEL_UNAVAILABLE"
            | "REASONING_UNAVAILABLE"
            | "PROVIDER_UNAVAILABLE"
            | "CONTEXT_LIMIT"
            | "NETWORK"
            | "TIMEOUT"
            | "PROVIDER_ERROR"
            | "SESSION_INVALID"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::agents::AgentConnection;
    #[test]
    fn specific_quota_groups_do_not_block_other_models() {
        let window = UsageWindow {
            group_name: Some("gpt-6-fast".into()),
            ..Default::default()
        };
        assert!(applies(&window, &model("gpt-6-fast")));
        assert!(!applies(&window, &model("gpt-6")));
        let window = UsageWindow {
            group_name: Some("opus".into()),
            ..Default::default()
        };
        assert!(applies(&window, &model("claude-opus-5")));
        assert!(!applies(&window, &model("claude-sonnet-5")));
    }
    async fn save_account(db: &Database, row: &ProviderAccount) {
        let snapshot = serde_json::to_string(row).unwrap();
        let provider = row.provider.clone();
        let id = row.id.clone();
        db.call(move |c| {
            c.execute(
                "UPDATE provider_accounts SET snapshot=? WHERE provider=? AND id=?",
                rusqlite::params![snapshot, provider, id],
            )?;
            Ok(())
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn model_failure_is_specific_expiring_and_cannot_cross_login_epochs() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("health.db"))
            .await
            .unwrap();
        let row = account("default", "openai");
        save_account(&db, &row).await;
        let a = accounts::resolve(&db, "openai", None).await.unwrap();
        record_failure(&db, &a, Some("fast-mini"), 0, "MODEL_UNAVAILABLE")
            .await
            .unwrap();
        let s = Settings::default();
        let routes = candidates(&db, "Hello", None, &s).await.unwrap();
        assert_eq!(routes.len(), 1);
        assert_eq!(routes[0].model.as_deref(), Some("large-pro"));
        db.call(|c|{c.execute("UPDATE application_settings SET value=json_set(value,'$.until',0) WHERE id LIKE 'auto-route-health:%'",[])?;Ok(())}).await.unwrap();
        assert_eq!(candidates(&db, "Hello", None, &s).await.unwrap().len(), 2);
        db.call(|c| {
            c.execute(
                "UPDATE provider_accounts SET epoch=1 WHERE provider='openai'",
                [],
            )?;
            Ok(())
        })
        .await
        .unwrap();
        record_failure(&db, &a, Some("fast-mini"), 0, "AUTH_REQUIRED")
            .await
            .unwrap();
        assert_eq!(candidates(&db, "Hello", None, &s).await.unwrap().len(), 2);
        db.close().await;
    }
    #[tokio::test]
    async fn context_reranking_keeps_design_quality_on_question_replies() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("design-routing.db"))
            .await
            .unwrap();
        let mut row = account("default", "openai");
        row.connection.models = vec![model("fast-mini"), model("large-pro")];
        row.connection.models[0].context_window_tokens = Some(200000);
        row.connection.models[1].context_window_tokens = Some(100000);
        save_account(&db, &row).await;
        let routes = candidates_for_task(
            &db,
            "Mobile app",
            None,
            &Settings::default(),
            50000,
            Workload::Design,
        )
        .await
        .unwrap();
        assert_eq!(routes[0].model.as_deref(), Some("large-pro"));
        assert_eq!(routes[0].effort.as_deref(), Some("high"));
        db.close().await;
    }
    #[tokio::test]
    async fn long_context_prefers_a_fitting_peer_without_increasing_reasoning() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("context.db"))
            .await
            .unwrap();
        let mut row = account("default", "openai");
        row.connection.models = vec![
            model("balanced-small-window"),
            model("balanced-large-window"),
        ];
        row.connection.models[0].context_window_tokens = Some(8192);
        row.connection.models[1].context_window_tokens = Some(200000);
        for m in &mut row.connection.models {
            m.reasoning_efforts.push("medium".into());
        }
        save_account(&db, &row).await;
        let routes = candidates_for_context(
            &db,
            "Write a function to sort records",
            None,
            &Settings::default(),
            50000,
        )
        .await
        .unwrap();
        assert_eq!(routes[0].model.as_deref(), Some("balanced-large-window"));
        assert_eq!(routes[0].effort.as_deref(), Some("medium"));
        db.close().await;
    }
    #[test]
    fn balances_tasks_and_follows_context_without_maximizing_reasoning() {
        let cases = [
            (
                "Translate hello to French",
                Difficulty::Simple,
                "low",
                "fast-mini",
            ),
            (
                "Write a Python function to sort these records",
                Difficulty::Standard,
                "medium",
                "balanced",
            ),
            (
                "Solve equation x + 1 = 2",
                Difficulty::Standard,
                "medium",
                "balanced",
            ),
            (
                "Design a production distributed database with a rigorous consistency proof",
                Difficulty::Complex,
                "high",
                "large-pro",
            ),
        ];
        let mut a = account("default", "openai");
        a.connection.models = vec![model("fast-mini"), model("balanced"), model("large-pro")];
        for m in &mut a.connection.models {
            m.reasoning_efforts =
                vec!["low".into(), "medium".into(), "high".into(), "xhigh".into()];
        }
        for (prompt, level, thinking, id) in cases {
            assert_eq!(difficulty(prompt, None, &classify(prompt, None)), level);
            let routes = rank(prompt, None, &[a.clone()], &Settings::default(), 0);
            assert_eq!(routes[0].model.as_deref(), Some(id), "{prompt}");
            assert_eq!(routes[0].effort.as_deref(), Some(thinking), "{prompt}");
            let followup = rank(
                "Continue",
                Some(prompt),
                &[a.clone()],
                &Settings::default(),
                0,
            );
            assert_eq!(followup[0].effort.as_deref(), Some(thinking));
        }
    }
    #[test]
    fn plan_labels_do_not_invent_entitlements_and_quality_precedes_headroom() {
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let mut free = account("free", "openai");
        free.connection.plan_name = Some("Free".into());
        free.connection.models = vec![model("fast-mini")];
        let mut pro = account("pro", "openai");
        pro.connection.plan_name = Some("Pro".into());
        pro.connection.models = vec![model("large-pro")];
        pro.usage.checked_at = Some(crate::core::models::now());
        pro.usage.windows = vec![UsageWindow {
            remaining_percent: 2.0,
            resets_at: Some(now + 3600),
            ..Default::default()
        }];
        let mut max = pro.clone();
        max.id = "max".into();
        max.connection.plan_name = Some("Max".into());
        max.usage.windows[0].remaining_percent = 80.0;
        let s = Settings::default();
        let prompt = "Prove this theorem rigorously";
        assert_eq!(
            rank(prompt, None, &[free.clone(), pro.clone()], &s, now)[0]
                .account
                .id,
            "pro"
        );
        assert_eq!(
            rank(
                prompt,
                None,
                &[free.clone(), pro.clone(), max.clone()],
                &s,
                now
            )[0]
            .account
            .id,
            "max"
        );
        max.usage.windows[0].remaining_percent = 0.0;
        pro.usage.windows[0].remaining_percent = 0.0;
        assert_eq!(
            rank(prompt, None, &[free, pro, max], &s, now)[0].account.id,
            "free"
        );
    }
    #[test]
    fn duplicate_logins_do_not_multiply_quota_and_unknown_efforts_remain_valid() {
        let mut a = account("default", "claude");
        a.email = Some("User@Example.test".into());
        a.connection.models[0].reasoning_efforts = vec!["adaptive".into()];
        a.connection.models[0].recommended_effort = Some("adaptive".into());
        let mut b = a.clone();
        b.id = "duplicate".into();
        b.email = Some("user@example.test".into());
        let routes = rank("Prove the theorem", None, &[a, b], &Settings::default(), 0);
        assert_eq!(routes.len(), 2);
        assert_eq!(routes[0].effort.as_deref(), Some("adaptive"));
    }
    fn model(id: &str) -> AgentModel {
        AgentModel {
            id: id.into(),
            name: id.into(),
            reasoning_efforts: vec!["low".into(), "high".into()],
            recommended_effort: Some("high".into()),
            context_window_tokens: None,
        }
    }
    fn account(id: &str, provider: &str) -> ProviderAccount {
        let mut status = crate::providers::external(provider);
        status.installed = true;
        status.eligible = true;
        let mut connection = AgentConnection::empty(provider);
        connection.models = vec![model("large-pro"), model("fast-mini")];
        ProviderAccount {
            id: id.into(),
            provider: provider.into(),
            label: id.into(),
            email: None,
            email_source: None,
            selected: id == "default",
            signed_in: true,
            status,
            connection,
            usage: Default::default(),
            checked_at: Some(crate::core::models::now()),
        }
    }
    #[test]
    fn design_quality_survives_short_briefs_answers_and_fast_model_headroom() {
        let mut a = account("default", "google");
        a.connection.models = vec![
            model("gemini-3.8-flash-low"),
            model("gemini-4-hydrogen-low"),
            model("gemini-4-hydrogen-high"),
        ];
        a.connection.model = Some("gemini-3.8-flash-low".into());
        let settings = Settings::default();
        for prompt in [
            "create a food tracker",
            "Mobile app",
            "Calorie & Macro Counting",
            "Daily Log + Meal Entry Flow",
        ] {
            let routes = rank_for_task(prompt, None, &[a.clone()], &settings, 0, Workload::Design);
            assert_eq!(routes[0].model.as_deref(), Some("gemini-4-hydrogen-high"));
            assert_eq!(routes[0].effort.as_deref(), Some("high"));
            assert!(routes[0].decision.reason.contains("Complex design"));
        }
        for m in &mut a.connection.models {
            m.reasoning_efforts.clear();
        }
        let variants = rank_for_task(
            "Mobile app",
            None,
            &[a.clone()],
            &settings,
            0,
            Workload::Design,
        );
        assert_eq!(variants[0].model.as_deref(), Some("gemini-4-hydrogen-high"));
        assert_eq!(variants[0].effort, None);
        a.connection.models.retain(|m| m.id.contains("flash"));
        let fallback = rank_for_task(
            "create a food tracker",
            None,
            &[a],
            &settings,
            0,
            Workload::Design,
        );
        assert_eq!(fallback.len(), 1);
        assert!(fallback[0].decision.reason.contains("less suitable"));
        assert_eq!(
            task_profile("Move the title", None, Workload::DesignEdit).1,
            Difficulty::Standard
        );
    }
    #[test]
    fn task_changes_model_and_uses_only_supported_thinking() {
        let mut a = account("default", "openai");
        let settings = Settings::default();
        let simple = rank("Hello", None, &[a.clone()], &settings, 0);
        assert_eq!(simple[0].model.as_deref(), Some("fast-mini"));
        assert_eq!(simple[0].effort.as_deref(), Some("low"));
        let hard = rank(
            "Prove this theorem rigorously",
            None,
            &[a.clone()],
            &settings,
            0,
        );
        assert_eq!(hard[0].model.as_deref(), Some("large-pro"));
        assert_eq!(hard[0].effort.as_deref(), Some("high"));
        a.connection.models[0].reasoning_efforts.clear();
        assert_eq!(
            rank(
                "Continue",
                Some("Prove this theorem rigorously"),
                &[a],
                &settings,
                0
            )[0]
            .effort,
            None
        );
    }
    #[test]
    fn includes_unselected_accounts_but_excludes_signed_out_disabled_and_unavailable() {
        let mut disabled = account("disabled", "google");
        disabled.status.eligible = false;
        let mut out = account("out", "claude");
        out.signed_in = false;
        let mut settings = Settings::default();
        let rows = vec![
            account("default", "openai"),
            account("second", "openai"),
            disabled,
            out,
        ];
        let routes = rank("Hello", None, &rows, &settings, 0);
        assert_eq!(routes[0].account.id, "default");
        assert_eq!(routes[1].account.id, "second");
        assert!(routes.iter().all(|r| r.account.provider == "openai"));
        settings
            .providers
            .iter_mut()
            .find(|p| p.provider_id == "openai")
            .unwrap()
            .enabled = false;
        assert!(rank("Hello", None, &rows, &settings, 0).is_empty());
    }
    #[test]
    fn fresh_quota_excludes_only_affected_models_and_stale_or_reset_usage_is_neutral() {
        let now = time::OffsetDateTime::now_utc().unix_timestamp();
        let mut a = account("default", "google");
        a.connection.models = vec![
            model("gemini-argon-high"),
            model("gemini-flash"),
            model("claude-sonnet"),
        ];
        a.usage.checked_at = Some(crate::core::models::now());
        a.usage.windows = vec![UsageWindow {
            group_name: Some("Gemini 4 Argon".into()),
            remaining_percent: 0.0,
            resets_at: Some(now + 3600),
            ..Default::default()
        }];
        let s = Settings::default();
        let routes = rank("Prove this theorem rigorously", None, &[a.clone()], &s, now);
        assert_eq!(routes.len(), 2);
        assert!(!routes
            .iter()
            .any(|r| r.model.as_deref() == Some("gemini-argon-high")));
        assert_eq!(rank("Hello", None, &[a.clone()], &s, now + 601).len(), 2);
        a.usage.windows[0].resets_at = Some(now - 1);
        assert_eq!(rank("Hello", None, &[a], &s, now).len(), 3);
    }
    #[test]
    fn preserves_real_variant_ids_and_never_retries_partial_answers_or_cancellation() {
        let mut a = account("default", "google");
        a.connection.models = vec![model("gemini-argon-low"), model("gemini-argon-high")];
        for m in &mut a.connection.models {
            m.reasoning_efforts.clear();
        }
        let routes = rank(
            "Prove this theorem rigorously",
            None,
            &[a],
            &Settings::default(),
            0,
        );
        assert_eq!(routes[0].model.as_deref(), Some("gemini-argon-high"));
        assert_eq!(routes[0].effort, None);
        assert!(retryable("QUOTA", false));
        assert!(retryable("QUOTA", true));
        assert!(!retryable("CANCELLED", false));
        assert!(!retryable("DATABASE", false));
        assert_ne!(
            quota_group("google", Some("gemini-argon-high")),
            quota_group("google", Some("claude-sonnet"))
        );
    }
    #[tokio::test]
    async fn cooldown_is_account_scoped_and_expires_with_the_identity_epoch() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("cooldown.db"))
            .await
            .unwrap();
        let second = accounts::add(&db, "openai").await.unwrap();
        for id in ["default", second.as_str()] {
            let row = account(id, "openai");
            let snapshot = serde_json::to_string(&row).unwrap();
            let id = id.to_owned();
            db.call(move |c| {
                c.execute(
                    "UPDATE provider_accounts SET snapshot=? WHERE provider='openai' AND id=?",
                    rusqlite::params![snapshot, id],
                )?;
                Ok(())
            })
            .await
            .unwrap();
        }
        let selected = accounts::resolve(&db, "openai", None).await.unwrap();
        let settings = Settings::default();
        assert_eq!(
            candidates(&db, "Hello", None, &settings)
                .await
                .unwrap()
                .len(),
            4
        );
        let log = accounts::within(selected.clone(), db.start_log("openai", None))
            .await
            .unwrap();
        db.end_log(&log, "error", 1, Some("QUOTA"), None)
            .await
            .unwrap();
        record_failure(&db, &selected, Some("fast-mini"), 0, "QUOTA")
            .await
            .unwrap();
        let routes = candidates(&db, "Hello", None, &settings).await.unwrap();
        assert!(routes.iter().all(|r| r.account.id == second));
        assert_eq!(
            accounts::resolve(&db, "openai", None).await.unwrap(),
            selected
        );
        db.call(|c| { c.execute("UPDATE provider_accounts SET epoch=epoch+1 WHERE provider='openai' AND id='default'",[])?; Ok(()) }).await.unwrap();
        assert!(candidates(&db, "Hello", None, &settings)
            .await
            .unwrap()
            .iter()
            .any(|r| r.account.id == "default"));
        db.close().await;
    }
    #[tokio::test]
    async fn account_session_matching_requires_a_successful_attempt() {
        let root = tempfile::tempdir().unwrap();
        let db = Database::open(&root.path().join("routing.db"))
            .await
            .unwrap();
        let conversation = db.create_conversation(None).await.unwrap();
        let message = db
            .append(&conversation.id, "assistant", "", "running")
            .await
            .unwrap();
        let account = accounts::resolve(&db, "openai", None).await.unwrap();
        let log = accounts::within(account.clone(), db.start_log("openai", Some(&message.id)))
            .await
            .unwrap();
        db.end_log(&log, "error", 1, Some("QUOTA"), None)
            .await
            .unwrap();
        assert!(!accounts::matches_message(&db, &account, Some(&message.id))
            .await
            .unwrap());
        let log = accounts::within(account.clone(), db.start_log("openai", Some(&message.id)))
            .await
            .unwrap();
        db.end_log(&log, "complete", 1, None, None).await.unwrap();
        assert!(accounts::matches_message(&db, &account, Some(&message.id))
            .await
            .unwrap());
        db.close().await;
    }
}

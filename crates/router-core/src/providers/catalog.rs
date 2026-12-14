//! App-owned capability metadata. Unknown price, context or latency is not
//! invented and does not satisfy an explicit budget requirement.
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    pub schema_version: u32,
    pub providers: Vec<CatalogProvider>,
}
#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogProvider {
    pub id: String,
    pub transport: String,
    pub capabilities: Vec<String>,
    pub manual_only: bool,
    pub models: Vec<Model>,
}
#[derive(Debug, Clone, Deserialize, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Model {
    pub id: String,
    pub capabilities: Vec<String>,
    pub context_tokens: Option<u64>,
    pub input_cost_per_million: Option<f64>,
    pub output_cost_per_million: Option<f64>,
    pub latency_p95_ms: Option<u64>,
}
#[derive(Default)]
pub struct Requirements {
    pub capabilities: Vec<String>,
    pub context_tokens: Option<u64>,
    pub max_input_cost_per_million: Option<f64>,
    pub max_output_cost_per_million: Option<f64>,
    pub max_latency_ms: Option<u64>,
}
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        serde_json::from_str(include_str!("../../catalog.json"))
            .expect("The embedded catalog is validated by tests")
    })
}
pub fn supports(model: &Model, needs: &Requirements) -> bool {
    needs
        .capabilities
        .iter()
        .all(|c| model.capabilities.contains(c))
        && needs
            .context_tokens
            .is_none_or(|min| model.context_tokens.is_some_and(|n| n >= min))
        && needs.max_input_cost_per_million.is_none_or(|max| {
            max.is_finite()
                && max >= 0.0
                && model
                    .input_cost_per_million
                    .is_some_and(|cost| cost.is_finite() && cost >= 0.0 && cost <= max)
        })
        && needs.max_output_cost_per_million.is_none_or(|max| {
            max.is_finite()
                && max >= 0.0
                && model
                    .output_cost_per_million
                    .is_some_and(|cost| cost.is_finite() && cost >= 0.0 && cost <= max)
        })
        && needs
            .max_latency_ms
            .is_none_or(|max| model.latency_p95_ms.is_some_and(|latency| latency <= max))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn embedded_catalog_does_not_invent_model_metadata() {
        assert_eq!(catalog().schema_version, 1);
        assert_eq!(catalog().providers.len(), 4);
        assert!(catalog().providers.iter().all(|p| p.models.is_empty()));
    }
    #[test]
    fn unknowns_never_satisfy_a_required_budget() {
        let model = Model {
            id: "test-only".into(),
            capabilities: vec!["text".into()],
            context_tokens: None,
            input_cost_per_million: None,
            output_cost_per_million: None,
            latency_p95_ms: None,
        };
        assert!(supports(&model, &Requirements::default()));
        assert!(!supports(
            &model,
            &Requirements {
                context_tokens: Some(1000),
                ..Default::default()
            }
        ));
        assert!(!supports(
            &model,
            &Requirements {
                max_input_cost_per_million: Some(0.0),
                ..Default::default()
            }
        ));
        assert!(!supports(
            &model,
            &Requirements {
                capabilities: vec!["tools".into()],
                ..Default::default()
            }
        ));
    }
}

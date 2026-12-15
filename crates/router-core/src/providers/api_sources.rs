use crate::core::errors::{AppError, Result};
use serde_json::Value;
#[derive(Default)]
pub(super) struct Sources(Vec<Source>);
struct Source {
    url: String,
    title: String,
    start: Option<usize>,
    end: Option<usize>,
}
fn label(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(200)
        .collect::<String>()
        .replace('\\', "\\\\")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}
impl Sources {
    pub(super) fn collect(&mut self, value: &Value) -> Result<()> {
        self.walk(value, 0)
    }
    fn walk(&mut self, value: &Value, depth: usize) -> Result<()> {
        if depth > 14 {
            return Ok(());
        }
        if value["type"] == "web_search_tool_result_error" {
            return Err(AppError::new("NATIVE_TOOL_ERROR","The provider's web search tool failed or reached its limit. No search success was assumed."));
        }
        if matches!(
            value["type"].as_str(),
            Some("url_citation" | "web_search_result_location")
        ) {
            if let Some(raw) = value["url"]
                .as_str()
                .filter(|url| url.len() <= 4096 && !url.chars().any(char::is_control))
            {
                if let Ok(url) = reqwest::Url::parse(raw) {
                    if matches!(url.scheme(), "https" | "http")
                        && url.host_str().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && self.0.len() < 30
                        && !self.0.iter().any(|source| source.url == url.as_str())
                    {
                        self.0.push(Source {
                            title: label(
                                value["title"]
                                    .as_str()
                                    .unwrap_or(url.host_str().unwrap_or("Source")),
                            ),
                            url: url.to_string(),
                            start: value["start_index"]
                                .as_u64()
                                .and_then(|v| usize::try_from(v).ok()),
                            end: value["end_index"]
                                .as_u64()
                                .and_then(|v| usize::try_from(v).ok()),
                        });
                    }
                }
            }
        }
        match value {
            Value::Object(map) => {
                for child in map.values() {
                    self.walk(child, depth + 1)?;
                }
            }
            Value::Array(rows) => {
                for child in rows {
                    self.walk(child, depth + 1)?;
                }
            }
            _ => {}
        }
        Ok(())
    }
    pub(super) fn render(&self, text: &str) -> String {
        let chars = text.chars().collect::<Vec<_>>();
        let mut ranges = self
            .0
            .iter()
            .filter_map(|source| {
                source
                    .start
                    .zip(source.end)
                    .filter(|(start, end)| start < end && *end <= chars.len())
                    .map(|(start, end)| (start, end, source))
            })
            .collect::<Vec<_>>();
        ranges.sort_by_key(|(start, _, _)| *start);
        let mut result = String::new();
        let mut offset = 0;
        for (start, end, source) in ranges {
            if start < offset {
                continue;
            }
            result.extend(chars[offset..start].iter());
            let citation = chars[start..end].iter().collect::<String>();
            result.push_str(&format!("[{}](<{}>)", label(&citation), source.url));
            offset = end;
        }
        result.extend(chars[offset..].iter());
        if !self.0.is_empty() {
            result.push_str("\n\nSources:\n");
            for source in &self.0 {
                result.push_str(&format!("- [{}](<{}>)\n", source.title, source.url));
            }
        }
        result
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn citations_are_clickable_and_unsafe_or_duplicate_urls_are_not_rendered() {
        let mut sources = Sources::default();
        sources.collect(&json!({"annotations":[{"type":"url_citation","url":"https://example.test/a(b)","title":"Example","start_index":6,"end_index":12},{"type":"url_citation","url":"javascript:alert(1)"},{"type":"url_citation","url":"https://user:password@example.test/"},{"type":"url_citation","url":"https://example.test/a(b)"}]})).unwrap();
        let result = sources.render("Hello source world");
        assert!(result.contains("[source](<https://example.test/a(b)>)"));
        assert!(!result.contains("javascript:"));
        assert!(!result.contains("password"));
        assert_eq!(sources.0.len(), 1);
        assert!(sources
            .collect(&json!({"type":"web_search_tool_result_error"}))
            .is_err());
    }
}

//! Markdown produces typed nodes, never HTML. Only the unresolved tail is parsed
//! during ordinary streaming. Reference-style constructs stay buffered until final.
use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, sync::OnceLock};
use syntect::{
    highlighting::{HighlightIterator, HighlightState, Highlighter, Theme, ThemeSet},
    parsing::{ParseState, ScopeStack, SyntaxSet},
};
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Token {
    pub text: String,
    pub color: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CodeLine {
    pub id: u32,
    pub tokens: Vec<Token>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub kind: String,
    pub text: String,
    pub href: Option<String>,
    pub level: u8,
    pub language: String,
    pub start: Option<u64>,
    pub checked: Option<bool>,
    pub children: Vec<Node>,
    pub lines: Vec<CodeLine>,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    pub id: u32,
    pub node: Node,
}
#[derive(Debug, Clone, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct BlockDiff {
    pub revision: u32,
    pub from: u32,
    pub blocks: Vec<Block>,
    pub finalized: u32,
    pub complete: bool,
}
fn node(kind: &str) -> Node {
    Node {
        kind: kind.into(),
        ..Default::default()
    }
}
fn text(kind: &str, value: &str) -> Node {
    Node {
        kind: kind.into(),
        text: value.into(),
        ..Default::default()
    }
}
pub fn safe_href(value: &str) -> Option<String> {
    let url = url::Url::parse(value).ok()?;
    if matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
        && value.len() <= 2048
        && !value.contains(['\r', '\n', '\0'])
    {
        Some(url.into())
    } else {
        None
    }
}
fn tag_node(tag: Tag<'_>) -> Node {
    match tag {
        Tag::Paragraph => node("paragraph"),
        Tag::Heading { level, .. } => Node {
            level: match level {
                HeadingLevel::H1 => 1,
                HeadingLevel::H2 => 2,
                HeadingLevel::H3 => 3,
                HeadingLevel::H4 => 4,
                HeadingLevel::H5 => 5,
                HeadingLevel::H6 => 6,
            },
            ..node("heading")
        },
        Tag::BlockQuote(_) => node("quote"),
        Tag::CodeBlock(kind) => Node {
            language: match kind {
                CodeBlockKind::Fenced(v) => v
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .chars()
                    .take(40)
                    .collect(),
                _ => String::new(),
            },
            ..node("codeBlock")
        },
        Tag::List(start) => Node {
            start,
            ..node("list")
        },
        Tag::Item => node("item"),
        Tag::Emphasis => node("emphasis"),
        Tag::Strong => node("strong"),
        Tag::Strikethrough => node("delete"),
        Tag::Link { dest_url, .. } => Node {
            href: safe_href(&dest_url),
            ..node("link")
        },
        Tag::Image { .. } => node("image"),
        Tag::Table(_) => node("table"),
        Tag::TableHead => node("tableHead"),
        Tag::TableRow => node("row"),
        Tag::TableCell => node("cell"),
        _ => node("group"),
    }
}
fn parse_nodes(source: &str) -> Vec<(Node, usize)> {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_MATH;
    let mut roots = Vec::new();
    let mut stack: Vec<Node> = Vec::new();
    for (event, range) in Parser::new_ext(source, options).into_offset_iter() {
        match event {
            Event::Start(tag) => stack.push(tag_node(tag)),
            Event::End(_) => {
                if let Some(mut current) = stack.pop() {
                    if current.kind == "codeBlock" {
                        current.text = current.children.iter().map(|n| n.text.as_str()).collect();
                        current.children.clear();
                    }
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(current);
                    } else {
                        roots.push((current, range.end));
                    }
                }
            }
            event => {
                let current = match event {
                    Event::Text(value) => text("text", &value),
                    Event::Code(value) => text("code", &value),
                    Event::Html(value) | Event::InlineHtml(value) => text("text", &value),
                    Event::InlineMath(value) => text("math", &value),
                    Event::DisplayMath(value) => text("mathDisplay", &value),
                    Event::SoftBreak => text("text", "\n"),
                    Event::HardBreak => node("break"),
                    Event::Rule => node("rule"),
                    Event::TaskListMarker(checked) => Node {
                        checked: Some(checked),
                        ..node("task")
                    },
                    Event::FootnoteReference(value) => text("text", &format!("[{value}]")),
                    _ => continue,
                };
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(current);
                } else {
                    roots.push((current, range.end));
                }
            }
        }
    }
    roots
}
struct HighlightCache {
    source: String,
    lines: Vec<CodeLine>,
    parse: ParseState,
    state: HighlightState,
    language: String,
}
fn syntax_resources() -> (&'static SyntaxSet, &'static Theme) {
    static SYNTAX: OnceLock<SyntaxSet> = OnceLock::new();
    static THEME: OnceLock<Theme> = OnceLock::new();
    (
        SYNTAX.get_or_init(SyntaxSet::load_defaults_newlines),
        THEME.get_or_init(|| ThemeSet::load_defaults().themes["base16-ocean.dark"].clone()),
    )
}
impl HighlightCache {
    fn new(language: &str) -> Self {
        let (syntax, theme) = syntax_resources();
        let selected = syntax
            .find_syntax_by_token(language)
            .unwrap_or_else(|| syntax.find_syntax_plain_text());
        Self {
            source: String::new(),
            lines: vec![],
            parse: ParseState::new(selected),
            state: HighlightState::new(&Highlighter::new(theme), ScopeStack::new()),
            language: language.into(),
        }
    }
    fn tokens(&mut self, line: &str, id: u32) -> CodeLine {
        let (syntax, theme) = syntax_resources();
        let ops = self.parse.parse_line(line, syntax).unwrap_or_default();
        let engine = Highlighter::new(theme);
        let tokens = HighlightIterator::new(&mut self.state, &ops, line, &engine)
            .map(|(style, text)| Token {
                text: text.into(),
                color: format!(
                    "#{:02x}{:02x}{:02x}",
                    style.foreground.r, style.foreground.g, style.foreground.b
                ),
            })
            .collect();
        CodeLine { id, tokens }
    }
    fn update(&mut self, value: &str, language: &str) -> Vec<CodeLine> {
        if !value.starts_with(&self.source) || language != self.language {
            *self = Self::new(language);
        }
        let remainder = &value[self.source.len()..];
        for line in remainder.split_inclusive('\n') {
            if !line.ends_with('\n') {
                break;
            }
            let tokens = self.tokens(line, self.lines.len() as u32);
            self.lines.push(tokens);
            self.source.push_str(line);
        }
        let mut result = self.lines.clone();
        let tail = &value[self.source.len()..];
        if !tail.is_empty() {
            let parse = self.parse.clone();
            let highlight = self.state.clone();
            result.push(self.tokens(tail, result.len() as u32));
            self.parse = parse;
            self.state = highlight;
        }
        result
    }
}
pub struct IncrementalDocument {
    tail: String,
    stable: Vec<Block>,
    current: Vec<Block>,
    revision: u32,
    reference_sensitive: bool,
    highlight: HashMap<u32, HighlightCache>,
    pub parsed_bytes: usize,
}
impl Default for IncrementalDocument {
    fn default() -> Self {
        Self {
            tail: String::new(),
            stable: vec![],
            current: vec![],
            revision: 0,
            reference_sensitive: false,
            highlight: HashMap::new(),
            parsed_bytes: 0,
        }
    }
}
impl IncrementalDocument {
    pub fn append(&mut self, delta: &str, complete: bool) -> BlockDiff {
        let from = self.stable.len() as u32;
        self.tail.push_str(delta);
        if self.tail.contains('[')
            || self
                .tail
                .lines()
                .any(|line| line.starts_with('[') && line.contains("]:"))
        {
            self.reference_sensitive = true;
        }
        self.parsed_bytes += self.tail.len();
        let roots = parse_nodes(&self.tail);
        let commit = if complete {
            roots.len()
        } else if self.reference_sensitive {
            0
        } else {
            roots.len().saturating_sub(1)
        };
        let mut blocks = Vec::with_capacity(roots.len());
        for (index, (mut n, _)) in roots.iter().cloned().enumerate() {
            let id = from + index as u32;
            if n.kind == "codeBlock"
                && n.text.len() <= 256_000
                && !n.language.eq_ignore_ascii_case("mermaid")
            {
                let cache = self
                    .highlight
                    .entry(id)
                    .or_insert_with(|| HighlightCache::new(&n.language));
                n.lines = cache.update(&n.text, &n.language);
            }
            blocks.push(Block { id, node: n });
        }
        let end = if commit > 0 { roots[commit - 1].1 } else { 0 };
        self.stable.extend(blocks.iter().take(commit).cloned());
        self.current = blocks.iter().skip(commit).cloned().collect();
        if end > 0 {
            self.tail.drain(..end);
        }
        self.highlight
            .retain(|id, _| *id >= self.stable.len() as u32);
        self.revision += 1;
        BlockDiff {
            revision: self.revision,
            from,
            blocks,
            finalized: self.stable.len() as u32,
            complete,
        }
    }
    pub fn all_blocks(&self) -> Vec<Block> {
        self.stable.iter().chain(&self.current).cloned().collect()
    }
    pub fn parse(source: &str) -> Vec<Block> {
        let mut document = Self::default();
        document.append(source, true).blocks
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn structured_markup_has_no_html_or_remote_image_fetch() {
        let nodes=IncrementalDocument::parse("# Hello\n\n<script>alert(1)</script>\n\n![pixel](https://tracker.invalid/a)\n\n[x](javascript:alert(1))\n\n|A|B|\n|-|-|\n|1|2|\n");
        let data = serde_json::to_string(&nodes).unwrap();
        assert!(data.contains("table"));
        assert!(data.contains("image"));
        assert!(!data.contains("\"href\":\"javascript:"));
        assert!(!nodes.is_empty());
    }
    #[test]
    fn completed_blocks_stay_stable_and_only_tail_is_parsed() {
        let mut d = IncrementalDocument::default();
        let first = d.append("First paragraph.\n\nSecond paragraph", false);
        assert_eq!(first.finalized, 1);
        let stable = first.blocks[0].clone();
        let before = d.parsed_bytes;
        let next = d.append(" continues", false);
        assert_eq!(next.from, 1);
        assert!(d.parsed_bytes - before < 40);
        assert_eq!(d.stable[0], stable);
        d.append(".\n\nFinal", true);
        let result = d.all_blocks();
        assert_eq!(result.len(), 3);
    }
    #[test]
    fn streaming_fences_tables_and_math_match_final_parse() {
        let chunks = [
            "Intro.\n\n```rust\n",
            "let x = 1;\n",
            "```\n\n|A|B|\n|-|-|\n",
            "|1|2|\n\n$x^2$\n",
        ];
        let mut d = IncrementalDocument::default();
        for chunk in chunks {
            d.append(chunk, false);
        }
        d.append("", true);
        let actual = d.all_blocks();
        let full = IncrementalDocument::parse(&chunks.concat());
        assert_eq!(actual, full);
    }
    #[test]
    fn future_reference_links_are_buffered() {
        let mut d = IncrementalDocument::default();
        d.append("[hello][id]\n\nNext.\n\n", false);
        assert!(d.stable.is_empty());
        d.append("[id]: https://example.com", true);
        assert!(serde_json::to_string(&d.all_blocks())
            .unwrap()
            .contains("https://example.com/"));
    }
    #[test]
    fn shortcut_references_match_a_full_parse() {
        let source = "Read [guide].\n\nAnother paragraph.\n\n[guide]: https://example.com\n";
        let mut document = IncrementalDocument::default();
        for character in source.chars() {
            document.append(&character.to_string(), false);
        }
        document.append("", true);
        assert_eq!(document.all_blocks(), IncrementalDocument::parse(source));
    }
}

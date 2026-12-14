use super::{
    errors::{AppError, Result},
    interaction::{ApplicationTool, InteractionReplyKind, InteractionState, QuestionOption},
    models::Message,
};
use serde::Deserialize;

pub fn brief(text: &str) -> &str {
    let end = [
        "\n\n[Omniwright UI design instructions]\n",
        "\n\n[Omniwright graphics instructions]\n",
        "\n\n[Prompt Router UI design instructions]\n",
        "\n\n[Prompt Router graphics instructions]\n",
        "\n\n[Workspace agent instructions]\n",
    ]
    .iter()
    .filter_map(|marker| text.find(marker))
    .min()
    .unwrap_or(text.len());
    text[..end].trim()
}

pub fn human_brief(text: &str) -> Option<&str> {
    let text = brief(text);
    if let Some(revised) = text.strip_prefix("Change the request to:") {
        return Some(revised.trim());
    }
    (!text.is_empty()
        && ![
            "My answer to ",
            "Please explain the choices for ",
            "Please decide for me on this question only:",
            "Workspace read results:",
            "Cancel this task:",
            "Continue the agreed design with the next unfinished screen",
            "Continue the agreed artwork",
        ]
        .iter()
        .any(|prefix| text.starts_with(prefix)))
    .then_some(text)
}

/// Previous command payloads are proposals; the latest canvas and durable task record are authoritative.
pub fn prompt_history(mut history: Vec<Message>) -> Vec<Message> {
    let latest_user = history.iter().rposition(|m| m.role == "user");
    for (index, message) in history.iter_mut().enumerate() {
        if Some(index) == latest_user {
            continue;
        }
        if message.role == "user" {
            message.content = brief(&message.content).to_owned();
        } else if message.role == "assistant" && message.content.contains("\"commands\"") {
            let summary = message
                .content
                .split("```")
                .next()
                .unwrap_or_default()
                .trim();
            message.content = format!(
                "Earlier design proposal ({}): {}\nIts command payload is omitted. Use the current canvas and confirmed save receipts to determine applied work.",
                message.status,
                if summary.starts_with('{') {
                    "structured design batch"
                } else {
                    summary
                }
            );
            message.blocks.clear();
        }
    }
    history
}

pub fn preserve_continuation_plan(
    request: &str,
    response: &str,
    saved: Option<&serde_json::Value>,
) -> Result<()> {
    if !brief(request).starts_with("Continue the agreed design with the next unfinished screen") {
        return Ok(());
    }
    if let (Some(saved), Some(value)) = (saved, batch(response)?) {
        if value["designStage"] == "foundation" && &value["designBrief"] != saved {
            return Err(AppError::new(
                "DESIGN_PLAN",
                "Automatic continuation must preserve the complete saved designPlan exactly. Only an explicit user change can revise its scope, visual system or sources.",
            ));
        }
    }
    Ok(())
}

pub fn workload(
    prompt: &str,
    has_artwork: Option<bool>,
    product_reply: bool,
) -> crate::routing::automatic::Workload {
    use crate::routing::automatic::Workload;
    let lower = prompt.trim().to_lowercase();
    let local_edit = ["move", "resize", "align", "rotate", "rename", "recolor"]
        .iter()
        .any(|word| lower.split_whitespace().next() == Some(word));
    // An answer such as "Mobile app" is still part of designing the original product.
    if !product_reply && local_edit && has_artwork == Some(true) {
        Workload::DesignEdit
    } else {
        Workload::Design
    }
}

pub fn require_graphic_batch(content: &str) -> Result<()> {
    if let Some(value) = batch(content)? {
        if value.get("designStage").is_some() || value["designBrief"]["kind"] == "product" {
            return Err(AppError::new(
                "DESIGN_RESPONSE",
                "This project uses a graphics editor. Return native artwork commands with designBrief:{kind:'graphic'}, without a UI/UX product foundation or screen-worker stage.",
            ));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Source {
    quote: Option<String>,
    decision_id: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fact {
    value: String,
    source: Source,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Viewport {
    width: u32,
    height: u32,
    reason: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Screen {
    name: String,
    purpose: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DesignState {
    name: String,
    screen: String,
    trigger: String,
    behavior: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Flow {
    name: String,
    steps: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DesignSystem {
    colors: std::collections::BTreeMap<String, String>,
    font_family: String,
    type_scale: Vec<f64>,
    spacing: Vec<f64>,
    radii: Vec<f64>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProductBrief {
    kind: String,
    platform: Fact,
    workflow: Fact,
    scope: Fact,
    viewport: Viewport,
    screens: Vec<Screen>,
    depth: Option<Fact>,
    visual_direction: Option<Fact>,
    design_system: Option<DesignSystem>,
    states: Vec<DesignState>,
    flows: Vec<Flow>,
}

pub fn validate_plan(value: &serde_json::Value) -> Result<()> {
    validate_stored_plan(value)?;
    let system = &value["designSystem"];
    let colors = &system["colors"];
    fn luminance(hex: &str) -> f64 {
        let channel = |i: usize| {
            let value =
                f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or_default()) / 255.0;
            if value <= 0.04045 {
                value / 12.92
            } else {
                ((value + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5)
    }
    if system["typeScale"]
        .as_array()
        .is_some_and(|items| items.iter().any(|n| n.as_f64().unwrap_or_default() < 1.0))
        || [
            ("text", "background"),
            ("text", "surface"),
            ("primary", "onPrimary"),
        ]
        .iter()
        .any(|(a, b)| {
            let x = luminance(colors[*a].as_str().unwrap_or("#000000"));
            let y = luminance(colors[*b].as_str().unwrap_or("#000000"));
            (x.max(y) + 0.05) / (x.min(y) + 0.05) < 4.5
        })
    {
        return Err(AppError::new("DESIGN_PLAN", "Use positive type sizes and at least 4.5:1 contrast for text on background, text on surface, and onPrimary on primary."));
    }
    Ok(())
}

pub fn validate_stored_plan(value: &serde_json::Value) -> Result<()> {
    let invalid = || {
        AppError::new(
            "DESIGN_PLAN",
            "Return the agreed design depth, visual direction, shared color/type/spacing/radius system and a complete screen, state and flow plan.",
        )
    };
    let plan: ProductBrief = serde_json::from_value(value.clone()).map_err(|error| {
        AppError::new("DESIGN_PLAN", &format!("Invalid designBrief schema: {error}. Return the complete product plan using the required schema."))
    })?;
    if plan.kind != "product"
        || !plan
            .depth
            .as_ref()
            .is_some_and(|f| matches!(f.value.as_str(), "overview" | "detailed"))
        || plan
            .visual_direction
            .as_ref()
            .is_none_or(|f| f.value.trim().is_empty())
    {
        return Err(invalid());
    }
    for fact in [
        &plan.platform,
        &plan.workflow,
        &plan.scope,
        plan.depth.as_ref().unwrap(),
        plan.visual_direction.as_ref().unwrap(),
    ] {
        if fact.value.trim().is_empty()
            || fact.value.len() > 2000
            || !(fact
                .source
                .quote
                .as_ref()
                .is_some_and(|q| !q.trim().is_empty() && q.len() <= 2000)
                || fact
                    .source
                    .decision_id
                    .as_ref()
                    .is_some_and(|id| !id.trim().is_empty() && id.len() <= 2000))
        {
            return Err(invalid());
        }
    }
    if !matches!(
        plan.platform.value.as_str(),
        "mobile" | "web" | "desktop" | "responsive"
    ) || !(120..=8192).contains(&plan.viewport.width)
        || !(120..=8192).contains(&plan.viewport.height)
        || plan.viewport.reason.trim().is_empty()
    {
        return Err(invalid());
    }
    let Some(system) = &plan.design_system else {
        return Err(invalid());
    };
    let extra_colors = ["secondary", "onSecondary", "tertiary", "onTertiary"];
    if !(10..=14).contains(&system.colors.len())
        || system.colors.iter().any(|(key, color)| {
            ![
                "primary",
                "onPrimary",
                "background",
                "surface",
                "text",
                "muted",
                "border",
                "success",
                "warning",
                "error",
            ]
            .contains(&key.as_str())
                && !extra_colors.contains(&key.as_str())
                || color.len() != 7
                || !color.starts_with('#')
                || !color[1..].bytes().all(|c| c.is_ascii_hexdigit())
        })
    {
        return Err(invalid());
    }
    for role in [
        "primary",
        "onPrimary",
        "background",
        "surface",
        "text",
        "muted",
        "border",
        "success",
        "warning",
        "error",
    ] {
        if !system.colors.get(role).is_some_and(|color| {
            color.len() == 7
                && color.starts_with('#')
                && color[1..].bytes().all(|c| c.is_ascii_hexdigit())
        }) {
            return Err(invalid());
        }
    }
    if system.font_family.trim().is_empty()
        || system.font_family.len() > 100
        || [&system.type_scale, &system.spacing, &system.radii]
            .iter()
            .any(|scale| {
                scale.is_empty()
                    || scale.len() > 16
                    || scale
                        .iter()
                        .any(|n| !n.is_finite() || *n < 0.0 || *n > 256.0)
            })
    {
        return Err(invalid());
    }
    let mut names = std::collections::HashSet::new();
    if plan.screens.is_empty()
        || plan.screens.len() > 20
        || plan.states.len() > 80
        || plan.flows.len() > 40
    {
        return Err(invalid());
    }
    for screen in &plan.screens {
        if screen.name.trim().is_empty()
            || screen.name.len() > 200
            || screen.purpose.trim().is_empty()
            || !names.insert(screen.name.as_str())
        {
            return Err(invalid());
        }
    }
    for state in &plan.states {
        if state.name.trim().is_empty()
            || state.name.len() > 200
            || state.trigger.trim().is_empty()
            || state.behavior.trim().is_empty()
            || !plan.screens.iter().any(|s| s.name == state.screen)
            || !names.insert(state.name.as_str())
        {
            return Err(invalid());
        }
    }
    for flow in &plan.flows {
        if flow.name.trim().is_empty()
            || flow.steps.len() < 2
            || flow.steps.len() > 30
            || flow.steps.iter().any(|step| !names.contains(step.as_str()))
        {
            return Err(invalid());
        }
    }
    if plan.depth.as_ref().is_some_and(|f| f.value == "detailed")
        && (plan.states.is_empty() || plan.flows.is_empty())
    {
        return Err(AppError::new(
            "DESIGN_PLAN",
            "A detailed design needs interaction states and connected flows, not only main screens. Include relevant dropdowns, sheets, validation, empty/error and confirmation states.",
        ));
    }
    Ok(())
}

fn answered(state: &InteractionState, key: &str) -> bool {
    state.requests.iter().any(|request| request.status == "answered" && matches!(&request.tool, ApplicationTool::RequestUserInput { decision: Some(topic), .. } if topic == key)
        && request.reply.as_ref().is_some_and(|reply| matches!(reply.kind, InteractionReplyKind::Answer | InteractionReplyKind::Delegate)))
}

fn supported(fact: &Fact, key: &str, history: &[Message], state: &InteractionState) -> bool {
    if fact.value.trim().is_empty() || fact.value.chars().count() > 2000 {
        return false;
    }
    if key == "platform"
        && !["mobile", "web", "desktop", "responsive"].contains(&fact.value.as_str())
    {
        return false;
    }
    if key == "depth" && !matches!(fact.value.as_str(), "overview" | "detailed") {
        return false;
    }
    if let Some(id) = &fact.source.decision_id {
        return state.requests.iter().any(|request| &request.id == id && request.status == "answered"
            && matches!(&request.tool, ApplicationTool::RequestUserInput { decision: Some(topic), .. } if topic == key)
            && request.reply.as_ref().is_some_and(|reply| matches!(reply.kind, InteractionReplyKind::Answer | InteractionReplyKind::Delegate)));
    }
    let Some(quote) = fact
        .source
        .quote
        .as_deref()
        .map(str::trim)
        .filter(|q| q.chars().count() >= 3 && q.chars().count() <= 2000)
    else {
        return false;
    };
    // A scoped answer can use any wording, including a palette name without color keywords.
    if key != "platform" && state.requests.iter().rev().any(|request| {
        matches!(&request.tool, ApplicationTool::RequestUserInput { decision: Some(topic), .. } if topic == key)
            && request.status == "answered"
            && request.reply.as_ref().is_some_and(|reply| {
                reply.kind == InteractionReplyKind::Answer
                    && reply.content.as_deref().is_some_and(|text| text.contains(quote))
            })
    }) {
        return true;
    }
    // Synthetic reply messages quote the assistant's question; only the actual answer is evidence.
    let human = history
        .iter()
        .filter(|m| m.role == "user")
        .filter_map(|m| human_brief(&m.content))
        .any(|text| text.contains(quote))
        || state
            .requests
            .iter()
            .filter_map(|r| r.reply.as_ref())
            .filter(|r| {
                matches!(
                    r.kind,
                    InteractionReplyKind::Answer | InteractionReplyKind::Revise
                )
            })
            .any(|reply| {
                reply
                    .content
                    .as_deref()
                    .is_some_and(|text| text.contains(quote))
            });
    if !human {
        return false;
    }
    if key == "depth" || key == "visual_direction" {
        let lower = quote.to_lowercase();
        let words = if key == "depth" {
            &[
                "high-level",
                "high level",
                "overview",
                "concept",
                "wireframe",
                "detailed",
                "detail",
                "complete ux",
                "end-to-end",
                "decide everything",
                "all product decisions",
            ][..]
        } else {
            &[
                "color",
                "colour",
                "palette",
                "visual",
                "brand",
                "style",
                "theme",
                "light",
                "dark",
                "blue",
                "green",
                "red",
                "purple",
                "orange",
                "black",
                "white",
                "design system",
                "recommend a",
                "decide everything",
                "all product decisions",
            ][..]
        };
        return words.iter().any(|word| lower.contains(word));
    }
    if key != "platform" {
        return true;
    }
    let quote = quote.to_lowercase();
    if [
        "decide everything",
        "choose everything",
        "all product decisions",
        "you decide the platform",
        "choose the platform",
        "choose a platform",
    ]
    .iter()
    .any(|grant| quote.contains(grant))
    {
        return true;
    }
    let words = match fact.value.as_str() {
        "mobile" => &[
            "mobile", "phone", "ios", "android", "iphone", "ipad", "tablet",
        ][..],
        "web" => &["web", "website", "browser"][..],
        "desktop" => &["desktop", "windows", "macos", "linux"][..],
        "responsive" => &["responsive", "both", "all platforms"][..],
        _ => return false,
    };
    words.iter().any(|word| {
        quote
            .split(|c: char| !c.is_alphanumeric())
            .any(|token| token == *word)
            || quote.contains(word) && word.contains(' ')
    })
}

fn question(key: &str, objective: &str) -> ApplicationTool {
    let (question, why, options) = match key {
        "platform" => ("Which platform should this product be designed for?".into(),
            "The platform changes the layout, navigation, interaction patterns and frame dimensions. The project's old Website label is not your choice.".into(),
            vec![
                ("Mobile app", "Phone-first touch screens; a typical starting frame is 390 × 844, portrait."),
                ("Web app", "A browser product with responsive layouts; typically start at 1440 × 900."),
                ("Desktop app", "A resizable native computer app with mouse and keyboard interactions."),
            ]),
        "workflow" => (format!("For “{}”, who is the product for and what should they be able to do?", objective.chars().take(160).collect::<String>()),
            "The main user goal and actions determine the product flow. Tell me the essential features, or delegate this decision.".into(), vec![]),
        "scope" => ("How much of the product should I design in this pass?".into(),
            "A complete product flow usually needs several connected screens. One dashboard would leave those interactions unspecified.".into(),
            vec![("Main product flow", "Design the connected screens needed for the primary task."), ("One focused screen", "Start with one screen and refine it before expanding."), ("Explore concepts", "Compare different directions before detailing the flow.")]),
        "depth" => ("Should this be a high-level concept or a detailed UX design?".into(),
            "Screen count does not define design depth. Detailed UX includes the actions and states inside those screens, not just their default layouts.".into(),
            vec![("Detailed UX", "Plan the complete agreed journey: dropdowns, sheets/dialogs, editing, validation, empty/loading/error states, confirmations and clickable transitions where relevant."), ("High-level overview", "Create the main screens and navigation to communicate the concept; leave detailed control states for a later pass.")]),
        "visual_direction" => ("What colors, brand or visual direction should guide this product?".into(),
            "I will build one shared color, typography, spacing and component system before the screens, so the entire flow stays consistent. Describe existing brand colors or let me propose a palette.".into(),
            vec![("Recommend a design system", "Choose a considered palette and light/dark direction for this product, then reuse its shared tokens on every screen and state."), ("Use my brand or colors", "Enter your brand colors, preferred theme or visual references in your answer.")]),
        _ => ("What screen size or orientation should I target?".into(),
            "Use a device, dimensions, aspect ratio or a responsive range. You can also ask me to choose a conventional size for the platform.".into(), vec![]),
    };
    ApplicationTool::RequestUserInput {
        decision: Some(key.into()),
        question,
        why,
        options: options
            .into_iter()
            .map(|(label, description)| QuestionOption {
                label: label.into(),
                description: description.into(),
            })
            .collect(),
    }
}

pub(crate) fn batch(content: &str) -> Result<Option<serde_json::Value>> {
    // Match the host reader: validate the last JSON fence, never fall back to an older batch.
    static FENCES: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let fences = FENCES.get_or_init(|| {
        regex::Regex::new(r"(?i)```(?:json)?[ \t]*\r?\n([\s\S]*?)(```|$)").unwrap()
    });
    let block = fences.captures_iter(content).last();
    if block
        .as_ref()
        .is_some_and(|c| c.get(2).unwrap().as_str() != "```")
    {
        return Err(AppError::new(
            "DESIGN_RESPONSE",
            "The design JSON is incomplete. Return one closed JSON fence containing the complete designBrief and commands.",
        ));
    }
    let mut text = block
        .as_ref()
        .map(|c| c.get(1).unwrap().as_str())
        .unwrap_or(content.trim());
    if block.is_none() && !text.starts_with('{') {
        if content.contains("\"commands\"") && content.contains("```") {
            return Err(AppError::new(
                "DESIGN_RESPONSE",
                "The design JSON is incomplete. Return one closed JSON fence containing the complete designBrief and commands.",
            ));
        }
        static BARE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let bare = BARE.get_or_init(|| regex::Regex::new(r#"^[^{}]*\n[ \t]*\{\s*"designBrief"\s*:"#).unwrap());
        if content.contains("```") || !bare.is_match(text) {
            return Ok(None);
        }
        text = &text[text.find('{').unwrap()..];
    }
    serde_json::from_str(text).map(Some).map_err(|error| {
        AppError::new(
            "DESIGN_RESPONSE",
            &format!("Invalid design JSON: {error}. Return one complete JSON object."),
        )
    })
}

/// A model-generated plan cannot establish user intent without a user source or scoped decision.
pub fn guard(
    content: &str,
    history: &[Message],
    state: &InteractionState,
    has_artwork: bool,
) -> Result<Option<ApplicationTool>> {
    if content.trim().is_empty() {
        return Err(AppError::new(
            "DESIGN_RESPONSE",
            "The design response was empty. Return the requested design batch or a focused question for missing user intent.",
        ));
    }
    let objective = history
        .iter()
        .rev()
        .filter(|m| m.role == "user")
        .filter_map(|m| human_brief(&m.content))
        .next()
        .unwrap_or(&state.objective);
    let Some(value) = batch(content)? else {
        return Ok(None);
    };
    if value.get("designStage").is_some_and(|v| v != "foundation") {
        return Err(AppError::new(
            "DESIGN_RESPONSE",
            "The coordinator may return a foundation stage only; assigned screen results are owned by the host's worker scheduler.",
        ));
    }
    if value.get("commands").is_none() {
        return if value.get("designBrief").is_some() {
            Err(AppError::new(
                "DESIGN_RESPONSE",
                "The design plan has no commands. Return the complete designBrief with a nonempty commands array.",
            ))
        } else {
            Ok(None)
        };
    }
    if content.contains("\"prompt_router_tool\"") {
        return Err(AppError::new(
            "INTERACTION_SCHEMA",
            "Return either one application question or a design batch, never both in the same response.",
        ));
    }
    let foundation =
        value["designStage"] == "foundation" && value["designBrief"]["kind"] == "product";
    if foundation
        && value["commands"]
            .as_array()
            .is_some_and(|commands| !commands.is_empty())
    {
        return Err(AppError::new(
            "DESIGN_RESPONSE",
            "The foundation stage must contain commands:[]; the host creates the palette and dispatches the planned screen workers.",
        ));
    }
    if !value["commands"]
        .as_array()
        .is_some_and(|commands| (foundation || !commands.is_empty()) && commands.len() <= 200)
        || value.get("continueDesign").is_some_and(|v| !v.is_boolean())
    {
        return Err(AppError::new(
            "DESIGN_RESPONSE",
            "Return between 1 and 200 design commands and a boolean continueDesign when present.",
        ));
    }
    for step in value["commands"].as_array().unwrap() {
        let command = step
            .get("command")
            .or_else(|| step.get("cmd"))
            .and_then(serde_json::Value::as_str);
        if command.is_none_or(|name| name.trim().is_empty())
            || !step.get("params").is_some_and(serde_json::Value::is_object)
            || (step.get("command").is_some()
                && step.get("cmd").is_some()
                && step["command"] != step["cmd"])
            || step
                .get("as")
                .is_some_and(|alias| !alias.as_str().is_some_and(|s| !s.trim().is_empty()))
        {
            return Err(AppError::new(
                "DESIGN_RESPONSE",
                "Each design command needs a nonempty command identifier and a params object. Use {\"command\":\"exact.catalog.id\",\"params\":{...}}; do not omit the name or provide conflicting command/cmd fields.",
            ));
        }
    }
    let raw = value.get("designBrief");
    let kind = raw
        .and_then(|b| b.get("kind"))
        .and_then(serde_json::Value::as_str);
    if matches!(kind, Some("edit")) && has_artwork || kind == Some("graphic") {
        return Ok(None);
    }
    if raw.is_none() && has_artwork {
        return Ok(None);
    }
    if let Some(raw) = raw {
        if kind != Some("product") {
            return Err(AppError::new(
                "DESIGN_BRIEF",
                "Return a product brief or classify a local artwork edit correctly.",
            ));
        }
        for (key, field) in [
            ("platform", "platform"),
            ("workflow", "workflow"),
            ("scope", "scope"),
            ("depth", "depth"),
            ("visual_direction", "visualDirection"),
        ] {
            let fact = raw
                .get(field)
                .and_then(|v| serde_json::from_value::<Fact>(v.clone()).ok());
            if fact
                .as_ref()
                .is_none_or(|fact| !supported(fact, key, history, state))
            {
                if answered(state, key) {
                    return Err(AppError::new(
                        "DESIGN_BRIEF",
                        &format!(
                            "The {field} fact is missing or unsupported. Reuse the confirmed {key} response and its decisionId from HOST TASK RECORD; do not ask the user again."
                        ),
                    ));
                }
                return Ok(Some(question(key, objective)));
            }
        }
        validate_plan(raw)?;
        return Ok(None);
    }
    for key in ["platform", "workflow", "scope", "depth", "visual_direction"] {
        if !answered(state, key) {
            return Ok(Some(question(key, objective)));
        }
    }
    Err(AppError::new(
        "DESIGN_BRIEF",
        "The assistant did not provide a grounded product brief with a viewport and screen plan. Regenerate against the confirmed decisions.",
    ))
}

#[cfg(test)]
mod tests {
    #[test]
    fn plain_summary_and_single_bare_batch() {
        let body = r#"{"designBrief":{"kind":"graphic"},"commands":[]}"#;
        assert!(super::batch(&format!("Poster\n\n{body}")).unwrap().is_some());
        assert!(super::batch(&format!("Poster {body}")).unwrap().is_none());
        assert!(super::batch(&format!("Poster\n{body}\n{body}")).is_err());
    }
    #[test]
    fn graphics_projects_keep_native_batches_out_of_the_product_worker_workflow() {
        assert!(
            super::human_brief("Continue the agreed artwork with the next native edit").is_none()
        );
        assert!(super::require_graphic_batch(
            r#"{"designBrief":{"kind":"graphic"},"commands":[{"command":"comp.new","params":{}}]}"#
        )
        .is_ok());
        assert!(
            super::require_graphic_batch(
                r#"{"designStage":"foundation","designBrief":{"kind":"product"},"commands":[]}"#
            )
            .is_err()
        );
        assert_eq!(
            super::brief("Animate a logo\n\n[Omniwright graphics instructions]\ncomp.new"),
            "Animate a logo"
        );
    }
    use super::*;
    #[test]
    fn rebrand_keeps_legacy_design_briefs_readable() {
        for brand in ["Omniwright", "Prompt Router"] {
            for kind in ["UI design", "graphics"] {
                assert_eq!(
                    brief(&format!(
                        "Keep my project\n\n[{brand} {kind} instructions]\nprivate context"
                    )),
                    "Keep my project"
                );
            }
        }
    }
    #[test]
    fn routing_distinguishes_product_discovery_from_local_edits() {
        use crate::routing::automatic::Workload;
        assert_eq!(
            workload("create a food tracker", Some(false), false),
            Workload::Design
        );
        assert_eq!(
            workload("create a food tracker", Some(true), false),
            Workload::Design
        );
        assert_eq!(
            workload("make a food tracker", Some(true), false),
            Workload::Design
        );
        assert_eq!(workload("Mobile app", Some(true), true), Workload::Design);
        assert_eq!(
            workload("Move the title", Some(true), false),
            Workload::DesignEdit
        );
    }
    #[test]
    fn routing_uses_the_user_brief_and_cannot_be_reclassified_by_a_command_catalog() {
        let content = "create a food tracker\n\n[Omniwright UI design instructions]\nSummarize the command summary and diagnose error handling in code";
        assert_ne!(
            crate::routing::classify(content, None),
            crate::routing::classify(brief(content), None)
        );
        assert_eq!(brief(content), "create a food tracker");
        assert!(human_brief("My answer to “Mobile or desktop?”: Mobile app").is_none());
        assert_eq!(
            human_brief("Change the request to: A desktop reading app"),
            Some("A desktop reading app")
        );
    }
    #[test]
    fn a_platform_delegation_cannot_be_reused_as_a_workflow_or_scope_decision() {
        use crate::core::interaction::{InteractionReply, InteractionRequest};
        let mut task = state();
        task.requests.push(InteractionRequest {
            id: "platform-ticket".into(),
            conversation_id: "c".into(),
            message_id: "m".into(),
            tool: question("platform", "food tracker"),
            status: "answered".into(),
            reply: Some(InteractionReply {
                request_id: "platform-ticket".into(),
                kind: InteractionReplyKind::Delegate,
                content: None,
            }),
            created_at: "now".into(),
        });
        let fact: Fact = serde_json::from_value(
            serde_json::json!({"value":"mobile","source":{"decisionId":"platform-ticket"}}),
        )
        .unwrap();
        assert!(supported(&fact, "platform", &[], &task));
        assert!(!supported(&fact, "workflow", &[], &task));
        assert!(!supported(&fact, "scope", &[], &task));
        task.requests[0].reply.as_mut().unwrap().kind = InteractionReplyKind::Cancel;
        assert!(!supported(&fact, "platform", &[], &task));
    }
    fn state() -> InteractionState {
        InteractionState {
            objective: "create a food tracker".into(),
            requests: vec![],
            receipts: vec![],
            latest_issue: None,
        }
    }
    fn user(text: &str) -> Message {
        serde_json::from_value(serde_json::json!({"id":"u","conversationId":"c","role":"user","content":text,"status":"complete","sequence":1,"createdAt":"now","providerId":null,"modelId":null,"category":null,"routingReason":null,"errorCode":null,"providerConversationId":null})).unwrap()
    }
    const COMMANDS: &str =
        r#"{"commands":[{"command":"frame.create","params":{"width":1440,"height":960}}]}"#;
    #[test]
    fn prototype_batches_accept_the_unambiguous_cmd_spelling_but_validate_each_step_before_completion()
     {
        assert!(guard(r#"{"commands":[{"cmd":"proto.flow.add","params":{"start":252,"name":"Daily Food Logging"}},{"cmd":"proto.interaction.add","params":{"id":308,"action":{"type":"navigate","dest":77}}}]}"#,&[],&state(),true).unwrap().is_none());
        for step in [
            serde_json::json!(null),
            serde_json::json!([]),
            serde_json::json!({}),
            serde_json::json!({"name":"proto.flow.add","params":{}}),
            serde_json::json!({"cmd":"","params":{}}),
            serde_json::json!({"cmd":"proto.flow.add","params":[]}),
            serde_json::json!({"command":null,"cmd":"proto.flow.add","params":{}}),
            serde_json::json!({"command":"node.delete","cmd":"proto.flow.add","params":{}}),
        ] {
            assert_eq!(
                guard(
                    &serde_json::json!({"commands":[step]}).to_string(),
                    &[],
                    &state(),
                    true
                )
                .unwrap_err()
                .code,
                "DESIGN_RESPONSE"
            );
        }
    }
    #[test]
    fn foundation_requires_a_grounded_plan_and_supports_explicit_accent_colors() {
        let mut value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/design-plan-batch.json"
        ))
        .unwrap();
        value["designStage"] = "foundation".into();
        value["commands"] = serde_json::json!([]);
        value["designBrief"]["designSystem"]["colors"]["secondary"] = "#BC634D".into();
        let history = vec![user(
            "Create a mobile app to log food, with two screens, detailed UX and a blue brand",
        )];
        assert!(
            guard(&value.to_string(), &history, &state(), false)
                .unwrap()
                .is_none()
        );
        value["designBrief"]["designSystem"]["colors"]["unexpected"] = "#BC634D".into();
        assert_eq!(
            guard(&value.to_string(), &history, &state(), false)
                .unwrap_err()
                .code,
            "DESIGN_PLAN"
        );
        value["designBrief"]["designSystem"]["colors"]
            .as_object_mut()
            .unwrap()
            .remove("unexpected");
        value["designBrief"]
            .as_object_mut()
            .unwrap()
            .remove("depth");
        assert!(
            matches!(guard(&value.to_string(),&history,&state(),false).unwrap().unwrap(),ApplicationTool::RequestUserInput{decision:Some(key),..} if key=="depth")
        );
    }
    #[test]
    fn design_prompt_history_keeps_human_constraints_and_current_canvas_without_repeating_old_payloads()
     {
        let mut proposal = user(&format!(
            "An earlier proposal.\n```json\n{{\"commands\": [{}]}}\n```",
            "0,".repeat(10_000)
        ));
        proposal.role = "assistant".into();
        let current = user("Continue\n\n[Omniwright UI design instructions]\nLATEST_CANVAS");
        let original = vec![
            user("No social features\n\n[Omniwright UI design instructions]\nOLD_CANVAS"),
            proposal,
            current.clone(),
        ];
        let trimmed = prompt_history(original.clone());
        assert_eq!(trimmed[0].content, "No social features");
        assert_eq!(trimmed[2].content, current.content);
        assert!(!trimmed[1].content.contains("\"commands\""));
        assert!(trimmed[1].content.contains("proposal"));
        assert!(
            original[0].content.contains("OLD_CANVAS"),
            "durable history is untouched"
        );
    }
    #[test]
    fn automatic_parallel_continuation_cannot_dispatch_a_revised_plan_against_the_preserved_canvas()
    {
        let saved = serde_json::json!({"scope":"two screens"});
        let changed=serde_json::json!({"designStage":"foundation","designBrief":{"scope":"one screen"},"commands":[]}).to_string();
        assert!(
            preserve_continuation_plan("Change the scope to one screen", &changed, Some(&saved))
                .is_ok()
        );
        assert_eq!(
            preserve_continuation_plan(
                "Continue the agreed design with the next unfinished screen",
                &changed,
                Some(&saved)
            )
            .unwrap_err()
            .code,
            "DESIGN_PLAN"
        );
        let same =
            serde_json::json!({"designStage":"foundation","designBrief":saved,"commands":[]})
                .to_string();
        assert!(
            preserve_continuation_plan(
                "Continue the agreed design with the next unfinished screen",
                &same,
                Some(&saved)
            )
            .is_ok()
        );
    }
    fn confirm(task: &mut InteractionState, key: &str, text: &str) {
        use crate::core::interaction::{InteractionReply, InteractionRequest};
        task.requests.push(InteractionRequest {
            id: format!("{key}-ticket"),
            conversation_id: "c".into(),
            message_id: "m".into(),
            tool: question(key, "food tracker"),
            status: "answered".into(),
            reply: Some(InteractionReply {
                request_id: format!("{key}-ticket"),
                kind: InteractionReplyKind::Answer,
                content: Some(text.into()),
            }),
            created_at: "now".into(),
        });
    }
    #[test]
    fn named_palette_answers_are_scoped_evidence_without_keyword_guesses() {
        let mut task = state();
        confirm(&mut task, "visual_direction", "Fresh botanical calm");
        let fact: Fact = serde_json::from_value(
            serde_json::json!({"value":"Botanical", "source":{"quote":"Fresh botanical calm"}}),
        )
        .unwrap();
        assert!(supported(&fact, "visual_direction", &[], &task));
        assert!(!supported(&fact, "depth", &[], &task));
        task.requests[0].status = "superseded".into();
        let fact: Fact = serde_json::from_value(serde_json::json!({"value":"Botanical", "source":{"decisionId":"visual_direction-ticket"}})).unwrap();
        assert!(!supported(&fact, "visual_direction", &[], &task));
    }
    #[test]
    fn malformed_plans_do_not_restart_answered_discovery() {
        let mut task = state();
        for (key, answer) in [
            ("platform", "mobile app"),
            ("workflow", "log food"),
            ("scope", "two screens"),
            ("depth", "detailed UX"),
            ("visual_direction", "Fresh botanical calm"),
        ] {
            confirm(&mut task, key, answer);
        }
        assert_eq!(
            guard(COMMANDS, &[], &task, false).unwrap_err().code,
            "DESIGN_BRIEF"
        );
        let mut value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/design-plan-batch.json"
        ))
        .unwrap();
        for (key, field) in [
            ("platform", "platform"),
            ("workflow", "workflow"),
            ("scope", "scope"),
            ("depth", "depth"),
            ("visual_direction", "visualDirection"),
        ] {
            value["designBrief"][field]["source"] =
                serde_json::json!({"decisionId":format!("{key}-ticket")});
        }
        assert!(
            guard(&value.to_string(), &[], &task, false)
                .unwrap()
                .is_none()
        );
        value["designBrief"]["viewport"]["width"] = serde_json::json!("390");
        let error = guard(&value.to_string(), &[], &task, false).unwrap_err();
        assert_eq!(error.code, "DESIGN_PLAN");
        assert!(error.message.contains("invalid type"));
        value["designBrief"]
            .as_object_mut()
            .unwrap()
            .remove("platform");
        let error = guard(&value.to_string(), &[], &task, false).unwrap_err();
        assert_eq!(error.code, "DESIGN_BRIEF");
        assert!(error.message.contains("platform"));
    }
    #[test]
    fn invalid_and_truncated_batches_never_pass_as_complete_advice() {
        for content in [
            "",
            " ",
            "{\"designBrief\":{\"kind\":\"product\"}}",
            "{\"commands\":",
            "```json\n{\"commands\":[",
            "{\"commands\":[]}",
            "{\"commands\":{}}",
            "{\"commands\":[{}],\"continueDesign\":\"yes\"}",
        ] {
            assert_eq!(
                guard(content, &[], &state(), true).unwrap_err().code,
                "DESIGN_RESPONSE",
                "{content}"
            );
        }
        let trailing = format!("```json\n{COMMANDS}\n```\n```JSON\n{{\"commands\":\n```");
        assert_eq!(
            guard(&trailing, &[], &state(), true).unwrap_err().code,
            "DESIGN_RESPONSE"
        );
        let unclosed = format!("```json\n{COMMANDS}\n```\n```JSON\n{{\"commands\":[");
        assert_eq!(
            guard(&unclosed, &[], &state(), true).unwrap_err().code,
            "DESIGN_RESPONSE"
        );
        assert!(
            guard(
                &format!("Ready.\n```JSON\r\n{COMMANDS}\r\n```"),
                &[],
                &state(),
                true
            )
            .unwrap()
            .is_none()
        );
    }
    #[test]
    fn blind_new_product_generation_becomes_a_platform_question_instead_of_an_edit() {
        let result = guard(COMMANDS, &[user("create a food tracker")], &state(), false)
            .unwrap()
            .unwrap();
        assert!(
            matches!(result, ApplicationTool::RequestUserInput { decision: Some(key), .. } if key=="platform")
        );
        assert!(guard(COMMANDS, &[], &state(), true).unwrap().is_none());
        assert!(
            guard("What does this option mean?", &[], &state(), false)
                .unwrap()
                .is_none()
        );
    }
    #[test]
    fn model_claims_and_workspace_defaults_are_not_platform_evidence() {
        let content=serde_json::json!({"designBrief":{"kind":"product","platform":{"value":"web","source":{"quote":"website"}},"workflow":{"value":"Log meals","source":{"quote":"food tracker"}},"scope":{"value":"One dashboard","source":{"quote":"create"}},"viewport":{"width":1440,"height":900,"reason":"Default"},"screens":[{"name":"Log","purpose":"Log meals"}]},"commands":[{"command":"frame.create","params":{}}]}).to_string();
        let result = guard(
            &content,
            &[user(
                "create a food tracker\n\n[Omniwright UI design instructions]\nwebsite",
            )],
            &state(),
            false,
        )
        .unwrap()
        .unwrap();
        assert!(
            matches!(result,ApplicationTool::RequestUserInput{decision:Some(key),..} if key=="platform")
        );
    }
    #[test]
    fn specified_product_can_proceed_and_routine_graphics_need_no_platform_question() {
        let content = include_str!("../../../../tests/fixtures/design-plan-batch.json");
        assert!(guard(
            &content,
            &[user(
                "Create a mobile app to log food, with two screens, detailed UX and a blue brand"
            )],
            &state(),
            false
        )
        .unwrap()
        .is_none());
        assert!(guard(
            r#"{"designBrief":{"kind":"graphic"},"commands":[{"command":"node.create","params":{"type":"ellipse"}}]}"#,
            &[user("Draw a blue circle")],
            &state(),
            false
        )
        .unwrap()
        .is_none());
    }
    #[test]
    fn a_screen_count_cannot_answer_depth_or_visual_direction_and_detailed_plans_need_states() {
        let mut value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../tests/fixtures/design-plan-batch.json"
        ))
        .unwrap();
        let history = vec![user(
            "Create a mobile app to log food, with two screens, detailed UX and a blue brand",
        )];
        value["designBrief"]
            .as_object_mut()
            .unwrap()
            .remove("depth");
        let result = guard(&value.to_string(), &history, &state(), false)
            .unwrap()
            .unwrap();
        assert!(
            matches!(result,ApplicationTool::RequestUserInput{decision:Some(key),..} if key=="depth")
        );
        value["designBrief"]["depth"] =
            serde_json::json!({"value":"detailed","source":{"quote":"two screens"}});
        assert!(
            matches!(guard(&value.to_string(),&history,&state(),false).unwrap().unwrap(),ApplicationTool::RequestUserInput{decision:Some(key),..} if key=="depth")
        );
        value["designBrief"]["depth"] =
            serde_json::json!({"value":"detailed","source":{"quote":"detailed UX"}});
        value["designBrief"]
            .as_object_mut()
            .unwrap()
            .remove("visualDirection");
        assert!(
            matches!(guard(&value.to_string(),&history,&state(),false).unwrap().unwrap(),ApplicationTool::RequestUserInput{decision:Some(key),..} if key=="visual_direction")
        );
        value["designBrief"]["visualDirection"] =
            serde_json::json!({"value":"Light blue","source":{"quote":"blue brand"}});
        value["designBrief"]["states"] = serde_json::json!([]);
        value["designBrief"]["flows"] = serde_json::json!([]);
        assert_eq!(
            guard(&value.to_string(), &history, &state(), false)
                .unwrap_err()
                .code,
            "DESIGN_PLAN"
        );
        value["designBrief"]["depth"] =
            serde_json::json!({"value":"overview","source":{"quote":"high-level overview"}});
        assert!(validate_plan(&value["designBrief"]).is_ok());
    }
}

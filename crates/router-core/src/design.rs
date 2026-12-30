//! Validation and normalization for saved projects and legacy design imports.
use crate::core::errors::{AppError, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

fn invalid(message: &str) -> AppError {
    AppError::new("INVALID_DESIGN", message)
}
fn numeric(value: &Value, min: f64, max: f64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n >= min && n <= max)
}
fn label(value: &Value, max: usize) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.is_empty() && s.chars().count() <= max)
}
fn color(value: &Value) -> bool {
    value.as_str().is_some_and(|s| {
        s == "transparent"
            || s.starts_with('#')
                && [4, 5, 7, 9].contains(&s.len())
                && s[1..].bytes().all(|b| b.is_ascii_hexdigit())
    })
}
fn optional_number(value: &Value, key: &str, min: f64, max: f64) -> Result<()> {
    if value.get(key).is_some_and(|n| !numeric(n, min, max)) {
        return Err(invalid(&format!("Invalid {key}.")));
    }
    Ok(())
}
fn validate_nodes(
    nodes: &Value,
    ids: &mut HashSet<String>,
    count: &mut usize,
    images: &mut usize,
) -> Result<()> {
    let nodes = nodes
        .as_array()
        .ok_or_else(|| invalid("Layers must be an array."))?;
    if nodes.len() > 500 {
        return Err(invalid("A frame supports up to 500 layers."));
    }
    for node in nodes {
        let allowed = [
            "id",
            "name",
            "type",
            "x",
            "y",
            "width",
            "height",
            "fill",
            "radius",
            "stroke",
            "strokeWidth",
            "text",
            "fontSize",
            "fontWeight",
            "align",
            "rotation",
            "opacity",
            "hidden",
            "locked",
            "groupId",
            "groupName",
            "fontFamily",
            "italic",
            "underline",
            "lineHeight",
            "letterSpacing",
            "points",
            "handles",
            "closed",
            "arrowStart",
            "arrowEnd",
            "imageData",
            "imageFit",
            "imagePosition",
            "gradient",
            "shadow",
            "strokeDash",
            "flipX",
            "flipY",
            "componentId",
            "instanceId",
            "styleId",
            "linkTo",
            "bindings",
            "parentId",
            "layout",
            "sizingH",
            "sizingV",
            "absolute",
            "clip",
            "variantId",
            "componentSourceId",
            "transition",
            "contours",
            "booleanSources",
        ];
        if node
            .as_object()
            .is_none_or(|n| n.keys().any(|k| !allowed.contains(&k.as_str())))
        {
            return Err(invalid("Unknown layer property."));
        }
        *count += 1;
        if *count > 3000
            || !label(&node["id"], 100)
            || !ids.insert(node["id"].as_str().unwrap_or_default().to_owned())
            || !label(&node["name"], 200)
            || !matches!(
                node["type"].as_str(),
                Some("rectangle" | "ellipse" | "text" | "line" | "path" | "image" | "frame")
            )
            || !numeric(&node["x"], -10000.0, 10000.0)
            || !numeric(&node["y"], -20000.0, 20000.0)
            || !numeric(&node["width"], 1.0, 10000.0)
            || !numeric(&node["height"], 1.0, 10000.0)
            || !color(&node["fill"])
        {
            return Err(invalid("Invalid layer identity, geometry or fill."));
        }
        for (key, min, max) in [
            ("radius", 0.0, 5000.0),
            ("rotation", -360.0, 360.0),
            ("opacity", 0.0, 1.0),
            ("strokeWidth", 0.0, 100.0),
            ("fontSize", 1.0, 300.0),
            ("fontWeight", 100.0, 900.0),
            ("lineHeight", 0.5, 4.0),
            ("letterSpacing", -10.0, 50.0),
        ] {
            optional_number(node, key, min, max)?;
        }
        for key in [
            "hidden",
            "locked",
            "flipX",
            "flipY",
            "italic",
            "underline",
            "closed",
        ] {
            if node.get(key).is_some_and(|v| !v.is_boolean()) {
                return Err(invalid("Invalid layer flag."));
            }
        }
        for key in ["groupId", "componentId", "instanceId", "styleId", "linkTo"] {
            if node.get(key).is_some_and(|v| !label(v, 100)) {
                return Err(invalid("Invalid layer reference."));
            }
        }
        for key in ["parentId", "variantId", "componentSourceId"] {
            if node.get(key).is_some_and(|v| !label(v, 100)) {
                return Err(invalid("Invalid nested layer reference."));
            }
        }
        for key in ["absolute", "clip"] {
            if node.get(key).is_some_and(|v| !v.is_boolean()) {
                return Err(invalid("Invalid layout flag."));
            }
        }
        for key in ["sizingH", "sizingV"] {
            if node
                .get(key)
                .is_some_and(|v| !matches!(v.as_str(), Some("fixed" | "hug" | "fill")))
            {
                return Err(invalid("Invalid layout sizing."));
            }
        }
        if let Some(layout) = node.get("layout") {
            if node["type"] != "frame"
                || !matches!(
                    layout["direction"].as_str(),
                    Some("horizontal" | "vertical")
                )
                || !numeric(&layout["gap"], 0.0, 1000.0)
                || !numeric(&layout["padding"], 0.0, 1000.0)
                || !matches!(layout["align"].as_str(), Some("start" | "center" | "end"))
            {
                return Err(invalid("Invalid nested layout."));
            }
        }
        if let Some(t) = node.get("transition") {
            if !matches!(
                t["type"].as_str(),
                Some(
                    "instant"
                        | "dissolve"
                        | "slide-left"
                        | "slide-right"
                        | "slide-up"
                        | "slide-down"
                        | "smart"
                )
            ) || !numeric(&t["duration"], 0.0, 5000.0)
                || !matches!(
                    t["easing"].as_str(),
                    Some("linear" | "ease-in" | "ease-out" | "ease-in-out")
                )
            {
                return Err(invalid("Invalid prototype transition."));
            }
        }
        if let Some(contours) = node.get("contours") {
            let rings = contours
                .as_array()
                .ok_or_else(|| invalid("Invalid boolean contours."))?;
            if rings.len() > 200
                || rings
                    .iter()
                    .filter_map(Value::as_array)
                    .map(Vec::len)
                    .sum::<usize>()
                    > 16000
                || rings.iter().any(|r| {
                    r.as_array().is_none_or(|r| {
                        r.len() < 3
                            || r.iter().any(|p| {
                                p.as_array().is_none_or(|p| {
                                    p.len() != 2 || p.iter().any(|c| !numeric(c, -10.0, 10.0))
                                })
                            })
                    })
                })
            {
                return Err(invalid("Invalid boolean contours."));
            }
        }
        if let Some(b) = node.get("booleanSources") {
            let elements = b["elements"]
                .as_array()
                .ok_or_else(|| invalid("Invalid boolean operands."))?;
            if !matches!(
                b["operation"].as_str(),
                Some("union" | "subtract" | "intersect" | "exclude")
            ) || !numeric(&b["width"], 1.0, 10000.0)
                || !numeric(&b["height"], 1.0, 10000.0)
                || elements.len() < 2
                || elements.len() > 20
                || elements.iter().any(|n| {
                    n.get("booleanSources").is_some()
                        || !matches!(n["type"].as_str(), Some("rectangle" | "ellipse" | "path"))
                })
            {
                return Err(invalid("Invalid boolean source geometry."));
            }
            validate_nodes(&b["elements"], &mut HashSet::new(), count, images)?;
        }
        if node.get("fontFamily").is_some_and(|v| {
            v.as_str().is_none_or(|s| {
                ![
                    "sans-serif",
                    "serif",
                    "monospace",
                    "Arial",
                    "Georgia",
                    "Verdana",
                    "Times New Roman",
                    "Courier New",
                    "Segoe UI",
                ]
                .contains(&s)
            })
        }) {
            return Err(invalid("Invalid typeface."));
        }
        if node.get("bindings").is_some_and(|v| {
            v.as_object().is_none_or(|o| {
                o.iter().any(|(k, id)| {
                    ![
                        "fill", "stroke", "fontSize", "radius", "text", "opacity", "hidden",
                    ]
                    .contains(&k.as_str())
                        || !label(id, 100)
                })
            })
        }) {
            return Err(invalid("Invalid variable bindings."));
        }
        if node.get("groupName").is_some_and(|v| !label(v, 200))
            || node
                .get("text")
                .is_some_and(|v| v.as_str().is_none_or(|s| s.chars().count() > 4000))
        {
            return Err(invalid("Layer text is too long."));
        }
        for (key, allowed) in [
            ("align", &["left", "center", "right"][..]),
            ("strokeDash", &["solid", "dashed", "dotted"][..]),
            ("arrowStart", &["none", "arrow", "circle"][..]),
            ("arrowEnd", &["none", "arrow", "circle"][..]),
            ("imageFit", &["contain", "cover", "stretch"][..]),
            (
                "imagePosition",
                &["center", "top", "bottom", "left", "right"][..],
            ),
        ] {
            if node
                .get(key)
                .is_some_and(|v| v.as_str().is_none_or(|s| !allowed.contains(&s)))
            {
                return Err(invalid("Invalid layer option."));
            }
        }
        if node.get("stroke").is_some_and(|v| !color(v)) {
            return Err(invalid("Invalid stroke color."));
        }
        if let Some(gradient) = node.get("gradient") {
            if !color(&gradient["color"]) || !numeric(&gradient["angle"], -360.0, 360.0) {
                return Err(invalid("Invalid gradient."));
            }
        }
        if let Some(shadow) = node.get("shadow") {
            if !color(&shadow["color"])
                || !numeric(&shadow["blur"], 0.0, 100.0)
                || !numeric(&shadow["x"], -200.0, 200.0)
                || !numeric(&shadow["y"], -200.0, 200.0)
            {
                return Err(invalid("Invalid shadow."));
            }
        }
        let pair = |v: &Value, min, max| {
            v.as_array()
                .is_some_and(|p| p.len() == 2 && p.iter().all(|n| numeric(n, min, max)))
        };
        if let Some(points) = node.get("points") {
            if points.as_array().is_none_or(|p| {
                p.len() < 2 || p.len() > 2000 || p.iter().any(|v| !pair(v, 0.0, 1.0))
            }) {
                return Err(invalid("Invalid vector points."));
            }
        }
        if let Some(handles) = node.get("handles") {
            if handles.as_array().is_none_or(|h| {
                Some(h.len()) != node["points"].as_array().map(Vec::len)
                    || h.iter().any(|v| {
                        !v.is_object()
                            || ["in", "out"]
                                .iter()
                                .any(|k| v.get(k).is_some_and(|p| !pair(p, -10.0, 10.0)))
                    })
            }) {
                return Err(invalid("Invalid curve handles."));
            }
        }
        if node["type"] == "image" {
            let data = node["imageData"]
                .as_str()
                .ok_or_else(|| invalid("Image bytes are missing."))?;
            if data.len() > 2_800_000
                || ![
                    "data:image/png;base64,",
                    "data:image/jpeg;base64,",
                    "data:image/webp;base64,",
                ]
                .iter()
                .any(|p| data.starts_with(p))
            {
                return Err(invalid("Invalid local image."));
            }
            use base64::Engine;
            let encoded = data.split_once(',').map(|(_, v)| v).unwrap_or_default();
            if base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .is_err()
            {
                return Err(invalid("Invalid image encoding."));
            }
            *images += data.len();
            if *images > 16_000_000 {
                return Err(invalid("Project images exceed the local limit."));
            }
        }
    }
    crate::design_layout::hierarchy(nodes)?;
    Ok(())
}
pub fn normalize(document: &mut Value) -> Result<()> {
    let variables: HashMap<String, Value> = document["variables"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["id"].as_str().map(|id| (id.to_owned(), v.clone())))
        .collect();
    fn nodes(value: &mut Value, variables: &HashMap<String, Value>) -> Result<()> {
        if let Some(items) = value.as_array_mut() {
            for node in items {
                if let Some(bindings) = node.get("bindings").and_then(Value::as_object).cloned() {
                    for (key, id) in bindings {
                        let variable = id
                            .as_str()
                            .and_then(|id| variables.get(id))
                            .ok_or_else(|| invalid("Variable binding not found."))?;
                        let expected = match key.as_str() {
                            "fill" | "stroke" => "color",
                            "fontSize" | "radius" | "opacity" => "number",
                            "text" => "string",
                            "hidden" => "boolean",
                            _ => return Err(invalid("Unknown variable binding.")),
                        };
                        if variable["type"] != expected {
                            return Err(invalid(
                                "Variable type does not match the bound property.",
                            ));
                        }
                        node[key] = variable["value"].clone();
                    }
                }
            }
        }
        Ok(())
    }
    fn page(value: &mut Value, variables: &HashMap<String, Value>) -> Result<()> {
        if let Some(items) = value.get_mut("elements") {
            nodes(items, variables)?;
            if let Some(items) = items.as_array_mut() {
                crate::design_layout::layout(items, None)?;
            }
        }
        if let Some(screens) = value.get_mut("screens").and_then(Value::as_array_mut) {
            for screen in screens {
                let root = screen.clone();
                if let Some(items) = screen.get_mut("elements") {
                    nodes(items, variables)?;
                    if let Some(items) = items.as_array_mut() {
                        crate::design_layout::layout(items, Some(&root))?;
                    }
                }
            }
        }
        Ok(())
    }
    page(document, &variables)?;
    if let Some(pages) = document.get_mut("pages").and_then(Value::as_array_mut) {
        for p in pages {
            page(p, &variables)?;
        }
    }
    if let Some(components) = document.get_mut("components").and_then(Value::as_array_mut) {
        for c in components {
            if let Some(items) = c.get_mut("elements") {
                nodes(items, &variables)?;
                if let Some(items) = items.as_array_mut() {
                    crate::design_layout::layout(items, None)?;
                }
            }
            if let Some(variants) = c.get_mut("variants").and_then(Value::as_array_mut) {
                for variant in variants {
                    if let Some(items) = variant.get_mut("elements") {
                        nodes(items, &variables)?;
                        if let Some(items) = items.as_array_mut() {
                            crate::design_layout::layout(items, None)?;
                        }
                    }
                }
            }
        }
    }
    Ok(())
}
pub fn validate(document: &Value) -> Result<()> {
    if let Some(plan) = document.get("designPlan") {
        crate::core::design_brief::validate_stored_plan(plan)?;
    }
    if let Some(delivery) = document.get("videoDelivery") {
        let seconds = delivery["durationSeconds"].as_u64().unwrap_or(0);
        let cue_value = delivery.get("captionCues");
        if !delivery
            .as_object()
            .is_some_and(|fields| fields.len() == 5 + usize::from(cue_value.is_some()))
            || !(1..=3600).contains(&seconds)
            || !matches!(
                delivery["aspectRatio"].as_str(),
                Some("16:9" | "9:16" | "1:1")
            )
            || !matches!(delivery["frameRate"].as_u64(), Some(24 | 25 | 30 | 50 | 60))
            || !matches!(delivery["audio"].as_str(), Some("source" | "silent"))
            || !matches!(
                delivery["captions"].as_str(),
                Some("none" | "approved-transcript" | "needs-transcript")
            )
        {
            return Err(invalid("Invalid video delivery requirements."));
        }
        if let Some(cues) = cue_value {
            let cues = cues
                .as_array()
                .filter(|values| (1..=200).contains(&values.len()))
                .ok_or_else(|| invalid("Invalid approved video captions."))?;
            if delivery["captions"] != "approved-transcript" {
                return Err(invalid(
                    "Approve the transcript before adding expected cues.",
                ));
            }
            let mut previous = 0;
            for cue in cues {
                let start = cue["start"].as_u64().unwrap_or(u64::MAX);
                let end = cue["end"].as_u64().unwrap_or(0);
                if start < previous
                    || end <= start
                    || end > seconds * 1000
                    || !cue.as_object().is_some_and(|fields| fields.len() == 3)
                    || !cue["text"]
                        .as_str()
                        .is_some_and(|text| text.chars().count() <= 4000)
                {
                    return Err(invalid(
                        "Keep approved caption cues within the requested video duration.",
                    ));
                }
                previous = start;
            }
        }
    }
    let limit = if matches!(
        document["studio"]["engine"].as_str(),
        Some("images" | "video")
    ) {
        65_000_000
    } else {
        20_000_000
    };
    if serde_json::to_vec(document)?.len() > limit || document["version"] != 1 {
        return Err(invalid("Invalid design version or size."));
    }
    if let Some(studio) = document.get("studio") {
        use base64::Engine as _;
        let data = studio["data"]
            .as_str()
            .filter(|data| data.len() <= limit - 1_000_000)
            .ok_or_else(|| invalid("Invalid studio project archive."))?;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data)
            .map_err(|_| invalid("Invalid studio archive encoding."))?;
        let engine = match studio.get("engine") {
            None => "ui-ux",
            Some(value) => value
                .as_str()
                .ok_or_else(|| invalid("Invalid studio editor identifier."))?,
        };
        let valid = match engine {
            "ui-ux" => bytes.starts_with(b"PK\x03\x04"),
            "images" | "video" | "vector" | "pixel" => {
                bytes.starts_with(format!("PRGRAPHICS1:{engine}\n").as_bytes()) && bytes.len() > 32
            }
            _ => false,
        };
        if !valid {
            return Err(invalid("Invalid studio project archive."));
        }
    }
    let screens = document["screens"]
        .as_array()
        .ok_or_else(|| invalid("Frames must be an array."))?;
    if screens.len() > 20 {
        return Err(invalid("Use at most 20 frames per page."));
    }
    let mut ids = HashSet::new();
    let mut count = 0;
    let mut images = 0;
    for screen in screens {
        if !label(&screen["id"], 100)
            || screen["id"] == "$canvas"
            || !ids.insert(screen["id"].as_str().unwrap_or_default().to_owned())
            || !label(&screen["name"], 200)
            || !numeric(&screen["width"], 120.0, 4000.0)
            || !numeric(&screen["height"], 120.0, 10000.0)
            || !color(&screen["fill"])
        {
            return Err(invalid("Invalid frame."));
        }
        optional_number(screen, "x", -10000.0, 10000.0)?;
        optional_number(screen, "y", -20000.0, 20000.0)?;
        for key in ["hidden", "locked", "clip"] {
            if screen.get(key).is_some_and(|v| !v.is_boolean()) {
                return Err(invalid("Invalid frame flag."));
            }
        }
        if let Some(layout) = screen.get("layout") {
            if !matches!(
                layout["direction"].as_str(),
                Some("horizontal" | "vertical")
            ) || !numeric(&layout["gap"], 0.0, 1000.0)
                || !numeric(&layout["padding"], 0.0, 1000.0)
                || !matches!(layout["align"].as_str(), Some("start" | "center" | "end"))
            {
                return Err(invalid("Invalid auto layout."));
            }
        }
        validate_nodes(&screen["elements"], &mut ids, &mut count, &mut images)?;
    }
    if let Some(nodes) = document.get("elements") {
        validate_nodes(nodes, &mut ids, &mut count, &mut images)?;
    }
    for key in ["pages", "components", "styles", "variables"] {
        if document
            .get(key)
            .is_some_and(|v| !v.is_array() || v.as_array().is_some_and(|a| a.len() > 100))
        {
            return Err(invalid("Invalid design library."));
        }
    }
    if let Some(pages) = document["pages"].as_array() {
        for page in pages {
            validate(&json!({"version":1,"screens":page["screens"],"elements":page["elements"]}))?;
            if !label(&page["id"], 100) || !label(&page["name"], 200) {
                return Err(invalid("Invalid page."));
            }
        }
    }
    if let Some(components) = document["components"].as_array() {
        for component in components {
            let mut ids = HashSet::new();
            validate_nodes(&component["elements"], &mut ids, &mut count, &mut images)?;
            if !label(&component["id"], 100) || !label(&component["name"], 200) {
                return Err(invalid("Invalid component."));
            }
            if let Some(variants) = component.get("variants") {
                let variants = variants
                    .as_array()
                    .ok_or_else(|| invalid("Invalid variants."))?;
                let mut seen = HashSet::new();
                let mut names = HashSet::new();
                if variants.len() > 100 {
                    return Err(invalid("Use at most 100 variants."));
                }
                for v in variants {
                    if !label(&v["id"], 100)
                        || !label(&v["name"], 200)
                        || !seen.insert(v["id"].as_str().unwrap_or_default())
                        || !names.insert(v["name"].as_str().unwrap_or_default())
                        || !numeric(&v["width"], 1.0, 10000.0)
                        || !numeric(&v["height"], 1.0, 10000.0)
                        || v["properties"].as_object().is_none_or(|p| {
                            p.len() > 20
                                || p.iter()
                                    .any(|(k, v)| k.is_empty() || k.len() > 100 || !label(v, 100))
                        })
                    {
                        return Err(invalid("Invalid component variant."));
                    }
                    validate_nodes(&v["elements"], &mut HashSet::new(), &mut count, &mut images)?;
                }
            }
        }
    }
    for key in ["pages", "components", "styles", "variables"] {
        if let Some(items) = document[key].as_array() {
            let mut seen = HashSet::new();
            for item in items {
                if !label(&item["id"], 100)
                    || !label(&item["name"], 200)
                    || !seen.insert(item["id"].as_str().unwrap_or_default())
                {
                    return Err(invalid("Invalid or duplicate library identity."));
                }
            }
        }
    }
    if document.get("pages").is_some()
        && !document["pages"]
            .as_array()
            .is_some_and(|v| v.iter().any(|p| p["id"] == document["pageId"]))
    {
        return Err(invalid("Select a valid page."));
    }
    if let Some(styles) = document["styles"].as_array() {
        for style in styles {
            let props = style["properties"]
                .as_object()
                .ok_or_else(|| invalid("Invalid style properties."))?;
            if props.keys().any(|k| {
                ![
                    "fill",
                    "stroke",
                    "strokeWidth",
                    "radius",
                    "fontSize",
                    "fontWeight",
                    "fontFamily",
                    "lineHeight",
                    "letterSpacing",
                    "shadow",
                    "gradient",
                ]
                .contains(&k.as_str())
            }) {
                return Err(invalid("Invalid style property."));
            }
            let mut test = json!({"id":"style","name":"Style","type":"text","x":0,"y":0,"width":100,"height":100,"fill":"transparent"});
            merge(&mut test, &style["properties"], &[])?;
            validate_nodes(&json!([test]), &mut HashSet::new(), &mut 0, &mut 0)?;
        }
    }
    if let Some(variables) = document["variables"].as_array() {
        for v in variables {
            let valid = match v["type"].as_str() {
                Some("color") => color(&v["value"]),
                Some("number") => numeric(&v["value"], -10000.0, 10000.0),
                Some("string") => v["value"]
                    .as_str()
                    .is_some_and(|s| s.chars().count() <= 4000),
                Some("boolean") => v["value"].is_boolean(),
                _ => false,
            };
            if !valid {
                return Err(invalid("Invalid variable value."));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_import_and_save_reject_invalid_geometry_and_paint() {
        let node = json!({"id":"shape","name":"Shape","type":"rectangle","x":0,"y":0,"width":100,"height":100,"fill":"#123456"});
        let doc = json!({"version":1,"screens":[],"elements":[node.clone()]});
        assert!(validate(&doc).is_ok());
        for patch in [
            json!({"fill":"url(https://invalid.example)"}),
            json!({"width":-1}),
            json!({"x":10001}),
        ] {
            let mut invalid = doc.clone();
            invalid["elements"][0]
                .as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(validate(&invalid).is_err());
        }
        let duplicate = json!({"version":1,"screens":[],"elements":[node.clone(),node]});
        assert!(validate(&duplicate).is_err());
    }
}

fn merge(target: &mut Value, props: &Value, forbidden: &[&str]) -> Result<()> {
    let props = props
        .as_object()
        .ok_or_else(|| invalid("Properties must be an object."))?;
    let target = target
        .as_object_mut()
        .ok_or_else(|| invalid("Invalid design object."))?;
    for (key, value) in props {
        if forbidden.contains(&key.as_str()) {
            return Err(invalid("This property cannot be changed by this command."));
        }
        if value.is_null() {
            target.remove(key);
        } else {
            target.insert(key.clone(), value.clone());
        }
    }
    Ok(())
}

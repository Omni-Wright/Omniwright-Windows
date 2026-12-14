use crate::core::errors::{AppError, Result};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
fn error(message: &str) -> AppError {
    AppError::new("INVALID_DESIGN", message)
}
fn n(v: &Value, key: &str) -> f64 {
    v[key].as_f64().unwrap_or(0.0)
}
pub fn hierarchy(nodes: &[Value]) -> Result<()> {
    let map: HashMap<&str, &Value> = nodes
        .iter()
        .filter_map(|v| v["id"].as_str().map(|id| (id, v)))
        .collect();
    for node in nodes {
        let mut parent = node["parentId"].as_str();
        let mut seen = HashSet::new();
        if let Some(id) = node["id"].as_str() {
            seen.insert(id);
        }
        while let Some(id) = parent {
            if !seen.insert(id) || seen.len() > 17 {
                return Err(error("Nested frames contain a cycle or exceed 16 levels."));
            }
            let p = map
                .get(id)
                .ok_or_else(|| error("Parent layout frame not found."))?;
            if p["type"] != "frame" {
                return Err(error("A nested parent must be a frame."));
            }
            parent = p["parentId"].as_str();
        }
    }
    Ok(())
}
pub fn descendants(nodes: &[Value], ids: &[String]) -> Vec<String> {
    let mut result: HashSet<String> = ids.iter().cloned().collect();
    for _ in 0..17 {
        let before = result.len();
        for node in nodes {
            if node["parentId"]
                .as_str()
                .is_some_and(|p| result.contains(p))
            {
                if let Some(id) = node["id"].as_str() {
                    result.insert(id.to_owned());
                }
            }
        }
        if before == result.len() {
            break;
        }
    }
    result.into_iter().collect()
}
fn direct(nodes: &[Value], parent: Option<&str>) -> Vec<usize> {
    nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node["parentId"].as_str() == parent)
        .map(|(i, _)| i)
        .collect()
}
fn bounds(nodes: &[Value], indices: &[usize]) -> [f64; 4] {
    let x = indices
        .iter()
        .map(|i| n(&nodes[*i], "x"))
        .fold(f64::INFINITY, f64::min);
    let y = indices
        .iter()
        .map(|i| n(&nodes[*i], "y"))
        .fold(f64::INFINITY, f64::min);
    let right = indices
        .iter()
        .map(|i| n(&nodes[*i], "x") + n(&nodes[*i], "width"))
        .fold(f64::NEG_INFINITY, f64::max);
    let bottom = indices
        .iter()
        .map(|i| n(&nodes[*i], "y") + n(&nodes[*i], "height"))
        .fold(f64::NEG_INFINITY, f64::max);
    [x, y, right - x, bottom - y]
}
fn move_node(nodes: &mut [Value], index: usize, x: f64, y: f64) {
    let dx = x - n(&nodes[index], "x");
    let dy = y - n(&nodes[index], "y");
    let ids = descendants(
        nodes,
        &[nodes[index]["id"].as_str().unwrap_or_default().to_owned()],
    );
    for node in nodes.iter_mut() {
        if node["id"]
            .as_str()
            .is_some_and(|id| ids.iter().any(|i| i == id))
        {
            node["x"] = json!(n(node, "x") + dx);
            node["y"] = json!(n(node, "y") + dy);
        }
    }
}
fn arrange(nodes: &mut [Value], parent: Option<usize>, layout: &Value, width: f64, height: f64) {
    let parent_id = parent
        .and_then(|i| nodes[i]["id"].as_str())
        .map(str::to_owned);
    let children = direct(nodes, parent_id.as_deref());
    let mut units: Vec<Vec<usize>> = Vec::new();
    let mut used = HashSet::new();
    for index in &children {
        if used.contains(index)
            || nodes[*index]["hidden"] == true
            || nodes[*index]["absolute"] == true
        {
            continue;
        }
        let group = nodes[*index]["groupId"].as_str().filter(|_| {
            !parent.is_some_and(|p| {
                nodes[*index]["instanceId"].is_string()
                    && nodes[*index]["instanceId"] == nodes[p]["instanceId"]
            })
        });
        let members: Vec<usize> = if let Some(group) = group {
            children
                .iter()
                .copied()
                .filter(|i| {
                    nodes[*i]["groupId"] == group
                        && nodes[*i]["hidden"] != true
                        && nodes[*i]["absolute"] != true
                })
                .collect()
        } else {
            vec![*index]
        };
        used.extend(members.iter().copied());
        units.push(members);
    }
    let horizontal = layout["direction"] == "horizontal";
    let main = if horizontal { "width" } else { "height" };
    let cross = if horizontal { "height" } else { "width" };
    let main_sizing = if horizontal { "sizingH" } else { "sizingV" };
    let cross_sizing = if horizontal { "sizingV" } else { "sizingH" };
    let main_size = if horizontal { width } else { height };
    let cross_size = if horizontal { height } else { width };
    let padding = n(layout, "padding");
    let gap = n(layout, "gap");
    let mut fixed = 0.0;
    let mut fill = Vec::new();
    for unit in &units {
        if unit.len() == 1 && nodes[unit[0]][main_sizing] == "fill" {
            fill.push(unit[0]);
        } else {
            fixed += bounds(nodes, unit)[if horizontal { 2 } else { 3 }];
        }
    }
    let free = (main_size - padding * 2.0 - gap * (units.len().saturating_sub(1) as f64) - fixed)
        / (fill.len().max(1) as f64);
    for index in fill {
        if parent.is_none_or(|i| nodes[i][main_sizing] != "hug") {
            nodes[index][main] = json!(free.max(1.0));
        }
    }
    for unit in &units {
        if unit.len() == 1
            && nodes[unit[0]][cross_sizing] == "fill"
            && parent.is_none_or(|i| nodes[i][cross_sizing] != "hug")
        {
            nodes[unit[0]][cross] = json!((cross_size - padding * 2.0).max(1.0));
        }
    }
    let mut cursor = padding;
    let mut max_cross: f64 = 0.0;
    let px = parent.map_or(0.0, |i| n(&nodes[i], "x"));
    let py = parent.map_or(0.0, |i| n(&nodes[i], "y"));
    for unit in &units {
        let b = bounds(nodes, unit);
        let c = b[if horizontal { 3 } else { 2 }];
        let at = match layout["align"].as_str() {
            Some("center") => (cross_size - c) / 2.0,
            Some("end") => cross_size - padding - c,
            _ => padding,
        };
        for index in unit {
            let x = px
                + if horizontal {
                    cursor + n(&nodes[*index], "x") - b[0]
                } else {
                    at + n(&nodes[*index], "x") - b[0]
                };
            let y = py
                + if horizontal {
                    at + n(&nodes[*index], "y") - b[1]
                } else {
                    cursor + n(&nodes[*index], "y") - b[1]
                };
            move_node(nodes, *index, x, y);
        }
        cursor += b[if horizontal { 2 } else { 3 }] + gap;
        max_cross = max_cross.max(c);
    }
    if let Some(index) = parent {
        if nodes[index][main_sizing] == "hug" {
            nodes[index][main] =
                json!((cursor - if units.is_empty() { 0.0 } else { gap } + padding).max(1.0));
        }
        if nodes[index][cross_sizing] == "hug" {
            nodes[index][cross] = json!((max_cross + padding * 2.0).max(1.0));
        }
    }
}
fn visit(nodes: &mut [Value], index: usize, depth: usize) -> Result<()> {
    if depth > 16 {
        return Err(error("Layout nesting exceeds 16 levels."));
    }
    let id = nodes[index]["id"].as_str().unwrap_or_default().to_owned();
    for child in direct(nodes, Some(&id)) {
        if nodes[child]["type"] == "frame" {
            visit(nodes, child, depth + 1)?;
        }
    }
    if let Some(layout) = nodes[index].get("layout").cloned() {
        let width = n(&nodes[index], "width");
        let height = n(&nodes[index], "height");
        arrange(nodes, Some(index), &layout, width, height);
    }
    Ok(())
}
pub fn layout(nodes: &mut [Value], root: Option<&Value>) -> Result<()> {
    hierarchy(nodes)?;
    for _ in 0..18 {
        let before: Vec<[f64; 4]> = nodes
            .iter()
            .map(|v| [n(v, "x"), n(v, "y"), n(v, "width"), n(v, "height")])
            .collect();
        for index in direct(nodes, None) {
            if nodes[index]["type"] == "frame" {
                visit(nodes, index, 0)?;
            }
        }
        if let Some(root) = root {
            if let Some(layout) = root.get("layout") {
                arrange(nodes, None, layout, n(root, "width"), n(root, "height"));
            }
        }
        if nodes
            .iter()
            .enumerate()
            .all(|(i, v)| before[i] == [n(v, "x"), n(v, "y"), n(v, "width"), n(v, "height")])
        {
            break;
        }
    }
    Ok(())
}

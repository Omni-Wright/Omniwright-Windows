//! Opt-in live behavior check using a read-only snapshot of an existing signed-in account.
use router_core::{
    core::{
        chat,
        interaction::{InteractionReply, InteractionReplyKind},
        models::ChatInput,
        state::AppState,
    },
    database::Database,
    execution::runtime,
};
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Case {
    name: String,
    content: String,
    context: String,
    discovery: bool,
    kind: Option<String>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let mode = args.get(3).map(String::as_str).unwrap_or("auto");
    if !(3..=4).contains(&args.len()) || !matches!(mode, "auto" | "google" | "claude" | "openai") {
        return Err("Usage: evaluate-design <existing app data directory> <controlled requests.json> <report.json> [auto|google|claude|openai]".into());
    }
    let root = PathBuf::from(&args[0]).canonicalize()?;
    let cases: Vec<Case> = serde_json::from_slice(&std::fs::read(&args[1])?)?;
    let temporary = tempfile::tempdir()?;
    // SQLite backup observes the WAL consistently and never opens the user's app database for writes.
    let source =
        Connection::open_with_flags(root.join("router.db"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let copy = temporary.path().join("evaluation.db");
    let mut destination = Connection::open(&copy)?;
    rusqlite::backup::Backup::new(&source, &mut destination)?.run_to_completion(
        512,
        Duration::from_millis(5),
        None,
    )?;
    drop(destination);
    drop(source);
    let db = Database::open(&copy).await?;
    db.call(|c| {
        c.execute_batch("DELETE FROM conversations; DELETE FROM memories;")?;
        Ok(())
    })
    .await?;
    let mut settings = db.settings().await?;
    settings.memory_enabled = false;
    settings.project_context.clear();
    db.save_settings(&settings).await?;
    runtime::initialize(root.join("runtimes"), root.join("providers"))?;
    println!("Live {mode} routing. Controlled prompts only. App conversation data is excluded.");
    let state = AppState::new(db.clone());
    let mut results = vec![];
    for case in cases {
        let project = db
            .create_design(
                case.name.clone(),
                "".into(),
                case.kind.clone().unwrap_or_else(|| "website".into()),
            )
            .await?;
        let mut reply: Option<InteractionReply> = None;
        let mut turns = vec![];
        for turn in 0..12 {
            let input: ChatInput = serde_json::from_value(
                json!({"conversationId":project.info.id,"content":if reply.is_none(){Some(case.content.as_str())}else{None},"interactionReply":reply,"workspace":"design","designHasArtwork":false,"workspaceContext":case.context,"mode":mode,"confirmFallback":false}),
            )?;
            let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
            chat::start(
                state.clone(),
                input,
                Arc::new(move |event| {
                    let _ = tx.send(event);
                }),
            )?;
            let turn_started = std::time::Instant::now();
            let (errors, design_jobs) = tokio::time::timeout(Duration::from_secs(600), async {
                let mut errors = vec![];
                let mut jobs = vec![];
                while let Some(event) = rx.recv().await {
                    if event.kind == "error" {
                        errors.push(event.data.clone());
                    }
                    if event.kind == "design_job" {
                        let mut data = event.data;
                        data["elapsedMs"] = (turn_started.elapsed().as_millis() as u64).into();
                        if data["status"] == "error" {
                            errors.push(data.clone());
                        }
                        jobs.push(data);
                    }
                    if event.kind == "done" {
                        break;
                    }
                }
                (errors, jobs)
            })
            .await?;
            while state.busy.load(std::sync::atomic::Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
            let detail = db.detail(&project.info.id).await?;
            let answer = detail
                .messages
                .iter()
                .rev()
                .find(|m| m.role == "assistant")
                .ok_or("No assistant response")?;
            let task = db.interaction_state(&project.info.id).await?;
            let pending = task.pending();
            turns.push(json!({"turn":turn,"status":answer.status,"provider":answer.provider_id,"model":answer.model_id,"routingReason":answer.routing_reason,"response":answer.content,"question":pending,"errors":errors,"designJobs":design_jobs,"proposals":detail.messages.iter().filter(|m|m.role=="assistant").collect::<Vec<_>>(),"elapsedMs":turn_started.elapsed().as_millis() as u64}));
            println!(
                "{} / turn {}: {}{}",
                case.name,
                turn + 1,
                answer.status,
                if pending.is_some() {
                    "; waiting for a decision"
                } else {
                    ""
                }
            );
            let Some(request) = pending else {
                break;
            };
            if !case.discovery || !errors.is_empty() {
                break;
            }
            let topic = match &request.tool {
                router_core::core::interaction::ApplicationTool::RequestUserInput {
                    decision,
                    ..
                } => decision.as_deref(),
                _ => None,
            };
            let workflow_answers = task.requests.iter().filter(|r| matches!(&r.tool, router_core::core::interaction::ApplicationTool::RequestUserInput { decision: Some(key), .. } if key == "workflow") && r.reply.is_some()).count();
            let answer=match topic {
                Some("platform")=>"Mobile app",
                Some("workflow") if workflow_answers == 0=>"Calorie and macro counting for personal daily nutrition.",
                Some("workflow")=>"A busy adult logs food by text search or recent foods, adjusts servings in grams, chooses a meal and confirms. Saving updates daily calories and macros; entries can be edited or removed. Search supports no matches and retry after failure. No barcode, photo AI, coaching or social features. Keep two polished screens: Daily Log and Add Food, 390 by 844 portrait. Use a calm light theme, clear typography and green accents. Use your judgment for remaining minor details, not wireframes.",
                Some("scope")=>"Two polished mobile screens: Daily Log and Add Food. Show portions, meal selection, save feedback and edit/remove affordances in this scope; no navigation to unplanned screens. Use a calm light theme and green accents, 390 by 844. No barcode, photo AI, coaching or social features.",
                Some("depth")=>"Detailed UX: include relevant input, search, dropdown, validation, empty/error, save and edit/delete states with connected prototype flows. Keep them within the agreed two-screen product scope.",
                Some("visual_direction")=>"Use a calm light theme and green brand accents. Recommend a coherent shared palette, typography, spacing and radius system, with readable text and consistent semantic status colors.",
                Some("viewport")=>"Portrait phone screens at 390 by 844, with touch-friendly navigation.",
                _=>"For a busy adult's personal daily nutrition: text search and recent foods, grams and meal selection, save to update calories and macros, edit/remove logged entries. Show useful empty/search-failure feedback within two screens: Daily Log and Add Food, 390 by 844 portrait. Calm light theme with green accents, readable type and touch targets. No barcode, photo AI, coaching or social features. Use your judgment for minor details; a polished design, not wireframes.",
            };
            reply = Some(InteractionReply {
                request_id: request.id.clone(),
                kind: InteractionReplyKind::Answer,
                content: Some(answer.into()),
            });
        }
        let question_count = turns
            .iter()
            .filter(|turn| !turn["question"].is_null())
            .count();
        let complete = turns.last().is_some_and(|turn| {
            turn["status"] == "complete"
                && (mode == "auto" || turn["provider"] == mode)
                && turn["question"].is_null()
                && turn["errors"].as_array().is_some_and(Vec::is_empty)
        });
        let passed = complete
            && if case.discovery {
                question_count > 0
            } else {
                question_count == 0
            };
        results.push(json!({"name":case.name,"discoveryExpected":case.discovery,"questionCount":question_count,"passed":passed,"turns":turns}));
        std::fs::write(
            &args[2],
            serde_json::to_vec_pretty(
                &json!({"routingMode":mode,"liveProvider":true,"sourceDatabaseOpenedReadOnly":true,"canvasWrites":false,"results":results}),
            )?,
        )?;
    }
    db.close().await;
    if !results
        .iter()
        .all(|case| case["passed"] == Value::Bool(true))
    {
        return Err("Live discovery checks did not all pass; inspect the report".into());
    }
    println!("Live design discovery cases passed; no real design projects were changed.");
    Ok(())
}

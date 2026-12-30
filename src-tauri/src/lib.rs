mod agent_commands;
#[path = "../../../Omniwright-Code/src-tauri/src/android/mod.rs"]
mod android;
mod auth;
#[path = "../../../Omniwright-Code/src-tauri/src/checks.rs"]
mod checks;
#[path = "../../../Omniwright-Code/src-tauri/src/code_preview.rs"]
mod code_preview;
pub mod commands;
mod documents;
mod lifecycle;
mod modules;
mod owner_state;
mod platform;
mod provider_commands;
mod updates;
mod workspace;
pub use router_core::{
    context, core, database, design, execution, memory, providers, render, routing, security,
    transport,
};
use std::sync::atomic::Ordering;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Manager,
};
pub fn run() {
    tracing_subscriber::fmt()
        .with_target(false)
        .with_env_filter("warn")
        .init();
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .thread_name("router-async")
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(_) => {
            eprintln!("The asynchronous runtime could not start.");
            return;
        }
    };
    tauri::async_runtime::set(runtime.handle().clone());
    let profile_name = std::env::var("OMNIWRIGHT_PROFILE")
        .or_else(|_| std::env::var("PROMPT_ROUTER_PROFILE"))
        .ok()
        .filter(|value| {
            !value.is_empty()
                && value.len() <= 50
                && value
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        });
    let builder = tauri::Builder::default();
    #[cfg(debug_assertions)]
    if option_env!("OMNIWRIGHT_QA_AUTH_URL").is_some()
        && !profile_name.as_deref().is_some_and(|p| {
            p.strip_prefix("module-qa-")
                .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
        })
    {
        eprintln!("This QA build requires an isolated module test profile.");
        return;
    }
    // Explicit QA profiles have their own database, WebView, and provider homes.
    // They must not activate or attach to a user's normal running instance.
    let builder = if profile_name.is_none() {
        builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(lifecycle) = app.try_state::<lifecycle::Lifecycle>() {
                lifecycle.show(app);
            }
        }))
    } else {
        builder
    };
    let result = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(move |app| {
            let base = app.path().app_data_dir()?;
            let profile = profile_name.map(|name| base.join("profiles").join(name));
            let directory = profile.as_ref().unwrap_or(&base);
            if profile.is_some() {
                let Some(lock) = lifecycle::lock_profile(directory)? else {
                    eprintln!("This Omniwright profile is already open.");
                    app.handle().exit(0);
                    return Ok(());
                };
                app.manage(lock);
            }
            let mut catalog = app.path().resource_dir()?.join("provider-catalog.json");
            if cfg!(debug_assertions) && !catalog.is_file() {
                catalog = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                    .join("resources/provider-catalog.json");
            }
            let db = tauri::async_runtime::block_on(database::Database::open_desktop_for_project(
                &directory,
                auth::PROJECT,
            ))?;
            execution::runtime::initialize_catalog(
                &catalog,
                directory.join("runtimes"),
                db.path()?.with_file_name("providers"),
            )?;
            tauri::async_runtime::block_on(provider_commands::restore_runtime(&db))?;
            let state = core::state::AppState::new(db);
            auth::initialize(app, state.clone());
            let worker_state = state.clone();
            let events = workspace::code_background_events(app.handle().clone(), state.clone());
            tauri::async_runtime::spawn(async move {
                core::code_automation::start_service(worker_state, events);
            });
            app.manage(state);
            app.manage(agent_commands::ExtensionReplies::default());
            app.manage(code_preview::PreviewHub::default());
            #[cfg(feature = "signed-updater")]
            updates::initialize(app.handle())?;
            let android_root = app.path().app_local_data_dir()?;
            let android_root = match profile.as_ref().and_then(|p| p.file_name()) {
                Some(name) => android_root.join("profiles").join(name),
                None => android_root,
            };
            let android = android::Hub::new(android_root.join("android"));
            android::language::configure_terminals(
                &app.state::<core::state::AppState>(),
                &android.root,
            );
            app.manage(android);
            let action_modules =
                std::sync::Arc::new(modules::Modules::open(directory.join("modules"))?);
            let source = action_modules.clone();
            app.state::<core::state::AppState>()
                .actions
                .source(std::sync::Arc::new(move || source.agent_plugins()))?;
            app.manage(action_modules);
            let lifecycle = lifecycle::Lifecycle::new(profile);
            app.manage(lifecycle.clone());
            let open = MenuItem::with_id(app, "open", "Open Omniwright", true, None::<&str>)?;
            let release =
                MenuItem::with_id(app, "release", "Release window now", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &release, &quit])?;
            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or("Application icon is unavailable")?;
            TrayIconBuilder::with_id("router-tray")
                .icon(icon)
                .tooltip("Omniwright")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| {
                    if let Some(lifecycle) = app.try_state::<lifecycle::Lifecycle>() {
                        match event.id.as_ref() {
                            "open" => lifecycle.show(app),
                            "quit" => lifecycle.quit(app),
                            "release" => lifecycle.release(app),
                            _ => {}
                        }
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if matches!(
                        event,
                        TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        }
                    ) {
                        let app = tray.app_handle();
                        if let Some(lifecycle) = app.try_state::<lifecycle::Lifecycle>() {
                            lifecycle.show(app);
                        }
                    }
                })
                .build(app)?;
            if !std::env::args().any(|arg| arg == "--tray") {
                lifecycle.show(app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main"
                && matches!(
                    event,
                    tauri::WindowEvent::Destroyed | tauri::WindowEvent::CloseRequested { .. }
                )
            {
                auth::browser_return::cancel();
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(lifecycle) = window.app_handle().try_state::<lifecycle::Lifecycle>() {
                    if !lifecycle.quitting.load(Ordering::SeqCst) {
                        api.prevent_close();
                        lifecycle.close(window.app_handle());
                    }
                }
            }
        })
        .invoke_handler({
            let commands = commands::handler();
            move |invoke| {
                if invoke.message.webview_ref().label() != "main" {
                    invoke
                        .resolver
                        .reject("Application commands are available only to the main workspace.");
                    return true;
                }
                let state = invoke
                    .message
                    .webview_ref()
                    .state::<core::state::AppState>();
                if !matches!(
                    invoke.message.command(),
                    "data_info"
                        | "auth_status"
                        | "release_window"
                        | "window_state"
                        | "hide_window"
                        | "show_window"
                ) {
                    let expected = match invoke.message.payload() {
                        tauri::ipc::InvokeBody::Json(body) => {
                            body.get("_ownerGeneration").and_then(|v| v.as_str())
                        }
                        _ => None,
                    };
                    if let Err(error) = owner_state::check(expected, &state) {
                        invoke.resolver.reject(error);
                        return true;
                    }
                }
                if !state.db.has_access() && !auth::guest_command(invoke.message.command()) {
                    invoke
                        .resolver
                        .reject("Sign in to Omniwright to use this feature.");
                    return true;
                }
                commands(invoke)
            }
        })
        .build(tauri::generate_context!());
    match result {
        Ok(app) => app.run(|handle, event| match event {
            tauri::RunEvent::ExitRequested { api, .. } => {
                if let Some(lifecycle) = handle.try_state::<lifecycle::Lifecycle>() {
                    if !lifecycle.quitting.load(Ordering::SeqCst) {
                        api.prevent_exit();
                    }
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(state) = handle.try_state::<core::state::AppState>() {
                    state.cancel_all();
                    handle.state::<android::Hub>().shutdown();
                }
            }
            _ => {}
        }),
        Err(_) => eprintln!("Omniwright could not initialize its native runtime or database."),
    }
    drop(runtime);
}

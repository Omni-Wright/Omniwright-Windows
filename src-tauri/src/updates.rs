//! The public key and HTTPS endpoint are compiled into a signed release.
//! Local builds do not load an updater or send background update requests.
use crate::core::{
    errors::{AppError, Result},
    state::AppState,
};
#[tauri::command]
pub async fn update_configuration() -> Result<serde_json::Value> {
    Ok(serde_json::json!({"configured":cfg!(feature="signed-updater")}))
}

#[cfg(feature = "signed-updater")]
pub fn initialize(app: &tauri::AppHandle) -> std::result::Result<(), Box<dyn std::error::Error>> {
    use tauri::Manager;
    let config = app
        .config()
        .plugins
        .0
        .get("updater")
        .ok_or("Signed updater configuration is absent")?;
    if config["pubkey"].as_str().is_none_or(str::is_empty)
        || config["dangerousInsecureTransportProtocol"].as_bool() == Some(true)
        || !config["endpoints"].as_array().is_some_and(|rows| {
            !rows.is_empty()
                && rows
                    .iter()
                    .all(|row| row.as_str().is_some_and(|v| v.starts_with("https://")))
        })
    {
        return Err("Signed updater requires a public key and HTTPS endpoints".into());
    }
    app.plugin(tauri_plugin_updater::Builder::new().build())?;
    app.manage(Pending(std::sync::Mutex::new(None)));
    Ok(())
}
#[cfg(feature = "signed-updater")]
pub struct Pending(std::sync::Mutex<Option<tauri_plugin_updater::Update>>);

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<serde_json::Value> {
    #[cfg(feature = "signed-updater")]
    {
        use tauri::Manager;
        use tauri_plugin_updater::UpdaterExt;
        let update = app
            .updater()
            .map_err(|_| AppError::new("UPDATER", "Updater configuration is unavailable."))?
            .check()
            .await
            .map_err(|_| AppError::new("UPDATER", "The signed update check failed."))?;
        let metadata = serde_json::json!({"version":update.as_ref().map(|u|u.version.clone())});
        *app.state::<Pending>()
            .0
            .lock()
            .map_err(|_| AppError::new("STATE", "Update state unavailable."))? = update;
        return Ok(metadata);
    }
    #[cfg(not(feature = "signed-updater"))]
    {
        let _ = app;
        Err(AppError::new(
            "UPDATER_DISABLED",
            "Signed updates are not configured for this local build.",
        ))
    }
}
#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    version: String,
) -> Result<()> {
    let _guard = state.reserve()?;
    #[cfg(feature = "signed-updater")]
    {
        use tauri::Manager;
        let update = app
            .state::<Pending>()
            .0
            .lock()
            .map_err(|_| AppError::new("STATE", "Update state unavailable."))?
            .take()
            .ok_or_else(|| AppError::new("UPDATER", "Check for an update first."))?;
        if update.version != version {
            return Err(AppError::new(
                "UPDATER",
                "The update changed. Check again before installing.",
            ));
        }
        update
            .download_and_install(|_, _| {}, || {})
            .await
            .map_err(|_| {
                AppError::new(
                    "UPDATER",
                    "Update download, signature verification, or installation failed.",
                )
            })?;
        app.state::<crate::lifecycle::Lifecycle>()
            .quitting
            .store(true, std::sync::atomic::Ordering::SeqCst);
        app.restart();
    }
    #[cfg(not(feature = "signed-updater"))]
    {
        let _ = (app, version);
        Err(AppError::new(
            "UPDATER_DISABLED",
            "Signed updates are not configured for this local build.",
        ))
    }
}

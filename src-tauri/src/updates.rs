//! The public key and HTTPS endpoint are compiled into a signed release.
//! Manual checks also work without a signing key. Only signed builds install in-app.
use crate::core::errors::{AppError, Result};

// A packaged process must use Store servicing even if the EXE supports NSIS updates.
fn store_managed() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::APPMODEL_ERROR_NO_PACKAGE,
            Storage::Packaging::Appx::GetCurrentPackageFullName,
        };
        let mut length = 0;
        // SAFETY: the documented size query accepts a null buffer with zero capacity.
        let status = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
        status != APPMODEL_ERROR_NO_PACKAGE
    }
    #[cfg(not(windows))]
    false
}

fn require_direct_install() -> Result<()> {
    if store_managed() {
        return Err(AppError::new(
            "UPDATER_DISABLED",
            "Update Omniwright through Microsoft Store.",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn update_configuration(app: tauri::AppHandle) -> Result<serde_json::Value> {
    let store = store_managed();
    Ok(serde_json::json!({
        "configured": !store && cfg!(feature="signed-updater"),
        "storeManaged": store,
        "currentVersion": app.package_info().version.to_string(),
    }))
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

#[cfg(not(feature = "signed-updater"))]
async fn public_release(current: [u64; 3]) -> Result<serde_json::Value> {
    const PRODUCT: &str = "windows";
    let failed = || {
        AppError::new(
            "UPDATER",
            "Could not check desktop releases. Try again later.",
        )
    };
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|_| failed())?;
    let mut response = client
        .get(format!("https://omniwright.in/api/v1/releases/{PRODUCT}"))
        .send()
        .await
        .map_err(|_| failed())?;
    if !response.status().is_success() {
        return Err(failed());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| failed())? {
        if bytes.len() + chunk.len() > 2_000_000 {
            return Err(failed());
        }
        bytes.extend_from_slice(&chunk);
    }
    let registry: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| failed())?;
    if registry["product"] != PRODUCT {
        return Err(failed());
    }
    let history = registry["history"].as_array().ok_or_else(failed)?;
    let Some(release) = history.first() else {
        return Err(AppError::new(
            "UPDATER",
            "No published desktop release is available.",
        ));
    };
    let version = release["version"].as_str().ok_or_else(failed)?;
    let parts = version
        .split('.')
        .map(str::parse::<u64>)
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|_| failed())?;
    let parts: [u64; 3] = parts.try_into().map_err(|_| failed())?;
    Ok(serde_json::json!({"version": (parts > current).then_some(version)}))
}

#[tauri::command]
pub async fn check_update(app: tauri::AppHandle) -> Result<serde_json::Value> {
    require_direct_install()?;
    #[cfg(feature = "signed-updater")]
    {
        use tauri::Manager;
        use tauri_plugin_updater::UpdaterExt;
        *app.state::<Pending>()
            .0
            .lock()
            .map_err(|_| AppError::new("STATE", "Update state unavailable."))? = None;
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
        let version = &app.package_info().version;
        public_release([version.major, version.minor, version.patch]).await
    }
}
#[tauri::command]
pub async fn install_update(
    app: tauri::AppHandle,
    state: crate::owner_state::OwnerState,
    version: String,
) -> Result<()> {
    require_direct_install()?;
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

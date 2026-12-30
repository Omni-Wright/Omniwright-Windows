use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};

// The Azure service account starts WebView2 without the environment-supplied test arguments.
#[cfg(any(windows, test))]
fn module_qa_args(profile: &std::path::Path, args: &str) -> bool {
    let Some(id) = profile
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_prefix("module-qa-"))
    else {
        return false;
    };
    uuid::Uuid::try_parse(id).is_ok()
        && args
            .strip_prefix(
                "--use-angle=swiftshader --enable-unsafe-swiftshader --enable-unsafe-webgpu ",
            )
            .unwrap_or(args)
            == "--remote-debugging-address=127.0.0.1 --remote-debugging-port=9397"
}

// Explicit profiles bypass the global single-instance plugin. Serialize each
// profile before opening its database, WebView or background services.
pub fn lock_profile(directory: &std::path::Path) -> std::io::Result<Option<std::fs::File>> {
    std::fs::create_dir_all(directory)?;
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(directory.join("desktop.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}

#[derive(Clone)]
pub struct Lifecycle {
    generation: Arc<AtomicU64>,
    hidden: Arc<AtomicBool>,
    eco: Arc<AtomicBool>,
    pub quitting: Arc<AtomicBool>,
    quit_request: Arc<AtomicU64>,
    pub profile: Option<PathBuf>,
}
impl Lifecycle {
    pub fn new(profile: Option<PathBuf>) -> Self {
        Self {
            generation: Arc::new(AtomicU64::new(0)),
            hidden: Arc::new(AtomicBool::new(false)),
            eco: Arc::new(AtomicBool::new(false)),
            quitting: Arc::new(AtomicBool::new(false)),
            quit_request: Arc::new(AtomicU64::new(0)),
            profile,
        }
    }
    pub fn show(&self, app: &AppHandle) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        self.hidden.store(false, Ordering::SeqCst);
        self.set_eco(false);
        let app = app.clone();
        let lifecycle = self.clone();
        let handle = app.clone();
        let _ = handle.run_on_main_thread(move || {
            if let Some(window) = app.get_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            } else if let Some(config) = app.config().app.windows.first() {
                if let Ok(mut builder) = tauri::WebviewWindowBuilder::from_config(&app, config) {
                    builder = builder
                        .on_navigation(|url| {
                            url.scheme() == "tauri"
                                || (matches!(url.scheme(), "https" | "http")
                                    && url.host_str() == Some("tauri.localhost"))
                                || (cfg!(debug_assertions)
                                    && url.scheme() == "http"
                                    && url.host_str() == Some("127.0.0.1")
                                    && url.port() == Some(1420))
                        })
                        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
                    let modules_app = app.clone();
                    builder = builder.on_web_resource_request(move |request, response| {
                        crate::modules::serve(&modules_app, request, response)
                    });
                    if let Some(profile) = &lifecycle.profile {
                        builder = builder.data_directory(profile.join("webview"));
                        #[cfg(windows)]
                        if let Ok(args) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
                            if module_qa_args(profile, &args) {
                                builder = builder.additional_browser_args(&args);
                            }
                        }
                    }
                    if let Ok(Some(monitor)) = app.primary_monitor() {
                        let area = monitor.work_area();
                        let scale = monitor.scale_factor();
                        let width = (area.size.width as f64 / scale - 32.0).max(760.0);
                        let height = (area.size.height as f64 / scale - 48.0).max(520.0);
                        builder = builder
                            .inner_size(config.width.min(width), config.height.min(height))
                            .center();
                    }
                    if let Ok(window) = builder.build() {
                        let _ = window.show();
                        let _ = window.set_focus();
                    }
                }
            }
        });
    }
    pub fn close(&self, app: &AppHandle) {
        self.hide(app, false);
    }
    pub fn release(&self, app: &AppHandle) {
        self.hide(app, true);
    }
    fn hide(&self, app: &AppHandle, immediate: bool) {
        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        self.hidden.store(true, Ordering::SeqCst);
        if let Some(window) = app.get_window("main") {
            let _ = window.hide();
        }
        self.set_eco(true);
        let app = app.clone();
        let lifecycle = self.clone();
        tauri::async_runtime::spawn(async move {
            let warm = if let Some(state) = app.try_state::<crate::core::state::AppState>() {
                state
                    .db
                    .settings()
                    .await
                    .map(|s| s.window_warm_minutes)
                    .unwrap_or(2)
            } else {
                2
            };
            if !immediate && warm > 0 {
                tokio::time::sleep(Duration::from_secs(warm.min(30) * 60)).await;
            }
            while lifecycle.generation.load(Ordering::SeqCst) == generation
                && lifecycle.hidden.load(Ordering::SeqCst)
            {
                let Some(window) = app.get_window("main") else {
                    return;
                };
                // No acknowledgement means keep the WebView and its drafts alive.
                let _ = window.emit("window_release_requested", generation);
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
    }
    fn can_release(&self, generation: u64, dirty: bool, busy: bool) -> bool {
        !dirty
            && !busy
            && self.hidden.load(Ordering::SeqCst)
            && self.generation.load(Ordering::SeqCst) == generation
    }
    pub fn release_if_clean(&self, app: &AppHandle, generation: u64, dirty: bool) {
        if generation != 0
            && self
                .quit_request
                .compare_exchange(generation, 0, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
        {
            if self.generation.load(Ordering::SeqCst) == generation && !dirty {
                self.exit(app);
            } else {
                self.show(app);
            }
            return;
        }
        let lifecycle = self.clone();
        let app = app.clone();
        let handle = app.clone();
        let _ = handle.run_on_main_thread(move || {
            let busy = app
                .try_state::<crate::core::state::AppState>()
                .is_none_or(|state| state.has_active_work());
            if lifecycle.can_release(generation, dirty, busy) {
                if let Some(window) = app.get_window("main") {
                    let _ = window.destroy();
                }
            }
        });
    }
    pub fn quit(&self, app: &AppHandle) {
        if let Some(window) = app.get_window("main") {
            let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
            self.quit_request.store(generation, Ordering::SeqCst);
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.emit("window_quit_requested", generation);
            return;
        }
        self.exit(app);
    }
    fn exit(&self, app: &AppHandle) {
        self.quitting.store(true, Ordering::SeqCst);
        if let Some(state) = app.try_state::<crate::core::state::AppState>() {
            state.cancel_all();
        }
        app.exit(0);
    }
    pub fn eco(&self) -> bool {
        self.eco.load(Ordering::SeqCst)
    }
    fn set_eco(&self, enabled: bool) {
        #[cfg(windows)]
        unsafe {
            use windows_sys::Win32::System::Threading::*;
            let state = PROCESS_POWER_THROTTLING_STATE {
                Version: 1,
                ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                StateMask: if enabled {
                    PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                } else {
                    0
                },
            };
            let changed = SetProcessInformation(
                GetCurrentProcess(),
                ProcessPowerThrottling,
                &state as *const _ as *const _,
                std::mem::size_of_val(&state) as u32,
            ) != 0;
            self.eco.store(enabled && changed, Ordering::SeqCst);
        }
        #[cfg(not(windows))]
        self.eco.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn profile_excludes_a_second_opener_until_exit() {
        let root = tempfile::tempdir().unwrap();
        for name in ["ordinary", "\u{5de5}\u{4f5c}"] {
            let profile = root.path().join(name);
            let first = lock_profile(&profile).unwrap().unwrap();
            assert!(lock_profile(&profile).unwrap().is_none());
            let other = lock_profile(&root.path().join("other")).unwrap().unwrap();
            drop(first);
            assert!(lock_profile(&profile).unwrap().is_some());
            drop(other);
        }
    }
    #[test]
    fn only_module_qa_profiles_can_request_the_test_browser_flags() {
        let profile = PathBuf::from(format!("module-qa-{}", uuid::Uuid::new_v4()));
        let args = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=9397";
        assert!(module_qa_args(&profile, args));
        assert!(module_qa_args(
            &profile,
            &format!(
                "--use-angle=swiftshader --enable-unsafe-swiftshader --enable-unsafe-webgpu {args}"
            )
        ));
        assert!(!module_qa_args(&PathBuf::from("default"), args));
        assert!(!module_qa_args(&PathBuf::from("module-qa-custom"), args));
        assert!(!module_qa_args(&profile, &format!("{args} --other")));
    }
    #[test]
    fn release_requires_a_clean_idle_acknowledgement_for_the_current_hide() {
        let lifecycle = Lifecycle::new(None);
        lifecycle.hidden.store(true, Ordering::SeqCst);
        lifecycle.generation.store(4, Ordering::SeqCst);
        assert!(!lifecycle.can_release(4, true, false));
        assert!(!lifecycle.can_release(4, false, true));
        assert!(!lifecycle.can_release(3, false, false));
        assert!(lifecycle.can_release(4, false, false));
        lifecycle.hidden.store(false, Ordering::SeqCst);
        assert!(!lifecycle.can_release(4, false, false));
    }
}

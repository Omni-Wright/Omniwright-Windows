#[cfg(windows)]
fn memory() -> Option<(u64, u64)> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut info = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: the API receives an exclusive, correctly sized buffer for this call.
    (unsafe { GlobalMemoryStatusEx(&mut info) } != 0)
        .then_some((info.ullAvailPhys >> 20, info.ullTotalPhys >> 20))
}

#[cfg(not(windows))]
fn memory() -> Option<(u64, u64)> {
    None
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    os: &'static str,
    arch: &'static str,
    workers: usize,
    #[serde(rename = "availableMiB")]
    available_mib: Option<u64>,
    #[serde(rename = "totalMiB")]
    total_mib: Option<u64>,
    displays: usize,
}

#[tauri::command]
pub fn plugin_hardware(window: tauri::WebviewWindow) -> Hardware {
    let (available_mib, total_mib) = memory().unzip();
    Hardware {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        workers: std::thread::available_parallelism().map_or(1, usize::from),
        available_mib,
        total_mib,
        displays: window
            .available_monitors()
            .map_or(0, |screens| screens.len()),
    }
}

#[cfg(windows)]
#[test]
fn native_memory_is_consistent() {
    let (available, total) = memory().expect("physical memory");
    assert!(total > 0 && available <= total);
}

/// The dedicated verifier exits after extraction. Never lower a pooled runtime thread.
pub fn background_verification() {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN,
        };
        // SAFETY: the pseudo-handle always identifies the calling thread.
        if unsafe { SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN) } == 0 {
            tracing::warn!("Windows could not lower plugin verification CPU and I/O priority");
        }
    }
}

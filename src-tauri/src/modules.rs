//! First-party assets run in the existing host; the compiled catalog is the trust root.
mod updates;
use crate::core::errors::{AppError, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{ipc::Channel, Manager};
use tokio_util::sync::CancellationToken;
const MODULE_TARGET: &str = match (cfg!(target_os = "linux"), cfg!(target_arch = "aarch64")) {
    (true, true) => "linux-arm64",
    (false, true) => "windows-arm64",
    (true, false) => "linux-x64",
    (false, false) => "windows-x64",
};
const MAX_ARCHIVE: u64 = 512_000_000;
fn error(message: impl Into<String>) -> AppError {
    AppError::new("MODULE", &message.into())
}
fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn id(value: &str) -> bool {
    ["code", "uiux", "image", "video"].contains(&value)
}
fn portable_url(module: &Module) -> Result<String> {
    let name = match module.id.as_str() {
        "code" => "Code",
        "uiux" => "UIUX",
        "image" => "Image",
        "video" => "Video",
        _ => return Err(error("Unknown editor.")),
    };
    let v = &module.version;
    if v.is_empty()
        || v.len() > 24
        || !v
            .split('.')
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        || v.split('.').count() != 3
    {
        return Err(error("Invalid editor version."));
    }
    Ok(format!(
        "https://omniwright.in/modules/downloads/{}/{v}/Omniwright-{name}-{v}.tar.gz",
        module.id
    ))
}

fn valid_resume(start: u64, total: u64, range: Option<&str>) -> bool {
    start > 0
        && start < total
        && range == Some(format!("bytes {start}-{}/{total}", total - 1).as_str())
}
fn safe(path: &str) -> bool {
    !path.is_empty()
        && path.len() <= 240
        && !path.starts_with('/')
        && path
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_./-".contains(&c))
        && !path
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct File {
    path: String,
    bytes: u64,
    sha256: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Logo {
    color: String,
    path: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Listing {
    name: String,
    description: String,
    logo: Logo,
}
impl Listing {
    fn valid(&self) -> bool {
        let logo = &self.logo;
        !self.name.trim().is_empty()
            && self.name.chars().count() <= 32
            && !self.description.trim().is_empty()
            && self.description.chars().count() <= 180
            && !self
                .name
                .chars()
                .chain(self.description.chars())
                .any(char::is_control)
            && logo.color.len() == 7
            && logo.color.starts_with('#')
            && logo.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
            && (2..=1024).contains(&logo.path.len())
            && logo.path.starts_with('M')
            && logo
                .path
                .bytes()
                .all(|c| c.is_ascii_digit() || b"aAcChHlLmMqQsStTvVzZ., -".contains(&c))
    }
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Module {
    id: String,
    listing: Listing,
    version: String,
    files: Vec<File>,
    archive: String,
    bytes: u64,
    sha256: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Catalog {
    schema: u32,
    target: String,
    host: String,
    build: String,
    bundled: bool,
    base_url: String,
    modules: Vec<Module>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    id: String,
    listing: Listing,
    version: String,
    available: bool,
    installed: bool,
    bytes: u64,
    pending_restart: bool,
    baseline: Option<String>,
}
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    phase: String,
    received: u64,
    total: u64,
}
pub struct Modules {
    catalog: Catalog,
    root: PathBuf,
    active: HashSet<String>,
    originals: HashMap<String, String>,
    changes: Mutex<HashSet<String>>,
    operation: Mutex<Option<(String, CancellationToken)>>,
    busy: AtomicBool,
}
impl Catalog {
    fn validate(&self) -> Result<()> {
        if self.schema != 1
            || self.target != MODULE_TARGET
            || self.base_url != "https://omniwright.in/modules"
            || self.bundled
            || self.build.len() != 64
            || !self.build.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(error("Invalid module harness catalog."));
        }
        let mut names = HashSet::new();
        let mut paths = HashSet::new();
        for module in &self.modules {
            if !id(&module.id)
                || !module.listing.valid()
                || !names.insert(&module.id)
                || !safe(&module.archive)
                || module.archive.contains('/')
                || module.bytes > MAX_ARCHIVE
                || module.files.len() > 10000
                || module.files.is_empty()
                || module.bytes == 0
            {
                return Err(error("Invalid module release metadata."));
            }
            for file in &module.files {
                if !safe(&file.path)
                    || !paths.insert(&file.path)
                    || file.bytes > 512_000_000
                    || file.sha256.len() != 64
                    || !file.sha256.bytes().all(|c| c.is_ascii_hexdigit())
                {
                    return Err(error("Invalid module asset manifest."));
                }
            }
        }
        if names.len() != 4 {
            return Err(error("The harness requires four module catalog entries."));
        }
        Ok(())
    }
}
impl Modules {
    pub fn open(root: PathBuf) -> Result<Self> {
        Self::from_catalog(
            root,
            serde_json::from_str(include_str!(concat!(
                env!("OUT_DIR"),
                "/module-catalog.json"
            )))?,
        )
    }
    fn from_catalog(root: PathBuf, mut catalog: Catalog) -> Result<Self> {
        catalog.validate()?;
        let root = root.join(&catalog.build);
        std::fs::create_dir_all(&root)?;
        let mut active = HashSet::new();
        for module in &catalog.modules {
            let disabled = root.join(format!("disabled-{}", module.id));
            let directory = root.join(&module.id);
            if disabled.exists() {
                updates::cleanup(&root, &module.id);
                if directory.exists() {
                    let removed = std::fs::symlink_metadata(&directory).and_then(|meta| {
                        if meta.file_type().is_symlink() {
                            std::fs::remove_file(&directory)
                        } else {
                            std::fs::remove_dir_all(&directory)
                        }
                    });
                    if removed.is_err() {
                        tracing::warn!(module=%module.id,"Disabled module cleanup deferred; the desktop remains usable");
                    }
                }
                continue;
            }
            if verified(&directory, module) {
                active.insert(module.id.clone());
            }
        }
        let originals = updates::restore(&root, &mut catalog, &active);
        Ok(Self {
            originals,
            changes: Mutex::new(HashSet::new()),
            catalog,
            root,
            active,
            operation: Mutex::new(None),
            busy: AtomicBool::new(false),
        })
    }
    fn module(&self, value: &str) -> Result<&Module> {
        self.catalog
            .modules
            .iter()
            .find(|m| m.id == value)
            .ok_or_else(|| error("Unknown desktop module."))
    }
    fn directory(&self, m: &Module) -> PathBuf {
        if self.originals.contains_key(&m.id) {
            updates::dir(&self.root, m)
        } else {
            self.root.join(&m.id)
        }
    }
    fn status(&self) -> Vec<Status> {
        self.catalog
            .modules
            .iter()
            .map(|m| {
                let disabled = self.root.join(format!("disabled-{}", m.id)).exists();
                let installed = !disabled && verified(&self.directory(m), m);
                Status {
                    id: m.id.clone(),
                    listing: m.listing.clone(),
                    version: m.version.clone(),
                    available: self.active.contains(&m.id),
                    installed,
                    bytes: m.bytes,
                    baseline: updates::pointer(&self.root, &m.id)
                        .exists()
                        .then(|| self.originals.get(&m.id).unwrap_or(&m.version).clone()),
                    pending_restart: installed != self.active.contains(&m.id)
                        || self.changes.lock().is_ok_and(|s| s.contains(&m.id)),
                }
            })
            .collect()
    }
    pub fn agent_plugins(&self) -> Vec<crate::core::actions::Plugin> {
        self.status()
            .into_iter()
            .map(|p| crate::core::actions::Plugin {
                id: p.id,
                version: p.version,
                installed: p.installed,
                available: p.available && !p.pending_restart,
            })
            .collect()
    }
    pub fn asset(&self, path: &str) -> Option<Vec<u8>> {
        if !safe(path) {
            return None;
        }
        for module in &self.catalog.modules {
            if !self.active.contains(&module.id) {
                continue;
            }
            if let Some(file) = module.files.iter().find(|f| f.path == path) {
                let root = self.directory(module);
                let target = root.join(path);
                let actual = target.canonicalize().ok()?;
                if !actual.starts_with(root.canonicalize().ok()?) {
                    return None;
                }
                let mut bytes = Vec::new();
                std::fs::File::open(actual)
                    .ok()?
                    .take(file.bytes + 1)
                    .read_to_end(&mut bytes)
                    .ok()?;
                return (bytes.len() as u64 == file.bytes && hash(&bytes) == file.sha256)
                    .then_some(bytes);
            }
        }
        None
    }
    fn revision(&self, path: &str) -> Option<String> {
        if !safe(path) {
            return None;
        }
        self.catalog
            .modules
            .iter()
            .filter(|m| self.active.contains(&m.id))
            .flat_map(|m| &m.files)
            .find(|f| f.path == path)
            .map(|f| format!("\"{}\"", f.sha256))
    }
}
fn verified(root: &Path, module: &Module) -> bool {
    std::fs::read_to_string(root.join(".verified")).is_ok_and(|v| v == module.sha256)
        && module.files.iter().all(|f| {
            std::fs::symlink_metadata(root.join(&f.path))
                .is_ok_and(|m| m.is_file() && m.len() == f.bytes)
        })
}
fn extract(archive: &Path, root: &Path, module: &Module) -> Result<()> {
    let decoder = flate2::read::GzDecoder::new(std::fs::File::open(archive)?);
    let mut tar = tar::Archive::new(decoder);
    let expected: HashMap<_, _> = module.files.iter().map(|f| (f.path.as_str(), f)).collect();
    let mut seen = HashSet::new();
    for entry in tar.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.to_string_lossy().into_owned();
        let file = expected
            .get(path.as_str())
            .ok_or_else(|| error("The module archive contains an unexpected path."))?;
        if !safe(&path)
            || !entry.header().entry_type().is_file()
            || entry.size() != file.bytes
            || !seen.insert(path.clone())
        {
            return Err(error("Invalid, duplicate or linked module asset."));
        }
        let target = root.join(&path);
        std::fs::create_dir_all(target.parent().ok_or_else(|| error("Invalid asset path"))?)?;
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target)?;
        let mut sha = Sha256::new();
        let mut buffer = [0u8; 65536];
        let mut size = 0;
        loop {
            let count = entry.read(&mut buffer)?;
            if count == 0 {
                break;
            }
            size += count as u64;
            if size > file.bytes {
                return Err(error("Expanded module size exceeds its manifest."));
            }
            sha.update(&buffer[..count]);
            output.write_all(&buffer[..count])?;
        }
        output.sync_all()?;
        if size != file.bytes || format!("{:x}", sha.finalize()) != file.sha256 {
            return Err(error("Module asset verification failed."));
        }
    }
    if seen.len() != expected.len() {
        return Err(error("The module archive is incomplete."));
    }
    std::fs::write(root.join(".verified"), &module.sha256)?;
    Ok(())
}
fn activate(staging: &Path, target: &Path) -> Result<()> {
    let previous = tempfile::tempdir_in(
        target
            .parent()
            .ok_or_else(|| error("Invalid module destination."))?,
    )?;
    let backup = previous.path().join("previous");
    let existed = target.exists();
    if existed {
        std::fs::rename(target, &backup)?;
    }
    if let Err(failure) = std::fs::rename(staging, target) {
        if existed {
            std::fs::rename(&backup, target)?;
        }
        return Err(failure.into());
    }
    Ok(())
}
#[tauri::command]
pub async fn desktop_modules(app: tauri::AppHandle) -> Result<Vec<Status>> {
    Ok(app.state::<Arc<Modules>>().status())
}
#[tauri::command]
pub async fn module_cancel(app: tauri::AppHandle, id: String) -> Result<()> {
    let state = app.state::<Arc<Modules>>();
    let operation = state
        .operation
        .lock()
        .map_err(|_| error("Module state unavailable."))?;
    if let Some((active, token)) = &*operation {
        if *active == id {
            token.cancel();
        }
    }
    Ok(())
}
struct Busy<'a>(&'a Modules);
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.0.operation.lock() {
            *slot = None;
        }
        self.0.busy.store(false, Ordering::SeqCst);
    }
}
#[tauri::command]
pub async fn publisher_policy() -> Result<serde_json::Value> {
    // Only the disposable loopback QA desktop can embed its synthetic example publisher.
    // QA never falls through to a remote publisher lookup.
    #[cfg(all(debug_assertions, feature = "developer-tools"))]
    if option_env!("OMNIWRIGHT_QA_AUTH_URL") == Some("http://127.0.0.1:18794/auth/v1") {
        let fixture = option_env!("OMNIWRIGHT_QA_SDK_POLICY")
            .ok_or_else(|| error("No local SDK policy in this QA build."))?;
        return serde_json::from_str(fixture).map_err(|_| error("Invalid local SDK policy."));
    }
    let unavailable = || error("Cannot verify publisher status. Check your connection and retry.");
    let mut response = reqwest::Client::builder()
        .user_agent("Omniwright-Desktop-Publisher-Check/1")
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|_| unavailable())?
        .get("https://omniwright.in/modules/publishers/v1.json")
        .send()
        .await
        .map_err(|_| unavailable())?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(unavailable());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
        if body.len() + chunk.len() > 262_144 {
            return Err(unavailable());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| unavailable())
}
#[tauri::command]
pub async fn module_check(app: tauri::AppHandle, id: String) -> Result<Option<Module>> {
    let manager = app.state::<Arc<Modules>>();
    let current = manager.module(&id)?;
    if !manager.active.contains(&id) {
        return Ok(None);
    }
    let next = updates::fetch(current, "latest").await?;
    Ok((updates::version(&next.version) > updates::version(&current.version)).then_some(next))
}
#[tauri::command]
pub async fn module_rollback(app: tauri::AppHandle, id: String) -> Result<Vec<Status>> {
    let manager = app.state::<Arc<Modules>>();
    manager.module(&id)?;
    if manager.busy.swap(true, Ordering::SeqCst) {
        return Err(error("Another module operation is in progress."));
    }
    let _guard = Busy(&manager);
    std::fs::remove_file(updates::pointer(&manager.root, &id))?;
    manager
        .changes
        .lock()
        .map_err(|_| error("Module state unavailable."))?
        .insert(id);
    Ok(manager.status())
}
#[tauri::command]
pub async fn module_install(
    app: tauri::AppHandle,
    id: String,
    on_progress: Channel<Progress>,
    update_hash: Option<String>,
) -> Result<Vec<Status>> {
    let manager = app.state::<Arc<Modules>>().inner().clone();
    let mut module = manager.module(&id)?.clone();
    if manager.busy.swap(true, Ordering::SeqCst) {
        return Err(error("Another module operation is in progress."));
    }
    let _guard = Busy(&manager);
    let updating = update_hash.is_some();
    if let Some(expected) = update_hash {
        if !manager.active.contains(&id) || manager.root.join(format!("disabled-{id}")).exists() {
            return Err(error("Restart before updating this plugin."));
        }
        let next = updates::fetch(&module, "latest").await?;
        if next.sha256 != expected
            || updates::version(&next.version) <= updates::version(&module.version)
        {
            return Err(error("The release changed. Check for updates again."));
        }
        module = next;
    } else if manager.active.contains(&id) {
        return Err(error(
            "Restart the desktop to finish removing this module before reinstalling it.",
        ));
    }
    let token = CancellationToken::new();
    *manager
        .operation
        .lock()
        .map_err(|_| error("Module state unavailable."))? = Some((id.clone(), token.clone()));
    let _metadata = app
        .state::<crate::core::state::AppState>()
        .reserve_metadata()?;
    let temporary = tempfile::tempdir_in(&manager.root)?;
    let archive = temporary.path().join("download.tar.gz");
    // Only the dev server supplies unpublished packs. Both paths use the compiled hashes.
    let local = cfg!(debug_assertions) && tauri::is_dev() && !updating;
    // ARM64 shares the verified portable archive. Host-specific aliases only exist for x64.
    let mut portable = updating || (!local && cfg!(target_arch = "aarch64"));
    let mut url = if portable {
        portable_url(&module)?
    } else if local {
        format!(
            "http://127.0.0.1:1420/artifacts/module-packs/{}",
            module.archive
        )
    } else {
        format!(
            "{}/{}/{}/{}",
            manager.catalog.base_url, manager.catalog.target, manager.catalog.build, module.archive
        )
    };
    let client = reqwest::Client::builder()
        .https_only(!local)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(1800))
        .build()
        .map_err(|_| error("Could not create the module download client."))?;
    let mut output = tokio::fs::File::create(&archive).await?;
    let mut received = 0;
    let mut sha = Sha256::new();
    let mut last_progress = std::time::Instant::now();
    // Resume only this operation's temporary file. Recheck the complete archive before extraction.
    let mut retries = 0;
    'transfer: loop {
        let mut request = client.get(&url);
        if received > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={received}-"));
        }
        let mut response = tokio::select! {
            _=token.cancelled()=>return Err(error("Module download cancelled.")),
            response=request.send()=>response.map_err(|_|error("Module download failed. Check the network and try again."))?
        };
        if response.status() == reqwest::StatusCode::NOT_FOUND && !portable && received == 0 {
            // A compatible portable release can precede its per-host alias.
            url = portable_url(&module)?;
            portable = true;
            continue;
        }
        if received > 0 {
            let range = response
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok());
            if response.status() != reqwest::StatusCode::PARTIAL_CONTENT
                || !valid_resume(received, module.bytes, range)
            {
                return Err(error(
                    "The server could not safely resume this download. Try again.",
                ));
            }
        } else if response.status() != reqwest::StatusCode::OK {
            return Err(error(format!(
                "This compatible module is not available from omniwright.in (HTTP {}).",
                response.status().as_u16()
            )));
        }
        if response
            .content_length()
            .is_some_and(|n| n != module.bytes - received)
        {
            return Err(error(
                "Module archive size does not match this desktop release.",
            ));
        }
        loop {
            let result = tokio::select! {_=token.cancelled()=>return Err(error("Module download cancelled.")),chunk=response.chunk()=>chunk};
            let chunk = match result {
                Ok(Some(chunk)) => chunk,
                Ok(None) if received == module.bytes => break 'transfer,
                _ if received > 0 && received < module.bytes && retries < 2 => {
                    retries += 1;
                    continue 'transfer;
                }
                _ => return Err(error("Module download was interrupted.")),
            };
            received += chunk.len() as u64;
            if received > module.bytes || received > MAX_ARCHIVE {
                return Err(error("Module download exceeds the expected size."));
            }
            sha.update(&chunk);
            tokio::io::AsyncWriteExt::write_all(&mut output, &chunk).await?;
            if received == module.bytes
                || last_progress.elapsed() >= std::time::Duration::from_millis(100)
            {
                last_progress = std::time::Instant::now();
                on_progress
                    .send(Progress {
                        phase: "downloading".into(),
                        received,
                        total: module.bytes,
                    })
                    .map_err(|_| error("Module download window closed."))?;
            }
        }
    }
    output.sync_all().await?;
    drop(output);
    if received != module.bytes || format!("{:x}", sha.finalize()) != module.sha256 {
        return Err(error(
            "Module archive fingerprint does not match this desktop release.",
        ));
    }
    on_progress
        .send(Progress {
            phase: "verifying".into(),
            received,
            total: module.bytes,
        })
        .map_err(|_| error("Module download window closed."))?;
    let staging = temporary.path().join("assets");
    std::fs::create_dir(&staging)?;
    let clone = module.clone();
    let dest = staging.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    std::thread::Builder::new()
        .name("plugin-verify".into())
        .spawn(move || {
            crate::platform::background_verification();
            let _ = tx.send(extract(&archive, &dest, &clone));
        })
        .map_err(|_| error("Could not start module verification."))?;
    rx.await
        .map_err(|_| error("Module verification did not finish."))??;
    if token.is_cancelled() {
        return Err(error("Module installation cancelled."));
    }
    if updating {
        activate(&staging, &updates::dir(&manager.root, &module))?;
        updates::select(&manager.root, &module)?;
        manager
            .changes
            .lock()
            .map_err(|_| error("Module state unavailable."))?
            .insert(id);
        return Ok(manager.status());
    }
    let target = manager.root.join(&id);
    activate(&staging, &target)?;
    let disabled = manager.root.join(format!("disabled-{id}"));
    if disabled.exists() {
        std::fs::remove_file(disabled)?;
    }
    Ok(manager.status())
}
#[tauri::command]
pub async fn module_remove(app: tauri::AppHandle, id: String) -> Result<Vec<Status>> {
    let manager = app.state::<Arc<Modules>>();
    manager.module(&id)?;
    if manager.busy.swap(true, Ordering::SeqCst) {
        return Err(error("Another module operation is in progress."));
    }
    let _guard = Busy(&manager);
    std::fs::write(
        manager.root.join(format!("disabled-{id}")),
        b"pending restart",
    )?;
    Ok(manager.status())
}
#[tauri::command]
pub async fn module_restart(app: tauri::AppHandle) -> Result<()> {
    let manager = app.state::<Arc<Modules>>();
    if manager.busy.load(Ordering::SeqCst) {
        return Err(error("Wait for the module operation to finish."));
    }
    let state = app.state::<crate::core::state::AppState>();
    let _guard = state.reserve()?;
    app.restart()
}

pub fn serve(
    app: &tauri::AppHandle,
    request: tauri::http::Request<Vec<u8>>,
    response: &mut tauri::http::Response<std::borrow::Cow<'static, [u8]>>,
) {
    let scheme = request.uri().scheme_str();
    let host = request.uri().host();
    if !(scheme == Some("tauri")
        || matches!(scheme, Some("http" | "https")) && host == Some("tauri.localhost"))
    {
        return;
    }
    let path = request.uri().path().trim_start_matches('/');
    let Some(modules) = app.try_state::<Arc<Modules>>() else {
        return;
    };
    let Some(revision) = modules.revision(path) else {
        return;
    };
    if !app.state::<crate::core::state::AppState>().db.has_access() {
        *response.status_mut() = tauri::http::StatusCode::FORBIDDEN;
        response.headers_mut().remove("content-length");
        *response.body_mut() = std::borrow::Cow::Borrowed(&[]);
        return;
    }
    if request
        .headers()
        .get("if-none-match")
        .is_some_and(|value| value.as_bytes() == revision.as_bytes())
    {
        *response.status_mut() = tauri::http::StatusCode::NOT_MODIFIED;
        response.headers_mut().remove("content-length");
        response.headers_mut().remove("content-type");
        response.headers_mut().insert(
            "etag",
            tauri::http::HeaderValue::from_str(&revision).unwrap(),
        );
        response.headers_mut().insert(
            "cache-control",
            tauri::http::HeaderValue::from_static("private, no-cache"),
        );
        *response.body_mut() = std::borrow::Cow::Borrowed(&[]);
        return;
    }
    let Some(bytes) = modules.asset(path) else {
        return;
    };
    let mime = if path.ends_with(".js") {
        "text/javascript"
    } else if path.ends_with(".css") {
        "text/css"
    } else if path.ends_with(".html") {
        "text/html"
    } else if path.ends_with(".json") {
        "application/json"
    } else if path.ends_with(".wasm") {
        "application/wasm"
    } else if path.ends_with(".svg") {
        "image/svg+xml"
    } else if path.ends_with(".png") {
        "image/png"
    } else if path.ends_with(".woff2") {
        "font/woff2"
    } else {
        "application/octet-stream"
    };
    *response.status_mut() = tauri::http::StatusCode::OK;
    response.headers_mut().remove("content-length");
    response
        .headers_mut()
        .insert("content-type", tauri::http::HeaderValue::from_static(mime));
    response.headers_mut().insert(
        "cache-control",
        tauri::http::HeaderValue::from_static("private, no-cache"),
    );
    response.headers_mut().insert(
        "etag",
        tauri::http::HeaderValue::from_str(&revision).unwrap(),
    );
    response.headers_mut().insert(
        "x-content-type-options",
        tauri::http::HeaderValue::from_static("nosniff"),
    );
    *response.body_mut() = std::borrow::Cow::Owned(bytes);
}

#[cfg(test)]
fn test_listing() -> Listing {
    Listing {
        name: "Code".into(),
        description: "Edit a project".into(),
        logo: Logo {
            color: "#4473D9".into(),
            path: "M3 5L9 3".into(),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_plugin_listing_before_exposing_it_to_the_webview() {
        let mut data = catalog();
        assert!(data.validate().is_ok());
        data.modules[0].listing.logo.path = "M3 4<script>".into();
        assert!(data.validate().is_err());
        data.modules[0].listing = test_listing();
        data.modules[0].listing.logo.color = "invalid".into();
        assert!(data.validate().is_err());
        data.modules[0].listing = test_listing();
        data.modules[0].listing.description = "  ".into();
        assert!(data.validate().is_err());
    }

    #[test]
    fn failed_replacement_restores_previous_assets_and_successful_repair_replaces_only_the_module()
    {
        let root = tempfile::tempdir().unwrap();
        let target = root.path().join("code");
        std::fs::create_dir(&target).unwrap();
        std::fs::write(target.join("old.js"), b"old").unwrap();
        assert!(activate(&root.path().join("missing"), &target).is_err());
        assert_eq!(std::fs::read(target.join("old.js")).unwrap(), b"old");
        let staging = root.path().join("verified");
        std::fs::create_dir(&staging).unwrap();
        std::fs::write(staging.join("new.js"), b"verified").unwrap();
        std::fs::write(root.path().join("project.json"), b"keep").unwrap();
        activate(&staging, &target).unwrap();
        assert!(!target.join("old.js").exists());
        assert_eq!(std::fs::read(target.join("new.js")).unwrap(), b"verified");
        assert_eq!(
            std::fs::read(root.path().join("project.json")).unwrap(),
            b"keep"
        );
    }
    #[test]
    fn portable_package_and_resume_are_bound_to_the_expected_version_and_bytes() {
        let mut pack = module("uiux");
        assert_eq!(
            portable_url(&pack).unwrap(),
            "https://omniwright.in/modules/downloads/uiux/0.1.0/Omniwright-UIUX-0.1.0.tar.gz"
        );
        pack.version = "../private".into();
        assert!(portable_url(&pack).is_err());
        assert!(valid_resume(20, 100, Some("bytes 20-99/100")));
        assert!(!valid_resume(20, 100, Some("bytes 19-99/100")));
        assert!(!valid_resume(20, 100, Some("bytes 20-99/101")));
        assert!(!valid_resume(20, 100, None));
    }
    fn module(id: &str) -> Module {
        let bytes = b"export const nativeHarness=true;";
        Module {
            listing: test_listing(),
            id: id.into(),
            version: "0.1.0".into(),
            archive: format!("{id}.tar.gz"),
            bytes: 100,
            sha256: "a".repeat(64),
            files: vec![File {
                path: format!("assets/{id}.js"),
                bytes: bytes.len() as u64,
                sha256: hash(bytes),
            }],
        }
    }
    fn catalog() -> Catalog {
        Catalog {
            schema: 1,
            target: MODULE_TARGET.into(),
            host: "0.2.0".into(),
            build: "b".repeat(64),
            bundled: false,
            base_url: "https://omniwright.in/modules".into(),
            modules: ["code", "uiux", "image", "video"].map(module).to_vec(),
        }
    }
    fn archive(path: &Path, entries: &[(&str, &[u8], tar::EntryType)]) {
        let output = std::fs::File::create(path).unwrap();
        let gzip = flate2::write::GzEncoder::new(output, flate2::Compression::default());
        let mut tar = tar::Builder::new(gzip);
        for (path, bytes, kind) in entries {
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o644);
            header.set_entry_type(*kind);
            header.set_cksum();
            tar.append_data(&mut header, path, *bytes).unwrap();
        }
        tar.into_inner().unwrap().finish().unwrap();
    }
    #[test]
    fn installs_only_complete_verified_assets_and_serves_them_inside_the_harness() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("modules");
        let catalog = catalog();
        let state = Modules::from_catalog(root.clone(), catalog.clone()).unwrap();
        assert!(state
            .status()
            .iter()
            .all(|m| !m.available && !m.installed && !m.pending_restart));
        let output = state.root.join("code");
        std::fs::create_dir(&output).unwrap();
        let path = dir.path().join("code.tar.gz");
        archive(
            &path,
            &[(
                "assets/code.js",
                b"export const nativeHarness=true;",
                tar::EntryType::Regular,
            )],
        );
        extract(&path, &output, &catalog.modules[0]).unwrap();
        assert!(state.status()[0].installed);
        assert!(state.status()[0].pending_restart);
        assert!(state.asset("assets/code.js").is_none());
        let restarted = Modules::from_catalog(root.clone(), catalog.clone()).unwrap();
        assert!(restarted.status()[0].available);
        assert!(restarted.status()[1..]
            .iter()
            .all(|m| !m.installed && !m.available));
        assert_eq!(
            restarted.asset("assets/code.js").unwrap(),
            b"export const nativeHarness=true;"
        );
        assert!(restarted.asset("../private.db").is_none());
        std::fs::write(
            output.join("assets/code.js"),
            b"export const tamperedHarness=true;",
        )
        .unwrap();
        assert!(restarted.asset("assets/code.js").is_none());
        std::fs::write(root.join("user-project.json"), b"keep").unwrap();
        std::fs::write(state.root.join("disabled-code"), b"restart").unwrap();
        let removed = Modules::from_catalog(root.clone(), catalog).unwrap();
        assert!(!removed.status()[0].available);
        assert!(!output.exists());
        assert_eq!(
            std::fs::read(root.join("user-project.json")).unwrap(),
            b"keep"
        );
    }
    #[test]
    fn rejects_unknown_duplicate_linked_corrupt_and_incomplete_archives() {
        let dir = tempfile::tempdir().unwrap();
        let module = module("code");
        let path = dir.path().join("bad.tar.gz");
        for (index, entries) in [
            vec![(
                "assets/unlisted.js",
                b"bad".as_slice(),
                tar::EntryType::Regular,
            )],
            vec![
                (
                    "assets/code.js",
                    b"export const nativeHarness=true;".as_slice(),
                    tar::EntryType::Regular,
                ),
                (
                    "assets/code.js",
                    b"export const nativeHarness=true;".as_slice(),
                    tar::EntryType::Regular,
                ),
            ],
            vec![("assets/code.js", b"".as_slice(), tar::EntryType::Symlink)],
            vec![(
                "assets/code.js",
                b"export const wrongHarness=false;".as_slice(),
                tar::EntryType::Regular,
            )],
            vec![],
        ]
        .into_iter()
        .enumerate()
        {
            archive(&path, &entries);
            let dest = dir.path().join(index.to_string());
            std::fs::create_dir(&dest).unwrap();
            assert!(extract(&path, &dest, &module).is_err());
            assert!(!dest.join(".verified").exists());
        }
        let mut invalid = catalog();
        invalid.base_url = "https://evil.invalid/modules".into();
        assert!(invalid.validate().is_err());
        invalid = catalog();
        invalid.modules[0].files[0].path = "../project.db".into();
        assert!(invalid.validate().is_err());
    }
}

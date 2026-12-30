//! On-demand runtime downloads from the locked catalog and verified publisher metadata.
use super::{
    runner,
    runtime::{self, RuntimePackage},
    runtime_releases::{platform_path, version_key},
};
use crate::core::errors::{AppError, Result};
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256, Sha512};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;
#[derive(Clone, Debug, Default, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgress {
    pub provider: String,
    pub phase: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub message: String,
}
#[derive(Clone, Debug, Default, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InstallSnapshot {
    pub active: bool,
    pub items: Vec<InstallProgress>,
}
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub provider: String,
    pub installed: bool,
    pub error: Option<String>,
}
static STATUS: OnceLock<Mutex<InstallSnapshot>> = OnceLock::new();
pub fn status() -> InstallSnapshot {
    STATUS
        .get_or_init(Default::default)
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default()
}
fn publish(progress: InstallProgress, emit: &Arc<dyn Fn(InstallProgress) + Send + Sync>) {
    if let Ok(mut state) = STATUS.get_or_init(Default::default).lock() {
        state.items.retain(|i| i.provider != progress.provider);
        state.items.push(progress.clone());
    }
    emit(progress);
}
struct Session;
impl Drop for Session {
    fn drop(&mut self) {
        if let Ok(mut state) = STATUS.get_or_init(Default::default).lock() {
            state.active = false;
        }
    }
}
pub fn validate_source(provider: &RuntimePackage) -> Result<()> {
    let url = url::Url::parse(&provider.url)
        .map_err(|_| AppError::new("RUNTIME_SOURCE", "Invalid official download source."))?;
    let platform = platform_path(&provider.id);
    let version = &provider.version;
    let (source, algorithm, expected) = match provider.id.as_str() {
        "openai" => {
            let asset = format!("codex-package-{platform}.tar.gz");
            let exact = match url.host_str() {
                Some("github.com") => {
                    format!("/openai/codex/releases/download/rust-v{version}/{asset}")
                }
                Some("releases.openai.com") => format!("/codex/releases/{version}/{asset}"),
                _ => String::new(),
            };
            (url.path() == exact, "sha256", 64)
        }
        "google" => (
            url.host_str() == Some("storage.googleapis.com")
                && url
                    .path()
                    .strip_prefix(&format!("/antigravity-public/antigravity-cli/{version}-"))
                    .and_then(|rest| rest.split_once('/'))
                    .is_some_and(|(build, filename)| {
                        !build.is_empty()
                            && build.bytes().all(|b| b.is_ascii_digit())
                            && filename == platform
                    }),
            "sha512",
            128,
        ),
        "claude" => (
            url.host_str() == Some("downloads.claude.ai")
                && url.path() == format!("/claude-code-releases/{version}/{platform}/claude.exe"),
            "sha256",
            64,
        ),
        _ => (false, "", 0),
    };
    if !source
        || url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.port().is_some()
        || provider.algorithm != algorithm
        || provider.digest.len() != expected
        || !provider.digest.bytes().all(|b| b.is_ascii_hexdigit())
        || !matches!(
            (
                provider.id.as_str(),
                provider.format.as_str(),
                provider.entry.as_str()
            ),
            ("openai", "tar.gz", "codex/bin/codex.exe")
                | ("google", "exe", "antigravity/agy.exe")
                | ("claude", "exe", "claude/claude.exe")
        )
        || version_key(version).is_none()
    {
        return Err(AppError::new(
            "RUNTIME_SOURCE",
            "The provider download catalog is invalid. Update Omniwright.",
        ));
    }
    Ok(())
}
fn client() -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let allowed = matches!(
                attempt.url().host_str(),
                Some(
                    "github.com"
                        | "releases.openai.com"
                        | "release-assets.githubusercontent.com"
                        | "objects.githubusercontent.com"
                        | "storage.googleapis.com"
                        | "downloads.claude.ai"
                )
            );
            if attempt.previous().len() < 8 && attempt.url().scheme() == "https" && allowed {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }))
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(20))
        .user_agent("Omniwright-runtime-setup/1.7")
        .build()
        .map_err(|_| AppError::new("DOWNLOAD", "The secure download service could not start."))
}
const MAX_ARCHIVE: u64 = 1_000_000_000;
const MAX_UNPACKED: u64 = 1_600_000_000;
fn cancelled() -> AppError {
    AppError::new(
        "CANCELLED",
        "Installation cancelled. Installed providers are kept.",
    )
}
async fn download(
    client: &reqwest::Client,
    provider: &RuntimePackage,
    path: &Path,
    cancel: &CancellationToken,
    emit: &Arc<dyn Fn(InstallProgress) + Send + Sync>,
) -> Result<()> {
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    let response = tokio::select! {_=cancel.cancelled()=>return Err(cancelled()),result=client.get(&provider.url).send()=>result.map_err(|_|AppError::new("DOWNLOAD","Could not reach the official provider website. Check your connection and retry."))?};
    if !response.status().is_success() {
        return Err(AppError::new(
            "DOWNLOAD",
            "The official provider download is unavailable. Retry later.",
        ));
    }
    let total = response.content_length();
    if total.is_some_and(|n| n > MAX_ARCHIVE) {
        return Err(AppError::new(
            "DOWNLOAD_SIZE",
            "This download exceeds the supported size.",
        ));
    }
    let mut output = tokio::fs::File::create(path).await?;
    let mut stream = response.bytes_stream();
    let mut bytes = 0u64;
    let mut last = Instant::now() - Duration::from_secs(1);
    let mut hash256 = Sha256::new();
    let mut hash512 = Sha512::new();
    loop {
        let next = tokio::select! {_=cancel.cancelled()=>return Err(cancelled()),result=tokio::time::timeout(Duration::from_secs(60),stream.next())=>result.map_err(|_|AppError::new("DOWNLOAD_TIMEOUT","The download stopped responding. Retry when your connection is stable."))?};
        let Some(chunk) = next else { break };
        let chunk = chunk.map_err(|_| {
            AppError::new(
                "DOWNLOAD",
                "The download was interrupted. Retry to start again.",
            )
        })?;
        bytes += chunk.len() as u64;
        if bytes > MAX_ARCHIVE {
            return Err(AppError::new(
                "DOWNLOAD_SIZE",
                "This download exceeds the supported size.",
            ));
        }
        if provider.algorithm == "sha256" {
            hash256.update(&chunk);
        } else {
            hash512.update(&chunk);
        }
        tokio::select! {_=cancel.cancelled()=>return Err(cancelled()),result=output.write_all(&chunk)=>result?};
        if last.elapsed() > Duration::from_millis(120) {
            publish(
                InstallProgress {
                    provider: provider.id.clone(),
                    phase: "downloading".into(),
                    downloaded: bytes,
                    total,
                    message: format!("Downloading {} from its official website", provider.name),
                },
                emit,
            );
            last = Instant::now();
        }
    }
    output.flush().await?;
    drop(output);
    if total.is_some_and(|total| total != bytes)
        || provider
            .download_bytes
            .is_some_and(|expected| expected != bytes)
    {
        return Err(AppError::new(
            "DOWNLOAD_INCOMPLETE",
            "The download is incomplete. Retry to start again.",
        ));
    }
    let digest = if provider.algorithm == "sha256" {
        format!("{:x}", hash256.finalize())
    } else {
        format!("{:x}", hash512.finalize())
    };
    if digest != provider.digest.to_lowercase() {
        return Err(AppError::new(
            "CHECKSUM",
            "The download failed verification and was not installed. Retry from Providers.",
        ));
    }
    publish(
        InstallProgress {
            provider: provider.id.clone(),
            phase: "verifying".into(),
            downloaded: bytes,
            total: Some(bytes),
            message: "Download verified".into(),
        },
        emit,
    );
    Ok(())
}
fn safe_relative(path: &Path) -> bool {
    // Unix path components do not recognize Windows drive prefixes or separators.
    let name = path.as_os_str().as_encoded_bytes();
    !path.as_os_str().is_empty()
        && !name.contains(&b':')
        && (cfg!(windows) || !name.contains(&b'\\'))
        && path
            .components()
            .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}
fn extract(archive: &Path, destination: &Path, cancel: &CancellationToken) -> Result<()> {
    fs::create_dir_all(destination)?;
    let gzip = flate2::read::GzDecoder::new(fs::File::open(archive)?);
    let mut archive = tar::Archive::new(gzip);
    let mut total = 0u64;
    let mut count = 0;
    for entry in archive.entries()? {
        if cancel.is_cancelled() {
            return Err(cancelled());
        }
        count += 1;
        if count > 4096 {
            return Err(AppError::new(
                "ARCHIVE_LIMIT",
                "The provider archive contains too many files.",
            ));
        }
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        if !safe_relative(&path) {
            return Err(AppError::new(
                "ARCHIVE_PATH",
                "The provider archive contains an unsafe path.",
            ));
        }
        let kind = entry.header().entry_type();
        let target = destination.join(&path);
        if kind.is_dir() {
            fs::create_dir_all(&target)?;
            continue;
        }
        if !kind.is_file() {
            return Err(AppError::new(
                "ARCHIVE_TYPE",
                "The provider archive contains unsupported links or special files.",
            ));
        }
        let size = entry.size();
        total = total
            .checked_add(size)
            .ok_or_else(|| AppError::new("ARCHIVE_LIMIT", "The provider archive is too large."))?;
        if size > 600_000_000 || total > MAX_UNPACKED {
            return Err(AppError::new(
                "ARCHIVE_LIMIT",
                "The provider archive exceeds its size limit.",
            ));
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)?;
        let mut buffer = [0u8; 65536];
        loop {
            if cancel.is_cancelled() {
                return Err(cancelled());
            }
            let n = entry.read(&mut buffer)?;
            if n == 0 {
                break;
            }
            file.write_all(&buffer[..n])?;
        }
    }
    Ok(())
}
pub async fn install_one(
    provider: &RuntimePackage,
    cancel: CancellationToken,
    emit: Arc<dyn Fn(InstallProgress) + Send + Sync>,
) -> Result<()> {
    validate_source(provider)?;
    if runtime::layout()?.installed(provider).is_some() {
        return Ok(());
    }
    let root = runtime::root()?;
    let staging = root.join("staging");
    tokio::fs::create_dir_all(&staging).await?;
    // TempDir can only reclaim this newly created public-payload staging folder.
    let stage = tempfile::Builder::new()
        .prefix("provider-")
        .tempdir_in(&staging)?;
    let archive = stage.path().join("download.part");
    let payload = stage.path().join("payload");
    tokio::fs::create_dir_all(&payload).await?;
    download(&client()?, provider, &archive, &cancel, &emit).await?;
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    publish(
        InstallProgress {
            provider: provider.id.clone(),
            phase: "installing".into(),
            message: format!("Installing {}", provider.name),
            ..Default::default()
        },
        &emit,
    );
    if provider.format == "tar.gz" {
        let archive = archive.clone();
        let destination = payload.join("codex");
        let token = cancel.clone();
        tokio::task::spawn_blocking(move || extract(&archive, &destination, &token))
            .await
            .map_err(|_| AppError::new("INSTALL", "Could not unpack this provider."))??;
    } else {
        let target = payload.join(&provider.entry);
        tokio::fs::create_dir_all(
            target
                .parent()
                .ok_or_else(|| AppError::new("INSTALL", "Invalid runtime location."))?,
        )
        .await?;
        tokio::fs::copy(&archive, target).await?;
    }
    let layout = runtime::layout()?;
    layout.prepare_provider(&provider.id)?;
    let binary = payload.join(&provider.entry);
    let check = runner::run(
        &binary,
        &["--version".into()],
        &payload,
        "",
        Duration::from_secs(30),
        cancel.clone(),
        |_| Ok(()),
    )
    .await?;
    if !check.success
        || !check
            .stdout
            .split(|c: char| !c.is_ascii_digit() && c != '.')
            .any(|field| field == provider.version)
    {
        return Err(AppError::new(
            "RUNTIME_CHECK",
            "The downloaded provider could not start. It was not activated.",
        ));
    }
    if cancel.is_cancelled() {
        return Err(cancelled());
    }
    tokio::fs::write(
        payload.join("installed.json"),
        serde_json::to_vec(
            &serde_json::json!({"version":provider.version,"digest":provider.digest}),
        )?,
    )
    .await?;
    tokio::fs::write(payload.join("release.json"), serde_json::to_vec(provider)?).await?;
    let final_dir = layout.install_dir(provider);
    tokio::fs::create_dir_all(
        final_dir
            .parent()
            .ok_or_else(|| AppError::new("INSTALL", "Invalid provider location."))?,
    )
    .await?;
    let previous = stage.path().join("previous");
    let had_previous = final_dir.exists();
    if had_previous {
        tokio::fs::rename(&final_dir, &previous).await?;
    }
    if let Err(error) = tokio::fs::rename(&payload, &final_dir).await {
        if had_previous {
            let _ = tokio::fs::rename(&previous, &final_dir).await;
        }
        return Err(error.into());
    }
    Ok(())
}
pub async fn install_selected(
    providers: Vec<String>,
    cancel: CancellationToken,
    emit: Arc<dyn Fn(InstallProgress) + Send + Sync>,
) -> Result<Vec<InstallResult>> {
    install_versions(providers, Default::default(), cancel, emit).await
}
pub async fn install_versions(
    providers: Vec<String>,
    versions: std::collections::HashMap<String, String>,
    cancel: CancellationToken,
    emit: Arc<dyn Fn(InstallProgress) + Send + Sync>,
) -> Result<Vec<InstallResult>> {
    if providers.is_empty()
        || providers.len() > 3
        || providers
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len()
            != providers.len()
        || !versions.keys().all(|id| providers.contains(id))
    {
        return Err(AppError::new(
            "PROVIDER_SELECTION",
            "Choose one or more different providers.",
        ));
    }
    let layout = runtime::layout()?;
    let home = layout.home();
    let recipes = providers
        .iter()
        .map(|id| runtime::selection(id, versions.get(id).map(String::as_str)))
        .collect::<Result<Vec<_>>>()?;
    {
        let mut state = STATUS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| AppError::new("STATE", "Installation status is unavailable."))?;
        if state.active {
            return Err(AppError::new(
                "BUSY",
                "A provider installation is already running.",
            ));
        }
        *state = InstallSnapshot {
            active: true,
            items: recipes
                .iter()
                .map(|p| InstallProgress {
                    provider: p.id.clone(),
                    phase: "queued".into(),
                    message: "Waiting to download".into(),
                    ..Default::default()
                })
                .collect(),
        };
    }
    let _session = Session;
    // Expose cancellation even while the first HTTPS request is connecting.
    for item in status().items {
        emit(item);
    }
    let mut results = Vec::new();
    for provider in recipes {
        let result = if cancel.is_cancelled() {
            Err(cancelled())
        } else {
            install_one(&provider, cancel.clone(), emit.clone()).await
        };
        let result = result.and_then(|()| {
            if cancel.is_cancelled() {
                return Err(cancelled());
            }
            layout.activate(&home, &provider)
        });
        let error = result.err();
        let installed = error.is_none();
        publish(
            InstallProgress {
                provider: provider.id.clone(),
                phase: if installed {
                    "installed"
                } else if cancel.is_cancelled() {
                    "cancelled"
                } else {
                    "error"
                }
                .into(),
                message: if installed {
                    format!("{} {} is ready.", provider.name, provider.version)
                } else {
                    error
                        .as_ref()
                        .map(|e| e.message.clone())
                        .unwrap_or_else(|| "Installation did not finish.".into())
                },
                ..Default::default()
            },
            &emit,
        );
        results.push(InstallResult {
            provider: provider.id,
            installed,
            error: error.map(|e| e.message),
        });
    }
    Ok(results)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the developer's cached official Codex release archive"]
    fn official_codex_archive_extracts_with_its_full_resource_layout() {
        let provider = recipe();
        let archive = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../.tools/runtime-downloads/codex-package.tar.gz");
        let mut source = fs::File::open(&archive).unwrap();
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 65536];
        loop {
            let n = source.read(&mut buffer).unwrap();
            if n == 0 {
                break;
            }
            digest.update(&buffer[..n]);
        }
        assert_eq!(format!("{:x}", digest.finalize()), provider.digest);
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("codex");
        extract(&archive, &destination, &CancellationToken::new()).unwrap();
        assert!(directory.path().join(&provider.entry).is_file());
        assert!(destination.join("bin/codex-exec-server.exe").is_file());
    }
    fn recipe() -> RuntimePackage {
        serde_json::from_value(
            serde_json::from_str::<serde_json::Value>(include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../runtime-lock.json"
            )))
            .unwrap()["providers"][0]
                .clone(),
        )
        .unwrap()
    }
    #[test]
    fn catalog_sources_and_digests_are_restricted() {
        let mut p = recipe();
        assert!(validate_source(&p).is_ok());
        p.url = "https://example.com/runtime.exe".into();
        assert!(validate_source(&p).is_err());
        p = recipe();
        p.version = "..".into();
        assert!(validate_source(&p).is_err());
        p = recipe();
        p.digest = "00".into();
        assert!(validate_source(&p).is_err());
    }
    #[test]
    fn archive_paths_cannot_escape_the_staging_directory() {
        assert!(safe_relative(Path::new("bin/codex.exe")));
        for p in [
            "../outside.exe",
            r"C:\outside.exe",
            r"\outside.exe",
            r"..\outside.exe",
            "C:/outside.exe",
        ] {
            assert!(!safe_relative(Path::new(p)));
        }
    }
    #[test]
    fn native_archive_extraction_rejects_links() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("bad.tar.gz");
        let encoder = flate2::write::GzEncoder::new(
            fs::File::create(&path).unwrap(),
            flate2::Compression::fast(),
        );
        let mut archive = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Symlink);
        header.set_size(0);
        header.set_link_name("../outside").unwrap();
        header.set_cksum();
        archive
            .append_data(&mut header, "link", std::io::empty())
            .unwrap();
        archive.into_inner().unwrap().finish().unwrap();
        assert_eq!(
            extract(
                &path,
                &dir.path().join("unpacked"),
                &CancellationToken::new()
            )
            .unwrap_err()
            .code,
            "ARCHIVE_TYPE"
        );
    }
    #[test]
    fn native_archive_extraction_writes_regular_files_and_honors_cancellation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("good.tar.gz");
        let encoder = flate2::write::GzEncoder::new(
            fs::File::create(&path).unwrap(),
            flate2::Compression::fast(),
        );
        let mut archive = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_size(7);
        header.set_mode(0o644);
        header.set_cksum();
        archive
            .append_data(&mut header, "bin/fixture", &b"fixture"[..])
            .unwrap();
        archive.into_inner().unwrap().finish().unwrap();
        extract(&path, &dir.path().join("ok"), &CancellationToken::new()).unwrap();
        assert_eq!(
            fs::read(dir.path().join("ok/bin/fixture")).unwrap(),
            b"fixture"
        );
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert_eq!(
            extract(&path, &dir.path().join("cancelled"), &cancelled)
                .unwrap_err()
                .code,
            "CANCELLED"
        );
    }
    async fn server(body: &'static [u8], declared: usize) -> String {
        use tokio::io::AsyncReadExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 4096];
            let _ = socket.read(&mut request).await;
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {declared}\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(header.as_bytes()).await.unwrap();
            socket.write_all(body).await.unwrap();
        });
        format!("http://{address}/runtime")
    }
    #[tokio::test]
    async fn downloads_verify_sha256_and_sha512_and_publish_progress() {
        let body = b"controlled official-download fixture";
        for algorithm in ["sha256", "sha512"] {
            let dir = tempfile::tempdir().unwrap();
            let mut p = recipe();
            p.url = server(body, body.len()).await;
            p.download_bytes = Some(body.len() as u64);
            p.algorithm = algorithm.into();
            p.digest = if algorithm == "sha256" {
                format!("{:x}", Sha256::digest(body))
            } else {
                format!("{:x}", Sha512::digest(body))
            };
            let seen = Arc::new(Mutex::new(Vec::new()));
            let events = seen.clone();
            let emit: Arc<dyn Fn(InstallProgress) + Send + Sync> =
                Arc::new(move |event| events.lock().unwrap().push(event));
            let path = dir.path().join("download.part");
            download(
                &reqwest::Client::new(),
                &p,
                &path,
                &CancellationToken::new(),
                &emit,
            )
            .await
            .unwrap();
            assert_eq!(fs::read(path).unwrap(), body);
            assert!(seen.lock().unwrap().iter().any(|e| e.phase == "verifying"));
        }
    }
    #[tokio::test]
    async fn mismatched_and_incomplete_downloads_are_not_accepted() {
        let body = b"fixture";
        let dir = tempfile::tempdir().unwrap();
        let mut p = recipe();
        p.url = server(body, body.len()).await;
        p.download_bytes = Some(body.len() as u64);
        p.digest = "0".repeat(64);
        let emit: Arc<dyn Fn(InstallProgress) + Send + Sync> = Arc::new(|_| {});
        assert_eq!(
            download(
                &reqwest::Client::new(),
                &p,
                &dir.path().join("bad.part"),
                &CancellationToken::new(),
                &emit
            )
            .await
            .unwrap_err()
            .code,
            "CHECKSUM"
        );
        p.url = server(body, body.len() + 10).await;
        p.digest = format!("{:x}", Sha256::digest(body));
        assert!(download(
            &reqwest::Client::new(),
            &p,
            &dir.path().join("short.part"),
            &CancellationToken::new(),
            &emit
        )
        .await
        .is_err());
        assert!(!dir.path().join("installed.json").exists());
    }
    #[tokio::test]
    async fn cancelled_download_opens_no_file_or_connection() {
        let dir = tempfile::tempdir().unwrap();
        let mut p = recipe();
        p.url = "http://127.0.0.1:1/not-contacted".into();
        let token = CancellationToken::new();
        token.cancel();
        let path = dir.path().join("cancelled.part");
        let emit: Arc<dyn Fn(InstallProgress) + Send + Sync> = Arc::new(|_| {});
        assert_eq!(
            download(&reqwest::Client::new(), &p, &path, &token, &emit)
                .await
                .unwrap_err()
                .code,
            "CANCELLED"
        );
        assert!(!path.exists());
    }
}

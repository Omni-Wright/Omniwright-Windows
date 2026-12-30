//! Release discovery reads publisher metadata. The installer still verifies every selected payload.
use super::{install::validate_source, runtime::RuntimePackage};
use crate::core::errors::{AppError, Result};
use futures_util::{stream, StreamExt};
use serde_json::Value;
use std::time::Duration;

const GOOGLE: &str =
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/";
const CLAUDE: &str = "https://downloads.claude.ai/claude-code-releases/";
const CODEX: &str = "https://releases.openai.com/codex";
const WINDOWS: bool = true;

pub(super) fn version_key(version: &str) -> Option<[u32; 3]> {
    if version.len() > 32 {
        return None;
    }
    let mut parts = version.split('.');
    let mut numbers = [0; 3];
    for n in &mut numbers {
        let part = parts.next()?;
        if part.is_empty()
            || !part.bytes().all(|b| b.is_ascii_digit())
            || (part.len() > 1 && part.starts_with('0'))
        {
            return None;
        }
        *n = part.parse().ok()?;
    }
    parts.next().is_none().then_some(numbers)
}
fn failure() -> AppError {
    AppError::new(
        "PROVIDER_RELEASES",
        "Could not check the official provider releases. Try again later.",
    )
}
async fn json(client: &reqwest::Client, url: &str, accept: &str) -> Result<Option<Value>> {
    let response = client
        .get(url)
        .header("accept", accept)
        .send()
        .await
        .map_err(|_| failure())?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !response.status().is_success() {
        return Err(failure());
    }
    let mut input = response.bytes_stream();
    let mut data = Vec::new();
    while let Some(chunk) = input.next().await {
        let chunk = chunk.map_err(|_| failure())?;
        if data.len() + chunk.len() > 12 * 1024 * 1024 {
            return Err(failure());
        }
        data.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&data)
        .map(Some)
        .map_err(|_| failure())
}

pub(super) fn platform_path(id: &str) -> &'static str {
    match (id, WINDOWS, cfg!(target_arch = "aarch64")) {
        ("openai", true, _) => "x86_64-pc-windows-msvc",
        ("openai", false, true) => "aarch64-unknown-linux-musl",
        ("openai", false, false) => "x86_64-unknown-linux-musl",
        ("google", true, _) => "windows-x64/cli_windows_x64.exe",
        ("google", false, true) => "linux-arm/cli_linux_arm64.tar.gz",
        ("google", false, false) => "linux-x64/cli_linux_x64.tar.gz",
        ("claude", true, _) => "win32-x64",
        ("claude", false, true) => "linux-arm64",
        ("claude", false, false) => "linux-x64",
        _ => "",
    }
}

fn release(
    base: &RuntimePackage,
    version: &str,
    url: String,
    digest: &str,
    size: Option<u64>,
) -> Option<RuntimePackage> {
    if version_key(version)? < version_key(&base.version)?
        || size.is_some_and(|n| n == 0 || n > 1_000_000_000)
    {
        return None;
    }
    let package = RuntimePackage {
        version: version.into(),
        url,
        digest: digest.to_ascii_lowercase(),
        download_bytes: size,
        ..base.clone()
    };
    validate_source(&package).ok()?;
    Some(package)
}

async fn indexed_versions(
    client: &reqwest::Client,
    path: &str,
    base: &RuntimePackage,
) -> Result<Vec<String>> {
    let floor = version_key(&base.version).ok_or_else(failure)?;
    let index = format!("https://registry.npmjs.org/{path}");
    let metadata = json(client, &index, "application/vnd.npm.install-v1+json")
        .await?
        .ok_or_else(failure)?;
    let versions = metadata["versions"].as_object().ok_or_else(failure)?;
    Ok(versions
        .keys()
        .filter(|version| version_key(version).is_some_and(|key| key > floor))
        .cloned()
        .collect())
}

async fn codex(client: &reqwest::Client, base: &RuntimePackage) -> Result<Vec<RuntimePackage>> {
    let versions = indexed_versions(client, "@openai%2fcodex", base).await?;
    let name = format!("codex-package-{}.tar.gz", platform_path("openai"));
    let rows = stream::iter(versions)
        .map(|version| {
            let name = name.clone();
            async move {
                let folder = format!("{CODEX}/releases/{version}");
                let Some(row) = json(
                    client,
                    &format!("{folder}/release.json"),
                    "application/json",
                )
                .await?
                else {
                    return Ok(None);
                };
                if row["tag_name"] != format!("rust-v{version}") {
                    return Ok(None);
                }
                let Some(asset) = row["assets"]
                    .as_array()
                    .and_then(|assets| assets.iter().find(|a| a["name"] == name))
                else {
                    return Ok(None);
                };
                let url = format!("{folder}/{name}");
                if asset["browser_download_url"] != url {
                    return Ok(None);
                }
                Ok(asset["digest"]
                    .as_str()
                    .and_then(|s| s.strip_prefix("sha256:"))
                    .and_then(|digest| {
                        release(base, &version, url, digest, asset["size"].as_u64())
                    }))
            }
        })
        .buffer_unordered(6)
        .collect::<Vec<Result<Option<RuntimePackage>>>>()
        .await;
    rows.into_iter()
        .collect::<Result<Vec<_>>>()
        .map(|rows| rows.into_iter().flatten().collect())
}

async fn claude(client: &reqwest::Client, base: &RuntimePackage) -> Result<Vec<RuntimePackage>> {
    let platform = platform_path("claude");
    let versions = indexed_versions(
        client,
        &format!("@anthropic-ai%2fclaude-code-{platform}"),
        base,
    )
    .await?;
    let binary = if WINDOWS { "claude.exe" } else { "claude" };
    let rows = stream::iter(versions)
        .map(|version| async move {
            let manifest = format!("{CLAUDE}{version}/manifest.json");
            let Some(row) = json(client, &manifest, "application/json").await? else {
                return Ok(None);
            };
            if row["version"] != version || row["platforms"][platform]["binary"] != binary {
                return Ok(None);
            }
            let native = &row["platforms"][platform];
            Ok(native["checksum"].as_str().and_then(|digest| {
                release(
                    base,
                    &version,
                    format!("{CLAUDE}{version}/{platform}/{binary}"),
                    digest,
                    native["size"].as_u64(),
                )
            }))
        })
        .buffer_unordered(6)
        .collect::<Vec<Result<Option<RuntimePackage>>>>()
        .await;
    rows.into_iter()
        .collect::<Result<Vec<_>>>()
        .map(|rows| rows.into_iter().flatten().collect())
}

async fn google(client: &reqwest::Client, base: &RuntimePackage) -> Result<Vec<RuntimePackage>> {
    let platform = if WINDOWS {
        "windows_amd64"
    } else if cfg!(target_arch = "aarch64") {
        "linux_arm64"
    } else {
        "linux_amd64"
    };
    let manifest = format!("{GOOGLE}{platform}.json");
    let value = json(client, &manifest, "application/json")
        .await?
        .ok_or_else(failure)?;
    let (Some(version), Some(url), Some(digest)) = (
        value["version"].as_str(),
        value["url"].as_str(),
        value["sha512"].as_str(),
    ) else {
        return Err(failure());
    };
    if version_key(version).ok_or_else(failure)? < version_key(&base.version).ok_or_else(failure)? {
        return Ok(Vec::new());
    }
    release(base, version, url.into(), digest, None)
        .map(|row| vec![row])
        .ok_or_else(failure)
}

pub(super) async fn discover(base: &RuntimePackage) -> Result<Vec<RuntimePackage>> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(15))
        .user_agent("Omniwright-provider-releases")
        .build()
        .map_err(|_| failure())?;
    match base.id.as_str() {
        "openai" => codex(&client, base).await,
        "google" => google(&client, base).await,
        "claude" => claude(&client, base).await,
        _ => Err(failure()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shipped() -> Vec<RuntimePackage> {
        let source: Value =
            serde_json::from_str(include_str!("../../../../runtime-lock.json")).unwrap();
        serde_json::from_value(source["providers"].clone()).unwrap()
    }

    #[test]
    fn downloaded_releases_are_bound_to_a_stable_version_and_official_payload() {
        let base = shipped().into_iter().find(|p| p.id == "openai").unwrap();
        let platform = platform_path("openai");
        let url = format!("https://github.com/openai/codex/releases/download/rust-v0.180.1/codex-package-{platform}.tar.gz");
        let digest = "a".repeat(64);
        assert!(release(&base, "0.180.1", url.clone(), &digest, Some(1024)).is_some());
        assert!(release(&base, "0.180.1-beta", url.clone(), &digest, None).is_none());
        assert!(release(&base, "0.180.0", url, &digest, None).is_none());
        assert!(release(
            &base,
            "0.180.1",
            "https://example.org/codex.tar.gz".into(),
            &digest,
            None
        )
        .is_none());
        assert!(version_key("2.1.9") < version_key("2.1.10"));
    }

    #[tokio::test]
    #[ignore = "requires the three public publisher release feeds"]
    async fn official_release_metadata() {
        for base in shipped() {
            let rows = discover(&base).await.unwrap();
            for row in &rows {
                validate_source(row).unwrap();
            }
            eprintln!(
                "{}: {} compatible releases with publisher checksums",
                base.id,
                rows.len()
            );
        }
    }
}

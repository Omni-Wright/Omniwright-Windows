//! App-owned provider distributions and profiles. No host CLI discovery in the desktop app.
use super::runtime_releases::{discover, version_key};
use crate::core::errors::{AppError, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::OsString,
    fs::{self, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
    sync::{OnceLock, RwLock},
};
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimePackage {
    pub id: String,
    pub name: String,
    pub version: String,
    pub entry: String,
    pub url: String,
    pub algorithm: String,
    pub digest: String,
    pub format: String,
    #[serde(default)]
    pub download_bytes: Option<u64>,
}
#[derive(Clone, Debug, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeOffer {
    pub id: String,
    pub name: String,
    pub version: String,
    pub installed: bool,
    pub download_bytes: Option<u64>,
    pub source_url: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    schema_version: u32,
    platform: String,
    providers: Vec<RuntimePackage>,
}
pub struct RuntimeLayout {
    root: PathBuf,
    data: RwLock<PathBuf>,
    providers: Vec<RuntimePackage>,
    releases: RwLock<Vec<RuntimePackage>>,
}
static MANAGED: OnceLock<RuntimeLayout> = OnceLock::new();

pub(crate) fn activate_owner(directory: &Path) -> Result<()> {
    if let Some(layout) = MANAGED.get() {
        layout.set_home(directory.join("providers"))?;
    }
    Ok(())
}

impl RuntimeLayout {
    pub(crate) fn home(&self) -> PathBuf {
        crate::providers::accounts::provider_home()
            .unwrap_or_else(|| self.data.read().unwrap_or_else(|e| e.into_inner()).clone())
    }

    fn set_home(&self, data: PathBuf) -> Result<()> {
        fs::create_dir_all(&data)?;
        *self
            .data
            .write()
            .map_err(|_| AppError::new("RUNTIME_STATE", "Provider storage unavailable."))? = data;
        Ok(())
    }
    pub fn load(root: PathBuf, data: PathBuf) -> Result<Self> {
        if !root.is_absolute() || !data.is_absolute() {
            return Err(AppError::new(
                "RUNTIME_PATH",
                "Managed runtime paths must be absolute.",
            ));
        }
        let bytes = fs::read(root.join("manifest.json"))?;
        if bytes.len() > 2_000_000 {
            return Err(AppError::new(
                "RUNTIME_MANIFEST",
                "The runtime manifest exceeds its limit.",
            ));
        }
        let manifest: Manifest = serde_json::from_slice(&bytes)?;
        if manifest.schema_version != 1
            || manifest.platform != "windows-x64"
            || manifest.providers.len() != 3
        {
            return Err(AppError::new(
                "RUNTIME_MANIFEST",
                "The provider download catalog is invalid. Update Omniwright.",
            ));
        }
        let expected = [
            ("openai", "codex/bin/codex.exe"),
            ("google", "antigravity/agy.exe"),
            ("claude", "claude/claude.exe"),
        ];
        for (id, entry) in expected {
            if manifest
                .providers
                .iter()
                .filter(|p| {
                    p.id == id && p.entry == entry && !p.version.is_empty() && p.version.len() < 64
                })
                .count()
                != 1
            {
                return Err(AppError::new(
                    "RUNTIME_MANIFEST",
                    "An included provider runtime is missing or invalid.",
                ));
            }
        }
        for provider in &manifest.providers {
            crate::execution::install::validate_source(provider)?;
        }
        Ok(Self {
            root,
            data: RwLock::new(data),
            providers: manifest.providers,
            releases: RwLock::new(Vec::new()),
        })
    }
    pub fn binary(&self, id: &str) -> Option<PathBuf> {
        self.installed(&self.active(id)?)
    }
    pub(super) fn installed(&self, provider: &RuntimePackage) -> Option<PathBuf> {
        let installed = self.install_dir(provider);
        let marker = fs::read(installed.join("installed.json")).ok()?;
        if marker.len() > 4096 {
            return None;
        }
        let marker: serde_json::Value = serde_json::from_slice(&marker).ok()?;
        if marker["version"] != provider.version || marker["digest"] != provider.digest {
            return None;
        }
        let path = installed.join(&provider.entry);
        path.is_file().then_some(path)
    }
    fn selected(&self, base: &RuntimePackage) -> Option<RuntimePackage> {
        let file = self.home().join(format!("runtime-{}.json", base.id));
        Self::read_recipe(&file, base)
    }
    fn read_recipe(file: &Path, base: &RuntimePackage) -> Option<RuntimePackage> {
        if fs::metadata(&file).ok()?.len() > 4096 {
            return None;
        }
        let package: RuntimePackage = serde_json::from_slice(&fs::read(file).ok()?).ok()?;
        if package.id != base.id
            || package.entry != base.entry
            || crate::execution::install::validate_source(&package).is_err()
        {
            return None;
        }
        Some(package)
    }
    fn active(&self, id: &str) -> Option<RuntimePackage> {
        let base = self.providers.iter().find(|p| p.id == id)?;
        self.selected(base).or_else(|| Some(base.clone()))
    }
    pub(super) fn activate(&self, home: &Path, package: &RuntimePackage) -> Result<()> {
        fs::create_dir_all(home)?;
        let mut file = tempfile::NamedTempFile::new_in(home)?;
        serde_json::to_writer(file.as_file_mut(), package)?;
        file.as_file_mut().sync_all()?;
        file.persist(home.join(format!("runtime-{}.json", package.id)))
            .map_err(|e| e.error)?;
        Ok(())
    }
    fn choices(&self) -> Vec<RuntimePackage> {
        let releases = self.releases.read().unwrap_or_else(|e| e.into_inner());
        let mut rows = self.providers.clone();
        let installed = self.providers.iter().flat_map(|base| {
            fs::read_dir(self.root.join(&base.id))
                .into_iter()
                .flatten()
                .flatten()
                .filter_map(move |dir| {
                    let package = Self::read_recipe(&dir.path().join("release.json"), base)?;
                    (dir.file_name() == package.version.as_str()
                        && self.installed(&package).is_some())
                    .then_some(package)
                })
        });
        for candidate in self
            .providers
            .iter()
            .filter_map(|base| self.selected(base))
            .chain(installed)
            .chain(releases.iter().cloned())
        {
            if !rows
                .iter()
                .any(|p| p.id == candidate.id && p.version == candidate.version)
            {
                rows.push(candidate);
            }
        }
        rows.sort_by(|a, b| {
            a.id.cmp(&b.id)
                .then_with(|| version_key(&b.version).cmp(&version_key(&a.version)))
        });
        rows
    }
    pub fn install_dir(&self, provider: &RuntimePackage) -> PathBuf {
        self.root.join(&provider.id).join(&provider.version)
    }
    pub fn profile(&self, id: &str) -> PathBuf {
        let base = self.home().join(match id {
            "openai" => "codex",
            "google" => "antigravity",
            "claude" => "claude",
            _ => "unknown",
        });
        match crate::providers::accounts::current(id).filter(|a| a.id != "default") {
            Some(account) => base.join("accounts").join(account.id),
            None => base,
        }
    }
    fn prepare(&self) -> Result<()> {
        fs::create_dir_all(&self.root)?;
        fs::create_dir_all(self.home())?;
        for id in ["openai", "google", "claude"] {
            if self.binary(id).is_some() {
                self.prepare_provider(id)?;
            }
        }
        Ok(())
    }
    pub fn prepare_provider(&self, id: &str) -> Result<()> {
        for directory in [
            "tmp",
            "AppData/Roaming",
            "AppData/Local",
            "config",
            "cache",
            "data",
            "state",
        ] {
            fs::create_dir_all(self.profile(id).join(directory))?;
        }
        if id == "openai" {
            write_initial(
                &self.profile("openai").join("config.toml"),
                b"cli_auth_credentials_store = \"file\"\n",
            )?;
        }
        if id == "google" {
            let profile = self.profile("google");
            migrate_google_profile(&profile)?;
            let google = profile.join(".gemini/antigravity-cli");
            fs::create_dir_all(&google)?;
            write_initial(&google.join("settings.json"),br#"{"auth":{"type":"oauth-personal"},"agentMode":"default","toolPermission":"request-review","allowNonWorkspaceAccess":false,"enableTerminalSandbox":true}"#)?;
        }
        Ok(())
    }
    pub fn environment(
        &self,
        binary: &Path,
        mut base: Vec<(OsString, OsString)>,
    ) -> Vec<(OsString, OsString)> {
        let Some(provider) = self
            .providers
            .iter()
            .find(|p| binary.starts_with(&self.root) && binary.ends_with(&p.entry))
        else {
            return base;
        };
        let profile = self.profile(&provider.id);
        let mut paths = vec![binary.parent().unwrap_or(&self.root).to_path_buf()];
        #[cfg(windows)]
        {
            let system = std::env::var_os("SystemRoot")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from(r"C:\Windows"));
            paths.extend([
                system.join("System32"),
                system.join("System32/WindowsPowerShell/v1.0"),
                system,
            ]);
        }
        #[cfg(unix)]
        paths.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
        base.retain(|(key, _)| {
            !matches!(
                key.to_string_lossy().to_ascii_uppercase().as_str(),
                "PATH"
                    | "TEMP"
                    | "TMP"
                    | "TMPDIR"
                    | "HOME"
                    | "USERPROFILE"
                    | "HOMEDRIVE"
                    | "HOMEPATH"
                    | "APPDATA"
                    | "LOCALAPPDATA"
                    | "XDG_CONFIG_HOME"
                    | "XDG_CACHE_HOME"
                    | "XDG_DATA_HOME"
                    | "XDG_STATE_HOME"
                    | "CODEX_HOME"
                    | "CODEX_SQLITE_HOME"
                    | "CLAUDE_CONFIG_DIR"
                    | "CLAUDE_CODE_TMPDIR"
                    | "GEMINI_HOME"
                    | "AGY_ACP_FORCE_FILE_STORAGE"
                    | "AGY_CLI_DISABLE_AUTO_UPDATE"
                    | "DISABLE_AUTOUPDATER"
                    | "ANTIGRAVITY_CREDENTIAL_SCOPE"
                    | "SSH_CONNECTION"
                    | "WSL_INTEROP"
                    | "WSL_DISTRO_NAME"
            )
        });
        base.push((
            "PATH".into(),
            std::env::join_paths(paths).unwrap_or_default(),
        ));
        for name in ["TEMP", "TMP", "TMPDIR"] {
            base.push((name.into(), profile.join("tmp").into_os_string()));
        }
        for name in ["HOME", "USERPROFILE"] {
            base.push((name.into(), profile.clone().into_os_string()));
        }
        for (name, directory) in [
            ("APPDATA", "AppData/Roaming"),
            ("LOCALAPPDATA", "AppData/Local"),
            ("XDG_CONFIG_HOME", "config"),
            ("XDG_CACHE_HOME", "cache"),
            ("XDG_DATA_HOME", "data"),
            ("XDG_STATE_HOME", "state"),
            ("CLAUDE_CODE_TMPDIR", "tmp"),
        ] {
            base.push((name.into(), profile.join(directory).into_os_string()));
        }
        if let Some(std::path::Component::Prefix(prefix)) = profile.components().next() {
            base.push(("HOMEDRIVE".into(), prefix.as_os_str().to_os_string()));
            base.push((
                "HOMEPATH".into(),
                profile
                    .strip_prefix(prefix.as_os_str())
                    .unwrap_or(&profile)
                    .as_os_str()
                    .to_os_string(),
            ));
        }
        match provider.id.as_str() {
            "openai" => {
                base.push(("CODEX_HOME".into(), profile.clone().into_os_string()));
                base.push(("CODEX_SQLITE_HOME".into(), profile.into_os_string()));
            }
            "claude" => {
                base.push(("CLAUDE_CONFIG_DIR".into(), profile.into_os_string()));
                base.push(("DISABLE_AUTOUPDATER".into(), "1".into()));
            }
            "google" => {
                // The pinned CLI's authstore.UserScope reads this namespace.
                // A keyring fallback must never share the standalone app's key.
                let scope = format!(
                    "prompt-router-{:x}",
                    Sha256::digest(profile.to_string_lossy().as_bytes())
                );
                base.push(("ANTIGRAVITY_CREDENTIAL_SCOPE".into(), scope.into()));
                base.push(("GEMINI_HOME".into(), profile.into_os_string()));
                base.push(("AGY_ACP_FORCE_FILE_STORAGE".into(), "1".into()));
                // The pinned native CLI's WSL credential compatibility path
                // selects file storage and retains local browser OAuth. This
                // is child-local metadata; no WSL process or OS change occurs.
                base.push((
                    "WSL_INTEROP".into(),
                    "prompt-router-private-credentials".into(),
                ));
                base.push(("AGY_CLI_DISABLE_AUTO_UPDATE".into(), "1".into()));
                base.push(("PYTHONUNBUFFERED".into(), "1".into()));
            }
            _ => {}
        }
        base
    }
}
fn write_initial(path: &Path, bytes: &[u8]) -> Result<()> {
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(bytes)?;
            Ok(())
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.into()),
    }
}
// The official print-mode CLI has a fixed data directory. ACP must share it
// within this account, so /usage can use the login established by authenticate.
// Copy only the legacy app-owned authentication state; never overwrite a newer
// login or touch a standalone Antigravity installation.
fn migrate_google_profile(profile: &Path) -> Result<()> {
    let legacy = profile.join("antigravity-acp");
    let current = profile.join(".gemini/antigravity-cli");
    fs::create_dir_all(current.join("cache"))?;
    let migrated = current.join(".legacy-acp-migrated");
    if migrated.is_file() {
        return Ok(());
    }
    for relative in [
        "settings.json",
        "antigravity-oauth-token",
        "acp_token.json",
        "cache/acp-auth-state.json",
    ] {
        let source = legacy.join(relative);
        let target = current.join(relative);
        if target.exists() || !source.is_file() {
            continue;
        }
        if fs::metadata(&source)?.len() > 131_072 {
            return Err(AppError::new(
                "PROFILE_MIGRATION",
                "Antigravity authentication state is too large to migrate.",
            ));
        }
        let mut temporary = tempfile::NamedTempFile::new_in(target.parent().unwrap())?;
        std::io::copy(&mut fs::File::open(source)?, &mut temporary)?;
        temporary.as_file().sync_all()?;
        if let Err(error) = temporary.persist_noclobber(target) {
            if error.error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(error.error.into());
            }
        }
    }
    write_initial(&migrated, b"1\n")?;
    Ok(())
}
pub fn initialize(root: PathBuf, data: PathBuf) -> Result<()> {
    let layout = RuntimeLayout::load(root, data)?;
    layout.prepare()?;
    MANAGED.set(layout).map_err(|_| {
        AppError::new(
            "RUNTIME_STATE",
            "Provider runtime storage is already initialized.",
        )
    })
}
pub fn initialize_catalog(catalog: &Path, root: PathBuf, data: PathBuf) -> Result<()> {
    fs::create_dir_all(&root)?;
    fs::copy(catalog, root.join("manifest.json"))?;
    initialize(root, data)
}
pub fn layout() -> Result<&'static RuntimeLayout> {
    MANAGED
        .get()
        .ok_or_else(|| AppError::new("RUNTIME_STATE", "Provider downloads are not initialized."))
}
pub fn offers() -> Result<Vec<RuntimeOffer>> {
    let layout = layout()?;
    let active = layout
        .providers
        .iter()
        .filter_map(|package| layout.active(&package.id))
        .filter(|package| layout.installed(package).is_some())
        .collect::<Vec<_>>();
    Ok(layout
        .choices()
        .iter()
        .map(|p| RuntimeOffer {
            id: p.id.clone(),
            name: p.name.clone(),
            version: p.version.clone(),
            installed: active.iter().any(|current| {
                current.id == p.id && current.version == p.version && current.digest == p.digest
            }),
            download_bytes: p.download_bytes,
            source_url: p.url.clone(),
        })
        .collect())
}
pub async fn check_releases(provider: &str) -> Result<Vec<RuntimeOffer>> {
    let base = recipe(provider)?;
    let discovered = discover(&base).await?;
    let mut releases = layout()?
        .releases
        .write()
        .map_err(|_| AppError::new("RUNTIME_STATE", "Provider releases are unavailable."))?;
    for package in discovered {
        if !releases
            .iter()
            .any(|p| p.id == package.id && p.version == package.version)
        {
            releases.push(package);
        }
    }
    drop(releases);
    Ok(offers()?.into_iter().filter(|p| p.id == provider).collect())
}
pub(super) fn selection(id: &str, version: Option<&str>) -> Result<RuntimePackage> {
    let layout = layout()?;
    match version {
        Some(version) => layout
            .choices()
            .into_iter()
            .find(|p| p.id == id && p.version == version),
        None => layout.active(id),
    }
    .ok_or_else(|| {
        AppError::new(
            "PROVIDER_SELECTION",
            "Check releases and choose a listed provider version.",
        )
    })
}
pub fn recipe(provider: &str) -> Result<RuntimePackage> {
    layout()?
        .providers
        .iter()
        .find(|p| p.id == provider)
        .cloned()
        .ok_or_else(|| AppError::new("UNSUPPORTED", "Choose a listed provider."))
}
pub fn root() -> Result<PathBuf> {
    Ok(layout()?.root.clone())
}
pub fn managed() -> bool {
    MANAGED.get().is_some()
}
pub fn workspace(provider: &str) -> Result<tempfile::TempDir> {
    if matches!(provider, "api" | "orchestrator") {
        return Ok(tempfile::Builder::new()
            .prefix("model-request-")
            .tempdir()?);
    }
    if let Some(layout) = MANAGED.get() {
        crate::providers::agents::validate_provider(provider)?;
        layout.prepare_provider(provider)?;
        Ok(tempfile::Builder::new()
            .prefix("request-")
            .tempdir_in(layout.profile(provider).join("tmp"))?)
    } else {
        Ok(tempfile::tempdir()?)
    }
}

pub fn validate_binary(binary: &Path) -> Result<()> {
    if let Some(layout) = MANAGED.get() {
        let owned = layout
            .providers
            .iter()
            .any(|provider| binary.starts_with(&layout.root) && binary.ends_with(&provider.entry));
        let canonical_owned = fs::canonicalize(binary)
            .ok()
            .zip(fs::canonicalize(&layout.root).ok())
            .is_some_and(|(binary, root)| binary.starts_with(root));
        if !owned || !canonical_owned {
            return Err(AppError::new("RUNTIME_ISOLATION", "Providers must run from Omniwright's private runtime directory. Install the provider in Settings."));
        }
        if let Some(provider) = layout
            .providers
            .iter()
            .find(|provider| binary.ends_with(&provider.entry))
        {
            layout.prepare_provider(&provider.id)?;
        }
    }
    Ok(())
}

pub fn arguments(binary: &Path, args: &[String]) -> Vec<String> {
    if MANAGED.get().is_some_and(|layout| {
        binary.starts_with(&layout.root) && binary.ends_with("codex/bin/codex.exe")
    }) {
        let mut isolated = vec!["-c".into(), "cli_auth_credentials_store=\"file\"".into()];
        isolated.extend_from_slice(args);
        isolated
    } else {
        args.to_vec()
    }
}
pub fn binary(provider: &str) -> Option<PathBuf> {
    MANAGED.get()?.binary(provider)
}
pub fn version(provider: &str) -> Option<String> {
    MANAGED.get()?.active(provider).map(|p| p.version)
}
pub fn environment(binary: &Path, base: Vec<(OsString, OsString)>) -> Vec<(OsString, OsString)> {
    match MANAGED.get() {
        Some(layout) => layout.environment(binary, base),
        None => base,
    }
}
pub fn antigravity_arguments() -> Vec<String> {
    let mut args = vec!["acp".into()];
    if let Some(layout) = MANAGED.get() {
        args.extend([
            "--gemini-dir".into(),
            layout.profile("google").to_string_lossy().into_owned(),
            "--app-data-dir".into(),
            ".gemini/antigravity-cli".into(),
            "--sandbox".into(),
        ]);
    }
    args
}
pub fn antigravity_signed_in() -> bool {
    MANAGED
        .get()
        .is_none_or(|layout| antigravity_has_cached_auth(&layout.profile("google")))
}
fn antigravity_has_cached_auth(profile: &Path) -> bool {
    let data = profile.join(".gemini/antigravity-cli");
    // Older runtimes stored a token here. The current file-credential flow
    // also persists the selected method separately in this private profile.
    // This is a hint to run session/new, which must still confirm authentication
    // and return models; a local marker alone never makes an account eligible.
    if data.join("acp_token.json").is_file() {
        return true;
    }
    fs::read(data.join("cache/acp-auth-state.json"))
        .ok()
        .filter(|bytes| bytes.len() <= 4096)
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .is_some_and(|state| state["methodId"] == "oauth-personal")
}

#[cfg(test)]
mod tests {
    use super::*;
    fn layout() -> (tempfile::TempDir, RuntimeLayout) {
        let root = tempfile::tempdir().unwrap();
        let resources = root.path().join("resources");
        fs::create_dir_all(&resources).unwrap();
        fs::write(
            resources.join("manifest.json"),
            include_str!(concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../runtime-lock.json"
            )),
        )
        .unwrap();
        let layout = RuntimeLayout::load(resources, root.path().join("profiles")).unwrap();
        (root, layout)
    }
    #[test]
    fn included_runtime_discovery_never_falls_back_to_a_host_install() {
        let (_root, layout) = layout();
        assert!(layout.binary("openai").is_none());
        let provider = layout.providers.iter().find(|p| p.id == "openai").unwrap();
        let path = layout.install_dir(provider).join(&provider.entry);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"fixture").unwrap();
        assert!(layout.binary("openai").is_none());
        fs::write(
            layout.install_dir(provider).join("installed.json"),
            serde_json::to_vec(
                &serde_json::json!({"version":provider.version,"digest":provider.digest}),
            )
            .unwrap(),
        )
        .unwrap();
        assert_eq!(layout.binary("openai"), Some(path));
    }
    #[test]
    fn selected_version_survives_reopen_and_is_scoped_to_the_owner() {
        let (root, layout) = layout();
        let first_home = layout.home();
        let other_home = root.path().join("another-owner");
        let original = layout.providers.iter().find(|p| p.id == "openai").unwrap();
        let next = RuntimePackage {
            version: "0.180.1".into(),
            url: original.url.replace(&original.version, "0.180.1"),
            digest: "1".repeat(64),
            ..original.clone()
        };
        let dir = layout.install_dir(&next);
        let binary = dir.join(&next.entry);
        fs::create_dir_all(binary.parent().unwrap()).unwrap();
        fs::write(&binary, b"runtime fixture").unwrap();
        fs::write(
            dir.join("installed.json"),
            serde_json::to_vec(
                &serde_json::json!({"version": next.version, "digest": next.digest}),
            )
            .unwrap(),
        )
        .unwrap();
        fs::write(dir.join("release.json"), serde_json::to_vec(&next).unwrap()).unwrap();
        layout.activate(&first_home, &next).unwrap();
        let reopened = RuntimeLayout::load(layout.root.clone(), first_home.clone()).unwrap();
        assert_eq!(reopened.binary("openai"), Some(binary.clone()));
        reopened.set_home(other_home).unwrap();
        assert!(reopened.binary("openai").is_none());
        assert!(reopened
            .choices()
            .iter()
            .any(|p| p.id == "openai" && p.version == next.version));
        reopened.set_home(first_home.clone()).unwrap();
        reopened.activate(&first_home, original).unwrap();
        assert_eq!(reopened.active("openai").unwrap().version, original.version);
        assert_eq!(reopened.installed(&next), Some(binary));
    }
    #[test]
    fn provider_profiles_are_separate_and_defaults_do_not_overwrite_runtime_sign_in() {
        let (_root, layout) = layout();
        layout.prepare_provider("google").unwrap();
        assert_ne!(layout.profile("openai"), layout.profile("claude"));
        let file = layout
            .profile("google")
            .join(".gemini/antigravity-cli/settings.json");
        fs::write(&file, b"saved native settings").unwrap();
        layout.prepare_provider("google").unwrap();
        assert_eq!(fs::read(&file).unwrap(), b"saved native settings");
    }
    #[test]
    fn legacy_google_login_migrates_once_without_overwriting_or_restoring_signed_out_credentials() {
        let (_root, layout) = layout();
        let profile = layout.profile("google");
        let legacy = profile.join("antigravity-acp");
        fs::create_dir_all(legacy.join("cache")).unwrap();
        fs::write(legacy.join("antigravity-oauth-token"), b"private fixture").unwrap();
        fs::write(
            legacy.join("cache/acp-auth-state.json"),
            br#"{"methodId":"oauth-personal"}"#,
        )
        .unwrap();
        let current = profile.join(".gemini/antigravity-cli");
        fs::create_dir_all(&current).unwrap();
        fs::write(current.join("settings.json"), b"new settings").unwrap();
        fs::write(legacy.join("settings.json"), b"old settings").unwrap();
        layout.prepare_provider("google").unwrap();
        assert_eq!(
            fs::read(current.join("settings.json")).unwrap(),
            b"new settings"
        );
        assert_eq!(
            fs::read(current.join("antigravity-oauth-token")).unwrap(),
            b"private fixture"
        );
        assert!(antigravity_has_cached_auth(&profile));
        fs::remove_file(current.join("antigravity-oauth-token")).unwrap();
        fs::remove_file(current.join("cache/acp-auth-state.json")).unwrap();
        layout.prepare_provider("google").unwrap();
        assert!(!current.join("antigravity-oauth-token").exists());
        assert!(!antigravity_has_cached_auth(&profile));
        assert!(!antigravity_has_cached_auth(
            &profile.join("accounts/other")
        ));
    }
    #[test]
    fn antigravity_keyring_auth_does_not_require_a_legacy_token_file() {
        let (_root, layout) = layout();
        layout.prepare_provider("google").unwrap();
        let profile = layout.profile("google");
        assert!(!antigravity_has_cached_auth(&profile));
        let cache = profile.join(".gemini/antigravity-cli/cache");
        fs::create_dir_all(&cache).unwrap();
        let state = cache.join("acp-auth-state.json");
        fs::write(&state, br#"{"methodId":"oauth-personal"}"#).unwrap();
        assert!(!profile
            .join(".gemini/antigravity-cli/acp_token.json")
            .exists());
        assert!(antigravity_has_cached_auth(&profile));
        // A different slot must not adopt the default account's keyring hint.
        assert!(!antigravity_has_cached_auth(
            &profile.join("accounts/other")
        ));
        for invalid in [r#"{"methodId":"gemini-api-key"}"#, "{}", "invalid json"] {
            fs::write(&state, invalid).unwrap();
            assert!(!antigravity_has_cached_auth(&profile));
        }
        fs::remove_file(state).unwrap();
        fs::write(
            profile.join(".gemini/antigravity-cli/acp_token.json"),
            b"legacy",
        )
        .unwrap();
        assert!(antigravity_has_cached_auth(&profile));
    }
    #[test]
    fn managed_environment_replaces_host_tool_path_and_selects_only_its_own_profile() {
        let (_root, layout) = layout();
        for (id, key) in [
            ("openai", "CODEX_HOME"),
            ("google", "GEMINI_HOME"),
            ("claude", "CLAUDE_CONFIG_DIR"),
        ] {
            let path = layout
                .root
                .join(&layout.providers.iter().find(|p| p.id == id).unwrap().entry);
            let env = layout.environment(
                &path,
                vec![("PATH".into(), r"C:\HostTools\node;C:\HostTools\rust".into())],
            );
            let get = |key: &str| {
                env.iter()
                    .find(|(k, _)| k == key)
                    .unwrap()
                    .1
                    .to_string_lossy()
                    .to_string()
            };
            assert!(!get("PATH").contains("HostTools"));
            assert_eq!(
                std::env::split_paths(&get("PATH")).next().as_deref(),
                path.parent()
            );
            assert_eq!(get(key), layout.profile(id).to_string_lossy());
            assert!(get("TEMP").starts_with(&layout.profile(id).to_string_lossy().to_string()));
        }
    }
    #[tokio::test]
    async fn simultaneous_accounts_get_different_native_homes_and_temp_directories() {
        let (_root, layout) = layout();
        for (provider, key) in [
            ("openai", "CODEX_HOME"),
            ("google", "GEMINI_HOME"),
            ("claude", "CLAUDE_CONFIG_DIR"),
        ] {
            let first = crate::providers::accounts::AccountRef {
                provider: provider.into(),
                id: uuid::Uuid::new_v4().to_string(),
            };
            let second = crate::providers::accounts::AccountRef {
                provider: provider.into(),
                id: uuid::Uuid::new_v4().to_string(),
            };
            let binary = layout.root.join(
                &layout
                    .providers
                    .iter()
                    .find(|p| p.id == provider)
                    .unwrap()
                    .entry,
            );
            let work = || async {
                tokio::task::yield_now().await;
                layout.prepare_provider(provider).unwrap();
                let profile = layout.profile(provider);
                let env = layout.environment(&binary, vec![]);
                assert_eq!(
                    env.iter().find(|(k, _)| k == key).unwrap().1,
                    profile.as_os_str()
                );
                assert_eq!(
                    env.iter().find(|(k, _)| k == "TEMP").unwrap().1,
                    profile.join("tmp").as_os_str()
                );
                profile
            };
            let (a, b) = tokio::join!(
                crate::providers::accounts::within(first, work()),
                crate::providers::accounts::within(second, work())
            );
            assert_ne!(a, b);
            assert_ne!(a, layout.profile(provider));
        }
    }
    #[test]
    fn malformed_or_mismatched_runtime_manifest_is_rejected() {
        let (_root, layout) = layout();
        fs::write(
            layout.root.join("manifest.json"),
            r#"{"schemaVersion":1,"platform":"windows-x64","providers":[]}"#,
        )
        .unwrap();
        assert!(RuntimeLayout::load(layout.root, layout.data.into_inner().unwrap()).is_err());
    }
}

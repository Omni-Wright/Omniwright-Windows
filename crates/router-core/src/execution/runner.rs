use crate::core::errors::{AppError, Result};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};
use tokio_util::sync::CancellationToken;
static CODEX_OVERRIDE: std::sync::OnceLock<std::sync::RwLock<Option<PathBuf>>> =
    std::sync::OnceLock::new();
pub(crate) fn is_native_executable(path: &Path) -> bool {
    if !path.is_absolute() || !path.is_file() {
        return false;
    }
    #[cfg(target_os = "linux")]
    {
        use std::{io::Read, os::unix::fs::PermissionsExt};
        let mut magic = [0; 4];
        path.metadata()
            .is_ok_and(|m| m.permissions().mode() & 0o111 != 0)
            && std::fs::File::open(path)
                .and_then(|mut f| f.read_exact(&mut magic))
                .is_ok()
            && &magic == b"\x7fELF"
    }
    #[cfg(not(target_os = "linux"))]
    {
        path.extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("exe"))
    }
}

#[test]
fn native_executable_requires_absolute_platform_binary() {
    assert!(!is_native_executable(Path::new("relative.exe")));
    assert!(is_native_executable(&std::env::current_exe().unwrap()));
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("fake.exe");
        std::fs::write(&path, b"#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(!is_native_executable(&path));
        std::fs::write(&path, b"\x7fELF").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!is_native_executable(&path));
    }
}

pub fn set_codex_binary(path: PathBuf) -> Result<()> {
    if !is_native_executable(&path)
        || !path.file_stem().is_some_and(|n| {
            n.to_string_lossy()
                .to_ascii_lowercase()
                .starts_with("codex")
        })
    {
        return Err(AppError::new(
            "CLI_PATH",
            "Choose the official native Codex executable.",
        ));
    }
    *CODEX_OVERRIDE
        .get_or_init(|| Default::default())
        .write()
        .map_err(|_| AppError::new("STATE", "Runtime settings unavailable."))? = Some(path);
    Ok(())
}
pub fn environment() -> Vec<(std::ffi::OsString, std::ffi::OsString)> {
    std::env::vars_os()
        .filter(|(key, _)| {
            let k = key.to_string_lossy().to_uppercase();
            [
                "PATH",
                "PATHEXT",
                "SYSTEMROOT",
                "WINDIR",
                "COMSPEC",
                "USERPROFILE",
                "HOMEDRIVE",
                "HOMEPATH",
                "HOME",
                "APPDATA",
                "LOCALAPPDATA",
                "TEMP",
                "TMP",
                "TMPDIR",
                "LANG",
                "SSL_CERT_FILE",
                "SSL_CERT_DIR",
                "CODEX_CA_CERTIFICATE",
            ]
            .contains(&k.as_str())
                || k.starts_with("LC_")
        })
        .collect()
}
pub fn codex_binary() -> Option<PathBuf> {
    if super::runtime::managed() {
        return super::runtime::binary("openai");
    }
    if let Some(path) = CODEX_OVERRIDE
        .get()
        .and_then(|value| value.read().ok())
        .and_then(|value| value.clone())
    {
        return is_native_executable(&path).then_some(path);
    }
    if let Some(path) = std::env::var_os("OMNIWRIGHT_CODEX_BINARY")
        .or_else(|| std::env::var_os("PROMPT_ROUTER_CODEX_BINARY"))
    {
        let p = PathBuf::from(path);
        return is_native_executable(&p).then_some(p);
    }
    let from_path = which::which(format!("codex{}", std::env::consts::EXE_SUFFIX))
        .ok()
        .filter(|p| is_native_executable(p));
    if from_path.is_some() || cfg!(target_os = "linux") {
        return from_path;
    }
    // Native npm distribution and official VS Code extension binaries; never invoke .cmd shims.
    let mut roots = vec![];
    if let Some(user) = std::env::var_os("USERPROFILE") {
        roots.push(PathBuf::from(user).join(".vscode/extensions"));
    }
    if let Some(root) = std::env::var_os("APPDATA") {
        let p=PathBuf::from(root).join("npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/codex/codex.exe");
        if p.is_file() {
            return Some(p);
        }
    }
    for root in roots {
        if let Ok(entries) = std::fs::read_dir(root) {
            let mut dirs = entries
                .flatten()
                .filter(|e| {
                    e.file_name()
                        .to_string_lossy()
                        .starts_with("openai.chatgpt-")
                })
                .map(|e| e.path())
                .collect::<Vec<_>>();
            dirs.sort();
            for dir in dirs.into_iter().rev() {
                let p = dir.join("bin/windows-x86_64/codex.exe");
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}
#[derive(Debug)]
pub struct ProcessOutput {
    pub stdout: String,
    pub stderr: String,
    pub success: bool,
}
pub async fn run(
    binary: &Path,
    args: &[String],
    cwd: &Path,
    input: &str,
    timeout: Duration,
    cancel: CancellationToken,
    on_line: impl Fn(String) -> Result<()> + Send,
) -> Result<ProcessOutput> {
    run_with_environment(binary, args, cwd, input, timeout, cancel, on_line, &[]).await
}
pub async fn run_with_environment(
    binary: &Path,
    args: &[String],
    cwd: &Path,
    input: &str,
    timeout: Duration,
    cancel: CancellationToken,
    on_line: impl Fn(String) -> Result<()> + Send,
    overrides: &[(std::ffi::OsString, std::ffi::OsString)],
) -> Result<ProcessOutput> {
    if !binary.is_absolute() || !binary.is_file() {
        return Err(AppError::new(
            "CLI_MISSING",
            "A trusted native Codex executable was not found.",
        ));
    }
    super::runtime::validate_binary(binary)?;
    let mut provider_environment = environment();
    provider_environment.extend(overrides.iter().cloned());
    let mut command = Command::new(binary);
    command
        .args(super::runtime::arguments(binary, args))
        .current_dir(cwd)
        .env_clear()
        .envs(super::runtime::environment(binary, provider_environment))
        .env("NO_COLOR", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x08000000);
    if cancel.is_cancelled() {
        return Err(AppError::new("CANCELLED", "Generation stopped."));
    }
    let mut child = command.spawn()?;
    #[cfg(windows)]
    let _job = match child.id() {
        Some(pid) => crate::execution::job::ProcessJob::assign(pid)?,
        None => {
            return Err(AppError::new(
                "PROCESS",
                "The provider process has no identifier.",
            ))
        }
    };
    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| AppError::new("PROCESS", "Provider input is unavailable."))?;
    let input = input.as_bytes().to_vec();
    let writer = tokio::spawn(async move {
        let _ = stdin.write_all(&input).await;
        let _ = stdin.shutdown().await;
    });
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| AppError::new("PROCESS", "Provider output is unavailable."))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| AppError::new("PROCESS", "Provider diagnostics are unavailable."))?;
    let error_reader = tokio::spawn(async move {
        let mut r = stderr;
        let mut retained = Vec::new();
        let mut buffer = [0u8; 8192];
        while let Ok(count) = r.read(&mut buffer).await {
            if count == 0 {
                break;
            }
            let keep = count.min(64000usize.saturating_sub(retained.len()));
            retained.extend_from_slice(&buffer[..keep]);
        }
        String::from_utf8_lossy(&retained).into_owned()
    });
    let work = async {
        let mut reader = BufReader::new(stdout);
        let mut output = String::new();
        let mut bytes = Vec::new();
        loop {
            bytes.clear();
            let remaining = 2_000_000usize.saturating_sub(output.len());
            let count = (&mut reader)
                .take((remaining + 1) as u64)
                .read_until(b'\n', &mut bytes)
                .await?;
            if count == 0 {
                break;
            }
            if output.len() + count > 2_000_000 {
                return Err(AppError::new(
                    "OUTPUT_LIMIT",
                    "The provider response exceeded the local output limit.",
                ));
            }
            let line = std::str::from_utf8(&bytes).map_err(|_| {
                AppError::new("OUTPUT_ENCODING", "The provider returned invalid UTF-8.")
            })?;
            output.push_str(&line);
            if !line.trim().is_empty() {
                on_line(line.trim_end().into())?;
            }
        }
        let status = child.wait().await?;
        Ok::<_, AppError>((output, status.success()))
    };
    let result = tokio::select! {r=work=>r,_=cancel.cancelled()=>Err(AppError::new("CANCELLED","Generation stopped.")),_=tokio::time::sleep(timeout)=>Err(AppError::new("TIMEOUT","The provider timed out. No automatic retry was performed."))};
    if result.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    writer.abort();
    let stderr = match tokio::time::timeout(Duration::from_secs(2), error_reader).await {
        Ok(Ok(text)) => text,
        _ => String::new(),
    };
    let (stdout, success) = result?;
    Ok(ProcessOutput {
        stdout,
        stderr,
        success,
    })
}

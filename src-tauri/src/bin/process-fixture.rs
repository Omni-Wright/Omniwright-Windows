fn main() {
    if let Some(result) = prompt_router_core::execution::sign_in::forward_browser_request() {
        if result.is_err() {
            std::process::exit(1);
        }
        return;
    }
    let mut args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.starts_with(&["-c".into(), "cli_auth_credentials_store=\"file\"".into()]) {
        args.drain(..2);
    }
    if args.first().map(String::as_str) == Some("isolation-probe") {
        println!("{}", isolation_probe());
        return;
    }
    if args.starts_with(&["-p".into(), "/usage".into()]) {
        use std::io::Write;
        assert!(args
            .windows(2)
            .any(|pair| pair == ["--output-format", "json"]));
        let profile = std::path::PathBuf::from(std::env::var_os("USERPROFILE").unwrap());
        assert_eq!(
            Some(profile.as_os_str()),
            std::env::var_os("GEMINI_HOME").as_deref()
        );
        assert_eq!(std::env::var("AGY_CLI_DISABLE_AUTO_UPDATE").unwrap(), "1");
        assert!(
            !args
                .iter()
                .any(|arg| arg == "--gemini-dir" || arg == "--app-data-dir"),
            "Print mode does not support ACP directory flags"
        );
        if profile.join("quota-needs-login").exists() {
            let mut hook = std::process::Command::new(std::env::current_exe().unwrap());
            hook.arg("https://accounts.google.com/o/oauth2/v2/auth?state=quota-fixture");
            #[cfg(windows)]
            hook.creation_flags(0x08000000);
            #[cfg(windows)]
            use std::os::windows::process::CommandExt;
            let _ = hook.status();
            std::thread::sleep(std::time::Duration::from_secs(30));
            return;
        }
        let mut count = std::fs::OpenOptions::new()
            .append(true)
            .create(true)
            .open(profile.join("quota-count"))
            .unwrap();
        writeln!(count, "quota").unwrap();
        std::fs::write(profile.join("quota-started"), b"").unwrap();
        if profile.join("slow-quota").exists() {
            std::thread::sleep(std::time::Duration::from_millis(800));
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
        if profile.join("quota-failure").exists() {
            std::process::exit(1);
        }
        let log = args
            .windows(2)
            .find(|pair| pair[0] == "--log-file")
            .unwrap();
        let email = if profile.join("quota-wrong-identity").exists() {
            "other@example.test"
        } else {
            "google-fixture@example.test"
        };
        std::fs::write(
            &log[1],
            format!("applyAuthResult: email={email}, authMethod=consumer\n"),
        )
        .unwrap();
        print!(
            "{}",
            include_str!("../../../fixtures/antigravity-usage.json")
        );
        return;
    }
    if std::env::current_exe()
        .ok()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_string()))
        .as_deref()
        == Some("claude")
    {
        if args.first().map(String::as_str) == Some("auth") {
            if args.get(1).map(String::as_str) == Some("login") {
                use std::io::Write;
                assert!(args.iter().any(|arg| arg == "--claudeai"));
                println!("Manual fallback: https://claude.com/cai/oauth/authorize?redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=manual");
                let url = "https://claude.com/cai/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A12345%2Fcallback&state=private-fixture&code=true";
                let mut hook = std::process::Command::new(std::env::var_os("BROWSER").unwrap());
                hook.arg(url);
                #[cfg(windows)]
                {
                    use std::os::windows::process::CommandExt;
                    hook.creation_flags(0x08000000);
                }
                if !hook.status().unwrap().success() {
                    std::process::exit(1);
                }
                eprint!("Browser login: https://claude.com/cai/oauth/");
                std::io::stderr().flush().unwrap();
                std::thread::sleep(std::time::Duration::from_millis(25));
                eprintln!("authorize?redirect_uri=http%3A%2F%2Flocalhost%3A12345%2Fcallback&state=private-fixture&code=true");
                for _ in 0..100 {
                    if std::path::Path::new("browser-opened").exists() {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                std::process::exit(1);
            }
            println!(
                r#"{{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","email":"fixture@example.test"}}"#
            );
            return;
        }
        assert!(args.windows(2).any(|p| p == ["--tools", ""]));
        use std::io::Read;
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).unwrap();
        if args
            .windows(2)
            .any(|a| a == ["--input-format", "stream-json"])
        {
            let value: serde_json::Value = serde_json::from_str(input.trim()).unwrap();
            assert_eq!(value["type"], "control_request");
            assert_eq!(value["request"]["subtype"], "initialize");
            println!(
                "{}",
                serde_json::json!({"type":"control_response","response":{"subtype":"success","request_id":value["request_id"],"response":{"models":[{"value":"fixture-model","displayName":"Controlled fixture model"},{"value":"new-family","displayName":"New family","resolvedModel":"claude-new-family"}]}}})
            );
            return;
        }
        assert!(input.contains("fixture prompt"));
        let selected_model = args
            .windows(2)
            .find(|pair| pair[0] == "--model")
            .map(|pair| pair[1].as_str())
            .unwrap_or("fixture-model");
        if input.contains("selected fixture prompt") {
            assert_eq!(selected_model, "new-family");
            assert!(args.windows(2).any(|pair| pair == ["--effort", "high"]));
        }
        println!(
            r#"{{"type":"stream_event","event":{{"type":"content_block_delta","delta":{{"type":"text_delta","text":"Claude fixture reply"}}}}}}"#
        );
        println!(
            "{}",
            serde_json::json!({"type":"assistant","message":{"model":selected_model,"content":[{"type":"text","text":"Claude fixture reply"}]}})
        );
        println!(
            r#"{{"type":"result","subtype":"success","is_error":false,"result":"Claude fixture reply","usage":{{"output_tokens":3}}}}"#
        );
        return;
    }
    if args.first().map(String::as_str) == Some("app-server") {
        codex_metadata();
        return;
    }
    if args.first().map(String::as_str) == Some("tree") {
        use std::io::Write;
        let mut command = std::process::Command::new(std::env::current_exe().unwrap());
        command.arg("wait");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let child = command.spawn().unwrap();
        println!("{}", child.id());
        std::io::stdout().flush().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(60));
        return;
    }
    if args.first().map(String::as_str) == Some("acp") {
        acp();
        return;
    }
    if args.first().map(String::as_str) == Some("flood") {
        use std::io::Write;
        std::io::stderr().write_all(&vec![b'e'; 128000]).unwrap();
        std::io::stdout().write_all(&vec![b'x'; 2000100]).unwrap();
        return;
    }
    if args.first().map(String::as_str) == Some("wait") {
        std::thread::sleep(std::time::Duration::from_secs(60));
    } else {
        eprintln!("Controlled process-test diagnostics");
        println!("{}", serde_json::to_string(&args[1..]).unwrap());
    }
}
fn isolation_probe() -> serde_json::Value {
    let mut environment = serde_json::Map::new();
    for name in [
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "TEMP",
        "TMP",
        "TMPDIR",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "CODEX_HOME",
        "CODEX_SQLITE_HOME",
        "CLAUDE_CONFIG_DIR",
        "CLAUDE_CODE_TMPDIR",
        "GEMINI_HOME",
    ] {
        if let Some(value) = std::env::var_os(name) {
            let path = std::path::PathBuf::from(&value);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join("router-isolation-marker"), b"controlled fixture").unwrap();
            environment.insert(name.into(), value.to_string_lossy().to_string().into());
        }
    }
    for name in [
        "AGY_ACP_FORCE_FILE_STORAGE",
        "AGY_CLI_DISABLE_AUTO_UPDATE",
        "ANTIGRAVITY_CREDENTIAL_SCOPE",
        "SSH_CONNECTION",
        "WSL_INTEROP",
        "DISABLE_AUTOUPDATER",
        "SYSTEMROOT",
        "BROWSER",
        "PATH",
        "SSL_CERT_FILE",
    ] {
        if let Ok(value) = std::env::var(name) {
            environment.insert(name.into(), value.into());
        }
    }
    serde_json::json!({"environment":environment,"cwd":std::env::current_dir().unwrap()})
}
fn acp() {
    use serde_json::{json, Value};
    use std::io::{BufRead, Write};
    let mut input = std::io::stdin().lock().lines();
    let mut logged_out = false;
    let send = |value: Value| {
        println!("{value}");
        std::io::stdout().flush().unwrap();
    };
    while let Some(Ok(line)) = input.next() {
        let request: Value = serde_json::from_str(&line).unwrap();
        let result = match request["method"].as_str() {
            Some("fixture/isolation") => isolation_probe(),
            Some("initialize") => {
                json!({"protocolVersion":1,"agentCapabilities":{"auth":{"logout":{}}},"authMethods":[{"id":"oauth-personal","name":"Controlled Google sign-in"}]})
            }
            Some("authenticate") | Some("logout") => {
                let args = std::env::args().collect::<Vec<_>>();
                let profile = args
                    .windows(2)
                    .find(|pair| pair[0] == "--gemini-dir")
                    .unwrap();
                let cache = std::path::Path::new(&profile[1]).join(".gemini/antigravity-cli/cache");
                std::fs::create_dir_all(&cache).unwrap();
                let state = cache.join("acp-auth-state.json");
                if request["method"] == "authenticate" {
                    assert_eq!(request["params"]["methodId"], "oauth-personal");
                    let error = if args.iter().any(|arg| arg == "--tls-error-fixture") {
                        Some("Couldn't sign in: tls: failed to verify certificate: x509: certificate signed by unknown authority. private-state-value")
                    } else if args.iter().any(|arg| arg == "--invalid-grant-fixture") {
                        Some(
                            "Couldn't complete sign-in: oauth2: invalid_grant. private-state-value",
                        )
                    } else {
                        None
                    };
                    if let Some(message) = error {
                        send(
                            json!({"jsonrpc":"2.0","id":request["id"],"error":{"code":-32000,"message":message}}),
                        );
                        continue;
                    }
                    if args.iter().any(|arg| arg == "--browser-sign-in-fixture") {
                        assert!(
                            std::env::var_os("SSH_CONNECTION").is_none(),
                            "Local browser OAuth must not be marked as remote"
                        );
                        assert!(
                            logged_out,
                            "Explicit sign-in must not silently reuse the keyring"
                        );
                        #[cfg(windows)]
                        {
                            use std::os::windows::process::CommandExt;
                            let root =
                                std::path::PathBuf::from(std::env::var_os("SYSTEMROOT").unwrap());
                            assert!(root.starts_with(std::env::current_dir().unwrap()));
                            let status = std::process::Command::new(root.join("System32/rundll32.exe"))
                                .args(["url.dll,FileProtocolHandler", "https://accounts.google.com/o/oauth2/v2/auth?state=private-fixture"])
                                .creation_flags(0x08000000).status().unwrap();
                            assert!(
                                status.success(),
                                "Browser URL must be relayed to the parent"
                            );
                        }
                        println!("Open the following link to authenticate the ACP server: https://accounts.google.com/o/oauth2/v2/auth?state=private-fixture");
                        std::io::stdout().flush().unwrap();
                        eprintln!(
                            "https://accounts.google.com/o/oauth2/v2/auth?state=private-fixture"
                        );
                    }
                    std::fs::write(state, br#"{"methodId":"oauth-personal"}"#).unwrap();
                    let logs =
                        std::path::Path::new(&profile[1]).join(".gemini/antigravity-cli/log");
                    std::fs::create_dir_all(&logs).unwrap();
                    std::fs::write(
                        logs.join(format!("acp-server-fixture-{}.log", std::process::id())),
                        "applyAuthResult: email=google-fixture@example.test, authMethod=consumer\n",
                    )
                    .unwrap();
                } else {
                    logged_out = true;
                    match std::fs::remove_file(state) {
                        Ok(()) => {}
                        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                        Err(error) => panic!("{error}"),
                    }
                }
                json!({})
            }
            Some("session/new") => {
                if let Some(profile) = std::env::var_os("GEMINI_HOME") {
                    let profile = std::path::Path::new(&profile);
                    if profile.join("slow-models").exists() {
                        std::thread::sleep(std::time::Duration::from_millis(1200));
                    }
                    if profile.join("wait-for-quota").exists() {
                        for _ in 0..200 {
                            if profile.join("quota-started").exists() {
                                break;
                            }
                            std::thread::sleep(std::time::Duration::from_millis(10));
                        }
                        assert!(
                            profile.join("quota-started").exists(),
                            "Quota must start before models finish"
                        );
                    }
                    let count = profile.join("inspection-count");
                    let value = std::fs::read_to_string(&count)
                        .ok()
                        .and_then(|s| s.parse::<u32>().ok())
                        .unwrap_or(0);
                    std::fs::write(count, (value + 1).to_string()).unwrap();
                    if profile.join("delay-inspection").exists() {
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                    let logs = profile.join(".gemini/antigravity-cli/log");
                    std::fs::create_dir_all(&logs).unwrap();
                    std::fs::write(
                        logs.join(format!("acp-server-fixture-{}.log", std::process::id())),
                        "applyAuthResult: email=google-fixture@example.test, authMethod=consumer\n",
                    )
                    .unwrap();
                }
                if std::env::var_os("GEMINI_HOME")
                    .is_some_and(|home| std::path::Path::new(&home).join("reject-auth").exists())
                {
                    send(
                        json!({"jsonrpc":"2.0","id":request["id"],"error":{"code":-32000,"message":"Authentication required"}}),
                    );
                    continue;
                }
                json!({"sessionId":"controlled-fixture","models":{"currentModelId":"fixture-model","availableModels":[{"modelId":"fixture-model","name":"Controlled fixture model"}]},"_meta":{"antigravity":{"tier":{"name":"Fixture Pro"}}}})
            }
            Some("fixture/echo_context") => {
                let text = request["params"]["text"].as_str().unwrap();
                json!({"bytes":text.len(),"hasEnd":text.ends_with("UNIQUE_MILLION_CONTEXT_END")})
            }
            Some("session/set_model") => {
                assert_eq!(request["params"]["modelId"], "fixture-model");
                json!({})
            }
            Some("session/prompt") => {
                send(
                    json!({"jsonrpc":"2.0","id":"permission-1","method":"session/request_permission","params":{"sessionId":"controlled-fixture","toolCall":{"title":"Replay the local test recording","toolCallId":"fixture-tool"},"options":[{"optionId":"once","name":"Allow once","kind":"allow_once"},{"optionId":"always","name":"Always allow","kind":"allow_always"}]}}),
                );
                let response: Value =
                    serde_json::from_str(&input.next().unwrap().unwrap()).unwrap();
                if response["result"]["outcome"]["optionId"] != "once" {
                    json!({"stopReason":"cancelled"})
                } else {
                    let replay = request["params"]["prompt"][0]["text"]
                        .as_str()
                        .unwrap_or("")
                        .contains("100 tok/s");
                    let source = include_str!("../../../fixtures/stream.md");
                    let repetitions = if request["params"]["prompt"][0]["text"]
                        .as_str()
                        .unwrap_or("")
                        .contains("background-recovery")
                    {
                        10
                    } else {
                        1
                    };
                    for word in source
                        .split_inclusive(' ')
                        .cycle()
                        .take(source.split_inclusive(' ').count() * repetitions)
                    {
                        send(
                            json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"controlled-fixture","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":word}}}}),
                        );
                        if replay {
                            std::thread::sleep(std::time::Duration::from_millis(10));
                        }
                    }
                    json!({"stopReason":"end_turn"})
                }
            }
            Some("session/cancel") => return,
            _ => json!({}),
        };
        send(json!({"jsonrpc":"2.0","id":request["id"],"result":result}));
    }
}

fn codex_metadata() {
    use serde_json::{json, Value};
    use std::io::{BufRead, Write};
    let mut initialized = false;
    for line in std::io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let result = match request["method"].as_str() {
            Some("initialize") => json!({"userAgent":"controlled"}),
            Some("initialized") => {
                initialized = true;
                continue;
            }
            Some("account/login/start") => {
                assert!(initialized);
                assert_eq!(request["params"]["type"], "chatgpt");
                json!({"type":"chatgpt","loginId":"fixture-login","authUrl":"https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback&state=private-fixture"})
            }
            Some("account/login/cancel") => {
                assert_eq!(request["params"]["loginId"], "fixture-login");
                json!({"status":"canceled"})
            }
            Some("model/list") => {
                assert!(initialized);
                assert_eq!(request["params"]["includeHidden"], true);
                if request["params"]["cursor"].is_null() {
                    json!({"data":[{"model":"fixture-model","displayName":"Fixture","isDefault":true}],"nextCursor":"second-page"})
                } else {
                    assert_eq!(request["params"]["cursor"], "second-page");
                    json!({"data":[{"model":"hidden-fixture","displayName":"Hidden fixture","hidden":true}],"nextCursor":null})
                }
            }
            _ => panic!("Model discovery sent an unexpected inference request"),
        };
        println!("{}", json!({"id":request["id"],"result":result}));
        std::io::stdout().flush().unwrap();
        if request["method"] == "account/login/start"
            && !std::path::Path::new("wait-for-cancel").exists()
        {
            println!(
                "{}",
                json!({"method":"account/login/completed","params":{"loginId":"another-login","success":false}})
            );
            println!(
                "{}",
                json!({"method":"account/login/completed","params":{"loginId":"fixture-login","success":!std::path::Path::new("fail-login").exists()}})
            );
            std::io::stdout().flush().unwrap();
        }
    }
}

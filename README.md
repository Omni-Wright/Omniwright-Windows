# Omniwright multi-repository workspace

Start with [the module guide](docs/modules.md). This repository owns Chat, Settings, shared services and the desktop release. Clone all four private source modules before installing dependencies.

~~~sh
git clone --recurse-submodules https://github.com/Shubhodippal/Omniwright.git
cd Omniwright
npm ci
~~~

# Omniwright 1.7.4

<img src="src-tauri/icons/icon.png" width="96" alt="Omniwright" />

One workspace for AI chat, coding, and design. Brand assets come from `LOGO/`;
see [branding and upgrade compatibility](docs/branding.md).

A small precompiled Windows x64 app. End users need no Rust, compiler, Visual Studio tools, Node.js, npm, or separately installed provider CLI. Provider executables are downloaded only after the user chooses them. Internet access is required for downloads, official account sign-in, and replies.

## Install and use

The isolated Antigravity launcher preserves public Windows certificate trust through a private `SSL_CERT_FILE` snapshot. ROOT and Disallowed stores are read-only; no personal certificates or private keys are accessed. Explicit CA-file configuration is preserved, and disallowed roots are excluded. TLS verification stays enabled. The developer-only `isolation-verify` `google-tls` check requires the real token endpoint to reject a deliberately invalid code over verified TLS, without an account grant or inference request.

1. Run `Omniwright_1.7.4_x64-setup.exe` and open Omniwright.
2. Open **Settings**, then a provider block: **OpenAI**, **Antigravity**, or **Claude Code**.
3. Click that provider's **Install** button. The app downloads its precompiled official runtime and verifies the pinned digest. End users need no compiler, Node, or existing CLI.
4. Click **Sign in** to open the provider's official authorization page in your default browser, then finish signing in there. Antigravity starts fresh Google authorization; Claude uses the browser callback instead of its terminal paste-code fallback. **Add account** supports up to five account slots. Every provider uses a private per-account profile inside Omniwright, independent of standalone installations.

Sign-in uses the system browser's normal profile and existing website sessions. Browser opening happens in the desktop host, outside the isolated provider process. Codex returns its URL through `account/login/start`; Claude uses its browser hook. For native Antigravity 1.5.8 on Windows, an app-owned launch helper relays its absolute `rundll32` invocation to the host. The helper's private launch root includes Windows networking libraries and remains alive with that agent. No browser profile, Windows association, system environment variable, or standalone CLI setting is changed. Provider tokens still belong exclusively to the selected app-owned CLI profile; using an existing browser session does not sign a standalone CLI in or out.

5. After login, the provider shows one account panel. With multiple slots, the email becomes an account dropdown. Edit the label directly below the email; changes save on blur or Enter, and Escape cancels. Sign out is beside Connected. Signed-out slots remain available for signing in again.
6. Use **New chat** in the sidebar. **Auto** chooses a connected account, a reported model, and supported thinking for each message using the task and recent available usage. Click the chat selector to choose **Auto** or **Advanced**. Only **Advanced** opens the detailed account/model picker and thinking controls; selecting an exact model keeps that request on your chosen route.

**Refresh status** refreshes reported models, identity, and usage without starting fresh browser authorization or sending an inference prompt. Existing profiles remain Account 1. Auto considers all enabled, signed-in accounts with available reported models, including account slots that are not selected in Settings. Unknown or stale positive quota is treated as unknown; a reported exhausted window remains unavailable until its known reset. Auto uses a bounded read-only account/quota preflight, without inferring allowances from Free, Pro, or Max plan names. Advanced requires an explicit model selection.

Provider pages show saved account details immediately and revalidate metadata in the background. Google sign-in publishes the authenticated account immediately, reuses that same ACP process for models, and checks quota concurrently. Native account update events publish each result as it arrives. Models and quota no longer wait on one another, including during Refresh status. Refresh status on an individual provider page checks its selected account. Concurrent checks for the same profile share one runtime probe. Antigravity's plan comes from ACP tier metadata; because CLI 1.5.8 omits email from ACP responses, its email fallback reads only the current process's explicit authentication record in that profile's runtime log. It does not read credential values or reuse older session logs.

Each signed-in account shows provider-reported usage windows as progress bars when numerical values are available, with used/remaining percentages and reset times. The session/5-hour window appears directly above the weekly/7-day window. Codex uses its official account rate-limit windows. Claude Code's reported usage events are retained when they arrive with app requests. Antigravity uses the official read-only print-mode /usage command, with separate Gemini, Claude/GPT, and Argon groups as reported by the runtime. Quota checks run in provider settings and bounded Auto preflight, are cached for 60 seconds, and verify that the runtime identity matches the requested account. Refresh status forces a fresh check. This command creates no agent turn and consumes no model tokens. The app does not fabricate percentages, absolute token allowances, or reset-based recovery. Credit balances, local request/token counters, usage explanation/update text, and account-level Open chat/Refresh buttons are omitted from provider pages. Native counters remain available to the app data/history features.

Explicit models reported by the signed-in runtime are retained (the provider-default alias is omitted from selectors): paginated Codex catalogs including labeled provider-hidden entries, Claude runtime initialization models, and Antigravity ACP account models. Catalog membership does not guarantee subscription entitlement. Signed-out accounts do not expose cached models in Providers, chat, or native account/connection IPC.

| Optional runtime   | Version | Official download source                  |
| ------------------ | ------- | ----------------------------------------- |
| OpenAI Codex       | 0.169.0 | github.com/openai/codex/releases          |
| Google Antigravity | 1.5.8   | storage.googleapis.com/antigravity-public |
| Claude Code        | 2.1.323 | downloads.claude.ai/claude-code-releases  |

The installer contains the app, provider download metadata, notices, and Microsoft's small WebView2 bootstrapper. It contains no provider executable or model weights. WebView2 downloads from Microsoft only if missing. Download sizes are shown before selection; allow additional free space for temporary files, extracted runtimes, and provider profiles. Pinned versions, URLs, SHA-256/SHA-512 digests, and expected sizes live in `runtime-lock.json`. Provider updates currently arrive through an app release that updates this catalog. App releases stay on the **1.6.x** patch series: 1.6.5, 1.6.6, and so on; do not advance the minor version without a new user instruction.

## Private local profiles

Downloads are staged, checksum-checked, safely unpacked where needed, and tested with `--version` before activation. A failed or cancelled download is not treated as installed. The app uses only its own managed runtime paths and does not adopt host CLI installations.

All three providers use private HOME/USERPROFILE, AppData, XDG, cache, database, and temporary directories. Per-request environment overrides cannot restore standalone profile paths. Managed subprocesses reject executables outside the app runtime directory. Codex is always launched with file-based credentials, and Claude/Antigravity automatic self-updates are disabled. Antigravity CLI 1.5.8's native ACP server can ignore its JavaScript file-storage flag. The app selects its local WSL-compatible file-credential path using child-only compatibility metadata, while preserving the native Windows browser OAuth flow. This does not launch WSL or change Windows settings; SSH/remote-session flags are not supplied. Its other credential stores receive a private per-account namespace. A real fresh-profile, no-inference check confirmed that it no longer adopts an existing Google identity. Existing profiles may need a fresh app-only sign-in; shared host credentials are never copied into app profiles.

Binaries live under `%APPDATA%\com.promptrouter.desktop\runtimes`; separate `CODEX_HOME`, `GEMINI_HOME`, and `CLAUDE_CONFIG_DIR` profiles live under `providers`. The original home remains Account 1; extra slots use `accounts/<UUID>` inside that provider home. All slots share the same precompiled runtime, so adding an account does not download another CLI. The web UI cannot read provider tokens. Provider install, update, authentication, sign-out, caches, and cleanup target only app-owned paths. Using the same provider account still shares that provider's online subscription allowance. Uninstall with the remove-app-data option removes the app's own downloaded providers and profiles.

Separate profiles and restricted tools do not provide a universal OS sandbox. Codex uses read-only native settings; Antigravity requests its native sandbox when supported and presents one-shot tool approvals; Claude Code tools are disabled for chat, and its native Windows runtime does not supply an OS sandbox. Windows Job Objects control child process lifetime.

## App features

Chat history, search, favorites, rename/delete, streaming, cancellation, regeneration, themes, Markdown/code/tables, and optional math/diagrams run in a thin SolidJS interface. Rust owns provider execution, deterministic routing, context limits, local memory, and SQLite WAL/FTS5 persistence. Optional renderers load on demand. No Node server, browser proxy, or application-owned model service runs in the installed app.

Settings combines provider pages, opt-in memory, context/compaction, preferences, and data tools. Local memory supports scope, expiry, and disabling. Settings provides native backup/import dialogs and execution history. SQLite data and backups are unencrypted. Provider service policies also apply to prompts and responses.

Data & backups can restore exported desktop databases after a preview and explicit replacement approval. Restoration saves a copy of the current database first, requires saved work and cleared chat drafts, validates the selected backup, and reloads the app. Provider credentials stay in this device's private profiles; restored account metadata and native sessions are rechecked.

## Developer build

Only developers need Windows x64, Node 24+, Rust 1.95+, and Microsoft C++ Build Tools with a Windows SDK. Design Studio also needs the `wasm32-unknown-unknown` target and `wasm-bindgen-cli` 0.2.129; see `docs/design-studio.md`.

```powershell
Set-Location E:\Project\Omniwright
npm install
npm run desktop:dev
npm run desktop:build
```

These commands stage a small metadata catalog and compile the bundled design editor; they do not download provider binaries. The original Next.js project at `E:\Project\prompt_router` remains separate. The legacy import schema in `fixtures/legacy-schema.sql` is retained for database regression tests.

```powershell
npm run typecheck
npm test
npm run native:test
node scripts/native.mjs cargo check --workspace --all-features
npm run deny:native
node scripts/native.mjs cargo run --features developer-tools --bin bundle-verify -- E:\Project\Omniwright\src-tauri\resources\provider-catalog.json
```

The development-only `bundle-verify` checks fresh empty setup and pre-cancelled installation without network or inference. Optional official Codex/Claude executable arguments also check real model metadata in temporary private profiles. `scripts/verify-settings-native.mjs` checks the release window, Settings navigation, preserved account slots, signed-out hiding, context IPC, and settings persistence using an explicitly isolated QA profile and CDP port 9228. Developer helpers are not shipped.

This is an unsigned local test build; no signing setup was supplied. See [verification](TEST_REPORT.md), [provider boundaries](PROVIDER_COMPLIANCE.md), and [release signing](docs/release-signing.md).

Developer code exploration: [Graphify setup and queries](docs/graphify.md) provides a local knowledge graph and a project-scoped Codex skill. Run `npm run graphify:setup`, then `npm run graphify:build`.

[Ponytail coding guidance](docs/ponytail.md) adds repo-scoped instructions and six Codex skills for small changes, reviews, audits and shortcut tracking.

## Usage and account data

Schema v3 adds account metadata and account-scoped execution attribution. Upgrading a v2 database makes a local backup and attributes existing history to Account 1. Credentials stay in their provider profiles and are not copied into SQLite or the WebView. Signing out advances the slot's local session generation: a later login cannot reuse the previous login's native session or counters, while old application history remains intact. In Auto, a recoverable failure can switch to another connected account or model, with at most three attempts. Fresh exhausted usage windows are skipped; recent quota/authentication failures briefly cool down the affected account where applicable. Advanced preserves the exact chosen route. Auto saves interrupted drafts and rebuilds one complete replacement answer from the original context; cancelled requests and attempts with tool or permission activity are never replayed.

## Auto routing policy

Auto uses a deterministic task-fit policy: simple transformations favor efficient models with low supported thinking; ordinary substantive work favors balanced models and medium thinking; complex proofs, architecture, and demanding analysis favor stronger model families with high thinking. These family hints are heuristics, not benchmark scores or guarantees of answer quality. Unrecognized models remain eligible and use only their reported reasoning capabilities.

Task fit takes precedence over quota headroom. Among suitable choices, Auto considers applicable session/weekly/model-group windows, provider preferences, and conversation capacity. It avoids duplicate login slots for the same reported identity and model. Missing usage is unknown, not unlimited. Read-only preflight is capped at three seconds; unavailable quota does not prevent use of an otherwise connected account. Claude usage depends on the events its runtime reports.

Failed routes receive account-, quota-group-, or model-specific cooldowns tied to the login generation. A model-access rejection does not disable the account's other models. Auto can attempt up to three routes before surfacing the error. Partial text is stored in the local attempt history and supplied as quoted, untrusted draft material to the replacement model. The existing draft stays visible until replacement output begins. If recovery fails without new text, the earlier partial remains visible. Cancellation or tool/permission activity stops automatic replay. Advanced keeps its exact selection. Real entitlement and quota failures remain authoritative even when a model appeared in a runtime catalog.

Every destination rebuilds context from durable history, active memories, instructions, and any validated checkpoint under its own context budget. Previously used memories remain available on follow-ups while enabled, in scope, and unexpired. Recovery reserves space for the entire interrupted draft and fails explicitly when required content cannot fit. Smaller contexts may compact older history; larger contexts restore full originals when they fit. Regeneration excludes the old answer from the context being rebuilt. Checkpoints remain lossy; original messages and interrupted attempts stay on disk.

## Context and compaction

The native context manager resolves the selected account/model's window on every turn and fallback. Provider-reported limits override documented model-family defaults; supported long-context models can use million-token windows. Unknown models use a conservative fallback. A shared o200k tokenizer estimates text tokens across providers, with output/framing headroom reserved; provider tokenizers and native service limits can differ.

Automatic compaction triggers at 80% of the selected window. Original turns stay on disk. Recent turns, project instructions, saved memories, and durable factual checkpoints follow the conversation across model/provider changes. A smaller destination window compacts as needed; a larger one restores the complete original history when it fits below the trigger. Full turns are retained during normal prompt building, including text beyond 16,000 characters. Native Codex receives the model window and 80% threshold; app-managed prompts rebuild the shared conversation instead of continuing uncounted native history. Compaction uses the selected account/model and counts as an additional provider request. Summaries remain lossy and tool permissions are rejected during summarization.

Context budgets, compaction thresholds, summary limits, and checkpoint actions are internal. Legacy stored tuning is ignored by the active model policy. Settings has its own sidebar: Providers, Theme, Memory, Preferences, and Data & backups. Theme offers Light, Dark, and Same as device, follows device changes live, and persists the preference. Memory remains opt-in.

Provider pages have no model dropdown, email editor, usage-details disclosure or Test connection section. The account label is edited inline below the email; model and reasoning selection stay in chat.

Reasoning choices come from Codex `supportedReasoningEfforts`, Claude's reported `supportedEffortLevels`, and Antigravity ACP thought-level config options. Auto chooses among supported efforts and keeps real model IDs for thinking variants. Advanced exposes those exact choices. Missing capabilities disable the effort control. Antigravity's session-level thought choices are attached only to its reported current model; the app does not assume other models support them. Native execution validates the choice again and passes Codex config, Claude `--effort`, or ACP `session/set_config_option` respectively.

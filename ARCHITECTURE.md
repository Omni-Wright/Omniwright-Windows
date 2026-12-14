# Architecture - native desktop 1.5.6

## Runtime boundaries

The installed Windows x64 application is a Tauri 2 shell, a thin SolidJS/TypeScript/Vite interface with plain CSS, and an independent Rust core in `crates/router-core`. There is no packaged Next.js/Node server, Python process, proxy, or application-owned cloud service. The original Next.js project is preserved separately in `E:\Project\prompt_router`.

Rust owns rusqlite storage through a bounded worker, WAL/FTS5 queries, context selection, deterministic routing and eligibility, provider subprocesses, structured parsing, Markdown parsing, native dialogs, and process lifetime. The frontend receives typed IPC results and streaming Tauri Channels. It has no direct filesystem, shell, token-store, or model-network access. CSP limits network access to native IPC.

The main chat uses stable completed blocks and virtualized/paged history. Optional math and diagram renderers load on demand. Raw HTML remains text and remote Markdown images are omitted. External links pass native URL validation before opening the system browser.

## Optional provider installation

The build stages `runtime-lock.json` as `provider-catalog.json`. Bundle resources contain metadata and licenses only, with Microsoft's small WebView2 bootstrapper as a conditional prerequisite. Provider binaries never enter the v1.5 NSIS payload.

At startup Rust copies the catalog into the app-owned runtime directory, validates its provider identities, entry paths, sources, and digests, then discovers only valid app-managed installations. Existing host CLIs and accounts are not adopted. No provider is downloaded or authenticated on launch. Individual Install buttons replace the earlier checkbox/selection screen. With no runtimes, the UI opens Settings even for an existing app profile.

`provider_packages` exposes the three offers and installed flags. `install_providers` accepts validated provider IDs, reserves the execution lease, creates the `provider-install` cancellation token, and runs sequential native installation only for those IDs. `provider_install_status` exposes the native snapshot so the page can reconnect after navigation or reload. A typed Channel provides immediate progress; polling runs only while installation is active.

The installer restricts HTTPS sources/redirects, bounds response size and inactivity, and streams each archive into newly created app-owned staging. It checks the pinned SHA-256/SHA-512. Rust tar/gzip extraction rejects traversal, links, special files, and excessive entries/sizes. The downloaded executable must pass `--version` before a matching completion marker and atomic activation. Failures leave the provider unavailable; retries skip already activated providers. Cancellation preserves successful installations and discards the current temporary payload. Retry starts a fresh download rather than resuming a partial file.

Installed layout:

```text
%APPDATA%/com.promptrouter.desktop/
  router.db
  runtimes/manifest.json
  runtimes/<provider>/<version>/<vendor distribution>
  runtimes/<provider>/<version>/installed.json
  runtimes/staging/<temporary public payload>
  providers/<provider>/<private configuration, credentials, sessions, temp>
```

Separate QA profiles under `profiles/<validated-name>` isolate database, WebView, runtime downloads, and provider accounts. They can run independently of the normal user's single-instance app.

## Provider execution

Codex uses the complete official Windows distribution, ChatGPT login, structured CLI execution, and native resume. Google uses the official Antigravity ACP interface and oauth-personal authentication. Claude Code uses its official native executable, Claude subscription authentication, and structured stream-json output. Tools/customizations/MCP are disabled for the Claude chat surface. The app does not implement API-key substitutes, collect OAuth tokens, or impersonate another client.

Every child receives an allowlisted environment, an app-owned provider home and TMP/TEMP, and a restricted PATH containing managed-runtime and Windows directories. Commands use argument arrays. Cancellation/timeouts terminate process trees using Windows Job Objects. Codex applies read-only sandbox settings. Antigravity requests native sandboxing subject to OS support and routes tool permission requests through explicit one-shot approvals. These controls are not a universal VM/container sandbox; native Windows Claude Code has no OS sandbox of its own.

Provider readiness/model discovery is distinct from an actual verified reply. Installation never marks inference as verified. Testing and chat use the user's account allowance only after an explicit action. Failed or ambiguous inference is not silently retried or switched to another provider.

## Local state and lifecycle

SQLite stores chats, messages, routing/usage records, memory, model choices, and settings; credentials remain in vendor-owned private profiles. Backups are unencrypted and do not contain those separate credential directories. Memory is opt-in, scoped, expiry-aware, and selected within a context budget. Closing/background behavior and native tray actions follow saved settings; cancellation and quit control managed subprocesses.

Provider model lists come from official runtime metadata: paginated Codex app-server model/list, Claude initialization control response, and Antigravity ACP session/new. Settings links to an individual page for each provider. Provider pages offer an email account selector and inline account label; model selection occurs in the composer. The composer requires an explicit model and excludes the provider-default alias. Model-specific reasoning metadata travels in AgentModel and ChatInput.reasoningEffort. Rust validates effort against that model's reported choices; Codex receives model_reasoning_effort, Claude --effort, and ACP receives the reported thought-level config ID/value. Unreported capabilities remain unavailable. Antigravity session choices are not generalized to other reported models. Discovery sends no inference prompt.

The first explicit chat model action completes onboarding. Individual provider pages expose enable/disable, install, sign-in, refresh, and account sign-out. Chat always requires an explicit model; legacy routing defaults remain in storage for compatibility. Uninstall's remove-data option removes this app's data and downloaded runtimes, without changing other provider installations.

See [TEST_REPORT.md](TEST_REPORT.md) for verification scope and [PROVIDER_COMPLIANCE.md](PROVIDER_COMPLIANCE.md) for provider and sandbox limits. Design Studio is described in [docs/design-studio.md](docs/design-studio.md); the legacy design document model remains available for importing existing projects.

## Multiple accounts and usage

`provider_accounts` contains up to five rows per provider, enforced transactionally by native add-account operations. A partial unique index permits one default account per provider. The existing profile maps to the default row; additional rows use UUID directories. Provider executables remain shared. Model configuration keys, authentication snapshots, usage windows, and verification results are scoped to the account row.

A Tokio task-local AccountRef scopes each official runtime invocation without changing process-global environment variables. Runtime profile lookup and argument construction select that account's CODEX_HOME, GEMINI_HOME, CLAUDE_CONFIG_DIR, and temporary directory. The selected account context is explicitly restored inside spawned chat workers. SQL worker closures receive captured keys rather than accessing task-local data from their worker thread.

ChatInput includes optional accountId and modelId. Manual requests validate account ownership and model membership. Auto routing uses the chosen default account for each provider and does not rotate accounts on failure. Context/session reuse checks the account and login generation recorded by account_executions. Workspaces are separated by provider/account/conversation. Sign-out clears model/usage snapshots, invokes the official Codex/Claude logout or removes only Google's account-scoped file-backed ACP token, and advances the generation so an old native session cannot be reused by a new login.

Account snapshots have a short display/routing cache. Credentials are never serialized into these snapshots. Authentication is inspected through the runtime before showing its model list; signed-out IPC responses omit cached models. Codex quota reads use official app-server account/rateLimits/read, retaining every reported bucket/window. Remaining percent is a display subtraction, not an invented absolute token allowance or proof of recovery. Claude rate_limit_event utilization is retained per window/account, including after failed requests. Antigravity's unavailable remaining quota is shown explicitly. App request/token counters join execution logs to the current account generation and are separate from provider-wide quota. Explicit chat usage refresh targets the account that sent the request.

Each provider displays one account panel. Multiple retained slots appear in the email dropdown, with signed-out slots labeled for reuse. `select_provider_account` persists the choice; `rename_provider_account` saves the inline label below the email. These metadata-only actions reload cached status/account snapshots instead of forcing runtime discovery. New slots are selected after successful login, and a cancelled login remains accessible in the dropdown. Usage windows display directly in session/5-hour then weekly/7-day order, with truthful missing-quota text when unavailable. Credits, local counters, usage explanations, update time, usage disclosure, Open chat and per-account Refresh controls are omitted. Sign out remains beside Connected. The composer retains each signed-in account's models and reasoning metadata. Identity provenance and token isolation are unchanged.

## Durable context checkpoints (schema v4)

`conversation_compactions` stores the summary, covered sequence/count, source SHA-256, and timestamp. The Rust compaction module checks trigger pressure using characters from original turns, prepares bounded excerpts of older turns, protects the configured recent tail, and sends one tool-disabled summary request per pass using the current adapter/account/model/effort. Local daily limits and account-attributed execution logs apply. At most eight passes run; the UI offers another explicit Compact now operation for a backlog. Each completed pass commits atomically, removes stale provider session state, and leaves source messages untouched. Failures/cancellation do not replace the previous checkpoint or automatically retry.

Context construction prioritizes the current question and project instructions, then the checkpoint, opt-in memories, and recent turns. It rejects a checkpoint or protected recent tail that cannot fit, with settings guidance. Existing native Codex sessions are not reused with a checkpoint; each request uses the app's bounded context. Long stored assistant turns can be explicitly excerpted in the working context; source content remains on disk. Checkpoint coverage is invalidated if the covered message count changes. Automatic compaction defaults to 80% of a 24,000-character app budget, 4,000 summary characters and eight protected messages. These values are not token window or subscription quota claims.

`context_status` is read-only. `compact_conversation` and `clear_compaction` hold the global operation lease; manual compaction supports the standard cancellation registry. Schema v3 to v4 creates the existing one-time upgrade backup before adding the checkpoint table. Exported history contains original messages, while native SQLite snapshots also retain checkpoints.

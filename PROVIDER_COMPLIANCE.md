# Provider connections

## Direct API connections

Omniwright 0.2.0 adds user-configured API endpoints alongside the account-backed agents below. Users explicitly supply their own API keys or environment references and select the connection and model. API billing and access are governed by that endpoint's provider. These requests do not consume, decode or reuse CLI subscription credentials. Auto routing and account-backed fallback do not switch to API connections.

The direct adapters support OpenAI-compatible Chat Completions, OpenAI Responses, Anthropic Messages and Gemini content generation. Windows-stored API keys use per-user DPAPI protection and appear only as references in the editable JSON. Endpoint-host changes require new credentials or an environment reference. Local protocol fixtures validate the implementation; real paid API requests are not part of automated verification. See [configuration and limits](docs/api-models.md).

## Account-backed agent implementation

Implementation references checked on 14 November 2026. Version 1.5.6 downloads requested precompiled, unmodified official Windows x64 agent distributions after installation. No provider binaries are bundled in the installer. It uses app-owned provider profiles and each user's own official sign-in. It does not collect, synchronize, decode, export, or proxy account tokens. It does not implement a separately branded OAuth client, private service endpoints, account rotation, resold usage, or API-key connections. Optional versions, official download URLs, and digests are pinned in `runtime-lock.json`; license material ships with the installer.

## Codex

The native Codex adapter uses official non-interactive execution and native session resume from its downloaded official distribution, including the vendor's helper/resource layout. It accepts ChatGPT sign-in reported by `codex login status`, scoped to an app-owned `CODEX_HOME`. Account allowance is consumed only by an explicit inference request. The Apache license and upstream notice are included.

Browser authorization now uses the official app-server `account/login/start` ChatGPT flow, matching `account/login/completed` by login ID and cancelling through `account/login/cancel`. The app-server keeps automatic browser opening disabled; the desktop host opens the returned official authorization URL in the user's normal system browser. CLI token storage remains explicitly file-based inside the app profile. [Pinned upstream implementation](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/app-server/src/request_processors/account_processor.rs).

## Antigravity

The Windows browser-launch environment preserves public system certificate trust with a per-process `SSL_CERT_FILE` snapshot. It reads existing Current User/Local Machine ROOT and Disallowed stores using `CertOpenStore` with READONLY and OPEN_EXISTING flags. It neither exports private keys nor modifies trust stores. TLS verification is not bypassed. A real no-account check sends a deliberately invalid authorization code to require a verified token-endpoint response, rather than treating browser opening or loopback receipt as proof that token exchange works.

Google documents `agy acp` as an ACP v1 stdio server for editor/client integrations, including generic clients. This app advertises its own identity, uses `initialize`, `session/new`, `session/set_model`, `session/prompt`, and the runtime's `authenticate` method with `oauth-personal`. The selected downloaded executable runs with app-owned `GEMINI_HOME`, `antigravity-acp` storage, and temporary extraction directories. Global CLI/IDE credentials are not reused. Models are the runtime's own available model IDs, including non-Gemini families when offered. Native permission requests pass through the one-shot approval broker; the app does not auto-approve them or impersonate another client.

- [Official ACP client integration and authentication](https://antigravity.google/docs/ide/extensions/acp/)
- [T3 Code's Antigravity setup](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-antigravity.md)

Google's [additional terms](https://antigravity.google/terms), item 6, still contain broad restrictions on third-party service access. That language and the documented generic ACP client integration should not be represented as an unconditional legal approval for every product or usage. This implementation uses the published local runtime interface requested by the user; it makes no blanket authorization or provider-endorsement claim.

## Claude Code

All provider authorization pages are opened by the desktop host with its normal browser environment. Antigravity 1.5.8 uses a private Windows launcher relay with private copies of the networking DLLs required by that child environment; official provider binaries and Windows registry associations remain unmodified. Only allowlisted official OAuth URLs pass through the per-login loopback bridge. The helper and CLI retain private app-owned directories, while website cookies remain in the normal browser. Developer verification requires a real parent-side handoff rather than treating a runtime log message as proof of browser opening.

This app downloads on request and invokes the unmodified native Claude Code binary with app-owned `CLAUDE_CONFIG_DIR`. Sign-in runs its own `claude auth login --claudeai` browser flow. Authentication inspection uses `claude auth status --json`; no token cache is read. Replies use documented non-interactive `--print --output-format stream-json`, with customizations, built-in tools, and MCP tools disabled for this chat surface. The binary's own authentication methods remain intact. Claude Code supplies its own model list through the documented initialization control exchange; the app retains the offered values, display names, and resolved model IDs. No inference prompt is sent to discover models. Automatic self-updates are disabled for this pinned, app-managed distribution; replacing it is an app release operation.

- [Official CLI and output options](https://code.claude.com/docs/en/cli-reference)
- [Running Claude Code in other products and credential boundaries](https://code.claude.com/docs/en/legal-and-compliance)
- [T3 Code's Claude Code setup](https://github.com/pingdotgg/t3code/blob/main/docs/user/providers-claude.md)

Anthropic distinguishes an end user signing in to its unmodified binary from an application collecting or intermediating subscription tokens. The latter is not implemented. Account eligibility, product distribution, and each user's agreement remain governed by Anthropic's current terms.

## Data and verification

App SQLite stores conversation content, model choices, cached model names, and verification results. Provider runtimes manage credentials, logs, settings, and account state in separate app-owned profiles. Disabling a provider does not sign it out. Other provider installations and their sign-ins are not modified. Old external-runtime/API verification is reset once when switching to the managed isolated distributions. The installer contains no developer credentials, account caches, or app database.

The process environment excludes inherited API keys and injection settings, and replaces host PATH with managed-runtime/Windows directories. It also replaces HOME/USERPROFILE, Windows AppData, XDG directories, provider databases, and temp paths with private account paths, after applying request overrides. Managed processes reject binaries outside the private runtime tree, including resolved links. Sign-in, sign-out, discovery, quota checks, and their temporary workspaces share this isolation. Codex forces file-based auth on every command. Antigravity 1.5.8 uses its local WSL-compatible file-credential path via child-only compatibility metadata, plus a per-account credential namespace. This launches no WSL process and changes no Windows settings. The real native runtime is checked for both fresh-profile authentication requirements and local loopback-browser handoff; SSH flags and system environment variables are not changed. Controlled subprocess tests cover all three providers and simultaneous account separation; a real fresh Antigravity profile required authentication without adopting an existing identity or sending inference. Native process lifetime is controlled with Windows Job Objects; these are not a filesystem sandbox. Codex uses read-only native settings. Antigravity requests its native terminal sandbox, with tool review and non-workspace access disabled; OS enforcement is conditional on provider/Windows support. Claude Code's tools are disabled, and its native Windows version does not itself offer an OS sandbox. No universal VM/container claim is made. The app does not silently retry failed inference or fall back after an ambiguous request.

References: [Antigravity terminal sandbox and Windows requirements](https://antigravity.google/docs/sandbox-mode), [Claude native Windows requirements and sandbox limits](https://code.claude.com/docs/en/setup). The embedded small WebView2 bootstrapper downloads Microsoft's official runtime if missing; its license and prerequisites remain Microsoft's.

Readiness/model discovery is separate from actual verified inference. See [TEST_REPORT.md](TEST_REPORT.md) for the live and controlled checks, and any remaining sign-in requirement.

## On-demand installation

The shipped catalog supplies fixed official HTTPS URLs and version digests. The user clicks an individual provider's Install button. There is no selection screen or bulk installation UI. The native installer streams downloads with bounded size and timeouts, validates SHA-256/SHA-512, unpacks only safe regular files/directories, checks the downloaded executable's version in a private profile, and activates the payload only afterward. Redirect hosts are restricted to official distribution infrastructure. Progress, cancellation, partial success, and retry are exposed in Providers. Downloading and installing does not itself authenticate or send inference. No runtime is selected by default.

Codex model discovery uses official app-server `initialize` and paginated `model/list` metadata. All returned entries are retained, including provider-hidden entries labeled in the UI. An explicitly selected chat model is passed to official CLI execution through `--model`. Catalog membership alone is not proof of inference entitlement. Antigravity retains every valid reported ACP model.

Primary protocol references: [Codex app-server](https://github.com/openai/codex/tree/rust-v0.169.0/codex-rs/app-server), [Claude initialization exchange](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/query.py).

Provider account cards open chat with an explicit account; models are selected only in chat. Chat selections carry model and reasoning effort in typed IPC. Rust checks the model and effort against reported capabilities and applies them to the current subprocess. No model default is exposed in the UI. This selection does not itself sign in or send a prompt.

## Five independent account slots

Each provider supports up to five retained account profiles, sharing one runtime binary. Each login is the provider's own official browser authentication, in a separately scoped native home. Tokens are not collected, copied between slots, exposed to the renderer, or pooled. Users explicitly select an account in chat; a usage error does not cause automatic account rotation. Existing profiles remain Account 1.

Models are displayed only after the native runtime confirms account authentication. The implementation does not treat a public or bundled model catalog as proof that a signed-out user has access. Runtime-reported catalog entries can still depend on plan eligibility when used.

Codex quotas come from [the official account-rate-limit response schema](https://github.com/openai/codex/blob/rust-v0.169.0/codex-rs/app-server-protocol/schema/json/v2/GetAccountRateLimitsResponse.json). Claude usage windows come from [official runtime rate-limit events](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/types.py). Google documents [/usage in its CLI](https://antigravity.google/docs/cli/reference), but no unsupported private endpoint or uncertain slash-command inference is used to obtain a numeric ACP quota. Unavailable remaining quota is labeled accordingly. Account-local request/token totals represent this app's observed activity, not global plan consumption.

No real multi-account authentication or paid requests are performed by automated release verification. Controlled account/usage fixtures validate model and progress rendering; release IPC checks validate capacity, isolation metadata, persistence, and signed-out hiding. Users complete their own official sign-in.

## Identity, reasoning, and compaction in 1.5.6

Emails are taken only from official runtime metadata: Codex account/read, Claude auth status JSON, or an ACP session identity when present. The renderer never decodes tokens. Previously stored user-entered fallbacks remain visibly labeled and are not treated as provider-verified identity; the account email editor is no longer displayed.

Reasoning effort uses only runtime-reported choices. Codex config `model_reasoning_effort`, Claude CLI `--effort`, and ACP thought-level config IDs are passed through supported native interfaces. Missing model-level metadata disables the control. Antigravity current-session choices are not invented for other models. Local controlled fixtures verify forwarding; real account entitlement and inference remain unverified in this release.

Automatic and manual compaction send additional requests to the explicitly selected provider/account/model, including its selected reasoning effort. Older turns are quoted as data, tools are restricted, and permission requests are denied. Summaries can lose detail and older long turns can be excerpted. Original history remains local; successful checkpoints persist, while failed requests are not automatically retried. Local app limits and provider usage rules still apply. Saved memory stays opt-in and is separate from conversation summaries.

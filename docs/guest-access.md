# Guest and member access

The native database policy is authoritative. Display labels never create provider IDs or account slots.

| Product label | Canonical native provider | Guest account |
|---|---|---|
| GPT, ChatGPT, OpenAI, Codex | `openai` | `default` only |
| Gemini, Google, Antigravity | `google` | `default` only |
| Claude, Claude Code, Anthropic | `claude` | `default` only |

`auto` routes among those eligible default accounts. Native requests must use the canonical IDs above; display aliases, case variants and arbitrary strings are rejected. A second account always requires a verified Omniwright session. Members can retain up to five accounts per supported provider; official provider authentication remains separate from Omniwright membership.

API models, orchestrators, custom ACP agents and plugin workspaces require membership. A configured executable or operator environment variable does not grant guest permission. Guest discovery excludes custom ACP agents; direct starts, resumed routes, account resolution, provider tests and routing previews recheck policy. Guest settings cannot persist a privileged default provider or routing rule. The native command allowlist denies unlisted commands by default.

Guest chat drafts stay in the guest database. Sign-in returns to the requested destination. To copy text, select the optional offer before sign-in and then confirm the displayed member email in Chat. The offer expires after two minutes and is bound to the verified session generation. Choosing Add guest text appends only the current guest text to the new member chat draft. It preserves the original and sends nothing. Keep separate dismisses the offer. Files, provider selections and previous messages stay behind. Expired membership cannot retain integration access.

Regression coverage includes canonical IDs and rejected aliases, default versus extra account references, direct plugin starts, blocked configuration writes, zero execution/message/event side effects, member recovery and expiry. This coverage does not replace the complete native Windows/Linux, multiple-window and live-provider acceptance matrix.

---
name: ponytail-help
description: >
  Quick reference for the repo-local Ponytail levels and six Codex skills.
  Use for ponytail help or how do I use ponytail. One-shot display.
---

# Ponytail Help

Display this local reference when invoked. Do not change mode or persist anything.

## Levels

| Level | Trigger                            | Behavior                                                                       |
| ----- | ---------------------------------- | ------------------------------------------------------------------------------ |
| Lite  | `$ponytail lite`                   | Build what was asked and name the smaller option in one line.                  |
| Full  | `$ponytail full`                   | The smallest complete change, an appropriate check and clear replies. Default. |
| Ultra | `$ponytail ultra`                  | Also question parts of the request the need does not justify.                  |
| Off   | `$ponytail off` or "stop ponytail" | Stop applying Ponytail guidance for this conversation.                         |

The repo loads compact full guidance through `AGENTS.md`. Explicit user choices override it for the conversation. This installation has no lifecycle hooks, mode flag files or environment/config-based mode tracking.

## Skills

| Skill              | Purpose                                                                |
| ------------------ | ---------------------------------------------------------------------- |
| `$ponytail`        | Apply the coding guidance or select a level.                           |
| `$ponytail-review` | Review a diff for bugs, safety, scale, tests, speed and complexity.    |
| `$ponytail-audit`  | Review the whole repo or a named scope.                                |
| `$ponytail-debt`   | List deliberate `shortcut:` comments and older `ponytail:` markers.    |
| `$ponytail-gain`   | Show upstream benchmark results, never invented savings for this repo. |
| `$ponytail-help`   | Show this reference.                                                   |

These are standalone local Codex skills, so use the names above without a plugin namespace. Examples: `$ponytail-review staged`, `$ponytail-audit crates/router-core`.

## Installation and updates

Ponytail 5.3.3 is vendored under `.codex/skills/`. See `docs/ponytail.md` for the pinned source revision, update procedure and MIT license. The skills are available on the next turn after installation.

The user-global plugin, persistent mode tracking, and Claude Code's band and board are separate features and are not installed here. Graphify remains configured alongside Ponytail.

# Ponytail coding guidance

[Ponytail](https://github.com/DietrichGebert/ponytail) provides guidance for making the smallest complete change, reusing existing code, and reviewing correctness, safety and complexity.

This repository includes version **5.3.3**, pinned to upstream commit [`96608e078b2d5ea607c5c3b8b5a54d1c1fba6846`](https://github.com/DietrichGebert/ponytail/tree/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846). The six skills were installed from that revision using Codex's skill-installer helper with `.codex/skills/` as its destination. They are vendored as text files; a fresh checkout needs no install command or additional dependencies.

## Use in Codex

The compact upstream rules are merged into the Ponytail section of `AGENTS.md`, alongside Graphify. Full is the default guidance. Explicit requests such as "ponytail lite", "ponytail ultra" or "stop ponytail" change the guidance for the conversation.

The skills will be available on the next turn:

| Skill              | Purpose                                                                     |
| ------------------ | --------------------------------------------------------------------------- |
| `$ponytail`        | Apply the coding guidance; optional `lite`, `full`, `ultra` or `off`        |
| `$ponytail-review` | Review a diff; optionally specify `uncommitted`, `staged`, a branch or a PR |
| `$ponytail-audit`  | Review the whole repository or a named scope                                |
| `$ponytail-debt`   | List deliberate `shortcut:` comments                                        |
| `$ponytail-gain`   | Display upstream benchmark results, not measured savings in this repo       |
| `$ponytail-help`   | Show the local usage reference                                              |

Examples:

```text
$ponytail-review uncommitted
$ponytail-audit crates/router-core
$ponytail lite
```

This uses upstream's instruction-and-skill installation option. It does not install the user-global Codex plugin, lifecycle hooks, persistent mode flags, or Claude Code's band and board. Those plugin features are separate from the six skills. The existing Graphify hook is preserved. See [upstream installation options](https://github.com/DietrichGebert/ponytail/blob/96608e078b2d5ea607c5c3b8b5a54d1c1fba6846/INSTALL.md) for plugin installation details.

## Local adaptations and updates

The main, review, audit and debt skills are copied unchanged. `ponytail-help` describes this repo's local skill names and instruction-only mode. `ponytail-gain` links to the pinned upstream benchmark instead of a file missing from this repository. The compact rules retain upstream wording with headings adjusted to fit the existing `AGENTS.md`.

To update, review a chosen upstream revision, replace these six skill directories, refresh the Ponytail section in `AGENTS.md`, preserve the local help and benchmark-link adaptations, and update the version and commit above. Keep the [MIT license](../tools/ponytail/LICENSE) with the copied instructions. Application runtime dependencies and the desktop installer do not include Ponytail.

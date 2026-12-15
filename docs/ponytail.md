# Ponytail coding guidance

[Ponytail](https://github.com/DietrichGebert/ponytail) provides guidance for making the smallest complete change, reusing existing code, and reviewing correctness, safety and complexity.

All five workspace repositories include version **5.4.0**, pinned to upstream commit [`c01848810e995f356b91dfcf5d1d24fa8c5dda67`](https://github.com/DietrichGebert/ponytail/tree/c01848810e995f356b91dfcf5d1d24fa8c5dda67): `Omniwright`, `Omniwright-Code`, `Omniwright-UIUX`, `Omniwright-Image`, and `Omniwright-Video`. The seven skills were downloaded at that revision with Codex's skill-installer helper and copied into each repository's `.codex/skills/`. They are vendored as text files; a fresh checkout needs no install command or additional dependencies for the guidance, review, audit, debt, gain and help skills.

## Use in Codex

The compact upstream rules are merged into the Ponytail section of `AGENTS.md`, alongside Graphify. Full is the default guidance. Explicit requests such as "ponytail lite", "ponytail ultra" or "stop ponytail" change the guidance for the conversation.

The skills will be available on the next turn in the selected repository:

| Skill                  | Purpose                                                                     |
| ---------------------- | --------------------------------------------------------------------------- |
| `$ponytail`            | Apply the coding guidance; optional `lite`, `full`, `ultra` or `off`        |
| `$ponytail-review`     | Review a diff; optionally specify `uncommitted`, `staged`, a branch or a PR |
| `$ponytail-audit`      | Review the whole repository or a named scope                                |
| `$ponytail-debt`       | List deliberate `shortcut:` comments                                        |
| `$ponytail-gain`       | Display upstream benchmark results, not measured savings in this repo       |
| `$ponytail-task-to-pr` | Implement a named task in a worktree, open a PR and review it in rounds     |
| `$ponytail-help`       | Show the local usage reference                                              |

Examples:

```text
$ponytail-review uncommitted
$ponytail-audit crates/router-core
$ponytail lite
```

`$ponytail-task-to-pr` runs only when explicitly invoked. It needs a GitHub repository, Git, an authenticated `gh` CLI, and the installed review skill. It can commit, push, open PRs and post review comments; installation does not run that workflow. The skill carries `disable-model-invocation: true`. It leaves merging to the user. Its full workflow has not been exercised as part of this setup.

This uses upstream's instruction-and-skill installation option. It does not install the user-global Codex plugin, lifecycle hooks, persistent mode flags, or Claude Code's band and board. Those plugin features are separate from the seven skills. The existing Graphify hook is preserved. See [upstream installation options](https://github.com/DietrichGebert/ponytail/blob/c01848810e995f356b91dfcf5d1d24fa8c5dda67/INSTALL.md) for plugin installation details.

## Local adaptations and updates

The main, review, audit, debt and task-to-PR skills are copied unchanged. `ponytail-help` describes the local skill names and instruction-only mode. `ponytail-gain` links to the pinned upstream benchmark instead of a file missing from these repositories. The compact rules retain upstream wording with headings adjusted to fit each existing `AGENTS.md`.

To update, review a chosen upstream revision, use the skill-installer helper with `--repo DietrichGebert/ponytail --ref <commit> --path skills/ponytail skills/ponytail-review skills/ponytail-audit skills/ponytail-debt skills/ponytail-gain skills/ponytail-help skills/ponytail-task-to-pr --dest <empty-staging-directory>`, then replace the seven skill directories in all five repositories. Refresh the Ponytail section in each `AGENTS.md`, preserve the local help and benchmark-link adaptations, and update the version and commit above. Each repository keeps the [MIT license](../tools/ponytail/LICENSE) at `tools/ponytail/LICENSE`. Application runtime dependencies and the desktop installer do not include Ponytail.

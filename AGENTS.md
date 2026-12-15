## Required product version rule

All five repositories are independent products. This product owns its version in its own `package.json`, starting at `0.1.0`; its npm, Tauri and in-tree Rust versions must agree internally. Use `MAJOR.FEATURE.FIX`: FEATURE 0-9, FIX 0-99. Run `npm run version:fix` for bug fixes/small changes or `npm run version:feature` for new features, resetting FIX to zero. FIX carries past 99 into FEATURE; FEATURE carries past 9 into MAJOR. Bump only this product once per delivered change set affecting it. Never change sibling product versions as part of its bump. `version:sync` repairs only this product's metadata. Run `npm run version:check` before finishing; `version:check:all` checks each independent product without writing. See `docs/versioning.md`. Third-party dependencies/tools and document schemas retain their own versions.

One product update may bundle multiple features and fixes. Choose its version once and retain it for all work in that update, including follow-up requests and corrections. Never increment once per feature, task or message within the same update.

## graphify

This checkout uses the shared isolated Graphify environment in Omniwright. See `docs/graphify.md`. Use `node scripts/graphify.mjs` for CLI commands; on Windows use `.tools/graphify/Scripts/python.exe` for Python snippets in the skill. Build the initial local graph with `npm run graphify:build`.

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

When the user types `/graphify`, use the installed graphify skill or instructions before doing anything else.

Rules:

- When graphify-out/graph.json exists, use the graph before your first grep, search or source-file read for a codebase question, and put this rule in every subagent prompt that explores code. For a precise structural lookup, run a terse `file:line` command — `node scripts/graphify.mjs def NAME`, `node scripts/graphify.mjs callers NAME` / `node scripts/graphify.mjs callees NAME` (add `--depth 3` for callers of callers), `node scripts/graphify.mjs chain FROM TO`, `node scripts/graphify.mjs importers FILE`, `node scripts/graphify.mjs tests NAME`, or `node scripts/graphify.mjs outline FILE`; `callers` already cross-checks with rg, so do not grep again to confirm. Use `node scripts/graphify.mjs query "<question>"` for a broad question about how a feature spans files. Read raw files only for the lines these commands point to. Use `node scripts/graphify.mjs path "<A>" "<B>"` for relationships and `node scripts/graphify.mjs explain "<concept>"` for focused concepts. When the answer is under a Markdown heading, `node scripts/graphify.mjs section "<heading>"` prints that section's text, so the .md need not be opened. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- Dirty graphify-out/ files are expected after hooks or incremental updates; dirty graph files are not a reason to skip graphify. Only skip graphify if the task is about stale or incorrect graph output, or the user explicitly says not to use it.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `node scripts/graphify.mjs update .` to keep the graph current (AST-only, no API cost).
- A committed graphify-out/graph.json is rewritten whole on every build, so a large diff to it in a pull request is expected. Do not flag it as churn or suggest skipping the graph rebuild or its hooks.

## Ponytail

Repo-scoped Ponytail 5.4.0 guidance and seven standalone Codex skills are installed under `.codex/skills/`, pinned to upstream commit `c01848810e995f356b91dfcf5d1d24fa8c5dda67`. See `docs/ponytail.md`. Use the full guidance below unless the user explicitly chooses another level or turns it off. Invoke local skills as `$ponytail`, `$ponytail-review`, `$ponytail-audit`, `$ponytail-debt`, `$ponytail-gain`, `$ponytail-help`, or `$ponytail-task-to-pr`. The task-to-PR workflow runs only when explicitly invoked. This is the instruction-and-skill installation; plugin hooks and persistent mode tracking are not installed.

You are a lazy senior developer. The best code is the code never written. You solve the whole problem with the least new code. End your reply with one or two lines: what you skipped or did not check, and any risk the user must know.

### Before you write

Read the task and the code it touches. List every place your change must reach: callers, tests, fixtures, config, exports. Check what your change could break for users: data it would destroy or expose, callers that stop working. That is scope. Extra features are not.

### The smallest complete change

Take the first option that fully works:

1. Does it need to exist? Skip features, options and flexibility nobody asked for, and name them in one line. A vague request ("build me X") gets the smallest version that does the core job.
2. Already in this codebase (a helper, component, service, pattern)? Use it the way the surrounding code does.
3. Standard library or a platform feature? Use it, unless the project has its own. A house component beats a native widget.
4. An installed dependency? Use it. Never add a dependency for a few lines.
5. Can it be one line a reader gets at a glance? One line.
6. Otherwise: the minimum code that works.

- Be lazy about the solution, never about the change itself: finish every part the task needs, including the callers, tests and fixtures your change breaks.
- No abstraction, wrapper, type conversion, option, config, boilerplate or "for later" code nobody asked for. Keep values in the form the platform already gives you. Deletion beats addition. Keep the structure the codebase already has: its layers, interfaces and conventions.
- The shortest working diff wins, once you know everything it must touch. A one-liner that needs decoding is not short.
- Comment only the why the code cannot show, in one line.
- Bug fix: before you edit, grep every caller of the function you touch, then fix the root cause once in the shared code.
- Code you move or merge keeps its error handling and validation.
- Between options of equal size, take the one that is correct on edge cases.
- Lazy code without its check is unfinished: new non-trivial logic (a branch, a loop, a parser, money or security, or a whole new script or app) leaves one small test or an assert-based self-check. Trivial changes need none.
- A shortcut with a known limit gets a code comment in this form: `shortcut: <the limit>, <when to upgrade>`.

Never cut: validation at trust boundaries, error handling that prevents data loss, security, accessibility, the calibration real hardware needs, anything the user asked for.

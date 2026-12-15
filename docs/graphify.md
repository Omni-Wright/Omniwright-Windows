# Repository knowledge graph

[Graphify](https://github.com/Graphify-Labs/graphify) is a development tool for exploring the Rust backend, SolidJS frontend, tests and configuration across the five Omniwright repositories. The official package is `graphifyy`; this repo pins version 0.9.130 with SQL and Terraform support in `tools/graphify/requirements.txt`.

## Setup

Use Node.js from the normal developer setup and Python 3.11–3.14 with pip and venv available:

```powershell
npm run graphify:setup
npm run graphify:build
```

Run these commands inside any of `Omniwright`, `Omniwright-Code`, `Omniwright-UIUX`, `Omniwright-Image`, or `Omniwright-Video`. All five share the isolated Python environment at `Omniwright/.tools/graphify/`. Setup installs the project-scoped Codex skill and its references under each repository's `.codex/skills/graphify/`, and registers graph guidance in its `AGENTS.md`. It does not change your user-level Codex configuration or system PATH. Set `GRAPHIFY_SETUP_PYTHON` to a Python executable path before setup if necessary. Use Python 3.11.5 or newer within the supported range.

On Windows, setup restores the installed reference folder's inherited repository permissions because upstream stages it in a private temporary directory. This lets sandboxed agents read the skill references.

Each repository has its own `graphify-out/` directory. Queries and updates use the repository where you run the npm command; for a question spanning repositories, query each relevant graph. From the workspace root, use `npm --prefix Omniwright-UIUX run graphify:build`, for example.

To repair a damaged environment without reinstalling the skill or rewriting project instructions, run `npm run graphify:setup -- --repair`. Setup verifies the environment configuration and interpreter, restores missing packages, and checks the SQL and Terraform parsers and dependency consistency.

The build uses local AST extraction (`--code-only`) with Cargo dependency extraction and at most four parser workers. It does not use an LLM or require an API key. Documents, PDFs, images and video are excluded from semantic extraction. Code comments and supported configuration may still appear through structural parsing. `.graphifyignore` excludes dependencies, generated bindings, build output, audit artifacts and installed skills.

## Use

```powershell
npm run graphify -- query "How does chat compaction work?" --budget 1500
npm run graphify -- explain "Chat"
npm run graphify -- path "Chat" "chat.tsx"
npm run graphify:update
Start-Process .\graphify-out\graph.html
```

Names in `explain` and `path` must match graph nodes; an ambiguous name returns candidate IDs. Query results locate source for further inspection and distinguish extracted relationships from inferred ones.

`graphify-out/` contains `graph.json`, `GRAPH_REPORT.md`, `graph.html` and local caches. These generated files are ignored by Git; each checkout builds its own graph. Run `graphify:update` after source changes. To repeat a complete source scan, use `npm run graphify:build -- --force`.

In a new Codex session, invoke `$graphify` to use the installed skill. Use `npm run graphify -- <command>` wherever upstream instructions show the bare `graphify` command. The equivalent wrapper is `node scripts/graphify.mjs` inside Omniwright, or `node ../Omniwright/scripts/graphify.mjs --repo .` inside a sibling repository. For upstream Python snippets use `Omniwright/.tools/graphify/Scripts/python.exe` with a path relative to your current repository; Bash examples need adaptation to PowerShell. The ordinary CLI build and query commands above work without a session reload or parallel agent extraction.

`AGENTS.md` supplies the graph guidance. Setup adapts any existing Codex `graphify hook-check` commands to the local wrapper. No Git hooks or background watcher are installed. Graphify remains a developer tool and is not included in the desktop installer.

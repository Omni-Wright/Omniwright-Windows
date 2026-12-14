# Repository knowledge graph

[Graphify](https://github.com/Graphify-Labs/graphify) is a development tool for exploring the Rust backend, SolidJS frontend, tests and configuration. The official package is `graphifyy`; this repo pins version 0.9.112 in `tools/graphify/requirements.txt`.

## Setup

Use Node.js from the normal developer setup and Python 3.11–3.14 with pip and venv available:

```powershell
npm run graphify:setup
npm run graphify:build
```

Setup creates an isolated Python environment under `.tools/graphify/`, installs the project-scoped Codex skill under `.codex/skills/graphify/`, and registers graph guidance in `AGENTS.md` and `.codex/hooks.json`. It does not change your user-level Codex configuration or system PATH. Set `GRAPHIFY_SETUP_PYTHON` to a Python executable path before setup if necessary.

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

In a new Codex session, invoke `$graphify` to use the installed skill. On Windows, use `node scripts/graphify.mjs` wherever upstream instructions show the bare `graphify` command. For upstream Python snippets use `.tools/graphify/Scripts/python.exe`; Bash examples need adaptation to PowerShell. The ordinary CLI build and query commands above work without a session reload or parallel agent extraction.

The Codex PreToolUse hook is intentionally a no-op in this Graphify version; `AGENTS.md` supplies the graph guidance. No Git hooks or background watcher are installed. Graphify remains a developer tool and is not included in the desktop installer.

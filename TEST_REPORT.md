# Prompt Router 1.7.4 - cleanup verification

Checked on Windows x64 on 23 November 2026.

The second cleanup removes 40 additional obsolete tracked files and about 10,000 net lines across source, scripts, dependencies and notices. The legacy database schema was moved to fixtures/legacy-schema.sql.

Removed:

- The unmounted Desktop control screen, its native service and IPC handlers.
- The retired design command executor, boolean/variant helpers, unused frontend editing/parsing helpers and old prompt guide.
- Unused native HTTP/SSE and Credential Manager modules, the geo dependency and unused Windows credential API features.
- 29 historical, duplicate or one-off verification scripts and their old outputs.
- Old audit backups, clone folders, download archives, unused LLVM/media tools, runtime-download caches, WebView test profiles, logs and PID files.

The existing project validator, normalizer, database migrations, legacy design importer, provider isolation and active tests remain. Tests that only exercised removed implementations were retired; saved-project validation, malformed archives, legacy vector import and Code proposal boundaries remain covered. The repo retains 27 current build and verification scripts. Required fonts, icons, licenses and upstream attribution are preserved.

Passed:

- TypeScript checking, including noUnusedLocals and noUnusedParameters.
- All 158 frontend tests in 28 files.
- Native workspace tests: 184 passed, 3 explicitly ignored.
- Rust formatting checks and SQLite migration, FTS, foreign key and integrity checks.
- Production frontend build and bundled branding/license verification.
- Browser chat controls and responsive light/dark layouts.
- Code editor/agent views at four widths, manual drafts, active generation, reviewed proposals and explicit Apply.
- Workspace file editing, reviewed writes, legacy design migration and the retired Desktop redirect.
- The actual compiled Rust design editor: manual editing, synthetic agent batches, undo/redo, stale revisions, save recovery and reopening.
- All 30 remaining UI/entry modules are reachable and relative imports resolve.
- The native dev window is open and responding.

Verification screenshots and temporary outputs were removed after checking them. Current dependencies, toolchains, production assets and active build outputs remain in their ignored development directories. The local graph was refreshed with the AST-only updater.

The ignored native tests require live provider allowance or an optional cached official archive. No paid inference, installer build or installation was performed. App data and provider account profiles were outside the cleanup targets. Pre-existing inaccessible agent-skill reference files were not modified.

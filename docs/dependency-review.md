# Dependency review - 13 November 2026

Both lockfiles are retained: `package-lock.json` for the UI and the workspace `Cargo.lock` for Rust. Build outputs and local development toolchains are ignored and are not bundled with the app.

`npm audit` reported zero known vulnerabilities after the Solid migration. `cargo deny check` checks the Windows x64 graph with all app features, including the optional signed updater. Source registries and licenses are restricted; duplicate versions remain warnings.

The Windows check has one explicit maintenance-advisory exception: `RUSTSEC-2025-0141`, bincode 1.3.3 through Syntect 5.3. Syntect uses it to read compiled-in syntax/theme dumps. The application does not load external binary syntax or theme files. No fixed compatible upstream release is available. The exception and reason are in `deny.toml`; it must be revisited with Syntect upgrades. It is not a claim that the dependency is maintained.

The full-lockfile `cargo audit` report still lists six warnings. Five are maintenance warnings: bincode, proc-macro-error, zbus_names, zvariant, and zvariant_derive. The sixth, `RUSTSEC-2024-0429`, concerns glib 0.18.5 iterator soundness. The GTK/D-Bus crates are in Tauri's non-Windows dependency branches and are excluded from the supported Windows target check. A strict full-lockfile audit with `--deny warnings` fails; these warnings have not been silently suppressed. Cross-platform release work must resolve and re-review those branches.

Syntect's unnecessary YAML, plist, and HTML loading features were removed. This drops yaml-rust and reduces the enabled parser surface. No vendor AI SDK, embedding runtime, ONNX runtime, Monaco, Node runtime, or Chromium distribution is bundled.

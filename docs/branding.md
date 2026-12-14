# Omniwright branding

Omniwright is the product name. The supplied originals in `LOGO/` are the source
of the OW monogram and wordmark. `scripts/prepare-brand.ps1` crops transparent
padding into `public/brand/` without redrawing the artwork. The black artwork
is inverted for dark surfaces. The clean white monogram on black supplies the
Windows application, taskbar, tray and installer icons through Tauri's icon CLI.

The app shell, loading screen, settings, window title, tray, installer, provider
client identity and exported document producer text use Omniwright. Code retains
the requested OpenChamber layout and palettes. Required third-party authorship
and license records are preserved.

The Windows executable is `omniwright.exe`; the npm and desktop Cargo packages
are `omniwright-desktop`. Existing internal crate names do not affect the product
name. `com.promptrouter.desktop` remains the application identifier so upgrades
reuse the installed product registration, WebView storage, database, accounts,
provider profiles and downloaded runtimes. No user files or credentials are moved.
`src-tauri/windows/installer.nsi` pins Tauri CLI 2.12.4's installer template and
retains the former uninstall/install-location registry keys. It checks for the
old executable before replacement and migrates shortcuts only when their target
belongs to that installation. Visible installer and uninstall entries use Omniwright.
Existing storage keys, application-tool JSON envelopes and editable document
metadata remain compatible. Both brands' historical design instruction markers
are recognized when rendering saved chats and building model context.

New release configuration uses `OMNIWRIGHT_*` environment variables. Existing
`PROMPT_ROUTER_*` release variables, profile names, Codex overrides and ACP
configuration remain accepted for compatibility. Native auth bridge variables
remain private implementation details.

Run `node scripts/verify-product-branding.mjs` for identity and asset checks,
and `node scripts/verify-openchamber-look.mjs` for browser layout checks.
The latter uses synthetic IPC and does not establish live provider behavior.

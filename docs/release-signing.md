Signing is not configured on this laptop. The normal local installer is unsigned and the updater feature is disabled. No update server is contacted in that build.

Omniwright uses `OMNIWRIGHT_*` configuration below. Existing `PROMPT_ROUTER_*`
names remain accepted so current signing setups keep working.

For a signed release, configure these environment variables in a protected release environment:

- `OMNIWRIGHT_CERT_THUMBPRINT`: Windows certificate-store SHA-1 thumbprint for an installed code-signing certificate with access to its private key.
- `TAURI_SIGNING_PRIVATE_KEY`: protected Tauri updater key file reference. Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if needed.
- `OMNIWRIGHT_UPDATER_PUBLIC_KEY_FILE`: path to the matching public-key file.
- `OMNIWRIGHT_UPDATER_ENDPOINT`: HTTPS update-manifest URL, including Tauri placeholders if needed.
- `OMNIWRIGHT_TIMESTAMP_URL`: HTTPS RFC 3161 timestamp service from the signing provider.

Run `npm run desktop:build:signed`. The script creates a temporary configuration, enables the optional updater, and asks Tauri to sign the executable, installer, and updater artifact. It fails if required configuration is absent. It does not create certificates, buy services, upload artifacts, or print signing keys. The final signatures and a staged update still need verification with the real signing setup.

The public key and endpoint are compiled into the signed app. Update checks are explicit commands. Installation requires a separately confirmed version, waits for chat execution to finish, verifies Tauri's update signature, then restarts. The app does not grant direct WebView access to the updater plugin. Settings exposes these controls only when the signed-updater feature is configured.

Reference: https://v2.tauri.app/plugin/updater/ and https://tauri.app/distribute/sign/windows/.

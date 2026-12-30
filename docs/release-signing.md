# Windows release trust

The release workflow selects `unsigned` by default. It checks both architectures for unsigned binaries and installers, verifies the installer hashes before execution and checks installed payloads, native tests, cleanup and R2 readback. The manifest records `authenticode: unsigned` and `updater: disabled`. Settings can check the public catalog. Users download updates manually and Windows SmartScreen may show a warning.

Set the protected `OMNIWRIGHT_WINDOWS_RELEASE` variable to `signed` to require signing. Missing credentials or verification failures then stop the release. The workflow never retries a failed signed build as unsigned.

In signed mode the release job runs `scripts/build-signed.mjs --prepared` for x64 and repeats it with `--arm64`. Each architecture produces a loose `omniwright.exe`, an NSIS installer in `bundle/nsis` and its detached updater signature. The installed binary is a separate verification target because NSIS packaging changes the bundle marker.

`publish-modules.mjs --verify-windows` verifies the publisher, timestamp and detached signatures and records the six file digests before installation. The disposable test user receives the public publisher policy through the existing QA pipe and rechecks each installer and installed binary. The x64 runner does not execute the ARM64 application. Preserve the installed payload hash check. A mismatch blocks promotion until the signed payload is independently reconciled. Staging and promotion require the same tested bytes and a compatible registry validator. No real signed build, update or rollback has been qualified.

Omniwright uses `OMNIWRIGHT_*` configuration below. Existing `PROMPT_ROUTER_*`
names remain accepted so current signing setups keep working.

For a signed release, configure these environment variables in a protected release environment:

- `OMNIWRIGHT_CERT_THUMBPRINT`: Windows certificate-store SHA-1 thumbprint for an installed code-signing certificate with access to its private key.
- `OMNIWRIGHT_PUBLISHER_SUBJECT`: approved exact certificate subject, checked independently of the thumbprint.
- `TAURI_SIGNING_PRIVATE_KEY`: protected Tauri updater key file reference. Set `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` if needed.
- `OMNIWRIGHT_UPDATER_PUBLIC_KEY_FILE`: path to the matching public-key file.
- `OMNIWRIGHT_UPDATER_ENDPOINT`: HTTPS update-manifest URL, including Tauri placeholders if needed.
- `OMNIWRIGHT_TIMESTAMP_URL`: HTTPS RFC 3161 timestamp service from the signing provider.

Run `npm run desktop:build:signed`. The script creates a temporary configuration, enables the optional updater, and asks Tauri to sign the executable, installer, and updater artifact. It fails if required configuration is absent. It does not create certificates, buy services, upload artifacts, or print signing keys. The final signatures and a staged update still need verification with the real signing setup.

The public key and endpoint are compiled into the signed app. Update checks are explicit commands. Installation requires a separately confirmed version, waits for chat execution to finish, verifies Tauri's update signature, then restarts. The app does not grant direct WebView access to the updater plugin. Settings exposes these controls only when the signed-updater feature is configured.

Reference: https://v2.tauri.app/plugin/updater/ and https://tauri.app/distribute/sign/windows/.

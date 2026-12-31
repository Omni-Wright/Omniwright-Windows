# Windows release trust

## When Windows blocks setup

Smart App Control can block an unsigned installer before setup runs. Choose **Okay** and keep protection enabled. Microsoft offers [no per-app exception](https://support.microsoft.com/en-us/windows/security/threat-malware-protection/smart-app-control-frequently-asked-questions). A checksum can confirm a matching download but cannot prove the publisher's identity. Changing architecture, running as administrator or downloading the same installer again cannot supply that identity. A SmartScreen reputation warning is a separate message. If a trusted build is blocked, record the version, architecture and exact message. Contact IT for managed devices.

## Microsoft Store distribution

Microsoft [signs MSIX submissions after certification](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options). An EXE listing still needs a trusted publisher signature. An unsigned local MSIX is a packaging test only. Never offer it as a public download.

Use the Windows SDK and a trusted 7-Zip installation. Place both official installers with their original filenames in one directory. For offline testing, save the corresponding `/api/v1/releases/windows/{version}` response there as `release.json`. Run from the Windows repository.

```powershell
./scripts/package-store.ps1 -TestOnly -ReleaseDirectory $downloads -SevenZip $sevenZipExe
```

This test uses a separate identity. It checks the catalog, installer sizes and hashes, executable versions and machine types, provider metadata and notices. It extracts application files without running either installer. The Windows SDK packs and unpacks the bundle and the script verifies both executable hashes and manifest identities again. The report and unsigned bundle are under `artifacts/store/TEST-ONLY-*`. This does not test installation or Windows trust.

For submission, reserve Omniwright in [Partner Center](https://learn.microsoft.com/en-us/windows/apps/publish/store-readiness-checklist). Use all three public values from **Product identity**. The script fetches the release record for the version in this checkout's package.json. Use a published build containing the Store update guard.

```powershell
./scripts/package-store.ps1 -ReleaseDirectory $downloads -SevenZip $sevenZipExe -IdentityName $packageName -Publisher $publisher -PublisherDisplayName $publisherDisplayName
```

The [Store version](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msix/app-package-requirements) uses the product major plus one, the same feature and fix, and revision zero. For example, 0.7.0 maps to 1.7.0.0. The product version stays 0.7.0. The package needs `runFullTrust` for the desktop executable. Review the Store requirements and explain this capability during submission. Submit the `SUBMISSION` bundle through Partner Center. No script uploads it.

Before making the listing public, test a private Store flight on x64 and ARM64 with Smart App Control enabled. Cover WebView2 availability, first launch, provider downloads, existing desktop data, Store upgrade and removal. The provider catalog currently uses x64 tools on both architectures. The Store package excludes the NSIS uninstaller and WebView2 bootstrapper. Back up user data before testing migration or removal. Settings routes packaged users to Store updates.

## Direct Windows downloads

The release workflow selects `unsigned` by default. It checks both architectures for unsigned binaries and installers, verifies the installer hashes before execution and checks installed payloads, native tests, cleanup and R2 readback. The manifest records `authenticode: unsigned` and `updater: disabled`. Settings can check the public catalog. Users download updates manually. This mode cannot guarantee installation with Smart App Control enabled.

Set the protected `OMNIWRIGHT_WINDOWS_RELEASE` variable to `signed` to require signing. Missing credentials or verification failures then stop the release. The workflow never retries a failed signed build as unsigned.

In signed mode the release job runs `scripts/build-signed.mjs --prepared` for x64 and repeats it with `--arm64`. The NSIS template captures `omniwright.exe.nsis.exe` while the signed application still has the NSIS marker. [Tauri restores the loose build after packaging](https://github.com/tauri-apps/tauri/blob/tauri-cli-v2.12.4/crates/tauri-bundler/src/bundle.rs). The release uses the captured bytes for the executable, along with the installer and detached updater signature. The signing command covers both the custom uninstall launcher and the NSIS engine.

`publish-modules.mjs --verify-windows` verifies the publisher, timestamp and detached signatures and records the six file digests before installation. The disposable test user checks each installer, the installed application and both uninstall programs. Signed installations must match the captured hash exactly. Unsigned installations use the predicted marker change. The x64 runner does not execute the ARM64 application. Staging and promotion require the same tested bytes and matching trust evidence. A real signed build, update and rollback still need qualification.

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

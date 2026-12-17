# Optional desktop plugins and R2 releases

Open **Settings → Plugins** to install or remove Code, UI/UX, Images and Video. Save your work and use **Restart desktop** to activate changes. Restart checks the existing Chat/Code/Design draft and activity guards. Closing to the tray is not a full restart.

The modules use the current native harness, accounts, models, orchestrators, LAN room, tools, database and permissions. Code's native Rust implementation stays compiled into that harness; its optional workbench calls the existing native commands in the same window. UI/UX, Image and Video packs contain the existing editor resources and WASM binaries. Shared frontend adapters stay in the host so Image-only and Video-only installations do not require a UI/UX engine download. No additional application, local server, sidecar, database or arbitrary Rust DLL is installed.

## Compatibility and safety

Each executable contains an exact catalog: independent module versions, a harness fingerprint, archive SHA-256/length and each allowed file's SHA-256/length. Downloads use:

```
https://omniwright.in/modules/<target>/<harness-fingerprint>/<module>-<product-version>.tar.gz
```

A missing host alias triggers a request for the same product and version under /modules/downloads. The host checks the same compiled archive and per-file fingerprints on both paths. Interrupted transfers can resume twice in the current operation using a validated byte range. Cancellation discards the temporary file.

The base catalog is compiled into the executable. Downloads use HTTPS without redirects. Wrong, corrupt or incomplete archives, unknown files, duplicate files, links and escaped paths are rejected. Assets are staged and verified before activation; failed replacements restore the old directory. Concurrent operations are rejected and downloads can be cancelled. Progress is limited to ten updates per second.

Installed assets load from disk through the existing Tauri origin, preserving native IPC. Fixed editor URLs revalidate against the active catalog fingerprint so an update cannot reuse an older engine from the WebView cache. No remote script or iframe origin is introduced. Missing modules show a Plugins link; loading failures have local error boundaries. Removal waits for a full restart, keeps saved work and removes only plugin assets. Failed disabled-file cleanup does not prevent the base desktop from opening.

## Compatible first-party updates

Choose Check for updates on an installed optional editor. The desktop fetches an API 1 descriptor from the official HTTPS distribution service. The service cross-checks the promoted version receipt, object metadata and matching portable catalog. The desktop accepts a newer version with the same major version and exactly the same set of asset paths. It rejects any additional paths. Content changes to files at those paths can ship without rebuilding the host. The publisher must retain support for the existing native bridge.

Choosing Install approves the displayed release. The native installer checks the release again against the approved digest, verifies all archive bytes and files, then atomically selects a separate directory. The running process keeps its current assets. On restart the host checks the exact version against the official service and rehashes the files. Unreachable service, missing receipt or damaged files cause fallback to the base version. Restore returns to that original version. Removal clears overrides on restart. A change to native integrations, asset paths or the compatibility contract requires a host release. The current trust boundary is HTTPS and the protected publication channel. No publisher signature is implied.

### Withdraw a release

In the omniwright-modules Worker configuration, append the affected ID and version to REVOKED_RELEASES as a comma-separated list (for example, code@0.3.1,image@0.3.2). Keep the existing entries when redeploying. Confirm that the exact descriptor, public download and host aliases are denied and that discovery omits the withdrawn version. Verify a known good release separately. Retain the version receipt for investigation. Remove an entry only after reviewing its original artifact and resolving the incident.

Withdrawal prevents fresh downloads through this Worker and selection of an override at the next restart. An active session can still have loaded assets. Revoking a compiled base also requires a patched desktop and replacement of already installed assets.

## Build locally

Editor HTML styles are emitted as verified local CSS files during packaging. This preserves Tauri's CSP nonce rules when an installed page is served from disk, rather than relying on inline styles that the native policy would reject. The release smoke test opens every editor and checks bounded canvas dimensions.

Normal `npm run build` and the manual Windows verification workflow keep all modules included, preserving current installations and checks. Included modules can be disabled and enabled offline. Build the smaller optional distribution with PowerShell:

```powershell
$env:OMNIWRIGHT_OPTIONAL_MODULES = '1'
npm run desktop:build
```

The build compiles actual sibling sources/engines, checks branding, creates four archives under `artifacts/module-packs`, writes the catalog used by Rust, and removes optional assets from the embedded frontend. Run the build pipeline rather than packing an already stripped `dist` twice. Remove the environment variable for the normal bundled build. Keep the five source checkouts beside each other.

`artifacts/module-packs/catalog.json` describes the complete payload. `src-tauri/resources/module-catalog.json` is generated and ignored by Git; never hand-edit it or build a release with an old catalog. Release compilation requires a generated catalog. Code packs include the host's third-party notices/license files; engine packs retain their engine notices.

## Repository CI/CD

Each product releases from main on push or manual dispatch. The four plugin workflows build portable assets on Ubuntu. The Windows repository supplies shared build tooling. Run `node scripts/module-workflows.mjs --write` to regenerate the four workflows. See [runner setup](ci-runners.md) and [SDK](../sdk/README.md).

Each host pins plugin commits in repositories.lock.json. Promote a plugin after its portable build completes. Both hosts retrieve the same verified archives from builds/portable. Code imports the versioned host bridge through a fixed entry point. The host verifies every archive and extracted file against its catalog, then republishes the original bytes under its existing platform download path. Only native desktop jobs produce installers. Checkout each host as Omniwright beside its four sibling repositories when building in isolation.

Each module saves one binary archive, catalog, checksums and build identity. Desktop releases save all four archives and add the desktop and checks directories.

```text
builds/<target>/<repository>/<version>/<source-commit>/<run-id>-<attempt>/
  packs/<module>-<independent-version>.tar.gz
  desktop/omniwright.exe or desktop/omniwright
  desktop/installer.exe or desktop/installer.deb
  checks/native.json
  catalog.json
  SHA256SUMS.txt
  build.json
```

Plugin builds use portable. Desktop builds use windows-x64 or linux-x64. Each product supplies releases/<version>.md with a product and version heading followed by detailed changes. The immutable build.json records the UTC creation time, OS, architecture, release notes, components and the product version, source repository/ref/commit, exact host commit, run identity, harness fingerprint and file lengths/hashes. Uploads use create-only writes. Every upload is checked using R2 object length and SHA-256 metadata; `build.json` is written last, so an interrupted run has no completion manifest. Rerunning identical objects is safe. The public Worker serves only modules/<target>/<harness>/<archive>. Historical Windows objects stay at their previous keys.

One-time configuration in **each of the six repositories**:

| Setting                                                                      | Location                                                | Purpose                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------- |
| `CI_APP_ID`                                                                  | Repository or selected-repository organization variable | GitHub App used for private source checkout             |
| `CI_APP_PRIVATE_KEY`                                                         | Repository or selected-repository organization secret   | Private key of the read-only checkout App               |
| `OMNIWRIGHT_HOST_REF`                                                        | Optional feature repository variable                    | Host commit override; defaults to `main`, resolved once |
| `CODE_DEPLOY_KEY`, `UIUX_DEPLOY_KEY`, `IMAGE_DEPLOY_KEY`, `VIDEO_DEPLOY_KEY` | Repository secrets                                      | Read-only sibling checkouts                             |
| `R2_ACCOUNT_ID`                                                              | Optional `r2-release` environment variable              | Defaults to the confirmed Cloudflare account            |
| `R2_BUCKET`                                                                  | Optional `r2-release` environment variable              | Defaults to `omniwright-modules`                        |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`                                   | `r2-release` environment secrets                        | Object read/write key scoped to that bucket             |

Create a private GitHub App named **Omniwright CI Checkout**, owned by `Omni-Wright`, with **Contents: Read-only** and the required **Metadata: Read-only** permission. Disable webhooks; no callback or user authorization is needed. Install it only on `Omniwright-Windows`, `Omniwright-Code`, `Omniwright-UIUX`, `Omniwright-Image` and `Omniwright-Video`. Store its numeric ID as `CI_APP_ID` and its PEM private key as `CI_APP_PRIVATE_KEY`, available only to the six release workflows. Each job mints a short-lived token restricted to those repositories and Contents read access, and revokes it afterward. This avoids a personal access token and works when deploy-key creation is disabled. Existing read-only deploy keys remain a fallback when no App is configured.

Create the `r2-release` environment and add its two R2 secrets using a key scoped to object read/write on `omniwright-modules`. Allow main in the environment. Leave required reviewers disabled if publishing should run without a manual approval. The workflows check these secrets explicitly and fail instead of reporting a skipped upload as success. The desktop fetch step uses the same environment secrets. Keep credentials out of archives. Keep archives available while any supported desktop catalog references them.

Use the same pinned sources and rerun a failed publish to recover an interrupted upload.

## Cloudflare configuration

The private Standard-class bucket `omniwright-modules` was created with explicit approval in the signed-in account `45077f9e2f021d9b2e3335096b3fe5fc` (Asia Pacific). Public bucket access remains disabled. Use that account ID and bucket for `R2_ACCOUNT_ID` and `R2_BUCKET`; generate a bucket-scoped S3 key and configure the GitHub settings above. No credentials are stored in this repository.

`deploy/modules/wrangler.jsonc` binds that bucket to a Worker routed only at **`omniwright.in/modules/*`**, preserving the rest of your website. Change `bucket_name` if necessary. Deploy from an authenticated Cloudflare session:

```powershell
npx wrangler@4 deploy --config deploy/modules/wrangler.jsonc
```

The route needs an active, proxied Cloudflare zone/DNS record for `omniwright.in`. The Worker serves only GET/HEAD requests for immutable module keys, does not cache missing-object failures, and exposes no listing/upload endpoint. The bucket stays private behind it. Uploads use the [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/); native downloads need no credentials or browser CORS access.

Verify remote access and a complete download for each new release. See [verification evidence](desktop-plugin-checks.md) for local results and deployment limits.

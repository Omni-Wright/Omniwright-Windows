# Optional desktop plugins and R2 releases

Open **Settings → Plugins** to install or remove Code, UI/UX, Images and Video. Save your work and use **Restart desktop** to activate changes. Restart checks the existing Chat/Code/Design draft and activity guards. Closing to the tray is not a full restart.

The modules use the current native harness, accounts, models, orchestrators, LAN room, tools, database and permissions. Code's native Rust implementation stays compiled into that harness; its optional workbench calls the existing native commands in the same window. UI/UX, Image and Video packs contain the existing editor resources and WASM binaries. Shared frontend adapters stay in the host so Image-only and Video-only installations do not require a UI/UX engine download. No additional application, local server, sidecar, database or arbitrary Rust DLL is installed.

## Compatibility and safety

Each executable contains an exact catalog: independent module versions, a harness fingerprint, archive SHA-256/length and each allowed file's SHA-256/length. Downloads use:

```
https://omniwright.in/modules/windows-x64/<harness-fingerprint>/<module>-<product-version>.tar.gz
```

The catalog is compiled into the executable rather than fetched from a mutable remote index. Downloads use HTTPS without redirects. Wrong, corrupt or incomplete archives, unknown files, duplicate files, links and escaped paths are rejected. Assets are staged and verified before activation; failed replacements restore the old directory. Concurrent operations are rejected and downloads can be cancelled. Progress is limited to ten updates per second.

Installed assets load from disk through the existing Tauri origin, preserving native IPC. Fixed editor URLs revalidate against the compiled file fingerprint so an update cannot reuse an older engine from the WebView cache. No remote script or iframe origin is introduced. Missing modules show a Plugins link; loading failures have local error boundaries. Removal waits for a full restart, keeps saved work and removes only plugin assets. Failed disabled-file cleanup does not prevent the base desktop from opening.

This is a first-party distribution mechanism. Modules requiring changed host behavior need a matching desktop catalog; they cannot silently replace an older harness or become arbitrary third-party plugins.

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

Each feature repo owns a complete `.github/workflows/module.yml` with an Azure Windows build job and an Azure Windows R2 publish job. They do not invoke a private workflow from another repository. The host uses `plugins-release.yml` and its local reusable `module-ci.yml`. Keep their build steps consistent by editing the host template and running `node scripts/module-workflows.mjs --write`; `npm run modules:test` checks for drift.

The repositories live in the `Omni-Wright` organization; the desktop host is `Omniwright-Windows` on GitHub and keeps its local `Omniwright` directory. The selected feature uses the actual pushed/PR commit. The host uses `OMNIWRIGHT_HOST_REF` when set, or resolves `main` once and records the exact commit for both jobs. Other features use `repositories.lock.json`. A publish job checks out the exact host commit used by its build, even if `main` advances while it is running.

All five run common version, repository, TypeScript, frontend, schema, formatting and pack checks against the shared source graph. Each feature prepares only its own binary pack and runs its product checks. Only the desktop release builds the installer and exercises all four installed modules together. Main pushes, matching version tags and main dispatches publish after checks pass. Pull requests never publish.

Promote a module by updating its commit in `repositories.lock.json` after the corresponding main build has published. Desktop CI retrieves the newest complete main run for each pin. It checks repository, commit, version, archive, files and hashes before packaging. The Code chunk must match the desktop Vite graph. If the graph changes, publish a compatible Code build before promoting it. A missing or damaged input fails the build.

Each module saves one binary archive, catalog, checksums and build identity. Desktop releases save all four archives and add the desktop and checks directories.

```text
builds/<repository>/<source-commit>/<run-id>-<attempt>/windows-x64/
  packs/<module>-<independent-version>.tar.gz
  desktop/omniwright.exe
  desktop/installer.exe
  checks/native.json
  catalog.json
  SHA256SUMS.txt
  build.json
```

`build.json` records the product version, source repository/ref/commit, exact host commit, run identity, harness fingerprint and file lengths/hashes. Uploads use create-only writes. Every upload is checked using R2 object length and SHA-256 metadata; `build.json` is written last, so an interrupted run has no completion manifest. Rerunning identical objects is safe; different bytes at an existing key fail. The Actions job summary records the R2 path. GitHub retains another copy of the tested payload for 30 days; R2 objects have no workflow expiry or delete step.

The pack is also uploaded to its immutable `modules/windows-x64/<harness>/<archive>` download key. The host's **Optional desktop distribution** saves all four packs and the base installer. A feature build saves only that feature's pack plus the matching harness binaries; it does not replace an older desktop catalog. Promote tested feature commits through `repositories.lock.json`, then build the host for a complete downloadable set. Versions remain independent: this update keeps host `0.2.0` and siblings `0.1.0`.

One-time configuration in **each of the five repositories**:

| Setting                                                                      | Location                                                | Purpose                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------- |
| `CI_APP_ID`                                                                  | Repository or selected-repository organization variable | GitHub App used for private source checkout             |
| `CI_APP_PRIVATE_KEY`                                                         | Repository or selected-repository organization secret   | Private key of the read-only checkout App               |
| `OMNIWRIGHT_HOST_REF`                                                        | Optional feature repository variable                    | Host commit override; defaults to `main`, resolved once |
| `HOST_DEPLOY_KEY`                                                            | Repository secret                                       | Read-only private host checkout                         |
| `CODE_DEPLOY_KEY`, `UIUX_DEPLOY_KEY`, `IMAGE_DEPLOY_KEY`, `VIDEO_DEPLOY_KEY` | Repository secrets                                      | Read-only sibling checkouts                             |
| `R2_ACCOUNT_ID`                                                              | Optional `r2-release` environment variable              | Defaults to the confirmed Cloudflare account            |
| `R2_BUCKET`                                                                  | Optional `r2-release` environment variable              | Defaults to `omniwright-modules`                        |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`                                   | `r2-release` environment secrets                        | Object read/write key scoped to that bucket             |

Create a private GitHub App named **Omniwright CI Checkout**, owned by `Omni-Wright`, with **Contents: Read-only** and the required **Metadata: Read-only** permission. Disable webhooks; no callback or user authorization is needed. Install it only on `Omniwright-Windows`, `Omniwright-Code`, `Omniwright-UIUX`, `Omniwright-Image` and `Omniwright-Video`. Store its numeric ID as `CI_APP_ID` and its PEM private key as `CI_APP_PRIVATE_KEY`, available only to those five repositories. Each job mints a short-lived token restricted to those repositories and Contents read access, and revokes it afterward. This avoids a personal access token and works when deploy-key creation is disabled. Existing read-only deploy keys remain a fallback when no App is configured.

Create the `r2-release` environment and add its two R2 secrets using a key scoped to object read/write on `omniwright-modules`. Restrict the environment to the default branch and release tags. Leave required reviewers disabled if publishing should run without a manual approval. The workflows check these secrets explicitly and fail instead of reporting a skipped upload as success. The desktop fetch step also needs repository R2 secrets. Keep credentials out of archives. Keep archives available while any supported desktop catalog references them.

Use the same pinned sources and rerun a failed publish to recover an interrupted upload.

## Cloudflare configuration

The private Standard-class bucket `omniwright-modules` was created with explicit approval in the signed-in account `45077f9e2f021d9b2e3335096b3fe5fc` (Asia Pacific). Public bucket access remains disabled. Use that account ID and bucket for `R2_ACCOUNT_ID` and `R2_BUCKET`; generate a bucket-scoped S3 key and configure the GitHub settings above. No credentials are stored in this repository.

`deploy/modules/wrangler.jsonc` binds that bucket to a Worker routed only at **`omniwright.in/modules/*`**, preserving the rest of your website. Change `bucket_name` if necessary. Deploy from an authenticated Cloudflare session:

```powershell
npx wrangler@4 deploy --config deploy/modules/wrangler.jsonc
```

The route needs an active, proxied Cloudflare zone/DNS record for `omniwright.in`. The Worker serves only GET/HEAD requests for immutable module keys, does not cache missing-object failures, and exposes no listing/upload endpoint. The bucket stays private behind it. Uploads use the [R2 S3 API](https://developers.cloudflare.com/r2/api/s3/api/); native downloads need no credentials or browser CORS access.

The bucket exists; the Worker route, GitHub secrets and remote workflow activation still need completion. See [verification evidence](desktop-plugin-checks.md) for local results and deployment limits.

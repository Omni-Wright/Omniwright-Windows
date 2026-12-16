# Two native hosts and four portable plugins

Check out the active host as Omniwright alongside its four plugin repositories. The Windows and Linux repositories have independent histories and versions. Each folder has its own Git history, remote, source, tests and package manifest.

```
Omniwright-Multi/
  Omniwright/  (Omniwright-Windows or Omniwright-Linux)
  Omniwright-Code/
  Omniwright-UIUX/
  Omniwright-Image/
  Omniwright-Video/
```

Omniwright owns Chat, Settings, accounts, providers, storage, shared AI orchestration and the desktop release. Code owns the workbench frontend, developer tools and native Code implementations. UIUX owns the design studio frontend and customized design engine. Image owns its frontend and the customized image, vector, pixel and format engines. Video owns its frontend, full customized FilmCraft engine and web integration.

Edit source directly in its repository. There are no Git submodules, nested feature checkouts, source mirrors or source synchronization commands. TypeScript aliases and Rust source paths resolve sibling source at build time. This remains one application with a coordinated build and shared host services. Source dependencies between repositories are intentional. The design engine uses the image repository's shared format libraries.

The host owns the app-wide LAN room, encrypted transport, file transfers and snapshot imports (`src/ui/lan.tsx`, `src/ui/lan-sharing.tsx`, `src-tauri/src/lan.rs`, `src-tauri/src/lan_shares.rs`). Code contributes its project selection and source review adapter; editor snapshots use the host's validated design storage. Opening another workspace keeps the same room connected. See [local collaboration](local-network.md).

## Set up a checkout

Clone all five private repositories into the sibling folders shown above. Use Git credentials with read access to all five repos. Install Node 24 and the Rust/native prerequisites from [build-and-test.md](build-and-test.md).

Run npm ci in each folder. From Omniwright, run npm run repos:check, npm run typecheck and npm test. The tests cover the host and the four sibling source folders. Each feature repository's npm test command selects its own tests through the shared test configuration.

## Build and customize

The [desktop plugin guide](desktop-plugins.md) covers optional module packs, their direct native harness integration, per-repository CI/CD and the R2 route on omniwright.in. The normal bundled build remains supported; the optional distribution omits installable assets from the base executable.

The customized upstream sources are checked in under UIUX/engine, Image/engines and Video/engine. Edit these sources directly. Video builds the checked-in source without downloading, resetting or patching an upstream checkout at build time. Required upstream licenses and attribution remain with their source.

Run npm run build in a plugin checkout to prepare its portable archive in Omniwright/artifacts/module-packs. The scripts write generated WebAssembly, JavaScript, resources and notices into Omniwright/public. The main repo contains no vendor source tree. Native Code modules compile directly from Omniwright-Code. The optional Code workbench builds separately from the host through its versioned bridge.

From Omniwright, run npm run build for the integrated frontend and npm run desktop:build for the desktop installer. The source repositories are needed at build time. Users receive one compiled application and need no source checkout.

## Release revisions

Both native hosts and all four plugins are versioned as independent products, using each repository's own `package.json`. Follow [the required version rule](versioning.md): fixes/small changes advance the last number through 99; feature updates advance the middle number through 9. Run `npm run version:fix` or `npm run version:feature` inside each affected product once for the entire update. Multiple features and fixes may share that update's version; never bump per feature or follow-up request within it. A change in one product never bumps the others. Run that product's `npm run version:check` before release; `npm run version:check:all` in the active checkout verifies that host and its four plugin dependencies without changing them.

Commit and push feature changes first. Update repositories.lock.json in Omniwright to those four commit hashes, then commit and push the host change. A feature push alone does not change the host's release revisions. Each host uses the read-only checkout App for sibling repositories. Both hosts consume one portable archive for each pinned revision.

Open Omniwright.code-workspace in VS Code to see the five repositories as separate Explorer roots. The original checkout is preserved at E:/Project/Omniwright-Archive-2026-12-14, outside this five-folder workspace.

# Five separate Omniwright repositories

Keep the five Git checkouts beside each other. Each folder has its own Git history, remote, source, tests and package manifest.

```
Omniwright-Multi/
  Omniwright/
  Omniwright-Code/
  Omniwright-UIUX/
  Omniwright-Image/
  Omniwright-Video/
```

Omniwright owns Chat, Settings, accounts, providers, storage, shared AI orchestration and the desktop release. Code owns the workbench frontend, developer tools and native Code implementations. UIUX owns the design studio frontend and customized design engine. Image owns its frontend and the customized image, vector, pixel and format engines. Video owns its frontend, full customized FilmCraft engine and web integration.

Edit source directly in its repository. There are no Git submodules, nested feature checkouts, source mirrors or source synchronization commands. TypeScript aliases and Rust source paths resolve sibling source at build time. This remains one application with a coordinated build and shared host services. Source dependencies between repositories are intentional. The design engine uses the image repository's shared format libraries.

## Set up a checkout

Clone all five private repositories into the sibling folders shown above. Use Git credentials with read access to all five repos. Install Node 24 and the Rust/native prerequisites from [build-and-test.md](build-and-test.md).

Run npm ci in each folder. From Omniwright, run npm run repos:check, npm run typecheck and npm test. The tests cover the host and the four sibling source folders. Each feature repository's npm test command selects its own tests through the shared test configuration.

## Build and customize

The customized upstream sources are checked in under UIUX/engine, Image/engines and Video/engine. Edit these sources directly. Video builds the checked-in source without downloading, resetting or patching an upstream checkout at build time. Required upstream licenses and attribution remain with their source.

From a UIUX, Image or Video checkout, run npm run build to compile that editor. The scripts write generated WebAssembly, JavaScript, resources and notices into Omniwright/public. The main repo contains no vendor source tree. Native Code modules compile directly from Omniwright-Code. The app's frontend is bundled from the sibling source imports.

From Omniwright, run npm run build for the integrated frontend and npm run desktop:build for the desktop installer. The source repositories are needed at build time. Users receive one compiled application and need no source checkout.

## Release revisions

Commit and push feature changes first. Update repositories.lock.json in Omniwright to those four commit hashes, then commit and push the host change. A feature push alone does not change the host's release revisions. The Windows workflow checks out the four exact commits into sibling folders using individual read-only deploy keys stored in the host's Actions secrets.

Open ../Omniwright.code-workspace in VS Code to see the five repositories as separate Explorer roots. The original E:/Project/Omniwright checkout is a retained historical workspace and is outside this five-folder setup.

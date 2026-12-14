# Developing Omniwright across five private repositories

The host owns Chat, Settings, providers, shared AI orchestration, storage, migrations, the design workspace, shared fonts and the desktop build. Each feature has a Git submodule pinned to a commit. Users install one application. They do not need Git or access to these repositories.

| Source to edit                                                          | Responsibility                                                           |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [Omniwright](https://github.com/Shubhodippal/Omniwright)                | Host and shared services                                                 |
| [modules/code/files](https://github.com/Shubhodippal/Omniwright-Code)   | Code workbench, Git, Android, checks, LAN and native preview             |
| [modules/uiux/files](https://github.com/Shubhodippal/Omniwright-UIUX)   | Studio, UI/UX document editing, layout, prototypes and the design engine |
| [modules/image/files](https://github.com/Shubhodippal/Omniwright-Image) | Graphics editor, vector, pixel and image format engines                  |
| [modules/video/files](https://github.com/Shubhodippal/Omniwright-Video) | Video editor, pinned FilmCraft build, patches and attribution            |

## First checkout

Use Git credentials with read access to all five repositories, Node 24 and the [desktop prerequisites](build-and-test.md).

```sh
git clone --recurse-submodules https://github.com/Shubhodippal/Omniwright.git
cd Omniwright
npm ci
npm run typecheck
npm test
```

After pulling host changes, run `git submodule update --init --recursive` and `npm run modules:sync`. Commit your module changes before switching pinned versions. A new checkout normally starts each submodule at a detached commit.

## Change a module

For example, start a branch with `git -C modules/video switch -c video-edit`. Edit source under `modules/video/files/`. Run `git -C modules/video add files` to include new files and removals. Tracked edits sync without staging. If a new path is outside the host's module patterns, add a narrow rule to the host's `.gitignore`.

Run `npm run modules:sync` after editing, including during a running dev session and before direct Cargo, Tauri, Graphify or verification commands. Installation, frontend development, builds, type checks and frontend tests also sync automatically. The script copies module sources to their original build paths so the app can keep its relative imports, Rust module layout and resource paths. These ignored copies are generated. Use `git check-ignore -v <path>` to check ownership. Sync stops on conflicting local edits. Save any such edits under the owning module, then sync again.

Run `node --test scripts/sync-modules.test.mjs`, the relevant module checks and the host tests. Commit and push the module first. After its reviewed commit is available on GitHub, check out that revision in the submodule. Run `git add modules/video` in the host and commit the updated pin. A module push alone leaves the host release unchanged.

## Windows CI

The host reads each Git link from the triggering commit and checks out that exact revision using a separate read-only SSH deploy key. The corresponding Actions secrets are `CODE_DEPLOY_KEY`, `UIUX_DEPLOY_KEY`, `IMAGE_DEPLOY_KEY` and `VIDEO_DEPLOY_KEY`. Checkout does not persist credentials. Keep access to the host workflow restricted to trusted maintainers. Preserve third-party license files with their modules and review licensing before making a repository public.

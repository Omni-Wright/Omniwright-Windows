# Desktop plugin verification - 15 December 2026

This update keeps Omniwright at `0.2.0` and Code, UI/UX, Image and Video at their independent `0.1.0` versions.

## Local checks

| Check                                                        | Observed result                                       |
| ------------------------------------------------------------ | ----------------------------------------------------- |
| Frontend suite                                               | 281 passed across 49 files                            |
| TypeScript                                                   | Passed                                                |
| Native desktop library                                       | 35 passed, 5 existing device/tool/PDF checks ignored  |
| Module packaging, CSP, Worker, publishing and workflow tests | 8 passed                                              |
| Independent version consistency                              | 144 metadata files checked across five products       |
| Repository/version policy suite                              | 14 passed                                             |
| Six GitHub workflows                                         | Parsed and passed actionlint 1.7.12                   |
| Source-built UI/UX engine fixture                            | Passed in browser                                     |
| Source-built Images engine fixture                           | Passed in browser                                     |
| Source-built Video fixture                                   | Passed; export, import, playback and reload exercised |
| Optional production executable                               | Built with Tauri custom protocol for Windows x64      |
| Native module smoke check, default graphics                  | Passed                                                |
| Native module smoke check, software graphics for hosted CI   | Passed                                                |

The native smoke check launches the actual release executable in an isolated QA profile. It verifies the base desktop without plugins, four install choices, missing-Code gating, each module's bytes through the native resource protocol, the Code workbench, UI/UX then Images then Video canvases, bounded canvas dimensions, queued removal after restart, the other three plugins remaining available and a saved chat surviving removal. It asserts there are no page errors.

Two issues found during verification were resolved: installed editor HTML now uses verified external styles so it remains compatible with Tauri's CSP, and the existing graphics/video component loading lifecycle is retained inside the lazily loaded design workspace. Adding another nested lazy boundary stalled Images after leaving UI/UX in the production WebView.

Evidence is generated under `artifacts/module-native/` with screenshots and `result.json`. Module archives and the matching catalog are under `artifacts/module-packs/`. The local executable is `src-tauri/target/x86_64-pc-windows-msvc/release/omniwright.exe`. This is an unsigned local executable; a fresh installer was not installed in this check. CI builds and retains the NSIS installer.

## Cloud status and limits

The private Standard-class `omniwright-modules` R2 bucket was created in the signed-in Cloudflare account after explicit approval. The dashboard confirmed Public Access Disabled and an empty bucket. Account selection is recorded in `deploy/modules/wrangler.jsonc`; no secret is stored in source.

The smoke check seeds verified local archives into its own QA profile. It does not claim a live R2 download. Native archive validation and failed activation rollback have separate Rust tests. The publisher's upload tests use injected local fixtures and do not upload objects.

The earlier dashboard-upload approach has been superseded. Each feature repository now has a complete Actions workflow that tests/builds and automatically saves its pack, matching executable/installer, catalog, hashes and verification evidence in R2 after successful default-branch builds. The host does the same with all four packs. Matching version tags and default-branch workflow dispatch also publish; pull requests never publish. Publisher fixtures exercise all five products, corrupt/incomplete artifacts, independent tag validation, wrong-run detection, create-only writes, remote object verification, idempotent reruns and completion-manifest ordering.

Live Actions logs were inspected after discovering the transfer to `Omni-Wright` and the host rename to `Omniwright-Windows`. All six initial runs failed during source checkout: the workflows still referenced `Shubhodippal/Omniwright*`. Corrections were pushed with explicit approval to all five default branches, including current source pins, strict publisher identity validation for the new names, GitHub App checkout support and Rust formatting corrections. Workflow validation covers seven YAML files (including the older Windows verifier).

The four module repositories initially had no checkout secrets, and none of the five repositories had an `r2-release` environment. Deploy-key creation was approved but GitHub rejected it with `Deploy keys are disabled for this repository`; no deploy key was created. The approved alternative, **Omniwright CI Checkout** (App ID `6232042`, installation `193238950`), is now installed only on the five product repositories with Contents/Metadata read-only access. A fresh installation token successfully read all five `main` refs and was revoked. Each repository has the encrypted `CI_APP_PRIVATE_KEY` secret and `CI_APP_ID` variable. All six workflow reruns passed source checkout and progressed to tests and native compilation.

The approved **Omniwright GitHub Actions Builds** R2 credential has Object Read & Write scope only on `omniwright-modules`. Both `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` are saved as encrypted repository Actions secrets in all five repositories; secret names were verified through GitHub's API. Each `r2-release` environment permits only `main` and `v*` tags, with no manual reviewer gate as explicitly approved. All six reruns passed source checkout and reached native compilation; no successful complete remote build or R2 upload is claimed yet. The cold builds approached the original three-hour limit while compiling the Video engine, so the module build timeout was increased to six hours in all five repositories. The new runs queue behind existing same-branch builds. Eight module tests, fourteen repository/version tests, all independent version checks and actionlint for seven workflow files passed.

After explicit approval, the `omniwright-modules` Worker was created and its temporary starter replaced with the restricted repository handler. The active handler version was `4483684e` before the bucket binding deployment. The dashboard confirms the production `MODULES` binding points only to `omniwright-modules`, and the route is exactly `omniwright.in/modules/*`. Live HTTPS checks returned 404 with `Cache-Control: no-store` for a nonexistent valid module key, and 404 for a private build path and the alternate workers.dev hostname. This proves route handling, not a successful module download: the CI upload remains pending. The workers.dev production endpoint remains enabled because automatic approval review rejected disabling it; the handler rejects its hostname. Worker preview URLs remain disabled. The setup steps are in [desktop-plugins.md](desktop-plugins.md). Windows hosted CI uses software graphics for its native smoke check. This is functional validation, not a cross-machine performance benchmark or a signing assessment.

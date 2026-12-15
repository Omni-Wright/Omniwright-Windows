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

Live GitHub activation remains blocked: the GitHub connector returned 404 for all five configured private repositories; terminal network access was unavailable in the sandbox, and automatic approval review could not complete the escalated read-only GitHub check because of a usage limit. No remote workflows were pushed or run, and no R2 upload is claimed. GitHub environment secrets and the download Worker route still require activation and live verification. The setup steps are in [desktop-plugins.md](desktop-plugins.md). Windows hosted CI uses software graphics for its native smoke check. This is functional validation, not a cross-machine performance benchmark or a signing assessment.

# Desktop document workflow checks

**13 December 2026 · Windows x64 · isolated development profile**

The [workspace guide](workspace.md) describes supported input types and export behavior. The checks below cover parts of the [desktop checklist](workspace-readiness.md). They do not qualify a release.

| Checklist | Evidence | Remaining work |
| --- | --- | --- |
| OW-P0-03 | Regression with an unavailable account and the same model on a different account blocks Send. Disabling a provider preserves the current selection until the user chooses a new one. Regenerate uses the composer selection. | Live account rotation, quota, model and end-to-end provider checks. |
| OW-P0-04, OW-P0-05 | Navigation during an asynchronous read cannot insert that file into another conversation. Tests cover preserving a newer draft on failure and restoring the same images and reference extracts on Code and Design retries. | Full restart, account-change and long-session compaction matrix. |
| OW-P0-06 | Windows desktop test attaches a text PDF, Word document, spreadsheet, quoted CSV, Markdown and image together in an existing chat. It expands the PDF, removes a document and verifies a corrupt workbook leaves the other previews intact. Rust verifies document constraints, exclusion of hidden data in a fixture, and provider prompt construction from stored history. | Encrypted and multilingual PDF corpus, complex Office layouts and live multimodal provider validation. |
| OW-P0-09, OW-P1-05, OW-P1-07 | A synthetic saved reply opened the native Word save dialog. A separate Python ZIP and XML read verified the exact text and package structure. Rust also checked Markdown and text exports, Unicode, extension mismatches and preserving an existing file. | Live generation, numeric reconciliation, rich document formatting and independent Office viewer checks. |

## Reproduction

1. Run `npm.cmd test -- --maxWorkers=3` and `npm.cmd run build`.
2. Set `$env:CARGO_BUILD_JOBS='2'` and `$env:RUST_TEST_THREADS='2'`, then run `npm.cmd run native:test` and `node scripts/native.mjs cargo build --bin omniwright`.
3. With ports 1420 and 9394 free, run `node scripts/verify-documents-native.mjs`. The Windows verifier uses Python 3 for disposable test archives and opens its own signed-out test profile. It checks pointer access to Word export without opening the system dialog.
4. For the additional interactive save check, choose a completed reply, click **Save response**, then **Word · plain text**. Choose a new name and confirm the path in the dialog. Check the path reported by Omniwright. Reopen the result independently and compare the text. Repeat with an existing file and confirm that it remains unchanged.

The automated dialog helper in this run failed to redirect Windows away from the default Documents folder. Only the known synthetic fixture was exported. Its contents were verified and that exact file was moved into the local QA artifacts directory. Selection of a custom directory through automation remains unverified.

The local UI suite passed 239 tests across 41 files. The Rust suite passed 272 with seven ignored cases covering live provider accounts, SDK and language tool setup, device boot and a cached release archive. No connected account was used for these document tests. npm and the local RustSec database reported zero known vulnerabilities for the tested locks. Existing RustSec warnings remain.

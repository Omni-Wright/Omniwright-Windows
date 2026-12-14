# Combined workspace

Chat, Code and Design share one shell, theme and Auto/Advanced account and model selection. Each task mode keeps its own conversation and stays mounted after its first visit. Task conversation routes are remembered locally; reopening the app still requires selecting a local code folder again.

## Working with documents

Use **Attach files**, drag files into the composer or paste files from the clipboard. The same controls work in Chat, Code and Design. You can start with a brief or spreadsheet without opening a repository. Opening a file for preview does not require a provider or send a request.

Review each expandable preview before sending. The conversation stores the extracted text and source name as a snapshot. Changing the original on disk does not update that snapshot. Remove and reattach a source to refresh it. Remove private information before sending. The provider receives the reference text as part of the request. Later messages may use prior conversation context. The provider's context limits still apply.

| Input | What the app reads |
| --- | --- |
| PDF | Selectable text by page, up to 100 pages. Pages without text are listed. Supply an unlocked text PDF or screenshots for scanned content. |
| Word (.docx) | Main document body text. Review the preview for formatting, tracked text or other omissions. Images, headers and comments are outside this reader's scope. |
| Excel (.xlsx) | Visible worksheets and cell coordinates with underlying stored values. Explicitly hidden rows and columns are skipped. Formatting and dates can differ from Excel. Recalculate and save before attaching. Formulas and macros never execute. Cached formula values can reflect hidden data. |
| CSV or TSV | UTF-8 rows, quoted fields and column boundaries. Keep a consistent column count. Up to 1 MB, 5,000 rows and 512 columns. |
| Text and source files | UTF-8 text, including Markdown and common code formats. |
| PNG, JPEG or WebP | Images up to 5 MB each. Actual image support depends on the chosen provider and model. |

Choose up to five documents and three images per message. PDF and Office files have a 10 MB input limit. Extraction and combined prompt limits also apply. Split large documents into smaller sections. An unreadable item rejects its entire selection and leaves previous attachments in place.

**Auto** can use enabled accounts. For sensitive work choose **Advanced** to pin a specific account and model. If the account becomes unavailable, reconnect or explicitly change the selection. **Regenerate** uses the current selection. **Change model** opens the selector without sending a request.

For a completed reply, select **Save response** and choose **Word · plain text**, **Markdown** or **Text**. A Word copy contains editable text paragraphs. It preserves Markdown characters as text. Choose a new file name in the system dialog. The app verifies the saved bytes before reporting success and refuses to overwrite an existing file.

## Code

Open a local folder, search the file list, create/open UTF-8 files, edit and save with Ctrl+S. The agent can inspect listed files through the scoped `read_workspace_files` application tool and resumes with their actual contents and disk hashes. It can answer conceptual questions without an opened folder. The agent proposes complete file contents; the review panel shows current and proposed contents. Every agent write still requires review and **Apply**. Applying a file requires the exact folder and disk hash read before generation. Unread existing files cannot be overwritten by a proposal. Apply is per file, not a multi-file transaction. Related questions can be answered while proposed changes await review. See [Build and test](build-and-test.md) for the integrated terminal and managed tools, and the [Android guide](android-emulator.md) for JVM debugging.

The native service limits files/edits to 1 MB, lists at most 3,000 files through ten directory levels, excludes generated directories and credential locations, and rejects absolute paths, traversal, alternate streams and links outside the chosen root. Every read, listing and write is bound to the exact selected root. Writes use a temporary file and atomic replacement. Manual unsaved buffers block changing folders and applying proposals. Automatic reads are limited to eight rounds before offering **Continue reading**, with a 300,000-character file context cap.

## Shared assistant behavior

Chat, Code and Design use the same [interaction policy and persistent question flow](interactive-behavior.md). Answers, requests for explanation, scoped delegation, changing the request and cancellation are separate actions. No question option starts selected. A pending question survives navigation and reopening; answering resumes with the saved decisions and fresh workspace context. Native save receipts record actual file and design saves separately from model claims.

## Computer use (deferred)

Computer use has no separate page or navigation item. Old Desktop URLs redirect to Chat, and former Desktop conversations reopen as normal chats. The deferred chat skill is not implemented; the unused Desktop screen and low-level automation service have been removed.

## Verification

- `npm test`: frontend regressions including no code write before Apply and rejection of desktop action proposals in Code.
- `node scripts/native.mjs cargo test -p omniwright-desktop --lib workspace::tests`: native project path and revision validation.
- `node scripts/verify-workspace.mjs`: browser shell, real editor migration, manual file save, synthetic AI file review, removal of the Desktop page and redirect, and narrow layout checks.
- `node scripts/verify-design-studio.mjs`: actual WASM editor manual/agent commands, undo/redo, stale revisions, failed-save recovery and reopen.

Browser IPC/model responses are synthetic. These checks do not establish live provider inference or unattended computer-use reliability.

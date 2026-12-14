# Native navigation and layout repair — 11 December 2026

The user reported broken navigation and blank layouts after the workspace
redesign. This pass reproduced the failures in a separate native Tauri profile
and fixed the shared rules that caused them. Normal projects and chats were
not used for test writes.

## Reproduced and fixed

| Failure                                                             | Cause                                                              | Correction                                                                                                     |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| Settings sections and Return link disappeared after collapsing Chat | The global `sidebar-collapsed` class also hid the Settings sidebar | Apply the collapse class only while Chat is active; retain the user's collapsed Chat preference when returning |
| Design canvas lost 320px after hiding its task pane at 760px        | The narrow layout kept its second grid row after hiding the task   | Give the task-hidden Design layout one full-height row                                                         |

The baseline native matrix found ten instances of the Code column bug, the
hidden Settings navigation, and the empty Design row. Before measurements and
screenshots are under `artifacts/system-repair/`. The QA server was also offline
at the start; the repository's development server was restored separately from
these source fixes.

The startup account check now rechecks the current route after awaiting account
lookup, so a late onboarding decision cannot replace a destination the user
has already selected. This is a defensive navigation guard, separate from the
three reproduced layout causes above.

## Current verification

- `node scripts/verify-navigation-native.mjs`: 78 native cases pass with no
  layout failures or runtime errors. Covers Chat/Code/Design/Settings, nine
  window widths from 760 to 1920px, Agent file-panel combinations, visible header
  hit targets, all Settings sections, theme selection, browser back/forward,
  retained Code draft, collapsed-Chat context settings, and Design task toggles.

- `node scripts/verify-ui-ux-native.mjs`: creates actual editable layers, waits
  for autosave, navigates through other workspaces, checks full canvas height at
  narrow widths, and reopens the identical saved artwork without runtime errors.
- `node scripts/verify-images-native.mjs`: real SVG import, autosave, navigation,
  saved-project reopen and PNG/JPEG/SVG bytes pass without runtime errors.
  The cached development session measured about 2.3s to open and 5.8s to reopen;
  this does not replace the earlier cold-start measurements or close that gate.
- `npx vitest run --maxWorkers=2`: 35 files / 215 tests pass.
- Production frontend build, TypeScript, bundled branding and required-notice
  checks pass. Formatting and whitespace checks cover the changed files.

The new native tests inspect visible geometry and actual workflows rather than
accepting a changed URL or a mounted component as proof of a working page.
Only visible header actions are hit-tested; closed disclosure contents are
excluded.

## Boundaries

This is local native development verification. No installer was rebuilt or
installed, and live-provider generation/account recovery was not exercised.
The existing graphics cold-start performance and broader design-system backlog
remain separate work. These results do not claim that every feature in the
application has been proven correct.

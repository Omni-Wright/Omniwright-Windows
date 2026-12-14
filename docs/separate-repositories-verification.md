# Verification of the separate repositories

The active workspace has five sibling Git repositories. The host contains neither a vendor source tree, nested feature repositories nor source synchronization scripts. Each editor owns its source and tests. Video includes the full customized FilmCraft source.

## Checks completed locally

- Repository ownership and installer notice resource checks passed.
- TypeScript and frontend production build passed.
- All 256 frontend tests passed.
- Native compilation and the native test suite passed with 277 tests passed and 7 ignored.
- Actual SQL migration and database integrity checks passed.
- UI/UX, Image and Video compiled from the separate source folders.
- UI/UX browser verification covered manual editing, a synthetic AI batch, undo/redo, stale edits and saved-project reopening.
- Image browser verification covered mixed artwork, painting, vector tools, atomic rollback, imports, exports and save/reopen.
- Video browser verification covered timeline editing, markers, software H.264 export, MP4 import, reload/reopen and playback.
- Branding and bundled notice checks passed.

The runtime checks use isolated browser fixtures with synthetic IPC and model responses. They verify the compiled editors. They do not establish live provider behavior or installation of a new production package. Full Windows packaging is tracked by the host's GitHub workflow. The initial native test attempt exhausted Windows paging capacity. The successful retry used one Cargo job. Some browser checks logged blocked Vite development WebSockets while their functional assertions passed.

# Design fixes and release checks

14 December 2026 · Windows x64 · local verification

Use the [20-item tracker](design-production-backlog.csv) alongside the [initial audit](design-production-readiness.md). The four original P0 failures have regression coverage. The sections below distinguish direct observations from compatibility limits. Windows code signing, a physical pen, spoken screen-reader testing and Claude were excluded from this round.

The release target here is local, single-user Windows editing. Use the current package for evaluation with backed-up projects. A public release still needs a clean offline installation and a real cross-version upgrade on a disposable Windows system, hosted CI, and a first-use performance pass. No hosted synchronization service was added. Shared components are local and can be transferred as versioned files.

| Priority | Remaining work outside the exclusions |
|---|---|
| P0 | No original document-loss case is still reproduced. Confirm recovery across physical storage loss and tray Quit. Files that already lost their original source cannot be reconstructed. |
| P1 | Meet the five-second empty-cache target on agreed minimum hardware, verify clean offline installation and version migration, and run hosted Windows CI. Verify edited proprietary effects and print workflows in the relevant authoring applications before relying on them. |
| P2 | Check physical DPI scaling, real pointer-to-paint latency, advanced component states, clipping, complex background contrast and handoff in receiving applications. |
| P3 | Verify library and project separation across distinct Windows users. Local file exchange has no remote revocation or automatic team updates. |

### Packaged build and checks

The new Windows x64 candidate remains version 1.7.4. Use SHA-256 `111343FB3A3DCAA904966BD1809472954269E020ECB7535CDDCF9D6B803FC22D` to distinguish this 99,749,914-byte installer from previous packages. It is unsigned. No version was published or installed over an existing user installation.

The standard desktop build completed after restarting a preparation process that had stopped responding. The production web bundle, identity and license checks passed. The extracted executable (108,548,608 bytes) matched the optimized binary after accounting for Tauri's three-byte NSIS marker. All eight expected resource files matched the archive. The package contains a compressed Images engine. At startup the app decompresses it and, where storage permits, caches the uncompressed module for reuse after a SHA-256 check.

The frontend suite passed 252 tests in 43 files. Rust passed 277 with seven ignored. The SQLite test passed again with a separate close and reopen assertion. The schema check, desktop formatting, diff whitespace check, browser editor suites, parallel worker replay and local dependency graph refresh were run separately. Warnings included bundle size, a ts-rs attribute, unused engine functions and a blocked Vite development WebSocket during the UI/UX browser test.

### Windows install and rollback

The extracted candidate and the earlier 13 December payload were packaged with the generated NSIS script under a random product name, registry identity and installation directory. This allowed a current-user installation without replacing Omniwright on the development computer. The script verified the installed executable hash at each step. A synthetic legacy Images document retained revision 1, matching pixels and an identical PNG digest through initial installation, upgrade, restart and rollback. The disposable uninstaller removed the QA executable.

The package retained version 1.7.4 throughout. This exercise covers payload compatibility and the isolated installation lifecycle. The standard installer in a clean offline VM, migration across different version numbers, real production registry keys and hosted Windows CI remain unverified. A WebView request restriction does not disconnect native services.

### Document safety

- Against the extracted application, the native save command accepted 48,000,000 decoded bytes and rejected 48,000,001 with INVALID_DESIGN. Revision 1 and the full saved data were unchanged after rejection. Two competing writes for revision 1 produced exactly one successful revision 2 and one DESIGN_CONFLICT. The database returned the winning payload. This uses synthetic storage envelopes to isolate the byte limit. Separately, the real Images editor created and reopened an editable archive of about 17.97 MB with two JPEG sources.
- Both native editor tests ran in a separate profile. The UI/UX suite checked local shared components, file transfer, editable layers, keyboard changes, autosave, Task visibility and navigation. Images covered the toolbar at six widths, restore from an editable backup, page selection, stale writes, duplication after deleting the original and PNG, JPEG and SVG export. The final run used the browser accessibility tree and forced colors. OS-level UI Automation results below come from the earlier build.
- Pasting in place, duplicating a layer, duplicating a group and copying an artboard produced ten editable photos in the compiled Images editor. Three cycles of five undo and redo operations restored the rendered pixels. Three independent edits were confined to their respective objects. After two archive reopens and deleting the original, all nine surviving photos still had their hidden layer, mask and Multiply blend mode.
- The native recovery test stalled the disposable project's save, placed the second page of a two-page Illustrator fixture and reloaded immediately after placement. The database retained its base revision. **Recover and save** advanced it once and restored both the exact archive and rendered pixels. Closing and reopening the SQLite database after the storage-limit test also returned the committed document and revision.
- The additional Rust test constrains the SQLite page count on a disposable project, then makes the connection read-only. Both saves failed without advancing the revision or changing the stored design. After restoring writes, the same edit succeeded at revision 1. This exercises real SQLite failures without filling the Windows volume.
- The Images regression exercised independent copies, a hidden masked layer, 50 undo/redo operations, a stale revision, mixed vector and photo content, multiple artboards, scaled exports, and save/reopen. The database limit test does not exhaust browser storage or the OS filesystem.

### File interchange

All nine external PSD fixtures reopened with matching composition pixels. Export of the untouched photo returned the original file byte-for-byte in every case. Adding a named layer, exporting as layered PSD and importing again retained that layer in all nine. This only checks the named edit. It does not establish exact rendering after an edit. Curves and gradient strokes can change as documented in the earlier comparisons. Keep the original for print profiles, Smart Objects and proprietary effects. Eligible imports preserve metadata and hidden content in project archives until edited. The editor warns on import and requests confirmation on original PSD export.

The six Illustrator samples below cover PDF-compatible artwork and a metadata-only file. Place one page at a time. Private Illustrator authoring data, full Adobe effect compatibility and color matching on a physical print device remain outside the evidence.

### Responsive layout and local fonts

On the initial export the Hindi and Arabic strings survived in the document but rendered as missing-glyph boxes. The editor now loads local Noto Sans Devanagari and Noto Sans Arabic alongside Inter. Images registers both faces with its vector and photo text engines. The two original font notices are included with the bundled files. See [font sources and licenses](../vendor/design-fonts/README.md).

The UI/UX check used widths of 320, 390, 768 and 1440 px. A shared button's padding changed from 12 to 20 and its fill to #007266. All four instances kept local labels, the new fill and padding after snapshot reopen. Frame and child geometry, Hindi and Arabic text and a long English label were preserved. The test checked PNG dimensions, SVG and PDF headers and an experimental FIG file signature. I inspected the narrow PNG and separate Images vector and photo PNGs for legible text. Native app interchange, all script combinations and external FIG editing were not tested.

The final desktop check verified SHA-256 for each of the two additional fonts and their notices as served from the extracted executable. The photo tool listed both families. The Images module digest matched the local build. Decompressing the 74,785,651-byte bundled asset gave the exact 258,265,821-byte WebAssembly file.

### Images performance on Windows

These are 30 samples per series, using the nearest-rank median and p95. Timing starts at page reload or a gallery click and ends at the editor's ready signal. All samples used a small Images project in an already running WebView2 process on this computer.

| Series | Median | p95 | At least 5 seconds |
|---|---:|---:|---:|
| Final installer, normal full reload | 4.179 s | 4.626 s | 1 |
| Final installer, full reload with graphics cache removed each time | 5.318 s | 5.782 s | 23 |
| Final installer, same-session warm reopen | 67 ms | 77 ms | 0 |
| Earlier build, normal reload during brush test | 4.856 s | 5.479 s | 12 |
| Earlier build, empty graphics cache during brush test | 6.705 s | 8.478 s | 30 |

The final run started with an empty profile. Its first page reload took 5.816 seconds. The next 29 loaded the verified local module without fetching it again. Opening from the gallery during the normal reload series took 4.053 s median and 4.431 s p95. A separate profile cleared only the generated graphics cache between samples, then measured a warm reopen after each cold load. The two final tests ran after compilation and the brush test had ended. A separate eight-sample experiment alternating between streaming and buffering the decompressed bytes found no consistent benefit from buffering.

The normal reload series passed the proposed target. Empty-cache startup missed it. These tests cover page reload and editor readiness, not process launch or time to the first painted stroke. The compressed asset reduces transfer size. Decompression, WebAssembly setup and canvas startup remain significant. Measure these separately on minimum hardware before promising a launch time.

### Editing endurance

The pre-font Images build ran for 1,801 seconds in headless Edge with software rendering and simulated storage. It completed 300 six-step brush drags, paired wheel events every fifth gesture and 29 switches through Composition with snapshot reopen. Every checked reopen matched the preceding rendered pixels. The final revision was 332. The end-of-run PNG was nonempty. Reported JavaScript heap went from 36.65 MB to 36.25 MB. This excludes much of the native, GPU and WebAssembly allocation. Median and p95 drag times of 1.558 s and 2.014 s cover automation through revision observation. They do not measure input-to-paint. A desktop build and other tests overlapped part of the run.

### Prototype interactions

A separate manual fixture exercised the product's presenter. Browser pointer clicks targeted the four controls reported by the running presenter. Two passes followed Departures → Details → open Stops → close Stops → Back. At every step, the test asserted the current frame, navigation history and overlay stack. Back returned to Departures with empty history. This verifies a working interactive route separately from the generated overview.

A second prototype was saved as a Studio snapshot, reset and reopened before playback. Home → Add → Meal selector → Add → Back was clicked twice. Choosing an item changed a bound swatch from RGB (19, 92, 144) to (32, 213, 157). The rendered color after dismissing the overlay and after navigating back to Add matched the selection. The test checked the presentation session after archive reopen. It did not save a running prototype session.

### Google checks

Only the two approved synthetic briefs were used. The evaluator used temporary project data and the selected Google route. Editor verification replayed the provider's actual responses with simulated project storage. The native database checks ran separately. No real design, chat history or memory was included.

- The first train run timed out after 186.233 s overall. After shortening worker output and using the configured deadline, the next run completed in 149.595 s. The real UI/UX editor saved two editable screens, ignored a duplicate completion, handled reversed completion order and preserved a manual edit. Visual inspection found that the 08:14 Harborview departure led conceptually to an unrelated 08:16 Grand Central trip. The planner and workers now receive explicit instructions to carry the same example through linked screens.
- The poster took 58.285 s for the first batch and 31.735 s for the continuation. Its first batch exposed a paint-layer placement failure. The engine now accepts a validated pair of coordinates. The original batch created the editable RIVER text, teal rectangle and positioned 160 × 160 paint layer. The follow-up used the resulting synthetic photo context. It painted a coral stroke and returned to Composition. PNG export succeeded and rendered pixels matched after reopening the saved project.

The final Google train run took 171.081 s. The saved Departures and Trip details screens both show RE 4 from Central Station to North Harbor at 08:15. The second screen shows platform 4B and the stop timeline. This demonstrates consistency in the tested overview. It does not guarantee factual alignment across generated screens. The task did not require a working click-through prototype. No additional live failover or quota exhaustion was attempted.

### Earlier evidence

The rest of this document records the previous build and the original priorities. Its digest, timings and pending checks refer to that build. The dated results above and the latest tracker take precedence.

13 December 2026 · Windows · local working tree based on 762952f2

**Windows 1.7.4 is a local release candidate. Public distribution remains on hold.** All four original P0 failure scenarios have regression coverage. The [tracker](design-production-backlog.csv) records 20 findings from the [original audit](design-production-readiness.md). Its evidence column describes the baseline. See the last columns for current results and the tables below for release checks still open. Keep backups of original artwork.

## Previous packaged build, 13 December

The x64 setup file is 75,294,192 bytes. SHA-256 is `46A6EB3E0578FD9FF6AA27DD6575B70946905233280495C83CB8CB9A6F5F5717`. This candidate retains version 1.7.4 in a separate staging directory. Use the digest to identify it. The existing installer and user installation were left in place.

I decompressed the NSIS payload locally, checked its bundled catalog and seven legal files, and compared the 83,928,064-byte executable to the optimized build. Only the three-byte Tauri bundle marker changed from UNK to NSS. The tests used that extracted executable in disposable profiles. The package is unsigned and the updater is disabled. See [signing prerequisites](release-signing.md). No signing certificate was available in the current user or machine stores. The NSIS installation, upgrade and uninstall steps and hosted CI remain unverified.

## Evidence from the Windows retest

- In an isolated native QA profile, create a project, add a frame or rectangle, wait for the recovery record, and kill only the QA desktop process before autosave. Reopen the same profile, check the database revision, choose **Recover and save**, and inspect the recovered document. UI/UX and Images both retained revision 1 before recovery, restored the edit, committed revision 2 and cleared the record. The records appeared after 297 ms and 290 ms respectively on this run.
- 250 frontend tests across 43 files and 276 Rust workspace tests passed. Seven Rust tests were ignored by the suite, including unrelated Android provisioning, separate live account tests and an archive fixture. The database schema test, production web bundle, notices, product identity, desktop formatting and Windows x64 NSIS build passed. There were large bundle warnings and a ts-rs attribute warning. The Images WebAssembly file alone is approximately 245 MiB.
- The desktop check imported 918,122-byte and 1,434,286-byte JPEGs. After the second save the database held an editable archive of about 17.97 MB, above the old 14 MB ceiling. After duplicating and reloading, the preview pixels matched and both photo objects opened with layers. Restoring a smaller .owimage through the creation dialog also matched the source pixels.
- Both compiled editors discarded rejected edits without a new saved revision in the fault-injection harness. The Images replay also switched the active photo before applying a captured edit. Only the intended source gained a layer. The copy retained a hidden layer with its mask and Multiply mode after snapshot reopen.
- Native image layout checks passed at six widths with the Task panel both open and closed. In a separate QA profile a 512 × 768 white CMYK board reopened in CMYK and exported the expected PNG dimensions. Searching 200 projects found the intended project in 142 ms on one run. Thirty same-session opens of the small portrait project had a 109 ms p95 from Open to the ready signal. These timings include UI automation overhead.
- The Images replay decoded the PNG headers from two artboards at 2× and checked their dimensions. It verified 50 undo and redo steps against rendered pixels. Native file tests covered exact binary readback, mismatched extensions and no-overwrite behavior. Dialog cancellation was simulated in the browser.

### Live test results

The user approved two synthetic projects using Auto. The evaluator opened the signed-in database read-only and removed conversations and memories from its temporary copy. It sent the generated briefs and engine context to the selected provider. The engine replays used synthetic project storage. The native persistence tests ran independently.

| Request | Observed result |
|---|---|
| Commuter departures and trip details | Both workers originally timed out at 60 seconds without an event. With a maximum first-event wait of 120 seconds bounded by the configured deadline, workers completed about 86 and 97 seconds after launch. The whole retry took 125.486 seconds. Both editable screens saved in an out-of-order replay with a duplicate completion and a manual edit. This was an overview test. Prototype wiring was not evaluated. |
| RIVER poster | The first response took 16.683 seconds. Its plain summary followed by bare JSON exposed a host parser mismatch. After correcting both parsers, the first batch saved the editable headline, panel and photo. The 15.894-second follow-up used the refreshed synthetic photo context and added the coral stroke. The PNG rendered successfully and reloaded composition pixels matched. |

Both tests used OpenAI through Auto. The provider label shown by the browser replay fixture is synthetic. No user project was sent or modified. The evidence package excludes authentication data, database snapshots and raw provider logs.

### Import and input results

The PSD round trip used a generated two-layer photo with a painted hidden layer, a mask and Multiply blending. After export and import the layer count, name, visibility, mask flag and blend mode matched. The vector checks placed a PostScript triangle as AI and EPS and a two-dimensional PDF page as AI and PDF. Clipped paths and text survived SVG export. Missing Helvetica produced a warning. The gradient SVG retained text, clipping and its gradient. These controlled files do not establish fidelity for arbitrary third-party files.

The external compatibility run used 15 pinned files. The evidence includes source URLs and hashes in `compatibility.json`, without redistributing those files. Each result compares rendered pixels before and after an Omniwright project reopen. This checks persistence. The separate reference comparisons below check appearance.

- Nine PSDs retained their imported layer counts after reopen. The five eligible 8-bit RGB files matched their decoded Photoshop composites on white at every compared pixel. These covered clipping, curves, a gradient stroke, an empty group and a Smart Object. Two other files lacked a verified saved composite. CMYK and 32-bit visual matching still need separate checks.
- The initial composition uses the verified composite when available. **Editing or exporting layered PSD can change appearance.** Re-rendering the gradient stroke and curves from editable layers produced mean absolute RGB errors of 12.0451 and 0.1605 out of 255. The other three were exact in this comparison. Keep original PSDs for proprietary effects and inspect edited output before delivery.
- Five PDF-compatible Illustrator examples produced paths. Against PDF.js, four visible first pages had mean absolute RGB differences of 0.071–1.190 out of 255. The comparison used the best of four adjacent centered placements on white within the visible 1024 × 768 board. It omits clipped areas, private data and any differences outside the overlap. The fifth had white art on a white first page. The new picker placed page two of seven as paths. A sixth, metadata-only input produced a warning that the file draws nothing.
- For PDF and PDF-compatible AI or AIT, select one page per import. A notice flags artwork wider or taller than the destination board. Native automation cancels a two-page file, compares the unchanged snapshot, reopens it, places the second page and verifies a rendered change.

The pen check dispatched synthetic PointerEvents at 15% and 72% pressure, with tilt of 21° and −9° and twist of 37°. The engine reported the readings and cleared them on pointer exit. This verifies event delivery. No attached pen or running Narrator, NVDA or JAWS was detected. Keyboard and accessibility-tree results cover exposed controls. Spoken output and pen calibration remain unverified.

With forced colors and reduced motion enabled in WebView2, keyboard automation created two frames or layers in each packaged editor, renamed them, toggled visibility and locking, changed their order, undid and redid the change, and observed a new database revision. Playwright targeted some controls by name. The test did not measure the ease of reaching every control by Tab alone.

In a separate synthetic Images session I restricted browser HTTP requests to the app and its IPC origin. No outside WebView requests were observed during the test. This covered local editing and imports with the packaged resources. It does not simulate an offline Windows installation or inspect native background traffic. Thirty automated brush gestures changed rendered pixels. Mouse-down through mouse-up and revision observation took 126 ms median and 146 ms p95 including automation. These timings cannot establish the 50 ms input-to-paint target. The PNG decoder verified nonempty pixels in a 3840 × 2160 export.

An initial stress run reloaded immediately after inserting Illustrator page two and produced different pixels after recovery. The first harness relied on an asynchronous page predicate. A diagnostic rerun showed a still-dirty document at the reload point. With an explicit check for clean state and an exact database byte comparison, the artwork reopened with the same pixels without a recovery prompt. The initial mismatch occurred without a verified save or recovery receipt. Treat a forced reload before either write completes as a risk.

For a controlled interruption, the QA harness delayed the save command by 12 seconds in the disposable WebView. It compared the IndexedDB recovery record against the complete current archive, confirmed the native database still had different bytes, then reloaded the WebView. The database remained at revision 4. **Recover and save** committed revision 5 with byte-for-byte equality to the latest archive and matching rendered pixels. The earlier test that tried to interrupt by timing alone could miss the recovery prompt. The final tests use explicit byte comparisons. In the included diagnostic logs each pair of numbers is a short rolling hash and length for identification. The tests themselves compared the full values.

### Images startup

The first table records debug Tauri runs with the development server or Vite preview. Each series opened the same small test document 30 times. The reload test recreated the WebView page with browser and OS caches available. The warm test stayed in the same editor. The ready signal does not measure the latency of the first brush stroke.

| Operation | p50 (nearest rank) | p95 |
|---|---:|---:|
| Development server before startup change, Open to ready after reload | 7.368 s | 8.124 s |
| Development server after startup change, Open to ready after reload | 4.173 s | 5.413 s |
| Development server after startup change, full reload to ready | 7.394 s | 9.966 s |
| Warm gallery to same project, before startup change | 0.059 s | 0.109 s |
| Streaming with concurrent testing, Open to ready after reload | 5.089 s | 6.624 s |
| Streaming with concurrent testing, full reload to ready | 5.214 s | 7.226 s |
| Streaming in isolation, Open to ready after reload | 4.319 s | 6.372 s |
| Streaming in isolation, full reload to ready | 4.410 s | 6.511 s |
| Buffer experiment, Open to ready after reload | 4.222 s | 4.653 s |
| Buffer experiment, full reload to ready | 4.349 s | 4.805 s |
| Rebuilt with buffer during graph update, Open to ready after reload | 4.452 s | 5.307 s |
| Rebuilt with buffer during graph update, full reload to ready | 4.583 s | 5.453 s |
| Rebuilt with buffer in isolation, Open to ready after reload | 4.443 s | 4.741 s |
| Rebuilt with buffer in isolation, full reload to ready | 4.561 s | 4.921 s |

The gallery now prepares the most recently used editor first. Compilation overlapped much of the original series and background tasks varied between runs. These figures cannot isolate the speedup attributable to that change. WebView reported temporary IPC fallback warnings during repeated development reloads.

The streaming and buffered runs used built web assets served by Vite preview on localhost, a disposable desktop profile, accessibility enabled and a small empty Images project. A UI/UX test overlapped part of the first streaming run. With streaming in isolation, 12 of 30 full reloads exceeded five seconds. The instrumented WebAssembly streaming step grew from 0.815 s on the second open to 3.577 s on the last. Time from that step finishing to the ready check stayed near 3 s. The WebView reported about 245 MiB transferred per reload.

The buffer experiment replaced streaming instantiation in the test process. The rebuilt app now reads the module into an ArrayBuffer before instantiating it. This can increase peak memory during startup. The first rebuilt attempt left Design for Settings and timed out waiting for a visible canvas. It contributed no samples. In a fresh profile, all 30 opens completed during a repository graph update. Two reloads exceeded five seconds, including a 10.807 s outlier. These measurements cover repeated page reloads. Process startup, peak memory and first paint on minimum hardware still need testing.

The rebuilt app met the proposed five-second p95 for page reloads on this machine in isolation. Of 30 full reloads, 29 finished under five seconds. The first took 5.113 s. Compared with isolated streaming, p95 improved by 1.590 s and the median increased by 0.151 s. The concurrent run still missed the target. The ZIP includes the raw timing series in table order as `complete-performance`, `complete-perf-idle`, `perfbytes`, `complete-buffer2` and `complete-buffer-idle`, each with the suffix `-ms.csv`. Times are in milliseconds. The optional transfer column counts bytes.

### Embedded Windows performance

The production build writes an asset SHA-256 into the graphics manifest. When storage permits, the editor saves one local WebAssembly copy per engine and validates the bytes against that digest at every reuse. If storage is unavailable or validation fails it loads the bundled asset. This uses up to about 245 MiB of additional disk space for Images.

| 30 full reloads with accessibility enabled | p50 | p95 | First sample |
|---|---:|---:|---:|
| Earlier embedded build, concurrent compilation | 8.449 s | 12.516 s | 11.749 s |
| Cache enabled, concurrent build and graph work | 4.307 s | 4.883 s | 8.870 s |
| Extracted final installer, separate profile | 4.073 s | 4.368 s | 7.503 s |

The final run recorded one embedded Wasm fetch of 2.252 s and 29 reloads without another Wasm fetch. From Open to ready, p50 was 3.895 s and p95 was 4.203 s. Only the first full reload exceeded five seconds. The repeated reload target was met here. A first run with an empty cache still exceeded it. These are page reloads in an already running process on one machine, with different background load across runs. They do not establish a five-second first launch on minimum hardware. See `embedded-baseline.json`, `embedded-load.json` and `reload-ms.json` in the evidence.

## Previous release priorities, 13 December

1. **Before public distribution**, sign a uniquely versioned build, run hosted Windows CI, verify standard-user installation, offline restart, upgrade and rollback in a disposable environment, and repeat interrupted saves with full disks or revoked write access. Keep independent backups. The packaged app has passed the local cases below.
2. **Before making performance or accessibility claims**, measure first use and sustained editing on minimum hardware, test spoken navigation with a screen reader and repeat on a pressure-sensitive tablet. The current first uncached reload misses the five-second target.
3. **Before advertising broad format or provider compatibility**, compare edited layered exports in authoring tools, check print colors and exercise additional AI routes and failure recovery with separate authorization. Local sharing is supported through versioned files. Live team synchronization is outside this build.

## P0 — Protect the document

| ID | Change and local coverage | Remaining release check |
|---|---|---|
| D-01 | Editable photo references include the native source fingerprint as well as the rendered pixels. Legacy references still resolve. Saving prunes orphaned sources from the saved copy. The regression fixture includes a hidden Multiply layer with a mask, duplication, independent editing and snapshot reopen. | Exercise paste, nested groups, artboard copies, deletion and repeated history traversal in an upgraded profile. An old file already missing the source cannot be reconstructed from its pixels. |
| D-02 | Discard bypasses cached documents and local recovery, closes the rejected UI/UX tab explicitly and replaces the Images composition with the saved archive. Clean navigation skips writes. The UI/UX harness forces a save failure, discards and verifies the durable revision. | The packaged app returned DESIGN_CONFLICT on a stale native save without advancing the revision. Repeat with interrupted drive access and concurrent active editors. |
| D-03 | Separate the 14 MB raw input limit from the 48 MB Images project limit. Bound the native and host envelopes. Check imports and AI batches before accepting them, and cache the last snapshot. A failed save keeps the project dirty. | Manual strokes can still exceed the budget. Undo to bring the file back within limits. Exercise exact limits, memory exhaustion and disk-full recovery before release. |
| D-04 | Strict IndexedDB transactions scope recovery to a project and base revision. The host clears old records after acknowledgement, preserves legacy recovery, offers a version choice and blocks explicit Quit until the frontend confirms clean state. Storage reopens after a failure or close. A separate revision record protects the newest pending recovery from late writes without decoding the prior document on every edit. The browser check covers 100 writes and scoped cleanup. Both native restart tests passed after a durable write. | A crash before a recovery write can lose the most recent edits. Repeat with actual volume and quota failures, process termination during paint and the tray Quit action. |

## P1 — Deliver usable work

| ID | Change and local coverage | Remaining release check |
|---|---|---|
| D-05 | The Images toolbar gets its own row with compact controls at small widths. The native layout harness measures 760, 761, 900, 1000, 1280 and 1440 px with Task open and closed. | Repeat pointer and keyboard menu checks at 125%, 150% and 200% physical scaling. |
| D-06 | Detailed plans reject empty or ambiguous screens. Hidden content and links on the entire root cannot satisfy delivery. Worker-created frames retain their planned identity after renaming. | A link to the right destination can still originate from the wrong control. Verify the agreed click journey, retained state and Back in Preview. |
| D-07 | Create three reusable native component masters and let workers instantiate the named controls. The real editor replay covers instance creation, shared colors and undo. Reject nonpositive typography and insufficient contrast for text on background, text on surface and on-primary on primary in new plans. | Older plans remain readable. Check overrides, input states and computed contrast after opacity, image fills and gradients. |
| D-08 | Tested layered PSD, PostScript AI/EPS, PDF-compatible AI/PDF and gradient SVG. The import flow protects saved PSD appearances, offers page selection, warns on oversized art and redirects layered imports to Composition. | Validate edited effects, Smart Object behavior, print profiles, 32-bit files and font substitution. Private Illustrator editing data is outside the supported import path. |
| D-09 | Expose active, specific and all artboards, raster scale, JPEG quality, project backup and restore. The Images toolbar asks for one destination per file and verifies bytes without overwriting. Cancellation stops subsequent files. | Verify real OS cancellation, low disk space and color-managed output. Other embedded editor downloads still follow their existing paths. |
| D-10 | The gallery prioritizes the latest editor. Images now buffers and verifies cached WebAssembly. Packaged p95 across 30 reloads was 4.368 s. | First uncached reload took 7.503 s. Measure process-cold starts, peak memory, first-stroke latency on minimum hardware and sustained work. |
| D-11 | Live Auto completed two UI screen workers and a two-batch editable poster. Both were replayed through the compiled editors. The host also accepts a summary followed by a single bare designBrief JSON object. | The controlled tests use the selected OpenAI route. They do not measure all providers, full provider outage/rotation, quota or automated prototype wiring. |
| D-12 | Windows CI now runs both editors, worker replay and a fresh-profile native test before packaging, then checks the optimized executable. The local x64 package was built and its payload extracted for verification. | Run hosted CI. Sign, install offline, upgrade a legacy profile and verify uninstall on a disposable machine. |

## P2 and P3 — Professional editing and project management

| ID | Change and local coverage | Remaining release check |
|---|---|---|
| D-13 | Clean Back skips persistence. Isolated desktop sessions kept the same database revision in both editors. | Exercise delayed receipts and migrations on an upgraded database. |
| D-14 | Photo tools expose the active target and a composition preview while editing. | Check rotated and clipped photos, multi-board focus, undo grouping and preview latency on large compositions. |
| D-15 | Images creation includes dimensions, transparent or white background, RGB or CMYK and restore from .owimage. | Verify print profiles, exact paint bounds and source resolution after board resizing. Color mode alone does not certify print fidelity. |
| D-16 | Layers and handoff exports inspected properties as JSON. The UI/UX check exercises multilingual layouts at 320, 390, 768 and 1440 px. | Review fallback fonts, complex scripts, line breaks and developer reproduction of constraints and interactions offline. |
| D-17 | Alt+Shift+L opened Layers and handoff from each canvas. Both packaged editors exposed enabled, keyboard-focusable Find layer (Edit), Canvas layers (List) and Close (Button) through the Windows UI Automation provider. The checks covered initial focus, dismissal and forced colors. | Listen to actual output with a screen reader user. Verify navigation, physical display scaling and high contrast themes. |
| D-18 | The harness covers handles, boolean union, masked layers, blends and 50 undo/redo steps. Two stylus pressures, tilt, twist and reset were simulated. On the packaged app, 30 mouse gestures changed brush pixels and a 1920 × 1080 board produced a nonempty 3840 × 2160 PNG at 2×. | No physical pen was detected. Test pressure response, input latency, eraser, palm rejection, clone/heal, adjustment stacks and sustained 4K editing. |
| D-19 | Local thumbnails, 200-project search, rename, duplicate and deletion were exercised in isolated profiles. The copy retained both photo sources and identical pixels after deleting the original and reloading. | Check undo independence across histories and separation across physical OS profiles. |
| D-20 | Two UI/UX projects published and consumed shared masters, declined and applied updates and rolled back with an instance text override. A portable component version was exported, imported and a duplicate rejected. The transfer test intercepted the file in memory. Imports have a separate version history and require review before applying. | Supports basic frames, shapes and text with solid paints. Manually exchanged files can include hidden layers and text. Verify the sender. Hosted synchronization, revocation and remote identity verification are unavailable. Snapshots persist until removed. |

## How to reproduce

Use a Windows development checkout with repository prerequisites installed. Stop any development server holding port 1420 before starting the isolated native check. Use only test documents and a separate profile for destructive tests.

```powershell
npm.cmd test -- --maxWorkers=2
node scripts/native.mjs cargo test --locked -p router-core design -j 2
node scripts/native.mjs cargo test --locked -p omniwright-desktop documents::tests -j 2
node scripts/native.mjs cargo fmt --manifest-path src-tauri/Cargo.toml --check
npm.cmd run build
node scripts/verify-design-studio.mjs
node scripts/verify-design-parallel.mjs
node scripts/verify-graphics-engines.mjs
node scripts/native.mjs cargo build --locked -p omniwright-desktop --bin omniwright -j 2
node scripts/verify-design-native.mjs
node scripts/verify-design-native.mjs --reload
npm.cmd run test:schema
node scripts/native.mjs cargo test --workspace --features developer-tools --locked -j 2
npm.cmd run desktop:build
node scripts/verify-design-native.mjs --release
node scripts/verify-design-native.mjs --release --reload
```

The browser scripts use controlled IPC and synthetic responses. The native runner defaults to a debug Tauri process with a disposable profile. The --reload flag alone uses Vite preview. The --release flag uses the optimized executable with embedded assets, checks Windows UI Automation and requires an interactive Windows desktop. Combine the flags for 30 Images reloads plus the native image suite. Raw samples go to `artifacts/images-native/reload-ms.json`. Keep the test window on Design. The two live Auto tests were separate from these commands. Replaying their saved synthetic outputs does not make new model calls.

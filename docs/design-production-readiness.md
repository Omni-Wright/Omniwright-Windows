# Omniwright Design production readiness

This report records the original audit. See [implementation and retest results](design-production-verification.md) and the [prioritized tracker](design-production-backlog.csv) for follow-up work.

**13 December 2026 · Windows · v1.7.4 · source 762952f2 · Release recommendation — hold**

## What this repo does

Omniwright combines local design editors with an optional AI assistant. UI/UX supports editable interfaces and prototypes. Images keeps vectors, live type and editable photo subdocuments in one project with shared history. This review assumes one person using Windows, alternating manual work and AI, reopening projects offline and exporting deliverables.

I used Figma-style interface design and a combined Photoshop-style raster and Illustrator-style vector workflow as task references. The scope is local professional work. The priorities are judgments based on impact and recoverability. They are independent of the broader [workspace release checklist](workspace-readiness.md).

**Four P0 findings block release.** Duplicated photo sources can flatten, discard can commit rejected work or block reopening, accepted photos can break persistence, and recovery can fail silently. Fix these before relying on the editor for the only copy of production artwork. Preserve independent copies of imported originals and older projects during testing.

| Track | What works locally | Main release concern |
| --- | --- | --- |
| UI/UX | Manual canvas edits, auto layout, variables, components, instances, prototype presentation, agent batches and saved archive reopen | Discard persisted a rejected frame. Completion can accept empty named screens. Deep responsive and interchange fidelity remain unqualified. |
| Images | One combined runtime, brush and vector edits, editable text, shared undo, mixed batches, legacy playback and PNG/JPEG/SVG | Editing the original can flatten its duplicate. Small compressed inputs can exceed recovery and save budgets. Narrow windows obscure menus. |
| Host and AI | Revision checks, save receipts, failed-save retry, parallel screen commits, duplicate event handling and manual-edit preservation | Verified with controlled provider responses. Real inference, recovery under termination and clean installed upgrades require separate evidence. |

## Verification record

| Run | Result and boundary |
| --- | --- |
| `npm.cmd test -- design graphics` | 78 passed in 16 files. |
| `node scripts/native.mjs cargo test --offline --locked -p router-core --lib design` | 42 passed, 161 filtered out. Includes migration, revision, provider recovery and worker tests. |
| `npm.cmd run build` | Passed TypeScript, Vite build, branding and notice checks. Both engine fingerprints were current. Existing WASM was reused. Vite warned about large chunks. |
| `verify-design-studio.mjs` and `verify-design-parallel.mjs` | Passed in Edge with actual compiled editors, simulated project calls and synthetic provider events. Three controlled workers saved out of order. The dev server logged a blocked hot-reload WebSocket. Editor assertions passed. |
| `verify-graphics-engines.mjs` | Passed on rerun after a 30 s navigation timeout. Verified real brush, mixed undo, rollback, stale rejection, re-edit after archive reload, legacy data, 4200 px PNG and decoded PNG/JPEG/SVG. |
| `verify-ui-ux-native.mjs` and `verify-images-native.mjs` | Passed in isolated signed-out Tauri debug profiles using real database calls. UI/UX needed a rerun after a 15 s navigation timeout. Checked route switching and WebView reload. No clean OS installation was performed. |
| Extra QA probes | Exercised the project creation dialog, both editors at four widths, storage quota, repeated autosaves, two high-entropy JPEGs, failed-save discard, layer duplication and multi-board output. Synthetic failure was injected only into the browser fixture. |
| Existing release executable | Ran locally in a fresh isolated profile, created UI/UX and Images projects, reproduced the duplicate defect through database reload and obtained all three export byte streams. This executable was already present. Its source provenance was not independently established. |

The release executable SHA-256 was `B5C54A985516A42264FDD2E16C8A35DF4F648035678E787B284F8DD7A0CF4EE1`. Both this executable and the local 1.7.4 setup file reported `NotSigned`. The test ran the executable directly. Startup figures are single local samples and include different parts of the journey.

### How to use the findings

The [CSV backlog](design-production-backlog.csv) contains the same 20 items with proposed owners, work, evidence and acceptance tests. **P0** blocks reliable use. **P1** is the next release qualification milestone. **P2** improves professional workflow depth and coverage. **P3** is optional scope. A coverage gap calls for a test before assuming a feature is broken.

Source numbers refer to lines at the audited checkout. Bare `core-images.rs` references mean `vendor/graphics-engines/core-images.rs`. Short evidence names identify local `artifacts/design-audit-<name>.log` or screenshots with the same prefix. Evidence is also collected in the companion ZIP.

| Visual evidence | What to inspect |
| --- | --- |
| [Reopened original](../artifacts/design-audit-release-original.png) and [reopened copy](../artifacts/design-audit-release-copy.png) | Compare the bottom-right Layers panels. The duplicate has the original red and blue strokes merged into Layer 0. The edited source still has Retouch and Layer 1. |
| [Save limit](../artifacts/design-audit-image1280.png) | Compare the bottom error notice to the top-right Editing status. |
| [Images at 1280](../artifacts/design-audit-img1280.png), [900](../artifacts/design-audit-release900.png) and [761](../artifacts/design-audit-img761.png) | Compare the menu row behind the host toolbar with Task open. |
| [UI/UX at 1280](../artifacts/design-audit-ui1280.png) and [761](../artifacts/design-audit-ui761.png) | Compare panel collapse and available drawing space. The blank frame is a deliberate layout fixture. |

## P0 · Must fix before release

### D-01 · Images · Keep duplicated photos independently editable

**Reproduced in release** · Images engine

core-images.rs 101–190, 286–319 · release-probe, dup, multi

Make a 256 × 256 paint object. Paint on Layer 1, add Retouch, paint there, return to Composition and duplicate. The copy initially lists both layers. Add another stroke to the original and inspect the copy again. Only Layer 0 remains. The alternate layer duplication path also lost a hidden layer. After a WebView reload from the release database, the copy still had one layer and the original retained two.

**Impact**

The source archive is looked up by object ID and then rendered image key. A copy can depend on the original entry. Once the original renders differently, the lookup falls back to importing the flattened image. The appearance can survive while masks, hidden content and editability disappear.

**Recommended work**

Give each placed object a stable reference to its editable source. Share immutable source data until a write, then fork it. Remap references on duplicate, paste, group and artboard duplication. Keep undo references valid and collect unused data only after the last reference is gone.

**Pass when**

Duplicate a masked, two-layer photo with a hidden detail. Change each side independently, delete either, undo, redo and cold reopen. Compare layer kinds, names, masks, visibility, source pixels and rendered pixels. Include two visually identical photos with different hidden content.

### D-02 · Both · Make Discard actually restore the saved revision

**Reproduced with failed IPC** · Design host

src/ui/design.tsx 130–156, 382–402 · src/ui/design-studio.tsx 355–390, 453–471 · vendor/graphics-engines/core.rs 315–322 · discard, confirm

Start from saved revision 1. Fail the save call, add a named frame or rectangle and wait for Retry save. Restore writes while pressing Discard edits and reload. UI/UX saved revision 2 and the frame SHOULD_DISCARD survived a full reload. Images reported “Save this project before switching editors” and lost its ready state.

**Impact**

The discard button uses ordinary open. That path can reuse a dirty canvas based on the last loaded bytes or prefer a recovery copy. Images also refuses to close a dirty document. A user can commit work they explicitly rejected or get stuck outside the canvas.

**Recommended work**

Use a dedicated discard operation. Pause pending saves, obtain and validate the latest database revision, bypass warm reuse and recovery for this action, then swap in that exact archive. Preserve the working copy if loading fails. Retire only its superseded recovery record after success.

**Pass when**

Repeat with and without a matching recovery key, under persistent and transient failure and after an external revision change. Every successful discard leaves the database revision and artwork unchanged, clears dirty state and still shows the saved version after restart. Retry must retain the edit exactly once.

### D-03 · Images · Prevent accepted imports from making the project unsavable

**Reproduced in native dev** · Images engine + storage

vendor/graphics-engines/core.rs 177–192, 300–311 · core-images.rs 101–149, 426–461 · src/ui/graphics-editor.tsx 175–187 · probe, image1280.png

In a saved project with a paint layer and three rectangles, import high-entropy JPEGs of 1024² and 1280² pixels. The 918,122-byte first file produced a 7,016,852-byte project. The 1,434,286-byte second import returned an object ID with no warnings. Snapshot then failed at 14,000,000 bytes. The database stayed at revision 6. Back failed. Undo enabled revision 7.

**Impact**

The picker bounds one source file. Saving includes editable photo data, rendered artwork and the rest of the composition. Snapshot failure precedes the normal save handler, so the header continued to say Editing and offered no Retry save. A crash here risks the latest work. For an oversized single photo, even composition export and undo call the same sync function that can refuse it. That last path is a code risk.

**Recommended work**

First stage imports and size-increasing changes against the full encoded document budget. Reject safely or offer a deliberate resize before commit. Show an explicit unsaved state and provide an editable rescue copy independent of the failing serializer. For large jobs move binary assets out of the single JSON field while retaining atomic revision updates.

**Pass when**

Run below, at and above the limit through picker, drop, brush and AI. Each accepted edit must save and reopen or remain recoverable with a working undo. Rejects preserve the last valid history and content. Check host and database limits together. Raising one number alone cannot close this.

### D-04 · Both · Make recovery durable and guard explicit Quit

**Reproduced quota failure + source risk** · Storage + desktop

src/ui/graphics-editor.tsx 37–58, 135–149 · src/ui/design-studio.tsx 315–325, 410–428 · src-tauri/src/lifecycle.rs 73–141 · vendor/design-engine/apps/studio-web/src/web.rs 138–154 · probe

After five saved Images revisions, four older backup keys remained. The first JPEG caused QuotaExceededError on a 9,355,808-character recovery value. SQLite still saved successfully. UI/UX panic recovery also uses browser storage. Tray Quit calls exit directly, while normal window release waits for a clean acknowledgement.

**Impact**

The recovery key on the canvas advances with props. Cleanup uses the project captured at open. Older entries accumulate and storage errors are swallowed. A crash before the next successful save can therefore leave no usable recent copy. Actual loss on tray Quit was not induced.

**Recommended work**

Write a bounded, atomic recovery record per profile and project in native storage, tagged with the base revision and edit sequence. Clean up the exact acknowledged record, retain newer edits, surface failure and reconcile stale copies safely. Reuse the existing clean-window handshake for Quit with an explicit cancel path.

**Pass when**

Run 100 saves across two projects. Force quota and disk failures, quit during painting and during a pending save, and kill only the QA process before and after acknowledgement. Reopen to the latest durable state or an explicit recovery choice. Verify bounded storage, no cross-project restore, no silent overwrite and cleanup on deletion.

## P1 · Should fix for production qualification

### D-05 · Images · Keep editor menus reachable at supported widths

**Reproduced in release** · Workspace UI

src/ui/graphics-editor.css 1–43 · src/workspace.css 652–710 · release900.png, img761.png, img1280.png

With Task open at 900 × 800 the editing area is 556 px wide. Its 465 px toolbar covers the menu row after Object. At 761 × 520 just 418 px remain and no composition menu label is visible. The window minimum is 760 × 520.

**Impact**

Users lose the visible path to Type, Select, Effect, View and other menus. A 1 px change from 760 to 761 switches from stacked panels to side by side.

**Recommended work**

Reserve space for host actions outside the rendered menu. Move lower-use actions into an accessible overflow menu. Collapse Task before the canvas becomes too narrow and offer easy restoration.

**Pass when**

At 760, 761, 900, 1000, 1280 and 1440 px with both Task states, open every top menu and reach import, export, undo and Photo tools by keyboard and pointer. Repeat at 100%, 125%, 150% and 200% display scaling.

### D-06 · UI/UX · Distinguish planned frames from a usable prototype

**Reproduced in delivery function** · UI/UX agent

src/ui/design-plan.ts 234–294 · src/ui/design-studio.tsx 171–203, 726–755 · src/ui/design-studio-bridge.ts 218–305

The detailed meal-plan fixture returned complete=true with three empty named frames, two root destinations and a Back action. The check counts visible names and destination IDs, collapses duplicate names and can infer Back from an inverse edge.

**Impact**

Continuation can stop even if the intended button, content or interaction is absent. This is a verified false positive in the completion function. No live model was used to generate those frames.

**Recommended work**

Track planned frame IDs and intended trigger nodes. Separate structural coverage from visual review and journey validation. Check missing content, duplicate names, invisible or obstructed controls and actual navigation including overlay dismissal.

**Pass when**

Reject empty frames and a wrong-control link in a detailed plan. Click through Home → Add → Meal selector → Add in Preview, verify the retained selection and back history after reopen, then rename a frame and ensure the host reconciles it without creating a duplicate.

### D-07 · UI/UX · Produce reusable components and readable design tokens

**Reproduced in plan and board functions** · Design system + agent

src/ui/design-foundation.ts 15–145, 319–389 · src/ui/design-plan.ts 100–151 · crates/router-core/src/core/design_brief.rs 268–300 · src/ui/design-studio-bridge.ts 219–238

The fixture board emitted 67 commands, all frame.create or node.create. Its example buttons and inputs are geometry. The plan validator also accepted a type scale of [0] and identical foreground and background. Manual components and variable bindings do work.

**Impact**

Changing a button master cannot propagate across independent rectangles. Bad scales and unreadable color pairs can enter the shared plan. Screen workers cannot create arbitrary instances under their current isolation rules.

**Recommended work**

Keep safe worker isolation. Let the host create agreed local masters and grant workers narrowly scoped insertion of approved instances. Validate positive type sizes and readable semantic pairs, test resolved fonts and flag clipping in rendered output.

**Pass when**

Change one primary button’s padding, a brand color and an error input variant. Verify instances across three screens and a modal update while local labels and overrides survive. Reject zero type, flag invisible text and check long labels after reopen.

### D-08 · Images · Surface lossy imports and preserve editable transfers

**Source finding + documented limitation** · Import and clipboard

src/ui/graphics-editor.tsx 175–188, 225–231, 303–314 · core-images.rs 7–8, 426–439 · vendor/graphics-engines/README.md

The engine returns photo import warnings. The host awaits the result and drops it. Drop uses only files[0]. Cross-project clipboard transfer carries rendered pixels. Composition routes SVG and PDF through the vector path while Photo tools places content inside the photo.

**Impact**

Users may think all dropped assets arrived, or that layers remained editable across projects. A successful open alone says little about fidelity.

**Recommended work**

Present file-specific warnings, target and layer consequences. Process supported drops as a batch or explicitly reject multiple files. Transfer native source references and bytes safely between projects or label a flattened paste before insertion.

**Pass when**

Use a layered PSD, transparent PNG, profiled JPEG, PDF and SVG with editable text, gradients and masks. Record exact, approximated and unsupported features per format. Verify two-file drop, missing fonts, corrupt input, undo and source-project deletion after paste.

### D-09 · Images · Make output scope and editable backup explicit

**Observed behavior + missing workflow** · Export + project storage

core-images.rs 441–462, 772–774 · src/ui/graphics-editor.tsx 197–221, 275–303 · vendor/graphics-engines/editor-policy.rs 16–35 · multi

Added a 300 × 180 board to a 1024 × 768 file. Board 0 remained active. PNG and SVG exported 1024 × 768, with SVG titled Artboard 1. The host supplies format only, 1× raster scale, JPEG quality 90 on white and generic artwork names. The Images toolbar offers no editable project copy.

**Impact**

Active-board export is valid but its scope is easy to misread. PNG/JPEG are flat and embedded SVG photos do not preserve photo layers. These files cannot substitute for a restorable project.

**Recommended work**

Show active board, dimensions, selection or all boards, output names, raster scale and JPEG settings. Offer a separate editable backup and import-as-new path with version and content checks. Keep export independent of save acknowledgement.

**Pass when**

Export two differently sized boards, including from Photo tools. Independently decode all files and compare dimensions, alpha, text, masks, fonts, gradients and color. Cancel a download and simulate a failed write. Restore a backup offline into a new project and edit both its type and photo mask.

### D-10 · Both · Qualify startup, interactive latency and memory

**Measured samples, needs benchmark** · Runtime + performance

src/ui/graphics-runtime.ts 12–62 · src/ui/design-studio.tsx 482–485 · src/ui/graphics-editor.tsx 125–150 · native, release-probe, probe

Images loads 256,817,813 bytes of WASM versus 28,232,340 for UI/UX. Native dev Images took 8.973 s to initialize and 19.017 s through reload. Release measured 6.865 s from creation flow through ready and 6.410 s through reload on a different fixture. The two texture imports took about 1.06 and 1.38 s including immediate recovery work.

**Impact**

These single measurements use different journeys and include startup overhead. They cannot establish percentiles or a release speedup. Synchronous encoding, repeated full snapshots and repeated failure retries warrant profiling.

**Recommended work**

Instrument fetch, compile, first usable frame, input delay, save, peak memory and document switches. Reuse an immutable snapshot for the same revision when safe, coalesce redundant writes and isolate expensive encoding. Profile large features before splitting the runtime.

**Pass when**

Proposed targets on agreed minimum hardware over 30 runs are p95 under 5 s to a usable cold canvas, 2 s on warm reopen and 50 ms input-to-paint during editing. Record 30-minute brush, zoom and switch traces, 4K output, fallback rendering and memory after closing.

### D-11 · Both · Verify real provider edits and protected manual work

**Evidence gap** · AI integration QA

src/ui/design-studio.tsx 682–757, 805–862 · src/ui/graphics-engines.ts 27–55 · scripts/verify-design-parallel.mjs 72–148

Controlled proposals proved batch execution, save receipts, rollback, stale rejection and worker ordering. Images changes its command catalog by view and requires a continuation to use the new catalog. No authenticated inference ran.

**Impact**

A replay cannot establish whether each route can inspect, edit and finish a real project, respect a manual change or accurately explain a partial result. The Images editor alone supplies no photographic synthesis provider.

**Recommended work**

Run consented benchmark briefs on each supported provider and representative Auto and Advanced routes in disposable projects. Record input scope, route, timing, tool view, changed IDs and saved revision without storing private prompts in shared evidence.

**Pass when**

Complete one responsive UI journey with error recovery and one photo-plus-vector poster. Interrupt during a layer edit, change the selected photo, cancel a worker, resume and simulate quota exhaustion. Preserve manual content and other projects, avoid duplicate frames and never report an unsaved edit as delivered.

### D-12 · Both · Gate releases on native editing and recovery

**Verified CI gap** · Windows QA + release

.github/workflows/windows.yml 1–33 · scripts/verify-ui-ux-native.mjs 24–136 · scripts/verify-images-native.mjs 23–147 · README.md 82

Windows CI builds and runs unit tests. It does not invoke the three editor browser suites or the two native Design journeys. The examined executable and NSIS installer both returned NotSigned. Browser checks force software rendering. Native Images reload only checks that the reopened SVG has an SVG root and the saved revision matches.

**Impact**

A green build can ship the failures above. The local executable test did not exercise a fresh installation, an in-place upgrade or authenticated provider accounts.

**Recommended work**

Add deterministic regressions for findings 01–04 to CI, then run the local editor suites. Gate public distribution on a signed install and upgrade matrix with real WebView2, hardware and fallback traces. Compare the reopened layer tree and pixels as well as file signatures.

**Pass when**

Fail the pipeline when any regression is deliberately reintroduced. Install offline as a standard user with prerequisites present, upgrade a profile containing legacy projects, restart, reopen, export and verify recovery and notices. Archive versioned evidence for the exact installer.

## P2 · Should improve for professional workflows

### D-13 · Both · Avoid new revisions on clean navigation

**Reproduced in release** · Design persistence

src/ui/design.tsx 77–83, 189–209 · src/ui/design-studio-bridge.ts 377–402 · crates/router-core/src/database/designs.rs 93–127 · release-probe

After a successful UI/UX save, pressing Back with no further edits changed the database revision from 2 to 3. The archive was 3,045 bytes both times. Agent context preparation also flushes unconditionally.

**Impact**

A clean exit unnecessarily advances the conflict token, updates gallery ordering and incurs a full archive write. Equal lengths alone do not prove byte identity.

**Recommended work**

Skip persistence for an acknowledged, unchanged document when there is no pending receipt, plan change, initial save, migration or recovery. Keep the final dirty check.

**Pass when**

Assert zero extra writes on clean Back and context reads. A genuine edit, recovery save, migration and delayed AI receipt must each commit correctly. Verify an edit during save remains dirty.

### D-14 · Images · Keep composition context while retouching

**Observed workflow limitation** · Images UX

core-images.rs 26–53, 150–193, 385–423 · src/ui/graphics-editor.tsx 243–273 · photo.png

Photo tools switches the working view to the selected photo document. The header provides a return control but gives little indication of the parent object or artboard. A fresh paint layer shows transparency in isolation.

**Impact**

Retouching relative to vector text, a clipping shape or nearby objects requires repeated switching. Users may import into the wrong layer scope.

**Recommended work**

Show a board and active-object breadcrumb, highlight the parent selection and optionally preview the composed result while painting. Restore the previous zoom and selection and state where import will land.

**Pass when**

Paint beneath vector type in a rotated, clipped photo. Verify preview alignment and final export, no duplicate undo entries, and correct return to the original board after switching between two photos.

### D-15 · Images · Start at the intended size and color settings

**Source finding** · Images UX

src/ui/design.tsx 462–520 · vendor/graphics-engines/core-vector.rs 78–83 · core-images.rs 643–699

New Images projects always start at 1024 × 768. The project dialog takes a name, type and description. Paint layers default to the active board and enforce a 32-million-pixel limit.

**Impact**

Changing dimensions later can leave existing artwork off-board or produce unexpected cropping. Document setup exists but is easy to miss.

**Recommended work**

Keep quick creation and offer optional dimensions, units, background and profile or a first-image size choice. Explain physical-size and raster resolution limits before creating a paint layer.

**Pass when**

Create portrait, square, transparent icon and print-size projects. Verify exact board bounds, first photo placement, paint-layer alignment and exported pixels. Check that changing board dimensions leaves existing sources intact.

### D-16 · UI/UX · Qualify responsive layouts, typography and handoff

**Coverage gap** · UI/UX QA

scripts/verify-design-studio.mjs 1144–1235 · src/ui/design-studio.tsx 585–610 · src/ui/design-studio-import.ts 12–75 · docs/design-studio.md 11, 79–97

Current checks prove vertical auto layout, a local component and instance, a bound color, prototype launch and archive round-trip. Legacy text conversion uses Inter and some legacy associations survive only in Original backup.

**Impact**

This leaves uncertainty around nested layout, variants, overrides, missing fonts, complex scripts, developer inspection and editable interchange.

**Recommended work**

Build a checkout fixture with nested hug/fill containers, grids, component variants, instance overrides, overlay and invalid-field state. Review Inspect values and compare exported files in independent readers. Surface migration differences before conversion.

**Pass when**

Resize to 320, 390, 768 and 1440 px. Check Hindi, Arabic, long English labels and fallback fonts offline. Compare constraints, component links, variables, measurements, line breaks and prototype destinations through reopen and supported FIG, PDF, SVG and raster output.

### D-17 · Both · Verify full keyboard and assistive access

**Coverage gap + observed layout issue** · Accessibility QA

src/ui/graphics-editor.tsx 84–103, 225–299 · src/ui/graphics-editor.css 8–16, 36–46 · src/ui/design-studio.tsx 943–954 · ui761.png

The image canvas is focusable with an accessible label and no default focus outline. The UI/UX iframe has a title. At 761 px the floating toolbar reaches the edge and its last icon is partially clipped. The tests cover selected shortcuts.

**Impact**

Visible tool catalogs and labels cannot establish screen-reader access, discoverable focus or usable keyboard-only selection inside a drawn canvas.

**Recommended work**

Check the Windows accessibility tree with Narrator or NVDA. Add a visible focus indicator, consistent shortcuts and accessible equivalents where controls are unreachable. Preserve focus across dialogs and switches between Task and editor.

**Pass when**

Without a mouse, create, rename, reorder, hide and lock a layer, change a property, undo, export and recover from a save error in each editor. Announce tool, mode, selection and save outcome. Repeat with high contrast and reduced motion.

### D-18 · Images · Prove complex raster and vector editing under load

**Coverage gap** · Graphics QA

scripts/verify-graphics-engines.mjs 102–140, 192–259, 346–455 · vendor/graphics-engines/README.md

The running catalog reported 99 composition tools and 70 photo tools. The test exercises a real brush, mixed content and history. Clone Stamp, Mixer Brush, Quick Selection, Pen and Shape Builder are checked largely by presence.

**Impact**

A visible control can still produce incorrect pixels, alpha fringes, stale masks, broken pressure response or a failed undo after a long edit.

**Recommended work**

Use a fixed poster containing paths, compound shapes, outlined and live type, gradients, a photo with masks, adjustment layers and a clipping group. Compare rendered baselines in both modes after each operation.

**Pass when**

Perform pen handle edits, shape building, boolean operations, text reflow, edge selection, clone/heal, masked curves, blend changes and pen pressure on hardware. Undo and redo 50 operations, reopen, edit source layers and compare PNG, JPEG and SVG with documented tolerances.

## P3 · Nice to have as usage expands

### D-19 · Both · Make larger project collections easier to manage

**Product improvement** · Project gallery

src/ui/design.tsx 245–306 · crates/router-core/src/database/designs.rs 42–51

The current gallery lists project type, name, description and date with open and delete. Its query returns all project summaries.

**Impact**

With many similar projects, users must open files to recognize artwork, and safe experimentation is harder.

**Recommended work**

Add local thumbnails, search, rename and a clearly independent duplicate once source ownership and recovery are reliable. Keep project artwork out of global caches and scope thumbnails by profile.

**Pass when**

Find one of 200 projects, duplicate a multilayer file, edit the duplicate, rename it and remove the original. Verify all assets remain editable and no other profile can see the thumbnail.

### D-20 · UI/UX · Define a team-library and review workflow if needed

**Optional product scope** · Product + platform

docs/design-studio.md 85–96 · src/ui/design-studio-bridge.ts 53–69

Local components, styles and variables exist. Shared library publication, live multiplayer and standalone plugin services are deliberately outside this embedded editor.

**Impact**

A solo project can succeed without them. A team expecting synchronized design systems or shared live reviews has no verified equivalent here.

**Recommended work**

Prioritize local library import, versioned updates, review snapshots and a concise developer handoff. Add network collaboration only if it becomes a product requirement with explicit access control and conflict handling.

**Pass when**

Update one shared component in two test projects. Preview the diff, accept in one, decline in the other, preserve overrides and roll back offline. If sharing is offered, verify revocation and project isolation separately.

## Execution order and release decision

1. **Preserve user work.** Convert 01–04 into failing regression tests first. Fix photo source ownership in parallel with discard, then make recovery and archive limits consistent. Reopen old projects from copies before allowing any migration write.
2. **Qualify the workflows.** Address 05–12. Run the UI prototype and layered poster fixtures on the release binary and installer. Capture the selected board, content tree, rendered output, revision, latency and warning state. Test the same briefs with manual edits during generation.
3. **Extend professional coverage.** Work through 13–18 once the data model is stable. Schedule 19–20 based on collection size and actual team demand.

### Reproduction notes

- **Duplicate test.** On a transparent 256 × 256 photo, draw a blue stroke from (10,10) to (100,100), create Retouch and draw red from (80,40) to (120,180). Run `photo.finish`, `edit.duplicate` with dx 300 and open both object IDs via `photo.edit`. Draw green only on the original, finish, reopen the copy, wait for save and reload the project. Inspect the internal photo layer list separately from the composition objects.
- **Size test.** Each image was generated locally in a canvas. Initialize a 32-bit state to 37 for each image. For each RGBA byte update it with `(Math.imul(state,1664525)+1013904223)>>>0`, use the high byte for RGB and 255 for alpha, then encode JPEG at quality 0.92. Import in ascending size through `studio.import`. Record snapshot, status, persisted revision, storage errors and Back behavior. This stresses compression and is not an average photo size estimate.
- **Discard test.** Use the isolated `scripts/design-studio-fixture.tsx` harness. After initial save, set `window.failSave = true`, create the edit and wait for Retry save. Set it to false and click Discard in the same event turn. Wait through two autosave intervals, compare persisted content, reload and inspect the named frame. The Images run failed before it could complete the reopen.
- **UI delivery test.** Use `tests/design-plan-fixture.ts`. Supply `studioDelivery` three visible frame roots in fixture order with IDs 1–3 and empty children. Assign root destinations 2 and 3, then a Back action. The function reports zero pending screens and zero missing links. Separately set text equal to background and typeScale to [0] in a cloned fixture and run `validateStudioPlan`. Both observations concern function behavior, not observed live AI output.

**Verdict — hold general release.** The successful editing and export paths are worth retaining. Close the four data-integrity issues and repeat the checks against a signed installed candidate before trusting production work.

**Not checked in full** — live provider inference or costs, a clean install or upgrade, real disk exhaustion or process termination during save, every vendored tool, independent third-party file round-trips, a GPU and pen device matrix, assistive technology and extended load. No application source, saved user projects or provider accounts were changed by the audit.

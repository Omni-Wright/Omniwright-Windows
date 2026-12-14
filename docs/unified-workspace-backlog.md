# Shared workspace follow-ups

Code uses the Agent task conversation, scoped file context and explicit proposal review.
The remaining shared UI follow-ups are listed below.

## P0 — remove product fragmentation and protect work

### P0.5 Explicit, revision-safe review and Apply

- **Problem:** an ambiguous “Review changes” link opened Preferences; navigation
  also must not write generated edits.
- **Action:** route all Code review entrances to Proposed changes. Validate captured file revisions and retain failed proposals.
- **Acceptance:** review stays in Code; no-proposal state is clear; file conflict
  or save failure preserves the proposal; discarding and applying are deliberate.
- **Status:** **Verified locally** for native routing; component coverage checks
  Apply, conflict, failure and scoped ownership behavior.

### P0.6 Destructive actions respect the whole workspace

- **Problem:** compact task actions must not bypass document/proposal/tool
  release checks. Late deletion responses must not clear another task.
- **Action:** consult the workspace before deleting its task; keep the task and
  dialog on rejection; capture the owner across asynchronous deletion.
- **Acceptance:** dirty buffers, active work, pending proposals or native release
  rejection prevent deletion. Completion for task A never clears task B.
- **Status:** **Implemented**, with focused race and workspace guard tests.

## P1 — consistent everyday experience

### P1.2 Internal Design widgets use the same UI scale

- **Action:** extend the graphics theme contract to include UI typography,
  spacing and control density; apply it to both UI/UX and Images engines without
  changing text inside artwork.
- **Acceptance:** canvas toolbars, inspectors, dialogs and menus follow the same
  product scale; zoom does not scale application chrome; document text retains
  its own fonts. Verify both native engines and OS scaling.
- **Status:** **Pending.** Shared shell and engine palette adaptation already
  exist; that does not establish internal typography parity.

### P1.5 A single Settings information architecture

- **Action:** group Appearance, Editor, Project, Accounts, Models, Context,
  Permissions, Shortcuts and About under the product settings experience. Keep
  scope explicit: application versus current project. Route specialist controls
  to existing native implementations until migrated.
- **Acceptance:** no competing unlabeled settings destinations; search finds
  both application and editor preferences; changing account/theme does not reset
  the project or draft; Back returns to the originating tool.
- **Status:** **Partial.** Explicit entrances and return navigation exist;
  the engine settings interface has not been consolidated into product Settings.

### P1.6 Responsive editing and panel behavior

- **Action:** collapse navigation at medium widths and use task drawers at narrow
  widths. Preserve document space; never shrink three persistent columns until
  the editor becomes unusable.
- **Acceptance:** native checks retain more than 400px of editor width at 900
  and 760px, keep the selector centered and preserve document state on resize.
  Drawer open/close must remain keyboard accessible.
- **Status:** **Verified locally** for widths/state; full drawer focus trapping
  and restoration remain P1.8.

### P1.8 Keyboard, focus and accessibility pass

- **Action:** verify a predictable path through rail, header, navigator, editor,
  task pane and composer. Avoid duplicate shortcut execution between host and
  editor. Make menus dismissible, disclose state and restore focus after dialogs.
- **Acceptance:** Escape/outside input closes disclosures; handled editor keys
  are not replayed by global handlers; drawers and modal dialogs trap/restore
  focus; status updates and actions have accessible names.
- **Status:** **Partial.** Disclosure dismissal and shortcut handling are fixed;
  full keyboard-only, screen-reader and high-contrast inspection remains.

### P1.9 Consistent empty, busy and error states

- **Action:** distinguish no task, no project, project loading, no proposals,
  generation, waiting for input, run failure and saved changes. Offer a relevant
  next action. Keep technical diagnostics under Context or tool details.
- **Acceptance:** a task can be started without an editor onboarding wall;
  errors stay attached to their task/document; the composer remains reachable.
- **Status:** **Partial.** Code task/review/loading states are implemented;
  cross-product copy and error-recovery review remains.

## P2 — deeper workflow integration

### P2.2 One recovery story across tools

- **Action:** present recoverable drafts, unsaved code, staged proposals and
  artwork recovery in their original project/task, using existing stores first.
- **Acceptance:** crash/restart restores the correct owner; users can compare or
  discard recovery; stale recovery never replaces a newer saved document.
- **Status:** **Partial.** Existing draft/buffer/design recovery is retained;
  a unified recovery interface and crash matrix remain.

### P2.3 One command discovery experience

- **Action:** extend existing command search with global destinations, layout,
  task, project, review and canvas commands. Preserve specialized native actions.
- **Acceptance:** one keyboard entrance can find product and editor actions;
  scope and disabled reasons are visible; no duplicate command names.
- **Status:** **Partial.** Native command search is reachable through Tools;
  cross-product command registration remains.

### P2.4 Unified document/task identity across creation tools

- **Action:** define shared labels for project, task, document, context and result.
  Let Chat, Code and Design expose the same ownership signals while retaining
  domain-specific editable data and appropriate review models.
- **Acceptance:** users can tell where work is saved and what a task can access;
  identical labels do not imply that unrelated projects share context.
- **Status:** **Partial.** Code ownership is explicit; Design uses the shared
  header and compact task treatment. Product-wide terminology remains to review.

## P3 — polish and release quality

### P3.1 Interaction and visual QA matrix

- **Action:** cover light/dark/device theme, 100/125/150/200% scaling, small and
  large windows, long labels, empty/large projects and busy/error states.
- **Acceptance:** no clipped commands, inaccessible composer or competing scroll
  containers; focus and contrast remain legible. Preserve screenshots for review.
- **Status:** **Partial.** Native light/dark and narrow-window evidence exists;
  scaling, long-content and high-contrast cases remain.

### P3.2 Real-provider and recovery journeys

- **Action:** exercise task generation, quota/account recovery, interruption,
  review and continuation against connected providers in isolated projects.
- **Acceptance:** model/account ownership and context are preserved; proposed
  changes are not duplicated or applied implicitly after recovery.
- **Status:** **Pending for this redesign.** Mocked tests and native manual
  tools do not establish live provider completion.

### P3.3 Installed-build verification

- **Action:** package and install the final app; repeat native navigation,
  ownership, editing, graphics save/export, offline assets and teardown checks.
- **Acceptance:** the installed build contains current assets/licenses, starts
  without development servers and releases native services on exit.
- **Status:** **Pending for this redesign.** Local dev verification is distinct
  from installer validation or deployment.

### P3.4 Design-system maintenance

- **Action:** document host/engine ownership and component usage, remove unused
  parallel styles and fixtures, keep existing notices, and update the graph.
- **Acceptance:** one maintained native verifier covers the Code workspace;
  future changes use shared tokens and update affected callers/tests.
- **Status:** **Implemented**, with final build/graph refresh recorded separately.

## Delivery order and completion gates

1. Complete P0 ownership/navigation/review safety before visual polish.
2. Complete P1 consistency and the Images startup gate before claiming the
   product-wide redesign finished.
3. Implement P2 execution/recovery through existing services, preserving explicit
   permissions and document ownership.
4. Finish P3 real-provider, accessibility and installed-build evidence before
   claiming release readiness.

This file deliberately keeps incomplete items visible. A shared palette or
passing Code screenshot is not completion of the entire product backlog.

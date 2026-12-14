# Omniwright design system

Chat, Code, Design and Settings share one product shell and permanent navigation rail.
`src/design-system.css` owns the shared OpenChamber light/dark palette, system typography,
conversation composers, navigation, controls and focus rings.
`src/openchamber-code.css` owns Code workspace proportions and tools; `src/brand.css` supplies Omniwright artwork.
The bundled Inter font remains available in `src/assets/`; its license is under resources/licenses/.

`src/ui/workspace-header.tsx` owns headers. `src/product-workspace.css` owns compact task
conversations, project navigation and responsive panels. Use the existing button,
field and project card classes and semantic `--pr-*` tokens for new UI.

Code contains the Agent task conversation, project file context and proposal review.
Selecting a file shares it through the scoped native read boundary. Proposed edits
require explicit Apply and an expected file hash. Global navigation preserves the
conversation and drafts; Rust persists shared files and proposals per task. Appearance
preferences retain file panel visibility. Rust also owns the tool loop, approval and
command journal; the Solid interface renders its state. See
[the agent integration notes](../vendor/agent-engine/PROMPT_ROUTER.md).

Design keeps its existing WASM editors. Their canvas/tool rendering belongs to their
engines; the surrounding shell and project library use shared product tokens. Accounts,
projects and conversations remain owned by the host.

Use a permanent 44px navigation rail, 292px secondary sidebar, 44px toolbar, 32px controls,
28px icon buttons, 6px control corners and visible 2px accent focus rings. Typography
uses 12.5px metadata, 13.5px UI, 14px body, 22px empty-state titles and 24px page headings.
The rail keeps the same position on every route, including when a sidebar is collapsed.
Below 1000px, secondary sidebars use drawers without moving global navigation. Document and artwork
colors remain separate from the application palette.

`node scripts/verify-navigation-native.mjs` checks native navigation, responsive Code
file panels, drafts and browser history in an isolated QA profile. Images verification
uses `node scripts/verify-images-native.mjs` for import, autosave, reopen and export.
These local checks do not establish installed release or live provider behavior.

`node scripts/verify-uniformity.mjs` checks shared colors, typography, navigation geometry,
conversation composers and draft continuity across Chat, Code, Design and Settings,
in light/dark themes at desktop and narrow widths. Its IPC is synthetic.

# App-wide local collaboration

Select **Collaborate** in the workspace rail from Chat, Code, Design or Settings. Code's toolbar and command palette open this same room. **Back to workspace** or Escape hides it; switching workspaces keeps the connection and room history. **End room**, **Leave room** and app exit disconnect peers. A listener starts only when you explicitly start a room.

Enter distinct display names, select a private IPv4 network and choose **Start room**. Send the single-use invitation privately to one person; it expires after two minutes. Both participants must compare their verification code through a trusted conversation and choose **Codes match**. The host can pair up to nine direct peers, one invitation at a time, and remove individual peers. Debug builds additionally allow loopback for local testing. There is no public relay or internet fallback.

**Everyone** messages pass through the host to connected participants. Private messages, source reviews, file offers and snapshot data go only to the selected direct peer. Guests can privately address their directly connected host; a participant name in the roster does not create a guest-to-guest private link. All links use the existing Noise protocol with invitation secrets and two-sided approval. Joining grants no access to provider accounts, API keys, memories, directories or tools.

## Share a file or saved workspace

1. Choose a private recipient. Select a local file, or select **Prepare saved conversation**, **Prepare saved Code conversation** or **Prepare saved design snapshot** in the current workspace. Preparation reads only the selected item. Review the preview and metadata, then choose **Offer**.
2. The peer sees the name, type, length and SHA-256 fingerprint. Content transfers only after **Accept item**. The sender and recipient can cancel. Transfers are limited to 16 MB per item, use ordered bounded chunks and discard partial data after a disconnect or 90 seconds without another chunk.
3. The recipient verifies the final byte length and SHA-256 before any save/import controls appear. **Save a copy** opens a native file dialog, preserves the extension, refuses an existing destination and verifies the written bytes. Cancelling the dialog writes nothing. Received files never open or execute automatically.
4. For an Omniwright snapshot, **Import as new workspace** validates its schema and creates a new local record. Existing workspaces, drafts, source files and editor canvases are not overwritten. Open the imported item from the chat list or Design gallery. **Discard received item** removes the in-memory copy from this window.

Saved conversations include all completed user/assistant text, up to 2,000 messages and the size limit. Incomplete answers, tool messages, attachment bytes, provider configuration and private memories are excluded. Message text itself may contain sensitive details: review before sending. A received conversation becomes a new Chat containing a quoted, untrusted reference, rather than impersonating local assistant actions or restoring remote system instructions.

Design snapshots cover App, Website, UI/UX, Images, legacy pixel/vector and Video projects through saved design storage. Import validates the document and editor type, removes the source AI receipt and creates a separate project at revision zero. Unsaved edits and assets stored outside the saved document are excluded. Video media may need to be copied separately and relinked on the recipient's device. Share a local export when a portable output is preferable.

File sharing supports DOCX, PDF, PPTX, XLSX, CSV, TSV, text, Markdown, JSON, PNG, JPG/JPEG, WebP, SVG, Omniwright image/photo/video files, MP4, WebM, WAV and MP3. A selected document or spreadsheet is transferred as file bytes; it does not grant control of a local document application. Upgraded clients are required for file/snapshot messages; older clients reject unsupported messages and need a new invitation after upgrade.

## Review and retention

Code retains its [selected source review and explicit Apply workflow](../../Omniwright-Code/docs/code-local-network.md), including stale-file checks. App-wide collaboration uses save/imported copies; simultaneous edits of the same live canvas or document are not synchronized.

The room retains the latest 200 chat entries and at most 10 pending item offers in memory. Only one received item and one outgoing transfer are active per window. Leaving clears local room state. Recipients can retain copies they saved or imported. Physical LAN routing, Wi-Fi client isolation and firewall policy still determine reachability; no router port mapping is performed.

Tests cover acceptance, recipient isolation, ordered chunks, size/hash rejection, interrupted transfers, workspace navigation, native TCP pairing and creation of separate imported workspaces. These local checks do not qualify separate physical machines or firewall configurations.

See the [local verification record](local-network-checks.md) for commands, observed desktop checks and remaining limits.

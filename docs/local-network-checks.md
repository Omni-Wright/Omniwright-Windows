# Local collaboration checks — 15 December 2026

Implemented in the Omniwright 0.2.0 update. Independent sibling versions remain 0.1.0.

- `npm test`: 278 tests passed across 48 files. Includes app-wide room lifetime, private metadata offers, acceptance, ordered chunks, hash/length checks, explicit imports and disconnect cleanup. Nine focused transfer tests also cover a complete 16 MB item, cancellation during the final chunk delay, an old send failure after a new offer, an old acceptance failure after a new receipt, and the 90-second inactivity timeout.
- `npm run typecheck`: passed. Repository/version tests: 14 passed. All five products' version checks passed across 144 files.
- Native LAN tests passed, including real TCP pairing, two-sided approval, single-use invitations, bounded file messages and chunk delivery. Snapshot tests cover all seven design types, separate imported records, complete older conversation text, workspace boundaries and invalid imports without partial records.
- The full native run passed its LAN, document and integration checks; one existing Code automation test, `independent_audits_run_in_fresh_sessions_and_stop_the_goal`, exceeded its time limit under parallel load. Its isolated rerun passed, followed by a complete serial core run (`node scripts/native.mjs cargo test -p router-core --lib -- --test-threads=1`): 231 passed, one ignored. The original parallel full run remains recorded as a timing failure.
- Built the desktop executable with `node scripts/native.mjs cargo build -p omniwright-desktop --bin omniwright --features developer-tools`.

Follow-up transfer fixes keep asynchronous send and acceptance results attached to their original transfer. A cancelled send cannot emit a later completion or clear a newer outgoing item; a failed old acceptance cannot discard a newer incoming item. Cancellation tracking no longer accumulates old transfer IDs.

The three-profile desktop verifier passed again with these fixes. Its first attempt stayed on **Opening workspace** beyond the verifier's 15-second navigation limit and reported no page errors; the subsequent run completed all checks. The startup delay remains a separate observation.

- `node ../Omniwright-Code/scripts/verify-lan-native.mjs` passed on three isolated Windows profiles using encrypted loopback links. Verified private chunked Unicode file transfer, separate Chat and UI/UX snapshot imports, isolation from the third peer, Code/Design/Settings navigation, source review credential checks, stale-file rejection, explicit Apply, CRLF preservation, participant removal and teardown. Repeated after correcting narrow-screen layout; passed again. Desktop and 390px screenshots were inspected.

Artifacts: `artifacts/lan-native/chat.png`, `artifacts/lan-native/app-wide-desktop.png`, `artifacts/lan-native/app-wide-mobile.png`. The verifier creates disposable source fixtures and uses only its separate `local-room-qa-*` profiles.

Separate physical computers, Wi-Fi client isolation, firewall combinations, sustained large-room load and simultaneous live document/canvas editing were not qualified. No installer or deployment was produced for this change.

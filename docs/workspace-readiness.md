# Omniwright desktop readiness

**12 December 2026 · Product scope · Windows x64 first**

Omniwright is a desktop AI harness. People connect an existing provider account, bring in work and decide what the assistant can see and do. The product should help someone finish a report, revise a design, investigate a question or ship a code change in the same workspace.

There is no Omniwright login, subscription, hosted model, cloud storage service or relay. The existing [provider setup](../README.md) is the starting point. AI requests use a supported connection and the provider's own permissions, network, plan and quota. A subscription alone does not establish access to every model, modality or tool. Local history, manual work and saved files should remain accessible when a provider is unavailable. No local inference engine, weights, GPU provisioning or offline AI requirement belongs in this plan.

## How to judge a release

Use the [product checklist](workspace-readiness.csv) to collect evidence. Each row is a testable outcome. **Needs evidence** means the outcome has not been qualified on a common release candidate. It says nothing about how much code exists. See the [document workflow checks](workspace-document-checks.md) and the earlier [Code test report](code-production-verification.md) for evidence from development builds.

| Priority | What it decides |
| --- | --- |
| P0 | Can a person install Omniwright, connect a supported provider, complete representative work in each shipped surface and leave with control of their data? |
| P1 | Can that person rely on it every day across long, varied projects, interruptions and different providers? |
| P2 | Can advanced agents, integrations and direct LAN collaboration be enabled for their intended users? Qualify each independently. |
| P3 | Which specialist workflows can be advertised as professionally supported? |
| P4 | Which new platforms and integrations justify ongoing support? |

Any data loss, unauthorized action, unintended disclosure, wrong-account request or false claim of a completed write blocks the affected release. A specialist feature that compromises shared workspace integrity becomes a P0 issue. Otherwise a failed specialist check blocks that capability. Keep unqualified workflows explicitly experimental or unavailable in the stable build.

## What changes from the earlier plan

- Retain the existing account installers, isolated profiles, Auto and Advanced selectors. Test their behavior in real tasks before adding more providers.
- Retire the local model requirements in the [earlier Code checklist](code-production-backlog.csv), including P0-25 and the offline inference portions of P0-18, P1-28, P1-29 and P1-33. Keep context, cancellation, recovery and manual offline checks. Replace local model testing with supported provider and account tests.
- Keep Code project trust, scoped permissions, explicit Apply, process cleanup and signed installation as shared safeguards. Move Android SDK setup, device operation and debugger depth to Android qualification. Run ordinary Code workflows without any Android SDK installed.
- Evaluate LAN separately on real machines. No participant needs an Omniwright account. Joining a room grants no access to provider credentials, private memories, tools or other workspaces.
- Keep the current Chat, Code and Design surfaces. General work is a user journey across those surfaces. A report, data analysis or project brief should be possible without creating a code repository or opening an emulator.

## Acceptance checklist

### P0 · Personal release

| ID | Area | Acceptance test |
| --- | --- | --- |
| OW-P0-01 | Install and reopen | On clean Windows without developer tools or a provider account, install a signed package as a standard user. Open Chat, Code and Design, save local work, restart offline and reopen it. Offer provider setup at the point of AI use. |
| OW-P0-02 | Existing provider accounts | Test OpenAI, Claude Code and Antigravity separately where supported and authorized. Install or repair the runtime, connect an existing account, send a live task, restart, reconnect, sign out and revoke access. Keep standalone provider installations isolated. |
| OW-P0-03 | Routing and cost control | Use two accounts and two projects. Pin an exact route in Advanced. In Auto, show the actual provider, account and model. Simulate exhausted quota and unsupported image input. Never silently send private context to an unapproved destination or consume another account's allowance. |
| OW-P0-04 | Interrupted conversation | Disconnect mid-answer, expire authorization and retry. Preserve the prompt, attachments, partial answer and pending decisions. Stop prevents further work. Resume or start a clearly identified retry without repeating a completed tool action. |
| OW-P0-05 | Context and memory boundaries | Use the same file name and different unique markers across two profiles, projects, chats, designs and folders. Inspect outbound context after switching, resuming, compacting and changing accounts. No foreign marker may appear. Verify memory removal and an explicit handoff. |
| OW-P0-06 | Inputs and attachments | Attach a PDF, screenshot and text file. Show what was read, what was excluded and which provider will receive it. Explain unsupported, password-protected, oversized, modified or unreadable files. Never claim to have read a skipped attachment. |
| OW-P0-07 | Trusted actions | Treat instructions inside an uploaded document, web page, repository or tool output as untrusted content. Opening a folder cannot run its code. Show the destination, command or diff before consequential actions. Test denial, changed targets and revoked approval. |
| OW-P0-08 | Save, undo and recovery | Interrupt a multi-file change and a design save. Edit a target externally before approval. Recover drafts, original versions and incomplete operations without losing a newer edit. Verify the result from disk before reporting success. |
| OW-P0-09 | Chat and general work | Use a brief and a spreadsheet to produce a shareable summary. Trace factual claims to the selected inputs, independently reconcile the key totals, correct one assumption and reopen the saved result outside the app. No development project should be required. |
| OW-P0-10 | Design completion | Start from a supplied asset, propose a change, refine it manually, undo one step and reopen the editable source. Verify the requested PNG, JPEG or SVG export independently for dimensions, content, transparency where supported and any stated limitations. |
| OW-P0-11 | General development | Run a web project and a Python project with no Android tools. Reproduce a failure, inspect source, propose changes, reject one, approve the corrected diff and rerun the relevant test. Preserve uncommitted work. Report actual exit status. |
| OW-P0-12 | Privacy and diagnostics | Trace a fresh launch, account refresh, attachment upload, tool invocation and crash recovery. Explain destinations and retain only necessary data. Check exported diagnostics for provider credentials, private messages, source, attachment contents and room secrets. |
| OW-P0-13 | Reliability under load | Run a long chat, a large design and build output together. Type, navigate, stop and close while busy. Measure input latency, memory, owned child processes and disk growth over 24 hours including sleep and restart. Verify unrelated processes survive. |
| OW-P0-14 | Release and rollback | Freeze one build and record hashes, OS, dependencies and skipped tests. Run native and UI tests, install, migrate a legacy profile, interrupt an upgrade, restore a compatible backup and uninstall without deleting user work. |

### P1 · Daily use

| ID | Area | Acceptance test |
| --- | --- | --- |
| OW-P1-01 | Conversation lifecycle | Search a long history, load older messages without scroll jumps, branch from an earlier point, edit and resend, recover drafts and restore the correct task after restart. Show how archive, export and deletion affect stored history. |
| OW-P1-02 | Project knowledge | Pin sources and instructions, inspect what will be sent, exclude a sensitive folder, replace a source and see stale references marked. Provide inspectable, correctable and removable memories with clear project scope. |
| OW-P1-03 | Provider compatibility | Maintain a tested matrix for streaming, context limits, files, images, reasoning controls, tool calls, usage and resume per supported adapter and model. Distinguish unknown quota from zero. Test runtime update failure and rollback. |
| OW-P1-04 | Research and synthesis | Where web access is available, compare conflicting sources with dates and working references. Distinguish retrieved facts, user files, estimates and missing evidence. Allow a files-only task and retain its source restrictions across retries. |
| OW-P1-05 | Documents and presentations | Turn a brief into an editable report and a slide deck. Revise a selected section, export supported formats and open them in independent viewers. Verify page breaks, layout, fonts and links. Preserve the original. |
| OW-P1-06 | Data analysis | Load CSV and spreadsheet data with missing values, dates and formulas. Inspect the calculation, generate a chart and reconcile totals independently. Export a reusable result with assumptions and an explicit treatment of unsupported features. |
| OW-P1-07 | Reusable outputs | Find generated files by project and task. Open a prior revision, compare, rename, export or restore it. Distinguish an in-chat preview from a verified disk save. Retain the most recent edits on failure. |
| OW-P1-08 | Cross-workspace handoff | Approve one brief for Design and one design asset for Code. Show exactly which revision each receives. Changing the original prompts an explicit refresh. Unrelated conversation history stays private. |
| OW-P1-09 | Design daily use | Exercise editable UI layouts and image compositions, fonts, masks, photo tools and manual changes during AI proposals. Compare viewport and export fidelity on large files. Test recovery after interruption and missing assets. |
| OW-P1-10 | Development daily use | Use representative frontend, backend, API, automation, data and systems repositories. Verify discovery, navigation, diagnostics, terminal, builds, tests, preview and Git review. Track language-specific capabilities separately. |
| OW-P1-11 | Agent execution | Show progress, active tool, pending decisions, changes and failures. Pause for clarification, accept a correction, cancel, restart and verify no duplicate side effect. Allow a user to review and restore checkpoints. |
| OW-P1-12 | Accessibility and consistency | Complete the primary tasks with keyboard navigation, a screen reader, light and dark system themes, scaled displays and narrow windows. Verify focus, shortcuts, menus, search and error recovery behave consistently. |
| OW-P1-13 | Daily performance | Measure cold and warm launch, time to visible user input, first render, stream stability, cancellation and long-history scrolling. Separate provider wait from local overhead. Compare the same workload and hardware between builds. |

### P2 · Advanced workflows and LAN

| ID | Area | Acceptance test |
| --- | --- | --- |
| OW-P2-01 | Connected tools | Show account and scope before using a connector or MCP server. Run a read-only task, deny a write, revoke access mid-task and retry. An external message or publication needs explicit destination and approval. |
| OW-P2-02 | Background and parallel work | Run two tasks in separate work areas, limit runtime and actions, handle a missed schedule and restart. Merge conflicting results through review. Explain what runs while the application is closed. |
| OW-P2-03 | LAN chat and review | On three physical PCs without internet, pair, exchange private and group messages, share a selected revision, reject a stale suggestion, revoke a participant and reconnect. Include a firewall interruption and an uninvited fourth device. |
| OW-P2-04 | Shared work | Share a selected document or buffer, assign read or edit rights and simulate conflicting offline changes. Require explicit local saves. Preserve the original or expose a conflict. No access to unrelated tasks or accounts. |

### P3 · Specialist qualification

| ID | Area | Acceptance test |
| --- | --- | --- |
| OW-P3-01 | Specialist development | Qualify languages and platforms independently. Cover web and browser debugging, desktop, mobile, services, data, systems, embedded and game workflows according to demand. Publish exact supported combinations. |
| OW-P3-02 | Android engineering | Reuse the Android checklist for clean SDK setup, official image selection, devices, Gradle, JVM and native debugging, tracing, heap analysis, Compose and physical OEM validation. Gate Android claims separately. |
| OW-P3-03 | Professional creative work | Qualify complex component libraries, reusable design systems, batch exports and large layered compositions against reference projects. Document any unsupported interchange formats or rendering differences. |
| OW-P3-04 | Sustained team use | Test mixed versions, ten peers, network changes, host departure and a 72-hour workload. Measure failed deliveries, leaks, duplicate actions, lost edits and recovery on each machine. |

### P4 · Expansion

| ID | Area | Acceptance test |
| --- | --- | --- |
| OW-P4-01 | Additional environments | Select new operating systems, architectures, provider adapters and specialist integrations using actual demand. Repeat applicable installation, account, privacy, recovery and workload tests for each. |

## Evidence to record

For each journey capture a release build identifier, input fixture, authorized provider and model when used, expected result, observed result, interruption case, output verification and remaining limitations. Redact account details. Keep local test evidence distinct from live provider requests and real multi-machine tests. Repeat after an adapter, runtime or installer change.

The earlier [Code verification report](../../Omniwright-Code/docs/code-production-verification.md) records real Windows, emulator and loopback results. Use the [Design Studio guide](design-studio.md) for editable source and export behavior, the [build guide](build-and-test.md) for toolchain checks and the [LAN guide](local-network.md) for current peer permissions.

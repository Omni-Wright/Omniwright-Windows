# Omniwright extension SDK 1

## Optional command metadata

Existing API 1 commands remain manual. To describe an action, include an `action` object in the command before signing the complete package.

```json
{
  "id": "greet",
  "title": "Greet",
  "action": {
    "schemaVersion": 1,
    "input": "text",
    "output": "text",
    "permissions": [],
    "effect": "read"
  }
}
```

`describeActions(manifest)` returns static host descriptors. Only text enters and leaves the action interface. The worker enforces 64 KiB on the complete encoded payload. Use `"effect": "write"` with `"permissions": ["storage.local"]` for a command that must return private state. Declare that permission in the package as well. A read command cannot return state. A command sees only its declared permissions and stops if any required grant was revoked.

Metadata does not enable autonomous execution. The native task runner still needs a verified publisher, a current installation and explicit owner approval before it can offer these actions.

A local extension contributes commands to **Plugins > Local extensions** on both desktops. The same WebAssembly package runs on Windows and Linux hosts for x64 and ARM64. Developers can distribute the file directly. The offline release CLI can verify a publisher against a locally pinned key. The desktop can verify detached publisher receipts online. The public store and automatic updates for SDK commands remain future work.

## Start a project

The sdk directory is self-contained. Copy it from either host and run the following from its parent directory with Node 24. No desktop installation or npm dependencies are required.

```sh
node sdk/cli.mjs init studio.notes
node sdk/cli.mjs pack studio.notes
node sdk/cli.mjs check studio.notes/studio.notes-0.1.0.owplugin
node sdk/cli.mjs run studio.notes/studio.notes-0.1.0.owplugin echo "Hello"
```

The starter returns `{"text":"Hello"}`. Choose a new ID for each project. The generator refuses to overwrite an existing directory. Edit extension.json, rebuild extension.wasm from your source, then repeat pack, check and run. Pack replaces the output file of the same version. Check validates the manifest, checksum and module structure. Run executes one command in a fresh worker under the same time limit and data permissions as the desktop. Pass an optional initial state string after the text. Copy returned state to the next invocation to test persistence. The CLI uses synthetic hardware (Linux x86_64, four workers, one display, 8192 MiB total, 4096 MiB available) and never saves state. Add the check and run commands to your CI and verify the JSON result before distributing the file.

## Try the example

With Node 24 in either host checkout, run

```sh
npm run sdk:pack -- sdk/example
npm run sdk:check -- sdk/example/example.echo-0.1.0.owplugin
node --test sdk/runtime.test.mjs
```

Choose the generated file in Plugins, review its identity and requested data, approve installation, type text and run **Echo text**. Disable keeps the package and state. Remove erases both. Select a newer version of the same ID for an explicit update review. Upgrades start with empty storage. The previous package and state remain available for an approved rollback. Removing the extension erases both versions. The optional Binaryen command `wasm-as sdk/example/extension.wat -o sdk/example/extension.wasm` rebuilds the included example.

## Author a command

Create a directory containing `extension.json` and `extension.wasm`. Follow the [example manifest](example/extension.json). Use a lowercase publisher and extension slug separated by a dot, each 2 to 48 letters, digits or hyphens starting with a letter. The omniwright namespace is reserved. Supply API 1, a display name, version MAJOR.FEATURE.FIX, permissions and 1 to 16 unique command IDs with titles. The order of commands sets their zero-based indices. Keep order consistent with the binary. Unknown manifest fields and capabilities are rejected.

Import only `env.memory` with initial and maximum size 64 WebAssembly pages (4 MiB). Export `run(commandIndex: i32, inputBytes: i32) -> i32`. Reserve the first 65536 bytes for communication. The host writes a UTF-8 JSON object at address zero. Read exactly inputBytes bytes. Write a UTF-8 result object to address zero and return its byte count. Input and output are each limited to 64 KiB including JSON syntax. No tables, private memory, start function or WASI imports are supported. The example returns the original input length unchanged because input and output for a permission-free echo command share the same shape.

| Field | Direction | Grant | Value |
| --- | --- | --- | --- |
| text | Both | None | User-entered text and plain-text result |
| hardware | Input | hardware.read | os, arch, workers, displays, availableMiB and totalMiB. Memory values may be null |
| state | Both | storage.local | Private string for this installation. Return up to 4096 characters to replace it or omit to preserve |

Use the smallest permission set. State is stored in the WebView profile and is unsuitable for secrets. The command receives no chat, file, account, network, process, DOM or native IPC handles. Each invocation gets a new worker and memory. The host enforces a five-second timeout, provides Stop, renders output as text and commits valid state only after success. Failed validation, traps and cancellation leave prior state intact.

## Package and distribution

The CLI produces an .owplugin JSON envelope containing the manifest, base64 WebAssembly and lowercase SHA-256 of the binary. The binary limit is 1 MiB and the installer limit is 1.5 MB. The checksum detects corruption. Anyone can recompute it. Only install files from known publishers. A future registry should verify publisher ownership, sign the entire manifest and payload together, track immutable versions and revocation, and prompt again on permission changes.

## First-party plugins

The four application workspaces have a separate trusted contract. Each repository provides plugin.json, package.json and its own build. Run npm run build in one plugin checkout to build its pack using the active host toolchain. The desktop pins exact commits and checks every file and archive. The Code workbench consumes the versioned OmniwrightCodeV1 bridge at assets/code-v1/workspace.js. The three editors use their own JS and WASM entry points. Native services and integrations remain compiled into each base. A third-party .owplugin never receives the first-party bridge.

## Validation and migration

Use [manifest.schema.json](manifest.schema.json) as an external editor schema. The package format rejects extra manifest fields. The CLI also enforces unique command identifiers, exact string lengths in JavaScript and the executable ABI. Treat its check as authoritative. A new required manifest field, a different command ABI or broader default access requires a new API level. Keep the API 1 entry point for existing hosts until you ship a compatible replacement. The current hosts reject other API levels.

In the Windows 0.5.0 and Linux 0.2.0 candidates, users can revoke hardware or storage access independently. A revoked field is omitted. Saving state without storage access fails. A newly approved version gets separate state, and rollback restores the prior package's grants and state. The device profile is not a secret store.

The marketplace, online publisher registry, AI tools, direct file access, network calls and native graphics are unavailable to API 1 commands. First-party plugins require the host adapter and a compiled trusted catalog. Use a new command project for untrusted code rather than the native editor bridge.

## Prepare a signed release offline

Use Node 24. Keep your Ed25519 private key outside the project and outside CI logs. The CLI reads a PEM file on the signing machine. Run these commands from the SDK directory after packing the example.

```sh
node cli.mjs prepare example/example.echo-0.1.0.owplugin /secure/publisher.pem
node cli.mjs verify example/example.echo-0.1.0.owplugin /trusted/publishers.json
```

Prepare writes a new .release.json file alongside the unchanged package. It signs the domain prefix and exact package bytes, including manifest, permissions and Wasm. Verification checks the full digest, size, SDK validation, publisher prefix and signature. Reformatting the package invalidates the signature.

The verifier supplies a policy from a separate trusted source. Each key has a publisher slug, a lowercase SHA-256 fingerprint of the DER SubjectPublicKeyInfo and the corresponding public PEM. Confirm the fingerprint independently with the publisher before enrolling it. Never accept a policy from the package author as proof of identity.

```json
{"schema":1,"keys":[{"publisher":"example","keyId":"<64 lowercase hex digits>","publicKey":"<SPKI public PEM>"}],"revoked":[]}
```

For rotation, add a second key for the same publisher. Revoke an old key by adding its fingerprint to revoked. A revoked key always fails verification. Distribute policy changes through a controlled channel. Run verify again before distribution. The desktop uses the registry policy independently of any local CLI policy.

## Desktop publisher checks

Select the .owplugin file and its matching .owplugin.release.json together in Local extensions. Both hosts check the full package and publisher namespace against https://omniwright.in/modules/publishers/v1.json on review, before running a verified command, and when restoring a verified release. Only the policy is requested. Extension data stays local. These checks require online access and a WebView with Ed25519 support. A failed check blocks activation. A verified extension requires a verified update. Unsigned imports still require explicit approval and have no verified identity. Removing data and importing an unsigned package starts a new unverified installation.

Registry operators review publisher identity outside this SDK. Publish approved public keys in the registry Worker policy, retain revoked key fingerprints in revoked and list withdrawn whole-package SHA-256 values in withdrawn. The initial policy grants no publishers. Package files cannot add keys. Key rotation accepts a replacement key only for its approved namespace. A command already running finishes under its original grants.

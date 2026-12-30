// SDK 1 runs only WebAssembly. No JavaScript, WASI, host pointers or arbitrary imports.
export const limit = 65536;
const slug = /^[a-z][a-z0-9-]{1,47}$/;
const label = (s) =>
  typeof s === "string" &&
  s.trim() &&
  s.length <= 80 &&
  !/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/.test(s);
function fields(value, keys) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k)) ||
    keys.some((k) => !Object.hasOwn(value, k))
  )
    throw Error("Unexpected SDK fields");
}
export function validate(m) {
  fields(m, ["api", "id", "name", "version", "permissions", "commands"]);
  const parts = typeof m.id === "string" ? m.id.split(".") : [];
  if (
    m.api !== 1 ||
    parts.length !== 2 ||
    parts[0] === "omniwright" ||
    !parts.every((s) => slug.test(s)) ||
    !label(m.name) ||
    typeof m.version !== "string" ||
    !/^(0|[1-9]\d{0,5})\.\d\.(0|[1-9]\d?)$/.test(m.version)
  )
    throw Error("Invalid extension identity or API");
  if (
    !Array.isArray(m.permissions) ||
    new Set(m.permissions).size !== m.permissions.length ||
    m.permissions.some((p) => !["hardware.read", "storage.local"].includes(p))
  )
    throw Error("Unsupported permission");
  if (
    !Array.isArray(m.commands) ||
    !m.commands.length ||
    m.commands.length > 16 ||
    new Set(m.commands.map((c) => c.id)).size !== m.commands.length
  )
    throw Error("Invalid commands");
  for (const c of m.commands) {
    const annotated = c && Object.hasOwn(c, "action");
    fields(c, annotated ? ["id", "title", "action"] : ["id", "title"]);
    if (typeof c.id !== "string" || !slug.test(c.id) || !label(c.title))
      throw Error("Invalid command");
    if (!annotated) continue;
    const action = c.action;
    fields(action, [
      "schemaVersion",
      "input",
      "output",
      "permissions",
      "effect",
    ]);
    if (action.schemaVersion !== 1)
      throw Error("Unsupported action version. Use action schemaVersion 1.");
    if (action.input !== "text" || action.output !== "text")
      throw Error("Schema 1 requires text input and text output.");
    if (
      !Array.isArray(action.permissions) ||
      new Set(action.permissions).size !== action.permissions.length ||
      action.permissions.some((grant) => !m.permissions.includes(grant))
    )
      throw Error("Declare each action permission once in the package.");
    if (
      !["read", "write"].includes(action.effect) ||
      (action.effect === "write" &&
        !action.permissions.includes("storage.local"))
    )
      throw Error("Use read or request storage.local for a write action.");
  }
}
// Static metadata only. A descriptor is never permission to execute a command.
export function describeActions(manifest) {
  validate(manifest);
  const textSchema = () => ({
    type: "object",
    additionalProperties: false,
    required: ["text"],
    properties: { text: { type: "string", maxLength: limit } },
  });
  return manifest.commands
    .filter((c) => c.action)
    .map(({ id, action }) => ({
      schemaVersion: 1,
      id: "extension." + manifest.id + "." + id,
      plugin: manifest.id,
      pluginVersion: manifest.version,
      workspace: "extensions",
      inputSchema: textSchema(),
      outputSchema: textSchema(),
      requiredGrants: [
        "membership",
        "verified_publisher",
        ...action.permissions,
      ],
      scope: "owner_extension",
      sideEffects: action.effect === "read" ? "none" : "storage.local",
      cancellation: true,
      verification: "worker_result",
      maxOutputBytes: limit,
    }));
}

export function commandPermissions(
  manifest,
  command,
  approved = manifest.permissions,
) {
  validate(manifest);
  const entry = manifest.commands.find((c) => c.id === command);
  if (!entry) throw Error("Unknown command");
  const allowed = manifest.permissions.filter((p) => approved.includes(p));
  if (!entry.action) return allowed;
  if (entry.action.permissions.some((grant) => !allowed.includes(grant)))
    throw Error(
      "Required access was revoked. Review this command's permissions.",
    );
  return [...entry.action.permissions];
}
export async function digest(bytes) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function inspect(pack) {
  fields(pack, ["manifest", "wasm", "sha256"]);
  validate(pack.manifest);
  if (typeof pack.wasm !== "string" || pack.wasm.length > 1400000)
    throw Error("Invalid extension size");
  const bytes = Uint8Array.from(atob(pack.wasm), (c) => c.charCodeAt(0));
  if (bytes.length > 1048576 || pack.sha256 !== (await digest(bytes)))
    throw Error("Extension checksum mismatch");
  // Only the fixed-size imported memory is allowed. Reject private heaps, tables and start functions.
  let pos = 8;
  function size() {
    let value = 0;
    for (let i = 0; i < 5 && pos < bytes.length; i++) {
      const b = bytes[pos++];
      value += (b & 127) * 2 ** (7 * i);
      if (!(b & 128)) return value;
    }
    throw Error("Malformed section");
  }
  while (pos < bytes.length) {
    const id = bytes[pos++];
    if ([4, 5, 8].includes(id)) throw Error("Unsupported WebAssembly section");
    const length = size();
    pos += length;
  }
  const mod = await WebAssembly.compile(bytes);
  const imports = WebAssembly.Module.imports(mod);
  if (
    imports.length !== 1 ||
    imports[0].module !== "env" ||
    imports[0].name !== "memory" ||
    imports[0].kind !== "memory" ||
    !WebAssembly.Module.exports(mod).some(
      (e) => e.kind === "function" && e.name === "run",
    )
  )
    throw Error("Expected env.memory and run");
  return mod;
}
export async function execute(pack, command, text, hardware, state, approved) {
  const mod = await inspect(pack),
    m = pack.manifest;
  const index = m.commands.findIndex((c) => c.id === command);
  if (index < 0 || typeof text !== "string")
    throw Error("Unknown command or invalid input");
  const permissions = commandPermissions(m, command, approved);
  const action = m.commands[index].action;
  const memory = new WebAssembly.Memory({ initial: 64, maximum: 64 });
  const instance = await WebAssembly.instantiate(mod, { env: { memory } });
  const input = new TextEncoder().encode(
    JSON.stringify({
      text,
      hardware: permissions.includes("hardware.read") ? hardware : undefined,
      state: permissions.includes("storage.local") ? state : undefined,
    }),
  );
  if (input.length > limit) throw Error("Input exceeds 64 KiB");
  const view = new Uint8Array(memory.buffer, 0, limit);
  view.set(input);
  const n = instance.exports.run(index, input.length);
  if (!Number.isInteger(n) || n < 0 || n > limit)
    throw Error("Invalid output size");
  const out = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(view.subarray(0, n)),
  );
  const persist = Object.hasOwn(out, "state");
  fields(out, persist ? ["text", "state"] : ["text"]);
  if (
    typeof out.text !== "string" ||
    (persist &&
      (!permissions.includes("storage.local") ||
        action?.effect === "read" ||
        typeof out.state !== "string" ||
        out.state.length > 4096))
  )
    throw Error("Invalid output or missing storage permission");
  if (action?.effect === "write" && !persist)
    throw Error("Write action returned no state.");
  return out;
}

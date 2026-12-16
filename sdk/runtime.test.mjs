import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspect, execute, digest } from "./runtime.mjs";
const pack = JSON.parse(
  readFileSync(
    new URL("./example/example.echo-0.1.0.owplugin", import.meta.url),
  ),
);
test("portable wasm example can echo user text but receives no implicit host data", async () => {
  const text = "Hello, ??";
  assert.deepEqual(
    await execute(pack, "echo", text, { workers: 4 }, "private"),
    { text },
  );
  const stored = {
    ...pack,
    manifest: { ...pack.manifest, permissions: ["storage.local"] },
  };
  assert.deepEqual(await execute(stored, "echo", text, undefined, "saved"), {
    text,
    state: "saved",
  });
  await assert.rejects(execute(pack, "missing", ""), /Unknown/);
  await assert.rejects(execute(pack, "echo", "a".repeat(65536)), /64 KiB/);
});
test("reject tampering, unknown grants, incompatible APIs, impersonation and duplicate commands", async () => {
  await assert.rejects(
    inspect({ ...pack, sha256: "0".repeat(64) }),
    /checksum/,
  );
  for (const change of [
    { permissions: ["shell"] },
    { id: "omniwright.code" },
    { id: "../bad" },
    { api: 2 },
    { commands: Array(2).fill(pack.manifest.commands[0]) },
    { extra: true },
  ])
    await assert.rejects(
      inspect({ ...pack, manifest: { ...pack.manifest, ...change } }),
    );
  const bytes = Buffer.from(pack.wasm, "base64");
  bytes[bytes.indexOf("env")] = 120;
  await assert.rejects(
    inspect({
      ...pack,
      wasm: bytes.toString("base64"),
      sha256: await digest(bytes),
    }),
    /env.memory/,
  );
});

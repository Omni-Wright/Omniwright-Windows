import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { inspect, execute, digest } from "./runtime.mjs";
const pack = JSON.parse(
  readFileSync(
    new URL("./example/example.echo-0.1.0.owplugin", import.meta.url),
  ),
);
test("portable wasm example can echo user text but receives no implicit host data", async () => {
  const text = "Hello, \u4e16\u754c";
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

test("SDK CLI creates, checks and runs one portable package without overwriting the project", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "omniwright-sdk-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL("./cli.mjs", import.meta.url));
  const run = (...args) =>
    execFileSync(process.execPath, [cli, ...args], {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const id = "studio.new-command";
  assert.throws(() => run("init", "../invalid"), /Invalid extension/);
  run("init", id);
  assert.throws(() => run("init", id), /EEXIST/);
  const file = run("pack", id);
  assert.equal(run("check", file).split(" ")[0], id);
  assert.deepEqual(JSON.parse(run("run", file, "echo", "sample", "private")), {
    text: "sample",
  });
  assert.throws(() => run("run", file, "missing"), /Unknown command/);
});

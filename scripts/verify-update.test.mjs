import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

test("a test update verifies only with the original bytes and matching updater key", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omniwright-update-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const signer = resolve("node_modules/@tauri-apps/cli/tauri.js");
  const verifier = resolve("src-tauri/target/debug/examples/verify-update.exe");
  const password = randomUUID();
  const env = { ...process.env };
  for (const name of Object.keys(env))
    if (name.startsWith("TAURI_SIGNING_")) delete env[name];
  const run = (exe, args) => {
    const result = spawnSync(exe, args, {
      env,
      stdio: "ignore",
      windowsHide: true,
      timeout: 30000,
    });
    if (result.error || result.status === null)
      throw Error("Unable to run the local signature fixture");
    return result.status;
  };
  const key = join(dir, "fixture.key");
  const file = join(dir, "inert-test-package.bin");
  for (const path of [key, key + ".other"])
    assert.equal(
      run(process.execPath, [
        signer,
        "signer",
        "generate",
        "--ci",
        "-p",
        password,
        "-w",
        path,
      ]),
      0,
    );
  writeFileSync(file, "inert local package fixture");
  env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = password;
  assert.equal(
    run(process.execPath, [
      signer,
      "signer",
      "sign",
      "-f",
      key,
      "--app-version",
      "0.1.0",
      file,
    ]),
    0,
  );
  delete env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD;
  const verify = (path) => run(verifier, [path + ".pub", file, file + ".sig"]);
  assert.equal(verify(key), 0, "valid test package");
  assert.notEqual(verify(key + ".other"), 0, "unrelated public key");
  writeFileSync(file, "altered local package fixture");
  assert.notEqual(verify(key), 0, "altered package");
});

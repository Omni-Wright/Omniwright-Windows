import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { packageInputs } from "./publish-modules.mjs";
import { windowsDigests } from "./windows-trust.mjs";

const report = "artifacts/module-native/result.json";
const results = JSON.parse(readFileSync(report));
const catalog = JSON.parse(readFileSync("artifacts/module-packs/catalog.json"));
assert.equal(results.passed, true);
assert.equal(results.build, catalog.build);
results.installers = {};
const { before, trust } = JSON.parse(
  readFileSync("artifacts/windows-before-install.json"),
);
results.beforeInstall = before;
results.windowsTrust = trust;
assert.deepEqual(
  windowsDigests(packageInputs(process.cwd(), "windows-x64")),
  results.beforeInstall,
  "Windows artifacts changed during the native installer test",
);
for (const { path, arm, source, binary } of packageInputs(
  process.cwd(),
  "windows-x64",
)) {
  // NSIS itself is an x86 bootstrapper. Inspect the payload verified by the install test.
  const bytes = readFileSync(binary);
  const offset = bytes.readUInt32LE(0x3c);
  assert.equal(bytes.readUInt32LE(offset), 0x4550);
  assert.equal(bytes.readUInt16LE(offset + 4), arm ? 0xaa64 : 0x8664);
  assert(bytes.includes(catalog.build));
  assert(bytes.includes(arm ? "windows-arm64" : "windows-x64"));
  results.installers[path] = createHash("sha256")
    .update(readFileSync(source))
    .digest("hex");
  console.log("Verified", path, results.installers[path]);
}
writeFileSync(report, JSON.stringify(results, null, 2) + "\n");

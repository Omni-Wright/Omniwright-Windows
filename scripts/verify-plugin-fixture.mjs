// Only for isolated QA profiles. Production installs go through the desktop.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export function verifyPluginFixture(root, catalog, liveDownload = false) {
  for (const module of catalog.modules) {
    const archive = resolve("artifacts/module-packs", module.archive),
      bytes = readFileSync(archive);
    assert.equal(
      createHash("sha256").update(bytes).digest("hex"),
      module.sha256,
    );
    const destination = join(root, module.id);
    if (!liveDownload) {
      mkdirSync(destination, { recursive: true });
      execFileSync("tar", ["-xzf", archive, "-C", destination], {
        windowsHide: true,
      });
    }
    for (const file of module.files) {
      const data = readFileSync(join(destination, file.path));
      assert.equal(data.length, file.bytes);
      assert.equal(
        createHash("sha256").update(data).digest("hex"),
        file.sha256,
      );
    }
    if (!liveDownload)
      writeFileSync(join(destination, ".verified"), module.sha256);
    else
      assert.equal(
        readFileSync(join(destination, ".verified"), "utf8"),
        module.sha256,
      );
  }
}

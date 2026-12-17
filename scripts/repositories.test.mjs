import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
test("feature sources live in four sibling repositories", () => {
  assert.equal(existsSync(resolve(root, ".gitmodules")), false);
  assert.equal(existsSync(resolve(root, "modules")), false);
  assert.equal(existsSync(resolve(root, "vendor")), false);
  for (const [repo, file] of Object.entries({
    Code: "src/ui/task-workspace.tsx",
    UIUX: "engine/Cargo.toml",
    Image: "engines/graphics-engines/Cargo.toml",
    Video: "engine/apps/filmcraft-web/src/studio.rs",
  })) {
    assert.ok(existsSync(resolve(root, "../Omniwright-" + repo, ".git")), repo);
    assert.ok(existsSync(resolve(root, "../Omniwright-" + repo, file)), file);
  }
  for (const file of [
    "src/ui/task-workspace.tsx",
    "src/ui/design-studio.tsx",
    "src/ui/graphics-editor.tsx",
    "src/ui/video-editor.tsx",
  ])
    assert.equal(existsSync(resolve(root, file)), false, file);
  const script = readFileSync(
    resolve(root, "../Omniwright-Video/scripts/prepare-video-engine.mjs"),
    "utf8",
  );
  assert.equal(script.includes('git("fetch"'), false);
  assert.ok(script.includes("../engine"));
});

test("installer keeps the Video notices from their source repository", () => {
  const config = JSON.parse(
    readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"),
  );
  assert.equal(
    config.bundle.resources[
      "../../Omniwright-Video/src-tauri/resources/licenses/filmcraft/"
    ],
    "licenses/filmcraft/",
  );
  assert.ok(
    existsSync(
      resolve(
        root,
        "../Omniwright-Video/src-tauri/resources/licenses/filmcraft/NOTICE",
      ),
    ),
  );
});

test("Windows SYSTEM runners keep NSIS in the project tools directory", () => {
  const config = JSON.parse(
    readFileSync(resolve(root, "src-tauri/tauri.conf.json"), "utf8"),
  );
  assert.equal(config.bundle.useLocalToolsDir, true);
  assert.deepEqual(config.bundle.targets, ["nsis"]);
});

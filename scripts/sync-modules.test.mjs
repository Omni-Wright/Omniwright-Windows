import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  copyFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("sync protects local edits and host sources and retires removed files", (t) => {
  const root = mkdtempSync(join(tmpdir(), "omni-modules-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync("git", args, { cwd });
  const sync = () =>
    spawnSync(process.execPath, ["scripts/sync-modules.mjs"], {
      cwd: root,
      encoding: "utf8",
    });
  git(root, "init", "-q");
  mkdirSync(join(root, "scripts"));
  copyFileSync(
    join(import.meta.dirname, "sync-modules.mjs"),
    join(root, "scripts/sync-modules.mjs"),
  );
  writeFileSync(join(root, ".gitignore"), "/src/*.module\n");
  for (const name of ["code", "uiux", "image", "video"]) {
    const dir = join(root, "modules", name);
    mkdirSync(join(dir, "files/src"), { recursive: true });
    git(dir, "init", "-q");
    writeFileSync(join(dir, "files/src", name + ".module"), name);
    git(dir, "add", "files");
  }
  const first = sync();
  assert.equal(first.status, 0, first.stderr);
  assert.match(sync().stdout, /0 changes/);
  const copy = join(root, "src/code.module");
  const code = join(root, "modules/code");
  const file = join(code, "files/src/code.module");
  writeFileSync(copy, "local edits");
  writeFileSync(file, "update");
  assert.match(sync().stderr, /Local edit/);
  assert.equal(readFileSync(copy, "utf8"), "local edits");
  writeFileSync(copy, "code");
  assert.equal(sync().status, 0);
  assert.equal(readFileSync(copy, "utf8"), "update");
  writeFileSync(join(code, "files/src/app.ts"), "wrong");
  git(code, "add", "files");
  assert.match(sync().stderr, /overlaps/);
  assert.equal(existsSync(join(root, "src/app.ts")), false);
  git(code, "rm", "-qf", "files/src/app.ts");
  git(code, "mv", "files/src/code.module", "files/src/image.module");
  assert.match(sync().stderr, /Duplicate module/);
  git(code, "mv", "files/src/image.module", "files/src/renamed.module");
  assert.equal(sync().status, 0);
  assert.equal(existsSync(copy), false);
  assert.equal(
    readFileSync(join(root, "src/renamed.module"), "utf8"),
    "update",
  );
});

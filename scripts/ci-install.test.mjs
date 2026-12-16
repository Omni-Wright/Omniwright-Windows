import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installEditorCli,
  linkDependencies,
  sameDependencyTree,
} from "./ci-install.mjs";

const fixture = () => ({
  manifest: {
    name: "host",
    version: "0.2.0",
    private: true,
    scripts: { build: "vite" },
    dependencies: { a: "1.0.0" },
  },
  lock: {
    name: "host",
    version: "0.2.0",
    lockfileVersion: 3,
    packages: {
      "": { name: "host", version: "0.2.0", dependencies: { a: "1.0.0" } },
      "node_modules/a": { version: "1.0.0", integrity: "sha512-one" },
    },
  },
  npmrc: "",
});
test("independent product names, versions and build commands can reuse an identical locked tree", () => {
  const a = fixture(),
    b = fixture();
  b.manifest.name = b.lock.name = b.lock.packages[""].name = "code";
  b.manifest.version = b.lock.version = b.lock.packages[""].version = "0.1.0";
  b.manifest.scripts.build = "custom-build";
  assert.equal(sameDependencyTree(a, b), true);
});
test("changed transitive integrity, declarations, install hooks or npm configuration require independent installs", () => {
  for (const change of [
    (b) => (b.lock.packages["node_modules/a"].integrity = "sha512-two"),
    (b) => (b.manifest.dependencies.a = "2.0.0"),
    (b) => (b.manifest.scripts.prepare = "custom-prepare"),
    (b) => (b.npmrc = "legacy-peer-deps=true"),
    (b) => (b.lock.lockfileVersion = 1),
  ]) {
    const a = fixture(),
      b = fixture();
    change(b);
    assert.equal(sameDependencyTree(a, b), false);
  }
});
test("junction creation preserves installed directories and refuses unrelated links", () => {
  const root = mkdtempSync(join(tmpdir(), "omni-ci-deps-"));
  try {
    for (const name of ["shared", "other", "module", "installed", "wrong"])
      mkdirSync(join(root, name));
    const target = join(root, "shared");
    writeFileSync(join(target, "marker"), "installed");
    assert.equal(linkDependencies(join(root, "module"), target), true);
    assert.equal(
      realpathSync(join(root, "module/node_modules")),
      realpathSync(target),
    );
    assert.equal(linkDependencies(join(root, "module"), target), true);
    mkdirSync(join(root, "installed/node_modules"));
    assert.equal(linkDependencies(join(root, "installed"), target), false);
    linkDependencies(join(root, "wrong"), join(root, "other"));
    assert.throws(
      () => linkDependencies(join(root, "wrong"), target),
      /Unexpected dependency link/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Ubuntu editor CLI is pinned and a bad download never reaches extraction", () => {
  const root = mkdtempSync(join(tmpdir(), "omni-cli-"));
  try {
    const host = join(root, "Omniwright");
    const dir = join(root, "Omniwright-UIUX/engine");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "Cargo.lock"),
      'name = "wasm-bindgen"\nversion = "0.2.129"\n',
    );
    const run = (cmd, args) => {
      assert.equal(cmd, "curl");
      assert.match(args.at(-1), /0\.2\.129-x86_64-unknown-linux-musl/);
      return Buffer.from("damaged");
    };
    installEditorCli(host, "Omni-Wright/Omniwright-Code", run);
    assert.throws(
      () => installEditorCli(host, "Omni-Wright/Omniwright-UIUX", run),
      /checksum/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  bumpVersion,
  checkVersions,
  checkAllVersions,
  nextVersion,
  parseVersion,
  repositories,
  syncVersion,
} from "./version.mjs";

test("fixes count through 99 and carry through feature and major", () => {
  for (const [before, after] of [
    ["0.1.0", "0.1.1"],
    ["0.1.98", "0.1.99"],
    ["0.1.99", "0.2.0"],
    ["0.9.98", "0.9.99"],
    ["0.9.99", "1.0.0"],
    ["12.9.99", "13.0.0"],
  ])
    assert.equal(nextVersion(before, "fix"), after);
});

test("features reset the fix counter and carry the major after 9", () => {
  assert.equal(nextVersion("0.1.87", "feature"), "0.2.0");
  assert.equal(nextVersion("0.9.99", "feature"), "1.0.0");
  assert.equal(nextVersion("4.9.0", "feature"), "5.0.0");
  assert.throws(() => nextVersion("0.1.0", "major"));
});

test("invalid or unbounded segments cannot enter a release", () => {
  for (const version of [
    "0.10.0",
    "0.1.100",
    "0.1.999",
    "01.1.0",
    "0.01.0",
    "0.1.01",
    "-1.0.0",
    "0.1",
    "0.1.0-rc.1",
    "0.1.0+build",
    "0.1.0\n",
    "9007199254740992.0.0",
    123,
    null,
  ]) {
    assert.throws(() => parseVersion(version), String(version));
  }
});

function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), "omniwright-version-"));
  const write = (file, contents) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
  };
  const json = (file, value) =>
    write(file, JSON.stringify(value, null, 2) + "\n");
  for (const repo of repositories) {
    json(`${repo}/package.json`, { name: repo, version: "0.1.0" });
    json(`${repo}/package-lock.json`, {
      name: repo,
      version: "0.1.0",
      packages: {
        "": { name: repo, version: "0.1.0" },
        "node_modules/dependency": { version: "7.8.9" },
      },
    });
  }
  write(
    "Omniwright/Cargo.toml",
    '[workspace]\nmembers = ["src-tauri", "crates/router-core"]\n',
  );
  write(
    "Omniwright/src-tauri/Cargo.toml",
    '[package]\nname = "omniwright-desktop"\nversion = "0.1.0"\n[dependencies]\nrouter-core = { path = "../crates/router-core", version = "=0.1.0" }\nexternal = "7.8.9"\n',
  );
  write(
    "Omniwright/crates/router-core/Cargo.toml",
    '[package]\nname = "router-core"\nversion = "0.1.0"\n',
  );
  for (const [index, path] of [
    "Omniwright-UIUX/engine",
    "Omniwright-Image/engines/graphics-engines",
    "Omniwright-Image/engines/vector-engine",
    "Omniwright-Image/engines/pixel-engine",
    "Omniwright-Video/engine",
  ].entries()) {
    write(
      `${path}/Cargo.toml`,
      `[workspace]\n[workspace.package]\nversion = "0.1.0"\n[package]\nname = "editor-${index}"\nversion.workspace = true\n`,
    );
  }
  write(
    "Omniwright/Cargo.lock",
    'version = 4\n[[package]]\nname = "omniwright-desktop"\nversion = "0.1.0"\ndependencies = ["router-core 0.1.0"]\n[[package]]\nname = "router-core"\nversion = "0.1.0"\n[[package]]\nname = "external"\nversion = "7.8.9"\nsource = "registry+https://example.test/index"\n',
  );
  json("Omniwright/src-tauri/tauri.conf.json", {
    version: "0.1.0",
    bundle: { targets: ["nsis"] },
  });
  try {
    run({
      root,
      write,
      json,
      read: (path) => readFileSync(join(root, path), "utf8"),
    });
  } finally {
    assert.equal(dirname(root), tmpdir());
    assert.match(basename(root), /^omniwright-version-/);
    rmSync(root, { recursive: true, force: true });
  }
}

function snapshot(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? snapshot(path)
      : [[path, readFileSync(path, "utf8")]];
  });
}

test("a host release updates its own manifests and dependencies without touching another product", () =>
  fixture(({ root, read }) => {
    const siblings = repositories
      .filter((repo) => repo !== "Omniwright")
      .flatMap((repo) => snapshot(join(root, repo)));
    assert.equal(checkVersions(root).version, "0.1.0");
    assert.equal(bumpVersion("fix", root).version, "0.1.1");
    assert.equal(checkVersions(root).version, "0.1.1");
    for (const repo of repositories) {
      const expected = repo === "Omniwright" ? "0.1.1" : "0.1.0";
      assert.equal(JSON.parse(read(`${repo}/package.json`)).version, expected);
      const lock = JSON.parse(read(`${repo}/package-lock.json`));
      assert.equal(lock.packages[""].version, expected);
      assert.equal(lock.packages["node_modules/dependency"].version, "7.8.9");
    }
    assert.match(
      read("Omniwright/src-tauri/Cargo.toml"),
      /version = "=0\.1\.1"/,
    );
    assert.match(
      read("Omniwright/src-tauri/Cargo.toml"),
      /external = "7\.8\.9"/,
    );
    assert.match(read("Omniwright/Cargo.lock"), /"router-core 0\.1\.1"/);
    assert.match(
      read("Omniwright/Cargo.lock"),
      /name = "external"\nversion = "7\.8\.9"/,
    );
    assert.equal(
      JSON.parse(read("Omniwright/src-tauri/tauri.conf.json")).version,
      "0.1.1",
    );
    assert.equal(bumpVersion("feature", root).version, "0.2.0");
    assert.equal(checkVersions(root).version, "0.2.0");
    for (const [file, contents] of siblings)
      assert.equal(readFileSync(file, "utf8"), contents, file);
    assert.deepEqual(
      checkAllVersions(root).map((result) => result.version),
      ["0.2.0", "0.1.0", "0.1.0", "0.1.0", "0.1.0"],
    );
  }));

test("every product can advance independently and never writes to its siblings", () =>
  fixture(({ root, read }) => {
    for (const repo of repositories) {
      const siblings = repositories
        .filter((other) => other !== repo)
        .flatMap((other) => snapshot(join(root, other)));
      assert.equal(bumpVersion("feature", root, repo).version, "0.2.0");
      assert.equal(checkVersions(root, repo).version, "0.2.0");
      assert.equal(JSON.parse(read(`${repo}/package.json`)).version, "0.2.0");
      for (const [file, contents] of siblings)
        assert.equal(readFileSync(file, "utf8"), contents, file);
    }
  }));

test("drift blocks a bump and sync repairs it without advancing the release", () =>
  fixture(({ root, write, read }) => {
    write(
      "Omniwright-UIUX/engine/Cargo.toml",
      read("Omniwright-UIUX/engine/Cargo.toml").replace('"0.1.0"', '"0.2.0"'),
    );
    assert.throws(
      () => checkVersions(root, "Omniwright-UIUX"),
      /version drift/,
    );
    assert.throws(
      () => bumpVersion("fix", root, "Omniwright-UIUX"),
      /version drift/,
    );
    assert.equal(JSON.parse(read("Omniwright/package.json")).version, "0.1.0");
    assert.equal(bumpVersion("fix", root).version, "0.1.1");
    syncVersion(root, undefined, "Omniwright-UIUX");
    assert.equal(checkVersions(root, "Omniwright-UIUX").version, "0.1.0");
    assert.equal(checkVersions(root).version, "0.1.1");
  }));

test("malformed metadata is detected before any release file is written", () =>
  fixture(({ root, write, read }) => {
    const manifest = read("Omniwright-Video/engine/Cargo.toml");
    write("Omniwright-Video/package-lock.json", "invalid JSON");
    assert.throws(() => syncVersion(root, "0.2.0", "Omniwright-Video"));
    assert.equal(read("Omniwright-Video/engine/Cargo.toml"), manifest);
    assert.equal(JSON.parse(read("Omniwright/package.json")).version, "0.1.0");
    assert.equal(bumpVersion("fix", root).version, "0.1.1");
  }));

test("formatting and CRLF line endings do not count as version drift", () =>
  fixture(({ root, write, read }) => {
    write(
      "Omniwright/src-tauri/tauri.conf.json",
      JSON.stringify(JSON.parse(read("Omniwright/src-tauri/tauri.conf.json"))),
    );
    write(
      "Omniwright/crates/router-core/Cargo.toml",
      read("Omniwright/crates/router-core/Cargo.toml").replaceAll("\n", "\r\n"),
    );
    assert.equal(checkVersions(root).version, "0.1.0");
  }));

test("a write failure restores earlier files and preserves a conflicting temporary file", () =>
  fixture(({ root, write, read }) => {
    const conflict = `Omniwright/src-tauri/tauri.conf.json.version-${process.pid}.tmp`;
    write(conflict, "another writer's temporary file");
    assert.throws(() => syncVersion(root, "0.2.0"), AggregateError);
    assert.equal(checkVersions(root).version, "0.1.0");
    assert.equal(read(conflict), "another writer's temporary file");
  }));

test("feature bumps retain local Cargo patches without changing unpatched remote dependencies", () =>
  fixture(({ root, write, read }) => {
    const source = "https://example.test/libraries";
    write(
      "Omniwright-Image/engines/formats/owned/Cargo.toml",
      '[package]\nname = "owned-format"\nversion = "0.1.0"\n',
    );
    const editor = "Omniwright-UIUX/engine/Cargo.toml";
    write(
      editor,
      read(editor) +
        `\n[workspace.dependencies]\nowned-format = { version = "0.1.0", git = "${source}", rev = "pinned" }\n[patch."${source}"]\nowned-format = { path = "../../Omniwright-Image/engines/formats/owned" }\n`,
    );
    const consumer = "Omniwright-UIUX/engine/crates/consumer/Cargo.toml";
    write(
      consumer,
      `[package]\nname = "consumer"\nversion.workspace = true\n[dependencies.format-alias]\npackage = "owned-format"\nversion = "~0.1.0"\ngit = "${source}"\nrev = "pinned"\n`,
    );
    const unpatched = "Omniwright-Video/engine/Cargo.toml";
    write(
      unpatched,
      read(unpatched) +
        `\n[dependencies]\nowned-format = { version = "0.1.0", git = "${source}", rev = "pinned" }\n`,
    );
    write(
      "Omniwright-UIUX/engine/Cargo.lock",
      'version = 4\n[[package]]\nname = "consumer"\nversion = "0.1.0"\n[[patch.unused]]\nname = "owned-format"\nversion = "0.1.0"\n',
    );
    const before = snapshot(join(root, "Omniwright-UIUX"));
    bumpVersion("feature", root, "Omniwright-Image");
    bumpVersion("feature", root, "Omniwright-Image");
    for (const [file, contents] of before)
      assert.equal(readFileSync(file, "utf8"), contents, file);
    syncVersion(root, undefined, "Omniwright-UIUX");
    bumpVersion("fix", root, "Omniwright-UIUX");
    assert.equal(checkVersions(root, "Omniwright-UIUX").version, "0.1.1");
    assert.equal(checkVersions(root, "Omniwright-Image").version, "0.3.0");
    assert.equal(checkVersions(root).version, "0.1.0");
    assert.match(read(editor), /owned-format = \{ version = "0\.3\.0"/);
    assert.match(read(consumer), /version = "~0\.3\.0"/);
    assert.match(read(consumer), /rev = "pinned"/);
    assert.match(read(unpatched), /owned-format = \{ version = "0\.1\.0"/);
    assert.match(
      read("Omniwright-UIUX/engine/Cargo.lock"),
      /name = "consumer"\nversion = "0\.1\.1"/,
    );
    assert.match(
      read("Omniwright-UIUX/engine/Cargo.lock"),
      /name = "owned-format"\nversion = "0\.3\.0"/,
    );
  }));

test("a product can be versioned when unrelated siblings are absent or have invalid versions", () =>
  fixture(({ root, json }) => {
    json("Omniwright-Video/package.json", { version: "invalid" });
    assert.equal(bumpVersion("fix", root).version, "0.1.1");
    for (const repo of repositories.filter((repo) => repo !== "Omniwright")) {
      assert.equal(dirname(join(root, repo)), root);
      rmSync(join(root, repo), { recursive: true, force: true });
    }
    assert.equal(bumpVersion("feature", root).version, "0.2.0");
  }));

test("the CLI selects the current or explicit product and rejects workspace-wide mutations", () =>
  fixture(({ root, write, read }) => {
    write(
      "Omniwright/scripts/version.mjs",
      readFileSync(new URL("./version.mjs", import.meta.url), "utf8"),
    );
    const script = join(root, "Omniwright/scripts/version.mjs");
    const run = (args, cwd = root) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd,
        encoding: "utf8",
        windowsHide: true,
      });
    const feature = run(["feature"], join(root, "Omniwright-UIUX/engine"));
    assert.equal(feature.status, 0, feature.stderr);
    assert.match(feature.stdout, /Omniwright-UIUX 0\.2\.0/);
    assert.equal(JSON.parse(read("Omniwright/package.json")).version, "0.1.0");
    const explicit = run(["fix", "--repo", "Omniwright-Image"]);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.equal(
      JSON.parse(read("Omniwright-Image/package.json")).version,
      "0.1.1",
    );
    const before = snapshot(root);
    for (const args of [
      ["fix"],
      ["feature", "--all"],
      ["sync", "--all"],
      ["fix", "--repo", "../Omniwright"],
      ["fix", "--repo", "Omniwright", "--all"],
    ]) {
      const result = run(args);
      assert.equal(result.status, 1, result.stdout);
    }
    const all = run(["check", "--all"]);
    assert.equal(all.status, 0, all.stderr);
    assert.match(all.stdout, /Omniwright 0\.1\.0/);
    assert.match(all.stdout, /Omniwright-UIUX 0\.2\.0/);
    assert.match(all.stdout, /Omniwright-Image 0\.1\.1/);
    assert.deepEqual(snapshot(root), before);
  }));

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  renameSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  notes,
  packageInputs,
  prepareBuild,
  publishModules,
} from "./publish-modules.mjs";
import {
  unsignedRelease,
  verifyWindowsTrust,
  windowsDigests,
} from "./windows-trust.mjs";

test("the current host has valid release notes before packaging", () => {
  const root = dirname(import.meta.dirname);
  const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  notes(root, { module: "all", target: "windows-x64" }, version);
});

const digest = (data) => createHash("sha256").update(data).digest("hex");
const signedTrust = { publisher: "fixture", authenticode: "fixture" };
function fixture(module = "code", linux = false) {
  const root = mkdtempSync(join(tmpdir(), "omniwright-ci-"));
  const data = Buffer.from("verified WASM/workbench fixture");
  const put = (path, bytes) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  const catalog = {
    schema: 1,
    target: module !== "all" ? "portable" : linux ? "linux-x64" : "windows-x64",
    host: "0.2.0",
    build: "a".repeat(64),
    modules: (module === "all"
      ? ["code", "uiux", "image", "video"]
      : [module]
    ).map((id) => ({
      id,
      version: "0.1.0",
      listing: {
        name: id,
        description: "Test plugin",
        logo: { color: "#335599", path: "M4 3L8 9" },
      },
      archive: `${id}-0.1.0.tar.gz`,
      bytes: data.length,
      sha256: digest(data),
    })),
  };
  put("artifacts/module-packs/catalog.json", JSON.stringify(catalog));
  for (const m of catalog.modules)
    put("artifacts/module-packs/" + m.archive, data);
  if (module === "all") {
    const native = Buffer.alloc(128);
    native.write("MZ");
    if (linux) {
      native.set([127, 69, 76, 70, 2]);
      native.writeUInt16LE(62, 18);
    }
    put(
      linux
        ? "src-tauri/target/x86_64-unknown-linux-gnu/release/omniwright"
        : "src-tauri/target/x86_64-pc-windows-msvc/release/omniwright.exe",
      native,
    );
    if (linux) native.write("!<arch>\ndebian-binary");
    put(
      linux
        ? "src-tauri/target/x86_64-unknown-linux-gnu/release/bundle/deb/fixture.deb"
        : "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/fixture-setup.exe",
      native,
    );
    const installers = {
      [linux ? "desktop/installer.deb" : "desktop/installer.exe"]:
        digest(native),
    };
    if (!linux) {
      for (const arch of ["x86_64", "aarch64"])
        put(`src-tauri/target/${arch}-pc-windows-msvc/release/omniwright.exe.nsis.exe`, native);
      put(
        "src-tauri/target/aarch64-pc-windows-msvc/release/omniwright.exe",
        native,
      );
      put(
        "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/fixture-setup.exe.sig",
        "test proof",
      );
      put(
        "src-tauri/target/aarch64-pc-windows-msvc/release/bundle/nsis/fixture.exe.sig",
        "test proof arm",
      );
    }
    for (const arm of [false, true]) {
      const triple =
        (arm ? "aarch64" : "x86_64") +
        (linux ? "-unknown-linux-gnu" : "-pc-windows-msvc");
      const out = "src-tauri/target/" + triple + "/release/bundle/";
      for (const ext of linux ? ["deb", "rpm"] : ["exe"]) {
        if (!arm && ext !== "rpm") continue;
        const bytes = Buffer.from(native);
        if (ext === "rpm") bytes.writeUInt32BE(0xedabeedb);
        bytes[110] = Number(arm);
        put(out + (linux ? ext : "nsis") + "/fixture." + ext, bytes);
        installers["desktop/installer" + (arm ? "-arm64" : "") + "." + ext] =
          digest(bytes);
      }
    }
    put(
      "artifacts/module-native/result.json",
      JSON.stringify({
        passed: true,
        cleanup: { revokedSessions: 3, profileRemoved: true },
        build: catalog.build,
        installers,
        windowsTrust: linux ? undefined : signedTrust,
        beforeInstall: linux
          ? undefined
          : {
              ...installers,
              "desktop/omniwright.exe": digest(native),
              "desktop/omniwright-arm64.exe": digest(native),
              "desktop/installer.exe.sig": digest("test proof"),
              "desktop/installer-arm64.exe.sig": digest("test proof arm"),
            },
      }),
    );
  }
  const repo = {
    all: linux ? "Omniwright-Linux" : "Omniwright-Windows",
    code: "Omniwright-Code",
    uiux: "Omniwright-UIUX",
    image: "Omniwright-Image",
    video: "Omniwright-Video",
  }[module];
  const v = module === "all" ? catalog.host : catalog.modules[0].version;
  put(
    (module === "all" ? "Omniwright" : repo) + "/releases/" + v + ".md",
    "# " + repo + " " + v + "\n\n- Release test",
  );
  const env = {
    BUILD_TARGET: catalog.target,
    RELEASE_MODULE: module,
    SOURCE_REPOSITORY: "Omni-Wright/" + repo,
    SOURCE_SHA: "b".repeat(40),
    HOST_SHA: (module === "all" ? "b" : "c").repeat(40),
    SOURCE_REF: "refs/heads/main",
    BUILD_RUN_ID: "12345",
    BUILD_RUN_ATTEMPT: "1",
    OMNI_API_TOKEN: "d".repeat(64),
    R2_BUCKET: "omniwright-modules",
  };
  const bodies = new Map();
  const objects = new Map(),
    uploads = [];
  const value = (args, name) => args[args.indexOf(name) + 1];
  const inspect = (_command, args) => {
    const object = objects.get(value(args, "--key"));
    return object
      ? { status: 0, stdout: JSON.stringify(object) }
      : { status: 1, stderr: "(404) Not Found" };
  };
  const upload = (_command, args) => {
    assert(args.includes("--if-none-match"));
    assert(args.includes("*"));
    const key = value(args, "--key");
    assert(!objects.has(key), "create-only upload must not overwrite");
    const body = readFileSync(value(args, "--body"));
    assert.equal(value(args, "--metadata"), `sha256=${digest(body)}`);
    bodies.set(key, body);
    objects.set(key, {
      Metadata: { sha256: digest(body) },
      ContentLength: body.length,
    });
    uploads.push(key);
  };
  const host = join(root, "Omniwright");
  const trust = () =>
    unsignedRelease(env)
      ? { authenticode: "unsigned", updater: "disabled" }
      : signedTrust;
  for (const folder of ["artifacts", "src-tauri"]) {
    if (folder === "src-tauri" && module !== "all") continue;
    mkdirSync(host, { recursive: true });
    renameSync(join(root, folder), join(host, folder));
  }
  return {
    root: host,
    directory: join(host, "artifacts/r2-release"),
    env,
    catalog,
    objects,
    uploads,
    inspect,
    download: (_command, args) =>
      writeFileSync(args.at(-1), bodies.get(value(args, "--key"))),
    upload,
    log: () => {},
    trust,
    prepare: () => prepareBuild({ root: host, env, trust }),
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}
test("signed packaging preserves both exact NSIS payloads and rejects a restored marker", (t) => {
  const f = fixture("all");
  t.after(f.clean);
  const packages = packageInputs(f.root, f.env.BUILD_TARGET, f.env);
  for (const { binary } of packages) {
    const loose = binary.slice(0, -".nsis.exe".length);
    assert.equal(binary, loose + ".nsis.exe");
    const capture = () => execFileSync(process.execPath, [
      join(import.meta.dirname, "nsis-hash.mjs"), "--capture", loose,
    ], { stdio: "pipe" });
    const patched = Buffer.alloc(128);
    patched.write("MZ__TAURI_BUNDLE_TYPE_VAR_NSS\0timestamped");
    writeFileSync(loose, patched);
    capture();
    writeFileSync(loose, Buffer.concat([patched, Buffer.from("__TAURI_BUNDLE_TYPE_VAR_UNK")]));
    assert.throws(capture, /unpatched NSIS/);
    assert.deepEqual(readFileSync(binary), patched);
  }
  assert.throws(f.prepare, /installer evidence/);
});
test("staging fails on mismatched Windows publisher evidence", (t) => {
  const f = fixture("all");
  t.after(f.clean);
  const path = join(f.root, "artifacts/module-native/result.json");
  const report = JSON.parse(readFileSync(path));
  report.windowsTrust.publisher = "wrong";
  writeFileSync(path, JSON.stringify(report));
  assert.throws(f.prepare, /trust evidence differ/);
});
test("only an explicit unsigned build omits updater signatures and still binds both payloads", (t) => {
  const f = fixture("all");
  t.after(f.clean);
  assert.throws(() => verifyWindowsTrust(f.root, {}), /release blocked/);
  assert.throws(
    () => unsignedRelease({ OMNIWRIGHT_WINDOWS_RELEASE: "typo" }),
    /Invalid/,
  );
  f.env.OMNIWRIGHT_WINDOWS_RELEASE = "unsigned";
  const packages = packageInputs(f.root, f.env.BUILD_TARGET, f.env);
  for (const pack of packages) rmSync(pack.source + ".sig");
  const report = join(f.root, "artifacts/module-native/result.json");
  const results = JSON.parse(readFileSync(report));
  results.beforeInstall = windowsDigests(packages, f.env);
  results.windowsTrust = f.trust();
  assert.equal(Object.keys(results.beforeInstall).length, 4);
  writeFileSync(report, JSON.stringify(results));
  const manifest = f.prepare();
  assert.deepEqual(manifest.windowsTrust, {
    authenticode: "unsigned",
    updater: "disabled",
  });
  assert.equal(manifest.files.filter((f) => f.path.endsWith(".exe")).length, 4);
  assert(!manifest.files.some((f) => f.path.endsWith(".sig")));
  f.env.OMNIWRIGHT_WINDOWS_RELEASE = "signed";
  assert.throws(() => publishModules(f), /Incomplete/);
  f.env.OMNIWRIGHT_WINDOWS_RELEASE = "unsigned";
  publishModules(f);
  assert(f.objects.has("releases/windows/0.2.0.json"));
});
test("desktop evidence must name the actual checkout and all tested architectures", () => {
  const f = fixture("all");
  try {
    f.env.HOST_SHA = "c".repeat(40);
    assert.throws(f.prepare, /CI build identity/);
    f.env.HOST_SHA = f.env.SOURCE_SHA;
    const manifest = f.prepare();
    manifest.architectures = ["x64"];
    writeFileSync(join(f.directory, "build.json"), JSON.stringify(manifest));
    assert.throws(() => publishModules(f), /does not match this CI run/);
    assert.equal(f.uploads.length, 0);
  } finally {
    f.clean();
  }
});
test("no promotion without complete QA sign-out and profile cleanup", () => {
  for (const cleanup of [
    undefined,
    { revokedSessions: 2, profileRemoved: true },
    { revokedSessions: 3, profileRemoved: false },
  ]) {
    const f = fixture("all");
    try {
      const file = join(f.root, "artifacts/module-native/result.json");
      const report = JSON.parse(readFileSync(file));
      writeFileSync(file, JSON.stringify({ ...report, cleanup }));
      assert.throws(f.prepare, /cleanup is incomplete/);
      assert.equal(f.uploads.length, 0);
    } finally {
      f.clean();
    }
  }
});
test("all five independent products automatically save their tested packs and only the desktop publishes installers", () => {
  for (const module of ["all", "code", "uiux", "image", "video"]) {
    const f = fixture(module);
    try {
      const manifest = f.prepare();
      assert.equal(manifest.version, module === "all" ? "0.2.0" : "0.1.0");
      if (module !== "all") assert.equal(manifest.listing.name, module);
      const prefix = publishModules(f);
      assert(
        prefix ===
          [
            "builds",
            f.env.BUILD_TARGET,
            f.env.SOURCE_REPOSITORY.split("/")[1],
            manifest.version,
            f.env.SOURCE_SHA,
            "12345-1",
          ].join("/"),
      );
      assert.equal(
        f.objects.has(`${prefix}/desktop/omniwright.exe`),
        module === "all",
      );
      assert.equal(
        f.objects.has(`${prefix}/desktop/installer.exe`),
        module === "all",
      );
      assert(f.objects.has(`${prefix}/catalog.json`));
      assert(f.objects.has(`${prefix}/SHA256SUMS.txt`));
      assert.equal(
        f.uploads.at(-2),
        `${prefix}/build.json`,
        "private completion precedes public promotion",
      );
      assert.equal(
        f.uploads.filter((key) => key.startsWith("modules/")).length,
        module === "all" ? 4 : 0,
      );
      assert.equal(
        f.uploads.at(-1),
        "releases/" +
          (module === "all" ? "windows" : module) +
          "/" +
          manifest.version +
          ".json",
      );
      const count = f.uploads.length;
      publishModules(f);
      assert.equal(
        f.uploads.length,
        count,
        "rerunning a completed upload is idempotent",
      );
    } finally {
      f.clean();
    }
  }
});
test("wrong refs, corrupt files and missing native qualification fail before any R2 upload", () => {
  const f = fixture();
  try {
    f.env.SOURCE_REF = "refs/tags/v0.2.0";
    assert.throws(f.prepare, /CI build identity/);
    f.env.SOURCE_REF = "refs/heads/main";
    f.prepare();
    const path = join(f.directory, "packs/code-0.1.0.tar.gz"),
      original = readFileSync(path);
    writeFileSync(path, "corrupt");
    assert.throws(() => publishModules(f), /Damaged artifact/);
    assert.equal(f.uploads.length, 0);
    writeFileSync(path, original);
    f.env.SOURCE_SHA = "e".repeat(40);
    assert.throws(() => publishModules(f), /does not match this CI run/);
    assert.equal(f.uploads.length, 0);
  } finally {
    f.clean();
  }
});
test("Linux has isolated Debian artifacts and version-specific release notes", () => {
  const f = fixture("all", true);
  try {
    const m = f.prepare();
    assert.equal(m.os, "linux");
    assert.ok(Date.parse(m.createdAt));
    assert.match(m.changelog, /Release test/);
    const prefix = publishModules(f);
    for (const name of [
      "installer.deb",
      "installer-arm64.deb",
      "installer.rpm",
      "installer-arm64.rpm",
    ])
      assert.ok(f.objects.has(prefix + "/desktop/" + name));
    assert.ok(f.objects.has(prefix + "/desktop/omniwright"));
    assert(![...f.objects.keys()].some((k) => k.includes("windows-x64")));
    f.env.SOURCE_REPOSITORY = "Omni-Wright/Omniwright-Windows";
    assert.throws(() => publishModules(f), /identity/);
  } finally {
    f.clean();
  }
});
test("changing an installer after verification blocks publication", () => {
  const f = fixture("all", true);
  try {
    const path = join(
      f.root,
      "src-tauri/target/aarch64-unknown-linux-gnu/release/bundle/rpm/fixture.rpm",
    );
    const bytes = readFileSync(path);
    bytes[100] = 1;
    writeFileSync(path, bytes);
    assert.throws(f.prepare, /Unverified or duplicate installer/);
    assert.equal(f.uploads.length, 0);
  } finally {
    f.clean();
  }
});
test("Windows promotion checks trust independently before uploading any bytes", () => {
  const f = fixture("all");
  try {
    f.prepare();
    assert.throws(
      () => publishModules({ ...f, trust: undefined }),
      /release blocked/,
    );
    assert.throws(
      () => publishModules({ ...f, trust: () => ({ publisher: "other" }) }),
      /trust evidence/,
    );
    assert.equal(f.uploads.length, 0);
    writeFileSync(
      join(f.directory, "desktop/installer-arm64.exe.sig"),
      "changed",
    );
    assert.throws(() => publishModules(f), /Damaged artifact/);
    assert.equal(f.uploads.length, 0);
  } finally {
    f.clean();
  }
});
test("desktop needs native verification", () => {
  const f = fixture("all");
  try {
    writeFileSync(
      join(f.root, "artifacts/module-native/result.json"),
      JSON.stringify({ passed: false, build: f.catalog.build }),
    );
    assert.throws(
      () =>
        prepareBuild({
          root: f.root,
          directory: join(f.root, "failed-native"),
          env: f.env,
        }),
      /verification must pass/,
    );
  } finally {
    f.clean();
  }
});
test("a different pack digest under a released version stops before any upload", () => {
  for (const id of ["uiux", "image", "video"]) {
    const f = fixture(id);
    try {
      const manifest = f.prepare();
      const key = "releases/" + id + "/" + manifest.version + ".json";
      const existing = JSON.stringify({
        api: 1,
        product: id,
        version: manifest.version,
        sha: manifest.sha,
        bytes: f.catalog.modules[0].bytes,
        sha256: digest("different pack"),
      });
      f.objects.set(key, {
        Metadata: { sha256: digest(existing) },
        ContentLength: existing.length,
      });
      assert.throws(
        () =>
          publishModules({
            ...f,
            download: (cmd, args) => {
              if (args.includes(key)) writeFileSync(args.at(-1), existing);
              else f.download(cmd, args);
            },
          }),
        /Conflicting release/,
      );
      assert.deepEqual(f.uploads, []);
    } finally {
      f.clean();
    }
  }
});
test("an existing different object or failed remote verification never publishes a complete build", () => {
  const f = fixture();
  try {
    f.prepare();
    assert.throws(
      () =>
        publishModules({
          ...f,
          inspect: (cmd, args) =>
            args.some((arg) => arg.startsWith("releases/"))
              ? f.inspect(cmd, args)
              : {
                  status: 0,
                  stdout: JSON.stringify({
                    Metadata: { sha256: "wrong" },
                    ContentLength: 1,
                  }),
                },
        }),
      /immutable artifact/,
    );
    assert.equal(f.uploads.length, 0);
    assert.throws(
      () => publishModules({ ...f, upload: () => {} }),
      /upload verification failed/,
    );
    assert(![...f.objects.keys()].some((key) => key.endsWith("/build.json")));
    assert.throws(
      () =>
        publishModules({
          ...f,
          inspect: () => ({ status: 1, stderr: "AccessDenied" }),
        }),
      /bucket permissions/,
    );
  } finally {
    f.clean();
  }
  const completed = fixture();
  try {
    completed.prepare();
    const prefix = publishModules({
      ...completed,
      upload: (...args) => {
        completed.upload(...args);
        throw Error("Upload completed but the response was lost");
      },
    });
    assert(completed.objects.has(`${prefix}/build.json`));
  } finally {
    completed.clean();
  }
});
test("unexpected files, traversal, missing installer and mismatched build evidence are rejected", () => {
  const f = fixture("all");
  try {
    f.prepare();
    const file = join(f.directory, "build.json"),
      manifest = JSON.parse(readFileSync(file, "utf8"));
    manifest.files.push({
      path: "../outside",
      bytes: 1,
      sha256: "a".repeat(64),
    });
    writeFileSync(file, JSON.stringify(manifest));
    assert.throws(() => publishModules(f), /unexpected build artifacts/);
    assert.equal(f.uploads.length, 0);
    const binary = join(
      f.root,
      "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/fixture-setup.exe",
    );
    rmSync(binary);
    assert.throws(
      () =>
        prepareBuild({
          root: f.root,
          directory: join(f.root, "missing-installer"),
          env: f.env,
        }),
      /exactly one fresh NSIS/,
    );
    f.env.SOURCE_REPOSITORY = "someone/other-repo";
    assert.throws(() => publishModules(f), /CI build identity/);
  } finally {
    f.clean();
  }
});

test("bad R2 body prevents publication even if its metadata matches", () => {
  const f = fixture();
  try {
    f.prepare();
    assert.throws(
      () =>
        publishModules({
          ...f,
          download: (_cmd, args) => writeFileSync(args.at(-1), "corrupt"),
        }),
      /content mismatch/,
    );
    assert(
      !f.uploads.some(
        (key) => key.startsWith("releases/") || key.endsWith("/build.json"),
      ),
    );
  } finally {
    f.clean();
  }
});

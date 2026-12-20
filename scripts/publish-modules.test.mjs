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
import { prepareBuild, publishModules } from "./publish-modules.mjs";

const digest = (data) => createHash("sha256").update(data).digest("hex");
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
      JSON.stringify({ passed: true, build: catalog.build, installers }),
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
    HOST_SHA: "c".repeat(40),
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
    prepare: () => prepareBuild({ root: host, env }),
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}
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
test("an existing different object or failed remote verification never publishes a complete build", () => {
  const f = fixture();
  try {
    f.prepare();
    assert.throws(
      () =>
        publishModules({
          ...f,
          inspect: () => ({
            status: 0,
            stdout: JSON.stringify({
              Metadata: { sha256: "wrong" },
              ContentLength: 1,
            }),
          }),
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

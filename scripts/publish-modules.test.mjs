import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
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
function fixture(module = "code") {
  const root = mkdtempSync(join(tmpdir(), "omniwright-ci-"));
  const directory = join(root, "artifacts/r2-release"),
    data = Buffer.from("verified WASM/workbench fixture");
  const put = (path, bytes) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  const catalog = {
    schema: 1,
    target: "windows-x64",
    host: "0.2.0",
    build: "a".repeat(64),
    modules: (module === "all"
      ? ["code", "uiux", "image", "video"]
      : [module]
    ).map((id) => ({
      id,
      version: "0.1.0",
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
    put(
      "src-tauri/target/x86_64-pc-windows-msvc/release/omniwright.exe",
      native,
    );
    put(
      "src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/fixture-setup.exe",
      native,
    );
    put(
      "artifacts/module-native/result.json",
      JSON.stringify({ passed: true, build: catalog.build }),
    );
  }
  const repo = {
    all: "Omniwright-Windows",
    code: "Omniwright-Code",
    uiux: "Omniwright-UIUX",
    image: "Omniwright-Image",
    video: "Omniwright-Video",
  }[module];
  const env = {
    RELEASE_MODULE: module,
    SOURCE_REPOSITORY: "Omni-Wright/" + repo,
    SOURCE_SHA: "b".repeat(40),
    HOST_SHA: "c".repeat(40),
    SOURCE_REF: "refs/heads/main",
    BUILD_RUN_ID: "12345",
    BUILD_RUN_ATTEMPT: "1",
    R2_ACCOUNT_ID: "d".repeat(32),
    R2_BUCKET: "omniwright-modules",
    AWS_ACCESS_KEY_ID: "fixture",
    AWS_SECRET_ACCESS_KEY: "fixture",
  };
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
    objects.set(key, {
      Metadata: { sha256: digest(body) },
      ContentLength: body.length,
    });
    uploads.push(key);
  };
  return {
    root,
    directory,
    env,
    catalog,
    objects,
    uploads,
    inspect,
    upload,
    log: () => {},
    prepare: () => prepareBuild({ root, directory, env }),
    clean: () => rmSync(root, { recursive: true, force: true }),
  };
}
test("all five independent products automatically save their tested packs and only the desktop publishes installers", () => {
  for (const module of ["all", "code", "uiux", "image", "video"]) {
    const f = fixture(module);
    try {
      const manifest = f.prepare();
      assert.equal(manifest.version, module === "all" ? "0.2.0" : "0.1.0");
      const prefix = publishModules(f);
      assert(
        prefix.startsWith(
          `builds/${f.env.SOURCE_REPOSITORY.split("/")[1]}/${f.env.SOURCE_SHA}/12345-1/`,
        ),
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
        f.uploads.at(-1),
        `${prefix}/build.json`,
        "completion manifest is committed last",
      );
      assert.equal(
        f.uploads.filter((key) => key.startsWith("modules/")).length,
        module === "all" ? 4 : 1,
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
test("wrong product tags, corrupt files and missing native qualification fail before any R2 upload", () => {
  const f = fixture();
  try {
    f.env.SOURCE_REF = "refs/tags/v0.2.0";
    assert.throws(f.prepare, /independent product version/);
    f.env.SOURCE_REF = "refs/tags/v0.1.0";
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

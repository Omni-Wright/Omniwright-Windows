import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { fetchModules, unpack } from "./fetch-modules.mjs";
import { header, ids, roots } from "./module-packs.mjs";
import { products } from "./publish-modules.mjs";
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const record = (path, data) => ({
  path,
  bytes: data.length,
  sha256: sha256(data),
});
const bytes = Buffer.from("verified");
function fixture(id, path) {
  const data = gzipSync(
    Buffer.concat([
      header(path, bytes.length),
      bytes,
      Buffer.alloc(1536 - bytes.length),
    ]),
  );
  const module = {
    id,
    version: "0.1.1",
    archive: id + "-0.1.1.tar.gz",
    bytes: data.length,
    sha256: sha256(data),
    files: [record(path, bytes)],
  };
  return { module, data };
}
test("archive validation rejects cross-product paths, damaged files and wrong bytes", () => {
  const bad = fixture("uiux", "video-engine/app.js");
  assert.throws(() => unpack(bad.module, bad.data), /Unexpected archive/);
  const { module, data } = fixture("code", "assets/code-v1/a.js");
  assert.throws(
    () => unpack(module, Buffer.from("different")),
    /Invalid module/,
  );
  module.files[0].sha256 = "0".repeat(64);
  assert.throws(() => unpack(module, data), /Damaged/);
});
for (const os of ["windows", "linux"])
  test(
    os +
      " desktop restores only complete builds from the four pinned revisions",
    (t) => {
      const target = os + "-x64";
      const base = mkdtempSync(join(tmpdir(), "omni-r2-"));
      t.after(() => rmSync(base, { recursive: true, force: true }));
      const objects = new Map(),
        pins = {};
      for (const id of ids) {
        const repo = products[id];
        const sha = (pins[id] = sha256(id).slice(0, 40));
        const prefix = "builds/portable/" + repo + "/0.1.1/" + sha + "/123-1/";
        const { module, data } = fixture(
          id,
          (roots[id] ?? "assets/code-v1/") + "app.js",
        );
        const catalog = Buffer.from(
          JSON.stringify({
            schema: 1,
            target: "portable",
            host: "0.2.1",
            build: sha256(id),
            modules: [module],
          }),
        );
        const archive = "packs/" + module.archive;
        objects.set(
          "releases/" + id + "/" + module.version + ".json",
          JSON.stringify({
            api: 1,
            product: id,
            version: module.version,
            sha,
            bytes: module.bytes,
            sha256: module.sha256,
            build: "123-1",
          }),
        );
        objects.set(prefix + archive, data);
        objects.set(prefix + "catalog.json", catalog);
        objects.set(
          prefix + "build.json",
          JSON.stringify({
            schema: 1,
            target: "portable",
            module: id,
            repository: "Omni-Wright/" + repo,
            os: "portable",
            architecture: "any",
            ref: "refs/heads/main",
            sha,
            hostSha: sha,
            version: module.version,
            harness: sha256(id),
            runId: "123",
            runAttempt: "1",
            files: [record(archive, data), record("catalog.json", catalog)],
          }),
        );
        mkdirSync(join(base, repo));
        writeFileSync(
          join(base, repo, "package.json"),
          JSON.stringify({ version: module.version }),
        );
      }
      const restore = (name) => {
        const root = join(base, name);
        mkdirSync(root);
        writeFileSync(
          join(root, "repositories.lock.json"),
          JSON.stringify(pins),
        );
        fetchModules(
          root,
          {
            BUILD_TARGET: target,
            AWS_ACCESS_KEY_ID: "test",
            AWS_SECRET_ACCESS_KEY: "test",
            R2_ACCOUNT_ID: "d".repeat(32),
            R2_BUCKET: "test",
          },
          (_, args) => {
            if (args.includes("--prefix"))
              return JSON.stringify({
                Contents: [...objects.keys()].map((Key) => ({ Key })),
              });
            const at = args.indexOf("--key");
            writeFileSync(args[at + 2], objects.get(args[at + 1]));
          },
        );
        return root;
      };
      const releaseKey = "releases/code/0.1.1.json";
      const release = objects.get(releaseKey);
      objects.set(
        releaseKey,
        JSON.stringify({ ...JSON.parse(release), sha256: "0".repeat(64) }),
      );
      assert.throws(() => restore("unpromoted"), /fingerprint mismatch/);
      objects.set(releaseKey, release);
      const root = restore("success");
      for (const id of ids)
        assert.deepEqual(
          readFileSync(
            join(root, "public", roots[id] ?? "assets/code-v1/", "app.js"),
          ),
          bytes,
        );
      const prefix =
        "builds/portable/Omniwright-Code/0.1.1/" + pins.code + "/123-1/";
      const key = prefix + "build.json";
      const manifest = JSON.parse(objects.get(key));
      for (const change of [{ os: "other" }, { architecture: "arm64" }]) {
        objects.set(key, JSON.stringify({ ...manifest, ...change }));
        assert.throws(
          () => restore(Object.keys(change)[0]),
          /Wrong R2 build identity/,
        );
      }
      objects.set(key, JSON.stringify({ ...manifest, ref: "refs/heads/dev" }));
      assert.throws(() => restore("wrong-branch"), /No complete/);
      objects.set(key, JSON.stringify(manifest));
      objects.set(prefix + "catalog.json", "corrupt");
      assert.throws(() => restore("damaged"), /checksum mismatch/);
      objects.delete(prefix + "build.json");
      assert.throws(
        () => restore("incomplete"),
        new RegExp("No complete portable build"),
      );
    },
  );

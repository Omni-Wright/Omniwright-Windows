import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../deploy/modules/worker.mjs";
test("publisher policy is uncached and comes from the registry, never an uploaded package", async () => {
  const url = "https://omniwright.in/modules/publishers/v1.json";
  const response = await worker.fetch(new Request(url), {});
  assert.equal(response.headers.get("cache-control"), "no-store");
  const policy = await response.json();
  assert.equal(policy.schema, 1);
  for (const k of ["keys", "revoked", "withdrawn"])
    assert.ok(Array.isArray(policy[k]));
  assert.equal(
    (await worker.fetch(new Request(url, { method: "POST" }), {})).status,
    404,
  );
});
test("R2 route serves only immutable module keys and handles missing modules without caching failures", async () => {
  const key = "modules/windows-x64/" + "a".repeat(64) + "/code-0.1.0.tar.gz";
  const seen = [];
  const env = {
    MODULES: {
      get: async (path) => {
        seen.push(path);
        return { body: "module bytes", size: 12, httpEtag: '"test"' };
      },
    },
  };
  const result = await worker.fetch(
    new Request("https://omniwright.in/" + key),
    env,
  );
  assert.equal(result.status, 200);
  assert.equal(await result.text(), "module bytes");
  assert.equal(
    result.headers.get("cache-control"),
    "public, max-age=31536000, immutable",
  );
  assert.deepEqual(seen, [key]);
  assert.equal(
    (
      await worker.fetch(
        new Request("https://omniwright.in/" + key.replace("windows", "linux")),
        env,
      )
    ).status,
    200,
  );
  const head = await worker.fetch(
    new Request("https://omniwright.in/" + key, { method: "HEAD" }),
    env,
  );
  assert.equal(await head.text(), "");
  assert.equal(head.headers.get("content-length"), "12");
  for (const url of [
    "https://omniwright.in/builds/linux-x64/Omniwright/build.json",
    "https://omniwright.in/" + key.replace("windows", "macos"),
    "https://omniwright.in/private.db",
    "https://other.invalid/" + key,
    "https://omniwright.in/modules/windows-x64/latest/code.tar.gz",
  ])
    assert.equal((await worker.fetch(new Request(url), env)).status, 404);
  assert.equal(
    (
      await worker.fetch(
        new Request("https://omniwright.in/" + key, { method: "PUT" }),
        env,
      )
    ).status,
    404,
  );
  const missing = await worker.fetch(
    new Request("https://omniwright.in/" + key),
    { MODULES: { get: async () => null } },
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "no-store");
});

test("registry serves verified, numerically sorted releases, supports resuming, and hides private files", async () => {
  const sha = "a".repeat(40),
    sha256 = "b".repeat(64);
  const record = {
    api: 1,
    version: "0.2.10",
    product: "linux",
    sha,
    sha256,
    build: "5-1",
    date: new Date().toISOString(),
    bytes: 8,
    private: "do not expose",
  };
  const bucket = {
    list: async () => ({
      objects: ["0.2.9", "0.2.10", "0.2.11"].map((v) => ({
        key: "releases/linux/" + v + ".json",
      })),
    }),
    head: async (key) =>
      key.includes("0.2.11") ? null : { size: 8, customMetadata: { sha256 } },
    get: async (key, options) =>
      key.startsWith("releases/")
        ? {
            json: async () => ({
              ...record,
              version: key.split("/")[2].slice(0, -5),
            }),
          }
        : {
            size: 8,
            customMetadata: { sha256 },
            httpEtag: '"hash"',
            body: options?.range ? "test" : "fulltest",
          },
  };
  const get = (path, headers) =>
    worker.fetch(new Request("https://omniwright.in" + path, { headers }), {
      MODULES: bucket,
    });
  const { history } = await (await get("/modules/registry/linux.json")).json();
  assert.deepEqual(
    history.map((r) => r.version),
    ["0.2.10", "0.2.9"],
  );
  assert.equal(history[0].private, undefined);
  assert.equal(
    (await (await get("/modules/registry/linux/" + sha + ".json")).json())
      .version,
    "0.2.10",
  );
  const url = history[0].url;
  const resp = await get(url, { range: "bytes=4-" });
  assert.equal(resp.status, 206);
  assert.equal(resp.headers.get("content-range"), "bytes 4-7/8");
  assert.equal(await resp.text(), "test");
  assert.equal((await get(url, { range: "bytes=10-" })).status, 416);
  assert.equal((await get(url.replace(".deb", ".exe"))).status, 404);
  assert.equal((await get("/modules/registry/constructor.json")).status, 404);
});
test("desktop update descriptors only follow a matching promoted portable release", async () => {
  const version = "0.3.1",
    sha256 = "a".repeat(64);
  const receipt = {
    api: 1,
    product: "code",
    version,
    bytes: 10,
    sha256,
    sha: "b".repeat(40),
    date: new Date().toISOString(),
    build: "123-1",
  };
  const m = {
    id: "code",
    version,
    sha256,
    bytes: 10,
    archive: "code-0.3.1.tar.gz",
    files: [{ path: "assets/code-v1/workspace.js", bytes: 1, sha256 }],
    private: "omit",
  };
  const env = {
    MODULES: {
      list: async () => ({ objects: [{ key: "releases/code/0.3.1.json" }] }),
      head: async () => ({ size: 10, customMetadata: { sha256 } }),
      get: async (key) => ({
        size: 100,
        json: async () =>
          key.endsWith("catalog.json")
            ? { schema: 1, target: "portable", modules: [m] }
            : receipt,
      }),
    },
  };
  const get = (v) =>
    worker.fetch(
      new Request("https://omniwright.in/modules/plugins/code/" + v + ".json"),
      env,
    );
  const data = await (await get("latest")).json();
  assert.equal(data.module.version, version);
  assert.equal(data.module.private, undefined);
  assert.equal((await get(version)).status, 200);
  env.REVOKED_RELEASES = "code@0.3.1";
  assert.equal((await get("latest")).status, 404);
  assert.equal((await get(version)).status, 404);
  for (const path of [
    "downloads/code/0.3.1/Omniwright-Code-0.3.1.tar.gz",
    "windows-x64/" + "a".repeat(64) + "/code-0.3.1.tar.gz",
    "linux-x64/" + "b".repeat(64) + "/code-0.3.1.tar.gz",
  ]) {
    const response = await worker.fetch(
      new Request("https://omniwright.in/modules/" + path),
      env,
    );
    assert.equal(response.status, 404);
  }
  env.REVOKED_RELEASES = "";
  m.sha256 = "f".repeat(64);
  assert.equal((await get(version)).status, 404);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../deploy/modules/worker.mjs";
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

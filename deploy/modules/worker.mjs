const products = {
  windows: "Windows",
  linux: "Linux",
  code: "Code",
  image: "Image",
  uiux: "UIUX",
  video: "Video",
  sdk: "SDK",
};
const version = /^(0|[1-9]\d{0,5})\.\d\.(0|[1-9]\d?)$/;
const missing = () =>
  new Response("Release unavailable", {
    status: 404,
    headers: { "cache-control": "no-store" },
  });
function artifact(record, product, v) {
  if (
    !record ||
    record.api !== 1 ||
    record.product !== product ||
    record.version !== v ||
    !version.test(v) ||
    !/^[a-f0-9]{40}$/.test(record.sha) ||
    !/^[a-f0-9]{64}$/.test(record.sha256) ||
    (product === "sdk"
      ? record.build !== record.sha
      : !/^[1-9]\d*-[1-9]\d*$/.test(record.build)) ||
    !Number.isSafeInteger(record.bytes) ||
    record.bytes <= 0 ||
    !Number.isFinite(Date.parse(record.date))
  )
    return;
  const host = product === "windows" || product === "linux";
  const ext =
    product === "windows"
      ? "exe"
      : product === "linux"
        ? "deb"
        : product === "sdk"
          ? "zip"
          : "tar.gz";
  const file = host
    ? "desktop/installer." + ext
    : "packs/" + product + "-" + v + "." + ext;
  const key =
    product === "sdk"
      ? "sdk/" + v + "/" + record.sha256 + "/Omniwright-SDK.zip"
      : "builds/" +
        (host ? product + "-x64" : "portable") +
        "/Omniwright-" +
        products[product] +
        "/" +
        v +
        "/" +
        record.sha +
        "/" +
        record.build +
        "/" +
        file;
  return {
    key,
    meta: {
      api: 1,
      product,
      version: v,
      sha: record.sha,
      sha256: record.sha256,
      bytes: record.bytes,
      date: record.date,
      build: record.build,
      signing: "unsigned",
      architecture: host ? "x64" : "any",
      notes:
        typeof record.notes === "string" ? record.notes.slice(0, 64000) : "",
      url:
        "/modules/downloads/" +
        product +
        "/" +
        v +
        "/Omniwright-" +
        products[product] +
        "-" +
        v +
        "." +
        ext,
    },
  };
}
async function registry(bucket, revoked, product, revision) {
  const prefix = "releases/" + product + "/";
  let cursor;
  const releases = [];
  do {
    const page = await bucket.list({ prefix, cursor });
    for (const { key } of page.objects) {
      if (!key.endsWith(".json")) continue;
      const v = key.slice(prefix.length, -5);
      if (version.test(v)) releases.push(v);
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  releases.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  const history = [];
  for (const v of releases) {
    const entry = await lookup(bucket, revoked, product, v);
    if (!entry) continue;
    if (revision && entry.meta.sha !== revision) continue;
    const file = await bucket.head(entry.key);
    if (
      !file ||
      file.size !== entry.meta.bytes ||
      (product !== "sdk" && file.customMetadata?.sha256 !== entry.meta.sha256)
    )
      continue;
    if (revision) return entry.meta;
    history.push(entry.meta);
    if (history.length === 12) break;
  }
  return revision ? null : { product, history };
}
async function lookup(bucket, revoked, product, v) {
  if (revoked.has(product + "@" + v)) return;
  const object = await bucket.get("releases/" + product + "/" + v + ".json");
  if (!object || object.size > 100000) return;
  let record;
  try {
    record = await object.json();
  } catch {
    return;
  }
  return artifact(record, product, v);
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const bucket = env.MODULES;
    if (
      url.hostname !== "omniwright.in" ||
      !["HEAD", "GET"].includes(request.method)
    )
      return missing();
    if (url.pathname === "/modules/publishers/v1.json") {
      // Only reviewed public keys go here. Keep retired IDs in revoked.
      const policy = { schema: 1, keys: [], revoked: [], withdrawn: [] };
      return new Response(
        request.method === "HEAD" ? null : JSON.stringify(policy),
        {
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
          },
        },
      );
    }
    const revoked = new Set();
    for (const name of (env.REVOKED_RELEASES ?? "")
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean)) {
      const pair = name.split("@");
      if (
        pair.length !== 2 ||
        !Object.hasOwn(products, pair[0]) ||
        !version.test(pair[1])
      )
        return missing();
      revoked.add(name);
    }
    const head = request.method === "HEAD";
    const update = url.pathname.match(
      /^\/modules\/plugins\/(code|image|uiux|video)\/([0-9.]+|latest)\.json$/,
    );
    if (update) {
      const [, id, requested] = update;
      const v =
        requested === "latest"
          ? (await registry(bucket, revoked, id)).history[0]?.version
          : requested;
      if (!v || !version.test(v)) return missing();
      const release = await lookup(bucket, revoked, id, v);
      if (!release) return missing();
      const pack = await bucket.head(release.key);
      if (
        pack?.size !== release.meta.bytes ||
        pack.customMetadata?.sha256 !== release.meta.sha256
      )
        return missing();
      const file = await bucket.get(
        release.key.split("/packs/")[0] + "/catalog.json",
      );
      if (!file || file.size > 2_000_000) return missing();
      let catalog;
      try {
        catalog = await file.json();
      } catch {
        return missing();
      }
      const m = catalog?.modules?.[0];
      if (
        catalog?.schema !== 1 ||
        catalog.target !== "portable" ||
        catalog.modules?.length !== 1 ||
        m?.id !== id ||
        m.version !== v ||
        m.sha256 !== release.meta.sha256 ||
        m.bytes !== release.meta.bytes ||
        m.archive !== id + "-" + v + ".tar.gz" ||
        !Array.isArray(m.files)
      )
        return missing();
      return new Response(
        head
          ? null
          : JSON.stringify({
              api: 1,
              module: {
                id,
                version: v,
                sha256: m.sha256,
                archive: m.archive,
                bytes: m.bytes,
                files: m.files.map(({ path, bytes, sha256 }) => ({
                  path,
                  bytes,
                  sha256,
                })),
              },
            }),
        {
          headers: {
            "content-type": "application/json",
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
          },
        },
      );
    }
    const query = url.pathname.match(
      /^\/modules\/registry\/([a-z]+)(?:\/([a-f0-9]{40}))?\.json$/,
    );
    if (query && Object.hasOwn(products, query[1])) {
      const data = await registry(bucket, revoked, query[1], query[2]);
      return data
        ? new Response(head ? null : JSON.stringify(data), {
            headers: {
              "content-type": "application/json",
              "cache-control": "public,max-age=30",
              "access-control-allow-origin": "*",
              "x-content-type-options": "nosniff",
            },
          })
        : missing();
    }
    let key = url.pathname.slice(1),
      entry;
    const download = url.pathname.match(
      /^\/modules\/downloads\/([a-z]+)\/([^/]+)\/[^/]+$/,
    );
    if (
      download &&
      Object.hasOwn(products, download[1]) &&
      version.test(download[2])
    ) {
      entry = await lookup(bucket, revoked, download[1], download[2]);
      if (!entry || url.pathname !== entry.meta.url) return missing();
      key = entry.key;
    } else if (
      !/^modules\/(?:windows|linux)-x64\/[a-f0-9]{64}\/(code|uiux|image|video)-\d+\.[0-9]\.\d{1,2}\.tar\.gz$/.test(
        key,
      )
    )
      return missing();
    if (!entry) {
      const alias = key.split("/").at(-1).slice(0, -7).replace("-", "@");
      if (revoked.has(alias)) return missing();
    }
    let range;
    if (!head && request.headers.has("range")) {
      const match = request.headers.get("range").match(/^bytes=(\d+)-(\d*)$/);
      const info = await bucket.head(key);
      if (!info) return missing();
      const start = Number(match?.[1]),
        end = Math.min(
          match?.[2] ? Number(match[2]) : info.size - 1,
          info.size - 1,
        );
      if (!match || !Number.isSafeInteger(start) || start > end)
        return new Response(null, {
          status: 416,
          headers: { "content-range": "bytes */" + info.size },
        });
      if (
        !request.headers.has("if-range") ||
        request.headers.get("if-range") === info.httpEtag
      )
        range = { offset: start, length: end - start + 1 };
    }
    const obj = await bucket.get(
      key,
      head
        ? { range: { offset: 0, length: 1 } }
        : range
          ? { range }
          : undefined,
    );
    if (
      !obj ||
      (entry &&
        (obj.size !== entry.meta.bytes ||
          (entry.meta.product !== "sdk" &&
            obj.customMetadata?.sha256 !== entry.meta.sha256)))
    )
      return missing();
    const headers = new Headers({
      "content-type": key.endsWith(".gz")
        ? "application/gzip"
        : "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "accept-ranges": "bytes",
      etag: obj.httpEtag,
      "content-length": String(range?.length ?? obj.size),
    });
    if (entry)
      headers.set(
        "content-disposition",
        'attachment; filename="' + url.pathname.split("/").at(-1) + '"',
      );
    if (range)
      headers.set(
        "content-range",
        "bytes " +
          range.offset +
          "-" +
          (range.offset + range.length - 1) +
          "/" +
          obj.size,
      );
    return new Response(head ? null : obj.body, {
      status: range ? 206 : 200,
      headers,
    });
  },
};

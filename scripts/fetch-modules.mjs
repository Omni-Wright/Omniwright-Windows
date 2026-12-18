import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { ids, header, roots, safePath } from "./module-packs.mjs";
import {
  catalogCheck,
  products,
  targets,
  r2Options,
} from "./publish-modules.mjs";

const digest = (data) => createHash("sha256").update(data).digest("hex");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const limit = 512_000_000;

// Accept only the regular files and exact ustar headers produced by module-packs.
export function unpack(module, data, destination) {
  if (
    !ids.includes(module.id) ||
    data.length !== module.bytes ||
    data.length > limit ||
    digest(data) !== module.sha256 ||
    !Array.isArray(module.files) ||
    !module.files.length ||
    module.files.length > 10000
  )
    throw Error("Invalid module archive");
  const bytes = gunzipSync(data, { maxOutputLength: limit });
  let offset = 0;
  const paths = new Set();
  for (const file of module.files) {
    const path = file.path;
    if (
      !safePath(path) ||
      paths.has(path.toLowerCase()) ||
      !(module.id === "code"
        ? /^(assets\/code-v1\/|module-notices\/code\/)/.test(path)
        : path.startsWith(roots[module.id])) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      file.bytes > limit ||
      !bytes.subarray(offset, offset + 512).equals(header(path, file.bytes))
    )
      throw Error("Unexpected archive entry");
    paths.add(path.toLowerCase());
    offset += 512;
    const body = bytes.subarray(offset, offset + file.bytes);
    if (body.length !== file.bytes || digest(body) !== file.sha256)
      throw Error("Damaged module file");
    {
      const target = join(destination, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body, { flag: "wx" });
    }
    offset += Math.ceil(file.bytes / 512) * 512;
  }
  if (!bytes.subarray(offset).equals(Buffer.alloc(1024)))
    throw Error("Unexpected trailing archive data");
}

export function fetchModules(root, env = process.env, run = execFileSync) {
  const options = r2Options(env);
  const target = "portable";
  if (!["windows-x64", "linux-x64"].includes(env.BUILD_TARGET))
    throw Error("Invalid build target");
  const pins = json(join(root, "repositories.lock.json"));
  const input = join(root, "artifacts/r2-inputs");
  const publicDir = join(root, "public");
  if (
    existsSync(input) ||
    Object.values(roots).some((prefix) => existsSync(join(publicDir, prefix)))
  )
    throw Error("Restore R2 inputs into a clean checkout");
  mkdirSync(input, { recursive: true });
  const aws = (op, ...args) =>
    run(
      process.execPath,
      [
        ...options,
        "s3api",
        op,
        "--bucket",
        env.R2_BUCKET,
        ...args,
        "--output",
        "json",
      ],
      { encoding: "utf8", env },
    );
  for (const id of ids) {
    const sha = pins[id],
      repo = products[id];
    if (!/^[a-f0-9]{40}$/.test(sha)) throw Error("Invalid pin for " + id);
    const expectedVersion = json(
      join(root, "..", repo, "package.json"),
    ).version;
    const prefix = ["builds", target, repo, expectedVersion, sha, ""].join("/");
    const results = JSON.parse(aws("list-objects-v2", "--prefix", prefix));
    const keys = (results.Contents ?? [])
      .map((row) => row.Key)
      .filter(
        (key) =>
          key.startsWith(prefix) &&
          /^[1-9]\d*-[1-9]\d*\/build\.json$/.test(key.slice(prefix.length)),
      )
      .sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
    const get = (key, name) => {
      const path = join(input, name);
      aws("get-object", "--key", key, path);
      return readFileSync(path);
    };
    const promoted = JSON.parse(
      get(
        "releases/" + id + "/" + expectedVersion + ".json",
        id + "-release.json",
      ),
    );
    if (
      promoted.api !== 1 ||
      promoted.product !== id ||
      promoted.sha !== sha ||
      promoted.version !== expectedVersion ||
      !/^[1-9]\d*-[1-9]\d*$/.test(promoted.build)
    )
      throw Error("Wrong promoted release for " + id);
    let accepted = false;
    for (const key of keys) {
      if (key !== prefix + promoted.build + "/build.json") continue;
      const manifest = JSON.parse(get(key, id + "-build.json"));
      if (manifest.ref !== targets[target]) continue;
      const base = prefix + manifest.runId + "-" + manifest.runAttempt + "/";
      if (
        manifest.schema !== 1 ||
        manifest.repository !== "Omni-Wright/" + repo ||
        manifest.module !== id ||
        manifest.sha !== sha ||
        manifest.target !== target ||
        manifest.os !== target.split("-")[0] ||
        manifest.architecture !== "any" ||
        base + "build.json" !== key ||
        !/^[a-f0-9]{40}$/.test(manifest.hostSha)
      )
        throw Error("Wrong R2 build identity for " + id);
      const checked = (path, name) => {
        const entry = manifest.files.find((f) => f.path === path);
        if (!entry || entry.bytes > limit)
          throw Error("Missing or oversized " + path);
        const data = get(base + path, name);
        if (entry.bytes !== data.length || entry.sha256 !== digest(data))
          throw Error("R2 checksum mismatch for " + path);
        return data;
      };
      const catalog = JSON.parse(checked("catalog.json", id + "-catalog.json"));
      const version = catalogCheck(catalog, id, manifest.ref, target);
      if (
        catalog.build !== manifest.harness ||
        manifest.version !== version ||
        version !== expectedVersion
      )
        throw Error("Incompatible R2 release for " + id);
      const module = catalog.modules[0];
      if (promoted.sha256 !== module.sha256 || promoted.bytes !== module.bytes)
        throw Error("Published package fingerprint mismatch for " + id);
      unpack(
        module,
        checked("packs/" + module.archive, module.archive),
        publicDir,
      );
      writeFileSync(join(input, id + ".json"), JSON.stringify(module));
      console.log("Verified " + key + " (" + version + ")");
      accepted = true;
      break;
    }
    if (!accepted)
      throw Error(
        "No complete " + target + " build in R2 for " + repo + " at " + sha,
      );
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  fetchModules(resolve(import.meta.dirname, ".."));

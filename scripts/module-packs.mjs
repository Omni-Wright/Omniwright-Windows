import { createHash } from "node:crypto";
import {
  createReadStream,
  cpSync,
  createWriteStream,
  existsSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  lstatSync,
} from "node:fs";
import { resolve, relative, join, sep } from "node:path";
import { createGzip } from "node:zlib";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";
export const nativeTarget =
  process.platform === "linux" ? "linux-x64" : "windows-x64";
export const ids = ["code", "uiux", "image", "video"];
const repos = { code: "Code", uiux: "UIUX", image: "Image", video: "Video" };
export const roots = {
  uiux: "design-engine/",
  image: "graphics-engines/",
  video: "video-engine/",
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export function externalStyles(html) {
  const styles = [];
  // Downloaded HTML bypasses Tauri's nonce rewriter. External styles retain the host CSP.
  html = html.replace(/<style\s*>([\s\S]*?)<\/style\s*>/gi, (_tag, css) => {
    const name = `omniwright-style-${digest(css).slice(0, 16)}.css`;
    styles.push({ name, css });
    return `<link rel="stylesheet" href="./${name}">`;
  });
  if (/<style\b/i.test(html))
    throw Error(
      "Engine style attributes require an explicit external stylesheet",
    );
  for (const match of html.matchAll(
    /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi,
  ))
    if (match[2].trim() && !/\bsrc\s*=/.test(match[1]))
      throw Error("Engine scripts must use local external files");
  return { html, styles };
}
export function safePath(path) {
  return (
    typeof path === "string" &&
    path.length <= 240 &&
    /^[A-Za-z0-9_./-]+$/.test(path) &&
    !path.startsWith("/") &&
    !path.split("/").some((part) => !part || part === "." || part === "..")
  );
}
function walk(root, base = root) {
  return readdirSync(root, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const path = join(root, entry.name);
      if (entry.isSymbolicLink())
        throw Error("Module assets cannot contain links");
      return entry.isDirectory()
        ? walk(path, base)
        : [relative(base, path).split(sep).join("/")];
    });
}
export function listing(value) {
  const { name, description, logo } = value ?? {};
  if (
    ![name, description].every(
      (s) => typeof s === "string" && s.trim() && !/[\x00-\x1f\x7f]/.test(s),
    ) ||
    name.length > 32 ||
    description.length > 180 ||
    typeof logo?.color !== "string" ||
    !/^#[0-9a-f]{6}$/i.test(logo.color) ||
    typeof logo.path !== "string" ||
    !/^M[0-9aAcChHlLmMqQsStTvVzZ., -]{1,1023}$/.test(logo.path)
  )
    throw Error("Invalid plugin listing");
  return { name, description, logo: { color: logo.color, path: logo.path } };
}
export function chooseFiles(files, wanted = ids) {
  const selected = {
    code: files.filter((path) => path.startsWith("assets/code-v1/")),
  };
  if (wanted.includes("code")) {
    for (const name of ["workspace.js", "workspace.css"])
      if (!selected.code.includes("assets/code-v1/" + name))
        throw Error("Missing Code plugin " + name);
  }
  for (const id of ids.slice(1))
    selected[id] = files.filter((path) => path.startsWith(roots[id]));
  selected.code.push(
    ...files.filter((path) => path.startsWith("module-notices/code/")),
  );
  const seen = new Set();
  for (const id of wanted) {
    if (!selected[id].length) throw Error(`Missing build assets for ${id}`);
    for (const path of selected[id]) {
      if (!safePath(path) || !files.includes(path) || seen.has(path))
        throw Error(`Invalid or overlapping module asset ${path}`);
      seen.add(path);
    }
    selected[id].sort();
  }
  return selected;
}
export function header(path, bytes) {
  let name = path,
    prefix = "";
  if (Buffer.byteLength(path) > 100) {
    const at = path.lastIndexOf("/");
    prefix = path.slice(0, at);
    name = path.slice(at + 1);
    if (Buffer.byteLength(prefix) > 155 || Buffer.byteLength(name) > 100)
      throw Error(`Tar asset name is too long: ${path}`);
  }
  const out = Buffer.alloc(512);
  out.write(name);
  out.write("0000644\0", 100);
  out.write("0000000\0", 108);
  out.write("0000000\0", 116);
  out.write(bytes.toString(8).padStart(11, "0") + "\0", 124);
  out.write("00000000000\0", 136);
  out.fill(32, 148, 156);
  out[156] = 48;
  out.write("ustar\0", 257);
  out.write("00", 263);
  out.write(prefix, 345);
  const sum = out.reduce((a, b) => a + b, 0);
  out.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return out;
}
async function archive(dist, files, path) {
  const gzip = createGzip({ level: 6 }),
    output = createWriteStream(path);
  gzip.pipe(output);
  const done = finished(output);
  const write = async (bytes) => {
    if (!gzip.write(bytes)) await once(gzip, "drain");
  };
  for (const file of files) {
    const size = lstatSync(join(dist, file)).size;
    await write(header(file, size));
    for await (const bytes of createReadStream(join(dist, file)))
      await write(bytes);
    await write(Buffer.alloc((512 - (size % 512)) % 512));
  }
  gzip.end(Buffer.alloc(1024));
  await done;
}
export async function packModules(root, { product } = {}) {
  if (product && product !== "all" && !ids.includes(product))
    throw Error("Unknown CI product");
  const desktop = product === "all";
  const wanted = product && !desktop ? [product] : ids;
  root = resolve(root);
  const dist = join(root, "dist"),
    output = join(root, "artifacts/module-packs");
  mkdirSync(output, { recursive: true });
  for (const prefix of Object.values(roots)) {
    const path = join(dist, prefix, "index.html");
    if (!existsSync(path)) continue;
    const result = externalStyles(readFileSync(path, "utf8"));
    writeFileSync(path, result.html);
    for (const style of result.styles)
      writeFileSync(join(dist, prefix, style.name), style.css);
  }
  if (!desktop && wanted.includes("code")) {
    mkdirSync(join(dist, "module-notices/code"), { recursive: true });
    cpSync(
      join(root, "src-tauri/resources/THIRD_PARTY_NOTICES.txt"),
      join(dist, "module-notices/code/THIRD_PARTY_NOTICES.txt"),
    );
    cpSync(
      join(root, "src-tauri/resources/licenses"),
      join(dist, "module-notices/code/licenses"),
      { recursive: true },
    );
    const { buildPlugin } =
      await import("../../Omniwright-Code/scripts/build-plugin.mjs");
    await buildPlugin(dist);
  }
  const files = walk(dist),
    selected = chooseFiles(files, wanted);
  const nativeHash = createHash("sha256");
  for (const path of [
    "Cargo.lock",
    "src-tauri/Cargo.toml",
    "src-tauri/build.rs",
    "crates/router-core/Cargo.toml",
  ])
    nativeHash.update(path).update(readFileSync(join(root, path)));
  for (const base of [
    join(root, "src-tauri/src"),
    join(root, "crates/router-core/src"),
    join(root, "../Omniwright-Code/src-tauri/src"),
    join(root, "../Omniwright-Code/crates/router-core/src"),
    join(root, "crates/router-core/migrations"),
    join(root, "src-tauri/capabilities"),
  ])
    for (const path of walk(base)) {
      nativeHash
        .update(relative(root, base).split(sep).join("/") + "/" + path)
        .update(readFileSync(join(base, path)));
    }
  const modules = [];
  for (const id of wanted) {
    const version = JSON.parse(
      readFileSync(
        join(root, `../Omniwright-${repos[id]}/package.json`),
        "utf8",
      ),
    ).version;
    const plugin = JSON.parse(
      readFileSync(
        join(root, "../Omniwright-" + repos[id], "plugin.json"),
        "utf8",
      ),
    );
    if (
      plugin.schema !== 1 ||
      plugin.api !== 1 ||
      plugin.id !== id ||
      plugin.kind !== (id === "code" ? "workbench" : "editor") ||
      !selected[id].includes(plugin.entry)
    )
      throw Error("Incompatible plugin contract: " + id);
    const entries = selected[id].map((path) => {
      const bytes = readFileSync(join(dist, path));
      return { path, bytes: bytes.length, sha256: digest(bytes) };
    });
    modules.push({
      id,
      version,
      listing: listing(plugin.listing),
      files: entries,
    });
  }
  const host = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  ).version;
  const sourceFingerprint = digest(
    JSON.stringify({
      host,
      native: nativeHash.digest("hex"),
      modules,
      shared: files
        .filter(
          (path) =>
            !ids.some((id) => selected[id].includes(path)) &&
            path !== ".vite/manifest.json",
        )
        .map((path) => ({
          path,
          sha256: digest(readFileSync(join(dist, path))),
        })),
    }),
  );
  for (const module of modules) {
    module.archive = `${module.id}-${module.version}.tar.gz`;
    const path = join(output, module.archive);
    if (desktop) {
      const input = join(root, "artifacts/r2-inputs");
      const remote = JSON.parse(
        readFileSync(join(input, module.id + ".json"), "utf8"),
      );
      if (
        remote.id !== module.id ||
        remote.version !== module.version ||
        remote.archive !== module.archive ||
        JSON.stringify(listing(remote.listing)) !==
          JSON.stringify(module.listing) ||
        JSON.stringify(remote.files) !== JSON.stringify(module.files)
      ) {
        throw Error(
          "The R2 pack does not match this desktop build: " + module.id,
        );
      }
      const data = readFileSync(join(input, module.archive));
      if (data.length !== remote.bytes || digest(data) !== remote.sha256)
        throw Error("Damaged R2 input: " + module.id);
      writeFileSync(path, data);
    } else await archive(dist, selected[module.id], path);
    const bytes = readFileSync(path);
    module.bytes = bytes.length;
    module.sha256 = digest(bytes);
  }
  const target = wanted.length === 1 ? "portable" : nativeTarget;
  const build = digest(
    JSON.stringify({
      target,
      sourceFingerprint,
      archives: modules.map((module) => ({
        id: module.id,
        sha256: module.sha256,
        bytes: module.bytes,
      })),
    }),
  );
  const catalog = {
    schema: 1,
    target,
    host,
    build,
    bundled: false,
    baseUrl: "https://omniwright.in/modules",
    modules,
  };
  const json = JSON.stringify(catalog, null, 2) + "\n";
  writeFileSync(join(output, "catalog.json"), json);
  if (wanted.length === 1) return catalog;
  mkdirSync(join(root, "src-tauri/resources"), { recursive: true });
  writeFileSync(join(root, "src-tauri/resources/module-catalog.json"), json);
  for (const id of ids)
    for (const path of selected[id]) {
      const absolute = resolve(dist, path);
      if (!absolute.startsWith(dist + sep)) throw Error("Invalid module path");
      rmSync(absolute);
    }
  console.log(`Prepared four optional plugin downloads for harness ${build}`);
  return catalog;
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = resolve(import.meta.dirname, "..");
  if (process.argv.includes("--dev")) {
    // A clean checkout needs a local download catalog before Tauri compiles.
    const path = join(root, "src-tauri/resources/module-catalog.json");
    const catalog = existsSync(path) && JSON.parse(readFileSync(path, "utf8"));
    if (
      catalog &&
      !catalog.bundled &&
      catalog.target === nativeTarget &&
      catalog.modules.every((m) => {
        const repo = join(root, "../Omniwright-" + repos[m.id]);
        return (
          m.version ===
            JSON.parse(readFileSync(join(repo, "package.json"), "utf8"))
              .version &&
          JSON.stringify(m.listing) ===
            JSON.stringify(
              listing(
                JSON.parse(readFileSync(join(repo, "plugin.json"), "utf8"))
                  .listing,
              ),
            ) &&
          existsSync(join(root, "artifacts/module-packs", m.archive))
        );
      })
    )
      process.exit(0);
    const { build } = await import("vite");
    await build({ root });
  }
  await packModules(root, { product: process.env.CI_PRODUCT });
}

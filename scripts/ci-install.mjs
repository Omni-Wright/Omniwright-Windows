import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const lifecycle = [
  "preinstall",
  "install",
  "postinstall",
  "prepublish",
  "preprepare",
  "prepare",
  "postprepare",
];
const omit = (object, keys) =>
  Object.fromEntries(
    Object.entries(object).filter(([key]) => !keys.includes(key)),
  );
export function sameDependencyTree(a, b) {
  if (
    lifecycle.some(
      (key) => a.manifest.scripts?.[key] || b.manifest.scripts?.[key],
    )
  )
    return false;
  const manifest = (value) =>
    omit(value, ["name", "version", "private", "scripts"]);
  const lock = (value) => ({
    ...omit(value, ["name", "version"]),
    packages: {
      ...value.packages,
      "": omit(value.packages?.[""] || {}, ["name", "version"]),
    },
  });
  return (
    a.lock.lockfileVersion >= 2 &&
    b.lock.lockfileVersion >= 2 &&
    a.npmrc === b.npmrc &&
    isDeepStrictEqual(manifest(a.manifest), manifest(b.manifest)) &&
    isDeepStrictEqual(lock(a.lock), lock(b.lock))
  );
}
function contract(directory) {
  return {
    manifest: JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
    lock: JSON.parse(
      readFileSync(join(directory, "package-lock.json"), "utf8"),
    ),
    npmrc: existsSync(join(directory, ".npmrc"))
      ? readFileSync(join(directory, ".npmrc"), "utf8")
      : "",
  };
}
export function previousTreeHash(root) {
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  try {
    // A CI-only correction may follow the version bump without saving a new cache.
    const revision = git(
      "log", "-1", "--format=%H", "--", "package.json", "package-lock.json", ".npmrc",
    ).toString().trim();
    const base = revision + "^";
    git("diff", "--quiet", base, "--", ".npmrc");
    const current = contract(root);
    const previous = (file) => git("cat-file", "--filters", base + ":" + file);
    const lock = previous("package-lock.json");
    const manifest = previous("package.json");
    if (
      !sameDependencyTree(current, {
        manifest: JSON.parse(manifest),
        lock: JSON.parse(lock),
        npmrc: current.npmrc,
      })
    )
      return "no-match";

    // hashFiles combines file hashes in path order, using checkout line endings.
    const hash = createHash("sha256");
    const files = [lock, manifest];
    if (existsSync(join(root, ".npmrc"))) files.unshift(previous(".npmrc"));
    for (const file of files)
      hash.update(createHash("sha256").update(file).digest());
    return hash.digest("hex");
  } catch {
    return "no-match";
  }
}
export function linkDependencies(directory, target) {
  const path = join(directory, "node_modules");
  if (existsSync(path)) {
    if (!lstatSync(path).isSymbolicLink()) return false;
    if (realpathSync(path) !== realpathSync(target))
      throw Error(`Unexpected dependency link: ${path}`);
    return true;
  }
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
  return true;
}
function install(directory) {
  if (process.platform === "win32")
    execFileSync("cmd.exe", ["/d", "/s", "/c", "npm ci"], {
      cwd: directory,
      stdio: "inherit",
    });
  else execFileSync("npm", ["ci"], { cwd: directory, stdio: "inherit" });
}
const bindgen = {
  "0.2.129": "82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e",
  "0.2.130": "9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f",
};
export function installEditorCli(root, repository, run = execFileSync) {
  const editor = /^Omni-Wright\/Omniwright-(Image|UIUX|Video)$/.exec(
    repository,
  )?.[1];
  if (!editor) return;
  const lock = join(
    root,
    "../Omniwright-" + editor,
    editor === "Image" ? "engines/graphics-engines" : "engine",
    "Cargo.lock",
  );
  const version = readFileSync(lock, "utf8").match(
    /^name = "wasm-bindgen"\r?\nversion = "([0-9.]+)"/m,
  )?.[1];
  // The editor's locked cargo install remains available for newer tool versions.
  if (!bindgen[version]) return;
  const release = "wasm-bindgen-" + version + "-x86_64-unknown-linux-musl";
  const url =
    "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/" +
    version +
    "/" +
    release +
    ".tar.gz";
  const archive = run("curl", ["-fsSL", "--retry", "3", url], {
    maxBuffer: 32000000,
  });
  if (createHash("sha256").update(archive).digest("hex") !== bindgen[version])
    throw Error("wasm-bindgen archive checksum mismatch");
  const bin = join(root, ".tools", "wasm-bindgen-" + version, "bin");
  mkdirSync(bin, { recursive: true });
  run(
    "tar",
    ["-xzf", "-", "--strip-components=1", "-C", bin, release + "/wasm-bindgen"],
    { input: archive },
  );
  if (
    run(join(bin, "wasm-bindgen"), ["--version"], {
      encoding: "utf8",
    }).trim() !==
    "wasm-bindgen " + version
  )
    throw Error("Unexpected wasm-bindgen version");
}
export function installDependencies(root) {
  if (process.platform === "linux" && process.arch === "x64")
    installEditorCli(root, process.env.GITHUB_REPOSITORY);
  const target = join(root, "node_modules");
  if (existsSync(target) && lstatSync(target).isSymbolicLink())
    throw Error("Host dependencies must be a real directory");
  if (
    process.env.OMNIWRIGHT_VALIDATED_TREE !== "1" ||
    process.env.GITHUB_REPOSITORY !== "Omni-Wright/Omniwright-Windows" ||
    !existsSync(join(target, ".package-lock.json"))
  )
    install(root);
  const host = contract(root);
  for (const name of ["Code", "UIUX", "Image", "Video"]) {
    const directory = resolve(root, `../Omniwright-${name}`);
    if (
      sameDependencyTree(host, contract(directory)) &&
      linkDependencies(directory, target)
    ) {
      console.log(
        `${name}: verified identical lockfile tree; reusing installed dependencies`,
      );
    } else {
      const path = join(directory, "node_modules");
      if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
        if (realpathSync(path) !== realpathSync(target))
          throw Error(`Unexpected dependency link: ${path}`);
        unlinkSync(path);
      }
      install(directory);
    }
  }
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const root = resolve(import.meta.dirname, "..");
  if (process.argv[2] === "--previous-tree") console.log(previousTreeHash(root));
  else installDependencies(root);
}

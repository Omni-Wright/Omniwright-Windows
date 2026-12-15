import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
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
export function installDependencies(root) {
  const target = join(root, "node_modules");
  if (existsSync(target) && lstatSync(target).isSymbolicLink())
    throw Error("Host dependencies must be a real directory");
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
)
  installDependencies(resolve(import.meta.dirname, ".."));

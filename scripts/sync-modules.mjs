import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const modules = ["code", "uiux", "image", "video"];
function git(cwd, args, input) {
  return execFileSync("git", args, {
    cwd,
    input,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  }).trimEnd();
}
const state = resolve(
  root,
  git(root, ["rev-parse", "--git-path", "omniwright-modules.json"]),
);
const before = new Map(
  existsSync(state) ? JSON.parse(readFileSync(state, "utf8")) : [],
);
const next = new Map();
const sources = new Map();
const seen = new Set();
const hash = (data) => createHash("sha256").update(data).digest("hex");
function check(base, path) {
  if (
    !/^(src|src-tauri|crates|vendor|scripts|tests|docs)\//.test(path) ||
    path
      .split("/")
      .some(
        (p) =>
          !p ||
          p === "." ||
          p === ".." ||
          p.toLowerCase() === ".git" ||
          /[:\\]/.test(p),
      )
  )
    throw Error("Invalid module path: " + path);
  let part = base;
  for (const segment of path.split("/")) {
    part = join(part, segment);
    if (lstatSync(part, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("Unexpected link: " + part);
  }
}
for (const name of modules) {
  const dir = join(root, "modules", name);
  if (!existsSync(join(dir, ".git")) || !existsSync(join(dir, "files")))
    throw Error(
      "Missing " + name + ". Run git submodule update --init --recursive",
    );
  const paths = git(dir, ["ls-files", "-z", "--", "files/"])
    .split("\0")
    .filter(Boolean);
  if (!paths.length) throw Error("Empty module: " + name);
  for (const file of paths) {
    const path = file.slice("files/".length);
    if (seen.has(path.toLowerCase()))
      throw Error("Duplicate module path: " + path);
    seen.add(path.toLowerCase());
    check(join(dir, "files"), path);
    sources.set(path, join(dir, file));
  }
}
const all = new Set([...before.keys(), ...sources.keys()]);
for (const path of all) check(root, path);
const ignored = new Set(
  git(
    root,
    ["check-ignore", "-z", "--stdin"],
    [...all].join("\0") + "\0",
  ).split("\0"),
);
const changes = [];
for (const path of all) {
  if (!ignored.has(path))
    throw Error(
      "Module path overlaps the host or needs a rule in .gitignore: " + path,
    );
  const target = join(root, path);
  const current = existsSync(target) ? hash(readFileSync(target)) : null;
  const source = sources.get(path);
  const wanted = source ? hash(readFileSync(source)) : null;
  if (source) next.set(path, wanted);
  if (current === wanted) continue;
  if (current !== null && before.get(path) !== current)
    throw Error(
      "Local edit at " +
        path +
        ". Save it in the owning module before syncing.",
    );
  changes.push({ path, target, source });
}
for (const { path, target, source } of changes) {
  if (source) {
    mkdirSync(dirname(target), { recursive: true });
    const content = readFileSync(source);
    if (hash(content) !== next.get(path))
      throw Error("Module changed during sync: " + path);
    writeFileSync(target, content);
  } else rmSync(target);
}
writeFileSync(state + ".tmp", JSON.stringify([...next]));
renameSync(state + ".tmp", state);
console.log(
  "Omniwright: " + next.size + " module files, " + changes.length + " changes.",
);

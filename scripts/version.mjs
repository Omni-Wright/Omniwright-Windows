import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const workspace = resolve(import.meta.dirname, "../..");
// In CI the active base is checked out as Omniwright. Locally each base owns its own metadata.
function productPath(root, file, ...parts) {
  if (root === workspace && /^Omniwright(?:\/|$)/.test(file))
    return join(
      import.meta.dirname,
      "..",
      file.slice("Omniwright".length),
      ...parts,
    );
  return join(root, file, ...parts);
}
export const repositories = [
  "Omniwright",
  "Omniwright-Code",
  "Omniwright-UIUX",
  "Omniwright-Image",
  "Omniwright-Video",
];
const requiredCargo = [
  "Omniwright/Cargo.toml",
  "Omniwright/src-tauri/Cargo.toml",
  "Omniwright/crates/router-core/Cargo.toml",
  "Omniwright-UIUX/engine/Cargo.toml",
  "Omniwright-Image/engines/graphics-engines/Cargo.toml",
  "Omniwright-Image/engines/vector-engine/Cargo.toml",
  "Omniwright-Image/engines/pixel-engine/Cargo.toml",
  "Omniwright-Video/engine/Cargo.toml",
];
const ignored = new Set([
  ".git",
  ".tools",
  ".codex",
  ".agents",
  "node_modules",
  "target",
  "dist",
  "public",
  "artifacts",
  "graphify-out",
  "test-results",
]);

export function parseVersion(version) {
  if (
    typeof version !== "string" ||
    !/^(0|[1-9]\d*)\.[0-9]\.(0|[1-9]\d{0,1})$/.test(version)
  ) {
    throw new Error(
      `Invalid product version ${JSON.stringify(version)}: use MAJOR.FEATURE.FIX, FEATURE 0-9, FIX 0-99, without leading zeros or suffixes.`,
    );
  }
  const parts = version.split(".").map(Number);
  if (!parts.every(Number.isSafeInteger))
    throw new Error("Version exceeds the supported integer range.");
  return parts;
}

export function nextVersion(version, kind) {
  let [major, feature, fix] = parseVersion(version);
  if (kind === "fix") {
    fix += 1;
    if (fix === 100) {
      fix = 0;
      feature += 1;
    }
  } else if (kind === "feature") {
    feature += 1;
    fix = 0;
  } else {
    throw new Error(
      "Choose fix for a bug fix/small change, or feature for a new feature.",
    );
  }
  if (feature === 10) {
    major += 1;
    feature = 0;
  }
  const result = [major, feature, fix].join(".");
  parseVersion(result);
  return result;
}

function cargoFiles(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (ignored.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...cargoFiles(path));
    else if (
      entry.isFile() &&
      ["Cargo.toml", "Cargo.lock"].includes(entry.name)
    )
      files.push(path);
  }
  return files;
}

function field(text, name) {
  return text.match(
    new RegExp(`^[ \\t]*${name}[ \\t]*=[ \\t]*"([^"\\r\\n]+)"`, "m"),
  )?.[1];
}

function versionField(text, version) {
  return text.replace(
    /^([ \t]*version[ \t]*=[ \t]*")[^"\r\n]+(")/m,
    `$1${version}$2`,
  );
}

export function planVersions(root, version, repository = "Omniwright") {
  root = resolve(root);
  parseVersion(version);
  if (!repositories.includes(repository))
    throw new Error(`Unknown product repository: ${repository}`);
  for (const file of requiredCargo.filter((file) =>
    file.startsWith(repository + "/"),
  )) {
    if (!existsSync(productPath(root, file)))
      throw new Error(`Missing required version manifest: ${file}`);
  }
  const plan = [];
  const add = (file, update) => {
    const original = readFileSync(file, "utf8");
    plan.push({ file, original, updated: update(original) });
  };
  const owned = new Map();
  const owners = new Map();
  const cargo = cargoFiles(productPath(root, repository));
  // Index sibling packages only to resolve real local dependencies, never to version them.
  for (const repo of repositories.filter((repo) =>
    existsSync(productPath(root, repo)),
  )) {
    for (const file of cargoFiles(productPath(root, repo)).filter((file) =>
      file.endsWith(".toml"),
    )) {
      const section = readFileSync(file, "utf8")
        .split(/(?=^\[)/m)
        .find((section) => /^\[package\][ \t]*(?:\r?\n|$)/.test(section));
      const name = section && field(section, "name");
      if (!name) continue;
      owners.set(file, { name, repository: repo });
      if (!owned.has(name) || repo === repository) owned.set(name, repo);
    }
  }
  const dependencyVersion = (repo) =>
    repo === repository ? version : currentVersion(root, repo);
  for (const file of cargo.filter((file) => file.endsWith(".toml"))) {
    add(file, (text) =>
      text
        .split(/(?=^\[)/m)
        .map((section) => {
          if (
            !/^\[(package|workspace\.package)\][ \t]*(?:\r?\n|$)/.test(section)
          )
            return section;
          if (section.startsWith("[package]")) {
            const name = field(section, "name");
            if (!name) throw new Error(`Missing package name in ${file}`);
            if (
              !field(section, "version") &&
              !/^[ \t]*version\.workspace\s*=\s*true\s*$/m.test(section)
            ) {
              throw new Error(`Missing package version in ${file}`);
            }
          } else if (!field(section, "version")) {
            throw new Error(`Missing workspace package version in ${file}`);
          }
          return versionField(section, version);
        })
        .join(""),
    );
  }
  // Cargo patches must remain eligible when a local library crosses a feature/major boundary.
  const manifests = new Map(plan.map((entry) => [entry.file, entry]));
  for (const entry of manifests.values()) {
    let governing = entry;
    for (
      let directory = dirname(entry.file);
      directory !== dirname(root);
      directory = dirname(directory)
    ) {
      const ancestor = manifests.get(join(directory, "Cargo.toml"));
      if (
        ancestor &&
        /^\[workspace\][ \t]*(?:\r?\n|$)/m.test(ancestor.original)
      ) {
        governing = ancestor;
        break;
      }
    }
    const patches = new Map();
    for (const section of governing.original.split(/(?=^\[)/m)) {
      const source = section.match(/^\[patch\.(?:"([^"]+)"|([^\]]+))\]/);
      if (!source) continue;
      for (const match of section.matchAll(
        /^[ \t]*[\w-]+[ \t]*=[ \t]*\{([^}\r\n]*)\}/gm,
      )) {
        const path = match[1].match(/\bpath\s*=\s*"([^"]+)"/)?.[1];
        const owner =
          path &&
          owners.get(resolve(dirname(governing.file), path, "Cargo.toml"));
        if (!owner) continue;
        if (!patches.has(owner.name)) patches.set(owner.name, new Map());
        patches.get(owner.name).set(source[1] ?? source[2], owner.repository);
      }
    }
    const updateRequirement = (alias, spec) => {
      const value = (key) =>
        spec.match(new RegExp(`\\b${key}\\s*=\\s*"([^"\\r\\n]+)"`))?.[1];
      const path = value("path");
      const name = value("package") ?? alias;
      const local = path
        ? owners.get(resolve(dirname(entry.file), path, "Cargo.toml"))
            ?.repository
        : patches.get(name)?.get(value("git") ?? "crates-io");
      if (!local) return spec;
      return spec.replace(
        /(\bversion\s*=\s*")([^"]+)(")/,
        (_, before, requirement, after) => {
          if (!/^[=^~]?\d+\.\d+\.\d+$/.test(requirement))
            throw new Error(
              `Unsupported local version requirement ${requirement} in ${entry.file}`,
            );
          return (
            before +
            (requirement.match(/^[=^~]/)?.[0] ?? "") +
            dependencyVersion(local) +
            after
          );
        },
      );
    };
    entry.updated = entry.updated
      .split(/(?=^\[)/m)
      .map((section) => {
        const header = section.match(/^\[([^\]]+)\]/)?.[1];
        const dependency = header?.match(
          /^(?:(?:workspace|target\..+)\.)?(?:dependencies|dev-dependencies|build-dependencies)(?:\.("?[\w-]+"?))?$/,
        );
        if (!dependency) return section;
        if (dependency[1])
          return updateRequirement(dependency[1].replaceAll('"', ""), section);
        return section.replace(
          /^([ \t]*([\w-]+)[ \t]*=[ \t]*\{)([^}\r\n]*)(\})/gm,
          (_, before, alias, spec, after) =>
            before + updateRequirement(alias, spec) + after,
        );
      })
      .join("");
  }
  // The desktop pins its local core exactly; external dependency versions stay independent.
  const desktop = plan.find(
    (entry) =>
      entry.file === productPath(root, "Omniwright/src-tauri/Cargo.toml"),
  );
  if (
    repository === "Omniwright" &&
    !/router-core\s*=\s*\{[^}\r\n]*path\s*=\s*"\.\.\/crates\/router-core"[^}\r\n]*version\s*=\s*"=[^"]+"/.test(
      desktop.updated,
    )
  ) {
    throw new Error(
      "The desktop must pin its local router-core dependency exactly.",
    );
  }
  for (const file of cargo.filter((file) => file.endsWith(".lock"))) {
    add(file, (text) => {
      const renamed = [];
      let updated = text
        .split(/(?=^\[\[(?:package|patch\.unused)\]\])/m)
        .map((record) => {
          if (!record.startsWith("[[") || field(record, "source"))
            return record;
          const name = field(record, "name");
          const previous = field(record, "version");
          if (!owned.has(name))
            throw new Error(`Unrecognized local package ${name} in ${file}`);
          const expected = dependencyVersion(owned.get(name));
          renamed.push([`${name} ${previous}`, `${name} ${expected}`]);
          return versionField(record, expected);
        })
        .join("");
      for (const [previous, next] of renamed)
        updated = updated.replaceAll(
          JSON.stringify(previous),
          JSON.stringify(next),
        );
      return updated;
    });
  }
  for (const repo of [repository]) {
    for (const name of ["package.json", "package-lock.json"]) {
      add(productPath(root, repo, name), (text) => {
        const data = JSON.parse(text);
        if (typeof data.version !== "string")
          throw new Error(`Missing version in ${repo}/${name}`);
        const matches = data.version === version;
        data.version = version;
        if (name === "package-lock.json") {
          if (typeof data.packages?.[""]?.version !== "string")
            throw new Error(`Missing root package version in ${repo}/${name}`);
          if (matches && data.packages[""].version === version) return text;
          data.packages[""].version = version;
        } else if (matches) return text;
        return JSON.stringify(data, null, 2) + "\n";
      });
    }
  }
  if (repository === "Omniwright")
    add(productPath(root, "Omniwright/src-tauri/tauri.conf.json"), (text) => {
      const data = JSON.parse(text);
      if (typeof data.version !== "string")
        throw new Error("Missing Tauri application version.");
      if (data.version === version) return text;
      data.version = version;
      return JSON.stringify(data, null, 2) + "\n";
    });
  return plan;
}

function currentVersion(root, repository = "Omniwright") {
  const version = JSON.parse(
    readFileSync(productPath(root, repository, "package.json"), "utf8"),
  ).version;
  parseVersion(version);
  return version;
}

export function checkVersions(root = workspace, repository = "Omniwright") {
  const version = currentVersion(root, repository);
  const plan = planVersions(root, version, repository);
  const drift = plan.filter(
    ({ original, updated }) =>
      original.replaceAll("\r\n", "\n") !== updated.replaceAll("\r\n", "\n"),
  );
  if (drift.length)
    throw new Error(
      `${repository} version drift from ${version}:\n${drift.map(({ file }) => `  ${relative(root, file)}`).join("\n")}\nRun npm run version:sync inside ${repository} to repair its metadata; use version:fix or version:feature for its next release.`,
    );
  return { repository, version, files: plan.length };
}

export function checkAllVersions(root = workspace) {
  return repositories.map((repository) => checkVersions(root, repository));
}

function replaceFile(file, content) {
  const temporary = `${file}.version-${process.pid}.tmp`;
  writeFileSync(temporary, content, { flag: "wx" });
  try {
    renameSync(temporary, file);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

export function syncVersion(
  root = workspace,
  version,
  repository = "Omniwright",
) {
  version ??= currentVersion(root, repository);
  const changes = planVersions(root, version, repository).filter(
    ({ original, updated }) =>
      original.replaceAll("\r\n", "\n") !== updated.replaceAll("\r\n", "\n"),
  );
  const written = [];
  try {
    for (const change of changes) {
      replaceFile(change.file, change.updated);
      written.push(change);
    }
  } catch (error) {
    const errors = [error];
    for (const { file, original } of written.reverse()) {
      try {
        replaceFile(file, original);
      } catch (rollbackError) {
        errors.push(rollbackError);
      }
    }
    throw new AggregateError(
      errors,
      "Version synchronization failed; previously written files were restored unless a rollback error is listed.",
    );
  }
  return { repository, version, files: changes.length };
}

export function bumpVersion(kind, root = workspace, repository = "Omniwright") {
  const { version } = checkVersions(root, repository);
  return syncVersion(root, nextVersion(version, kind), repository);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const [action = "check", ...extra] = process.argv.slice(2);
    const usage =
      "Usage: node scripts/version.mjs check|sync|fix|feature [--repo REPOSITORY]; check --all is read-only.";
    if (!["check", "sync", "fix", "feature"].includes(action))
      throw new Error(usage);
    if (extra[0] === "--all") {
      if (action !== "check" || extra.length !== 1) throw new Error(usage);
      for (const result of checkAllVersions())
        console.log(
          `${result.repository} ${result.version}: verified ${result.files} version files.`,
        );
    } else {
      if (
        extra.length &&
        (extra.length !== 2 ||
          extra[0] !== "--repo" ||
          !repositories.includes(extra[1]))
      )
        throw new Error(usage);
      const repository =
        extra[1] ?? relative(workspace, process.cwd()).split(sep)[0];
      if (!repositories.includes(repository))
        throw new Error(
          "Choose --repo REPOSITORY, run inside a product repository, or use check --all.",
        );
      const result =
        action === "check"
          ? checkVersions(workspace, repository)
          : action === "sync"
            ? syncVersion(workspace, undefined, repository)
            : bumpVersion(action, workspace, repository);
      console.log(
        `${result.repository} ${result.version}: ${action === "check" ? "verified" : "synchronized"} ${result.files} version files in this product only.`,
      );
    }
  } catch (error) {
    console.error(error.message);
    if (error instanceof AggregateError)
      for (const cause of error.errors) console.error(cause.message);
    process.exitCode = 1;
  }
}

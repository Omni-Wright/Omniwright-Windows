import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const oldName = new RegExp("fig" + "craft", "i");
const removedNames = new RegExp("(?:photo|vector)[ _-]*" + "craft", "i");
const oldNamespace = new RegExp(
  "\\b(?:photo|vector)" +
    "craft_[a-z_]+::|\\b(?:Photo|Vector)" +
    'craftApp\\b|^\\s*(?:name\\s*=\\s*"|)(?:photo|vector)' +
    'craft-[a-z-]+(?:"|\\s*=)',
  "m",
);
const upstreamBrand = new RegExp(
  "(?:fig|photo|vector|image|art)" + "craft|storytold|getartcraft|discord\\.gg",
  "i",
);
const legalFiles = new Set([
  "LICENSE-MIT",
  "LICENSE-APACHE",
  "NOTICE",
  "ATTRIBUTION.md",
]);
const excluded = new Set([
  ".git",
  "node_modules",
  ".tools",
  ".codex",
  "target",
  "graphify-out",
  "artifacts",
  "test-results",
  "dist",
]);
const violations = [];
function hasRemovedEditor(name, path) {
  const bytes = readFileSync(path);
  const text = (name.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString(
    "latin1",
  );
  if (!/^(public|dist)\/video-engine\/editor_bg\.wasm\.gz$/.test(name))
    return removedNames.test(text);
  // FilmCraft's format readers, ICC profiles and shared theme registry embed compatibility names.
  const metadata = new RegExp(
    "(?:photo|vector)" +
      "craft" +
      "(?=\\.rs| file[:']| composite color| full-size composite| project has no| and import the PNG|\\)|, | or Effect|ecproj|-cms\\.| Coated CMYK|\": \\{|[- ]modern)",
    "gi",
  );
  return removedNames.test(text.replace(metadata, ""));
}
let checked = 0;
function walk(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (excluded.has(entry.name) || entry.isSymbolicLink()) continue;
    const path = join(directory, entry.name);
    const name = relative(root, path).replaceAll("\\", "/");
    if (name === "public/design-engine") continue;
    if (entry.isDirectory()) walk(path);
    else {
      if (
        /^vendor\/graphics-engines\/(?:vector|pixel)-(?:NOTICE|LICENSE-MIT|LICENSE-APACHE)$/.test(
          name,
        )
      )
        continue;
      if (
        legalFiles.has(entry.name) &&
        /^(?:vendor\/design-engine|public\/design-engine|dist\/design-engine)\//.test(
          name,
        )
      )
        continue;
      checked++;
      if (
        !legalFiles.has(entry.name) &&
        !entry.name.startsWith("LICENSE") &&
        removedNames.test(name)
      )
        violations.push(`${name}: removed editor filename`);
      if (
        !legalFiles.has(entry.name) &&
        !entry.name.startsWith("LICENSE") &&
        /\.(?:rs|toml|lock|[cm]?js|tsx?|css|html|md|svg|json|txt)$/.test(
          name,
        ) &&
        removedNames.test(readFileSync(path, "utf8"))
      )
        violations.push(`${name}: removed editor name`);
      if (
        process.argv.includes("--bundle") &&
        /\.wasm(?:\.gz)?$/.test(name) &&
        /^(?:public|dist)\//.test(name) &&
        hasRemovedEditor(name, path)
      )
        violations.push(`${name}: removed editor name in compiled output`);
      if (
        /^vendor\/(?:vector|pixel)-engine\//.test(name) &&
        /\.(?:rs|toml)$/.test(name) &&
        oldNamespace.test(readFileSync(path, "utf8"))
      )
        violations.push(`${name}: retired engine namespace`);
      if (
        (name.startsWith("src/") ||
          /^(?:public|dist)\/(?:design-engine|graphics-engines|video-engine)\//.test(
            name,
          )) &&
        /\.(?:[cm]?js|tsx?|css|html)$/.test(name) &&
        upstreamBrand.test(readFileSync(path, "utf8"))
      )
        violations.push(name);
      if (
        oldName.test(name) ||
        oldName.test(readFileSync(path).toString("utf8"))
      )
        violations.push(name);
    }
  }
}
walk(root);
for (const engine of ["vector", "pixel"]) {
  assert(
    !existsSync(
      join(
        root,
        `../Omniwright-Image/engines/${engine}-engine/assets/app-icon`,
      ),
    ),
    `${engine} logo assets must be deleted.`,
  );
  const source = `../Omniwright-Image/engines/${engine}-engine/crates/ui-egui/src/${engine === "vector" ? "brand.rs" : "panels/brand.rs"}`;
  assert(
    readFileSync(join(root, source), "utf8").includes(
      "src-tauri/icons/icon.png",
    ),
    `${engine} tools must reference the host icon directly.`,
  );
}
if (process.argv.includes("--bundle")) {
  const product = process.env.CI_PRODUCT;
  const includes = (name) => !product || product === "all" || product === name;
  if (includes("video"))
    for (const asset of [
      "index.html",
      "editor.js",
      "editor_bg.wasm.gz",
      "audio-worklet.js",
      "snippets",
    ]) {
      assert(
        existsSync(join(root, "dist/video-engine", asset)),
        "Video bundle is missing " + asset,
      );
    }
  const engines = Object.keys(
    JSON.parse(
      readFileSync(
        join(root, "../Omniwright-Image/engines/graphics-engines/engines.json"),
        "utf8",
      ),
    ),
  ).sort();
  if (includes("image"))
    assert.deepEqual(
      readdirSync(join(root, "dist/graphics-engines")).sort(),
      engines,
      "Only supported graphics engines may ship in the app.",
    );
  for (const directory of includes("uiux")
    ? ["public/design-engine", "dist"]
    : ["dist"]) {
    assert(
      existsSync(join(root, directory)),
      `Build ${directory} before checking bundled branding.`,
    );
    walk(join(root, directory));
  }
}
assert.deepEqual(
  violations,
  [],
  "Upstream branding must remain only in preserved legal notices.",
);
console.log(
  `Design Studio branding verified across ${checked} files; required legal notices preserved.`,
);

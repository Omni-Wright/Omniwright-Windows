import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const config = JSON.parse(read("src-tauri/tauri.conf.json"));
assert.equal(config.productName, "Omniwright");
assert.equal(config.bundle.publisher, "Omniwright");
assert.equal(config.app.windows[0].title, "Omniwright");
assert.equal(config.bundle.windows.nsis.template, "windows/installer.nsi");
assert.ok(
  read("src-tauri/windows/installer.nsi").includes(
    '!define UNINSTKEY "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Prompt Router"',
  ),
);
assert.ok(
  read("src-tauri/windows/installer.nsi").includes(
    'CheckIfAppIsRunning "$INSTDIR\\$OldMainBinaryName"',
  ),
);
assert.equal(
  config.identifier,
  "com.promptrouter.desktop",
  "Keep existing installations and accounts attached to this app.",
);
assert.equal(JSON.parse(read("package.json")).name, "omniwright-desktop");
assert.match(read("src-tauri/Cargo.toml"), /default-run = "omniwright"/);
assert.match(read("index.html"), /<title>Omniwright<\/title>/);
assert.match(read("src-tauri/src/lib.rs"), /Open Omniwright/);
assert.match(read("src-tauri/src/lib.rs"), /\.tooltip\("Omniwright"\)/);
for (const file of [
  "public/brand/monogram.png",
  "public/brand/lockup.png",
  "public/favicon.png",
  "src-tauri/icons/icon.png",
]) {
  const png = readFileSync(join(root, file));
  assert.equal(png.subarray(1, 4).toString(), "PNG", file);
  assert.ok(png.readUInt32BE(16) >= 32 && png.readUInt32BE(20) >= 32, file);
}
assert.equal(
  readFileSync(join(root, "src-tauri/icons/icon.ico")).readUInt32LE(0),
  0x10000,
);
const legacyReaders = new Set([
  "../Omniwright-UIUX/src/ui/design-document.ts",
  "crates/router-core/src/context/mod.rs",
  "crates/router-core/src/core/design_brief.rs",
  "crates/router-core/src/database/interactions.rs",
]);
for (const directory of ["src", "src-tauri/src", "crates/router-core/src"]) {
  for (const path of readdirSync(join(root, directory), { recursive: true })) {
    if (!/\.(?:rs|tsx?|css)$/.test(path)) continue;
    const relative = `${directory}/${path.replaceAll("\\", "/")}`;
    if (legacyReaders.has(relative)) continue;
    assert.ok(
      !read(relative).includes("Prompt Router"),
      `${relative}: old product text`,
    );
  }
}
assert.match(
  read("src-tauri/resources/THIRD_PARTY_NOTICES.txt"),
  /Copyright \(c\) 2025 Bohdan Triapitsyn/,
);
console.log(
  "Omniwright identity, source branding, icons, legal notices and upgrade identity verified.",
);

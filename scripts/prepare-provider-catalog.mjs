// Packages metadata only. Provider executables are fetched after a user's selection.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve, join } from "node:path";
const root = resolve(import.meta.dirname, "..");
const catalog = JSON.parse(
  readFileSync(join(root, "runtime-lock.json"), "utf8"),
);
if (catalog.schemaVersion !== 1 || catalog.providers.length !== 3)
  throw new Error("Invalid provider catalog");
const destination = join(root, "src-tauri/resources/provider-catalog.json");
mkdirSync(join(root, "src-tauri/resources"), { recursive: true });
const content = JSON.stringify(catalog, null, 2) + "\n";
let previous = "";
try {
  previous = readFileSync(destination, "utf8");
} catch {}
if (content !== previous) writeFileSync(destination, content);
console.log(
  "Prepared official download metadata. No provider binaries are bundled or downloaded by this build.",
);

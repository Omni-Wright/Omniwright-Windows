import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { inspect, digest } from "./runtime.mjs";
const [action, path] = process.argv.slice(2);
const json = (file) => JSON.parse(readFileSync(file, "utf8"));
if (action === "pack") {
  const manifest = json(join(path, "extension.json"));
  const bytes = readFileSync(join(path, "extension.wasm"));
  const pack = {
    manifest,
    wasm: bytes.toString("base64"),
    sha256: await digest(bytes),
  };
  await inspect(pack);
  const file = join(path, manifest.id + "-" + manifest.version + ".owplugin");
  writeFileSync(file, JSON.stringify(pack) + "\n");
  console.log(file);
} else if (action === "check") {
  const pack = json(path);
  await inspect(pack);
  console.log(pack.manifest.id, pack.manifest.version, pack.sha256);
} else throw Error("Use pack <directory> or check <file.owplugin>");

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Tauri restores the loose executable after makensis captures the patched PE.
export function nsisHash(binary) {
  const marker = "__TAURI_BUNDLE_TYPE_VAR_UNK";
  const offset = binary.indexOf(marker);
  if (offset < 0 || offset !== binary.lastIndexOf(marker))
    throw Error(
      "Expected one unbundled Tauri marker in the release executable",
    );
  const suffix = offset + marker.length - 3;
  return createHash("sha256")
    .update(binary.subarray(0, suffix))
    .update("NSS")
    .update(binary.subarray(suffix + 3))
    .digest("hex");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  console.log(nsisHash(readFileSync(process.argv[2])));

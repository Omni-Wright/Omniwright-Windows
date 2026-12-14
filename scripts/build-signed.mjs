// All inputs are configuration references. Never log or commit private keys.
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  rmdirSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const thumbprint =
  process.env.OMNIWRIGHT_CERT_THUMBPRINT ??
  process.env.PROMPT_ROUTER_CERT_THUMBPRINT;
const key = process.env.TAURI_SIGNING_PRIVATE_KEY;
const pubkeyPath =
  process.env.OMNIWRIGHT_UPDATER_PUBLIC_KEY_FILE ??
  process.env.PROMPT_ROUTER_UPDATER_PUBLIC_KEY_FILE;
const endpoint =
  process.env.OMNIWRIGHT_UPDATER_ENDPOINT ??
  process.env.PROMPT_ROUTER_UPDATER_ENDPOINT;
const timestamp =
  process.env.OMNIWRIGHT_TIMESTAMP_URL ??
  process.env.PROMPT_ROUTER_TIMESTAMP_URL;
if (
  !/^[a-f0-9]{40}$/i.test(thumbprint || "") ||
  !key ||
  !pubkeyPath ||
  !endpoint ||
  !timestamp
) {
  console.error(
    "Signed release unavailable. Configure certificate thumbprint, updater key reference, public-key file, HTTPS endpoint, and timestamp URL. See docs/release-signing.md.",
  );
  process.exit(1);
}
const parsed = new URL(endpoint);
const stamp = new URL(timestamp);
if (
  parsed.protocol !== "https:" ||
  stamp.protocol !== "https:" ||
  parsed.username ||
  parsed.password ||
  stamp.username ||
  stamp.password
)
  throw new Error("Release URLs must use HTTPS without embedded credentials.");
const pubkey = readFileSync(pubkeyPath, "utf8").trim();
if (!pubkey) throw new Error("The public-key file is empty.");
const catalog = spawnSync(
  process.execPath,
  ["scripts/prepare-provider-catalog.mjs"],
  {
    cwd: join(import.meta.dirname, ".."),
    stdio: "inherit",
    windowsHide: true,
  },
);
if (catalog.status !== 0)
  throw new Error("Provider catalog preparation failed.");
const directory = mkdtempSync(join(tmpdir(), "omniwright-release-"));
const config = join(directory, "signed.json");
try {
  writeFileSync(
    config,
    JSON.stringify({
      bundle: {
        createUpdaterArtifacts: true,
        windows: {
          certificateThumbprint: thumbprint,
          digestAlgorithm: "sha256",
          timestampUrl: timestamp,
          tsp: true,
        },
      },
      plugins: {
        updater: {
          pubkey,
          endpoints: [endpoint],
          windows: { installMode: "passive" },
        },
      },
    }),
  );
  const result = spawnSync(
    process.execPath,
    [
      "scripts/native.mjs",
      "build",
      "--target",
      "x86_64-pc-windows-msvc",
      "--bundles",
      "nsis",
      "--features",
      "signed-updater",
      "--config",
      config,
    ],
    {
      cwd: join(import.meta.dirname, ".."),
      stdio: "inherit",
      windowsHide: true,
    },
  );
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(config, { force: true });
  rmdirSync(directory);
}

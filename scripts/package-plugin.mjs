import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { ids } from "./module-packs.mjs";

const product = process.argv[2];
if (!ids.includes(product)) throw Error("Expected a first-party plugin ID");
execFileSync(
  process.execPath,
  [process.env.npm_execpath, "run", "build:prepared"],
  {
    cwd: resolve(import.meta.dirname, ".."),
    env: { ...process.env, CI_PRODUCT: product },
    stdio: "inherit",
  },
);

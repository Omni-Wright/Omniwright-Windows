import { parentPort, workerData } from "node:worker_threads";
import { execute } from "./runtime.mjs";

// A deterministic fixture keeps extension tests independent of the build host.
const hardware = {
  os: "linux",
  arch: "x86_64",
  displays: 1,
  workers: 4,
  availableMiB: 4096,
  totalMiB: 8192,
};
const { pack, command, text, state } = workerData;
parentPort.postMessage(await execute(pack, command, text, hardware, state));

import { availableParallelism, totalmem } from "node:os";
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function buildJobs(cpus, memoryBytes) {
  if (
    !Number.isInteger(cpus) ||
    cpus < 1 ||
    !Number.isFinite(memoryBytes) ||
    memoryBytes <= 0
  )
    throw Error("Invalid build machine resources");
  // Leave roughly 3 GiB per Rust compiler process for the large editor crates.
  return Math.max(1, Math.min(cpus, Math.floor(memoryBytes / (3 * 1024 ** 3))));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const cpus = availableParallelism(),
    memory = totalmem(),
    jobs = buildJobs(cpus, memory);
  console.log(
    `Build machine: ${cpus} CPUs, ${(memory / 1024 ** 3).toFixed(1)} GiB RAM; ${jobs} Rust jobs`,
  );
  if (!process.env.GITHUB_ENV)
    throw Error("Run this setup inside GitHub Actions");
  // Disposable runners need test assertions, but never ship debugger symbols from tests.
  appendFileSync(
    process.env.GITHUB_ENV,
    `CARGO_BUILD_JOBS=${jobs}\nCARGO_PROFILE_TEST_DEBUG=0\n`,
  );
}

// Browser checks use the built assets. Cargo builds and tests its own debug
// target, so both checks can run before the optimized installer build.
import { spawn } from "node:child_process";
import { availableParallelism, totalmem } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function run(label, exe, args, env) {
  console.log("Starting " + label);
  const start = performance.now();
  return new Promise((done, fail) => {
    const child = spawn(exe, args, {
      env,
      stdio: "inherit",
      windowsHide: true,
    });
    child.once("error", fail);
    child.once("close", (code, signal) => {
      const seconds = Math.ceil((performance.now() - start) / 1000);
      console.log(
        label + " finished in " + seconds + "s, exit " + (code ?? signal),
      );
      if (code === 0) done();
      else fail(Error(label + " failed (" + (code ?? signal) + ")"));
    });
  });
}

export async function verifyDesktop({
  execute = run,
  cpus = availableParallelism(),
  memory = totalmem(),
  env = process.env,
} = {}) {
  // Keep Rust compilation from delaying the timed UI/UX replay.
  await execute(
    "UIUX",
    process.execPath,
    ["../Omniwright-UIUX/scripts/verify-design-studio.mjs"],
    env,
  );
  const editors = async () => {
    for (const [name, script] of [
      ["Design workers", "scripts/verify-design-parallel.mjs"],
      ["Images", "../Omniwright-Image/scripts/verify-graphics-engines.mjs"],
      ["Video", "../Omniwright-Video/scripts/verify-video-native.mjs"],
    ]) {
      await execute(name, process.execPath, [script], env);
    }
  };
  const rust = (settings) =>
    execute(
      "Native harness and archive verification",
      "cargo",
      [
        "test",
        "--workspace",
        "--features",
        "developer-tools",
        "--locked",
        "--",
        "--test-threads=1",
      ],
      settings,
    );
  const jobs = Number(env.CARGO_BUILD_JOBS ?? cpus);
  if (
    cpus < 4 ||
    memory < 12 * 1024 ** 3 ||
    !Number.isInteger(jobs) ||
    jobs < 2
  ) {
    await editors();
    await rust(env);
    return;
  }
  // Windows software rendering and the Vite transform each need a CPU.
  const reserved = env.OMNIWRIGHT_CI_CHROMIUM === "1" ? 2 : 1;
  // Wait for both lanes to stop,
  // even on failure, before the workflow can touch the cache or publish.
  const results = await Promise.allSettled([
    editors(),
    rust({ ...env, CARGO_BUILD_JOBS: String(Math.min(jobs, cpus - reserved)) }),
  ]);
  const errors = results
    .filter((r) => r.status === "rejected")
    .map((r) => r.reason);
  if (errors.length)
    throw new AggregateError(errors, "Desktop verification failed");
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await verifyDesktop();

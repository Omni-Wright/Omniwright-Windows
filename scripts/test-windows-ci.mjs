import { createVitest } from "vitest/node";

const vitest = await createVitest({ run: true, watch: false });
try {
  const specs = await vitest.globTestSpecifications();
  let result = await vitest.start();
  const passed = () =>
    new Set(
      result.testModules
        .filter((file) => file.state() === "passed")
        .map((file) => file.moduleId),
    );
  const finished = passed();
  const pending = specs.filter((spec) => !finished.has(spec.moduleId));
  const startupErrors = result.unhandledErrors;
  // Cold Windows VMs can exceed Vitest's fixed worker handshake deadline.
  // Only schedule files that never started. Never rerun a failed test.
  if (
    process.exitCode === 1 &&
    pending.length > 0 &&
    pending.length === startupErrors.length &&
    result.testModules.every((file) =>
      ["passed", "queued"].includes(file.state()),
    ) &&
    pending.every(({ moduleId }) =>
      startupErrors.some(
        (error) =>
          error.message ===
            `[vitest-pool]: Failed to start threads worker for test files ${moduleId}.` &&
          error.cause?.message ===
            "[vitest-pool-runner]: Timeout waiting for worker to respond",
      ),
    )
  ) {
    console.warn(
      "Starting replacement workers for",
      pending.map((s) => s.moduleId),
    );
    process.exitCode = 0;
    result = await vitest.runTestSpecifications(pending);
  }
  const complete = passed();
  if (
    result.unhandledErrors.length ||
    !specs.length ||
    specs.some((spec) => !complete.has(spec.moduleId))
  ) {
    throw new Error("The Windows suite did not pass every test file");
  }
  console.log(`Verified all ${complete.size} Windows test files`);
} catch (error) {
  process.exitCode = 1;
  console.error(error);
} finally {
  // As in the CLI, close the pool and exit even if a retired worker left an open handle.
  await vitest.exit(true);
}

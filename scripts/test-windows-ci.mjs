import { createVitest } from "vitest/node";

const vitest = await createVitest({ run: true, watch: false });
const { logger } = vitest;
const logError = logger.error.bind(logger);
let workerFailed = false;
logger.error = (...args) => {
  if (
    typeof args[0] === "string" &&
    /^\[vitest-pool\]: (Failed to terminate|Timeout terminating)/.test(args[0])
  )
    workerFailed = true;
  logError(...args);
};

let count;
try {
  const specs = await vitest.globTestSpecifications();
  const result = await vitest.start();
  const passed = new Set(
    result.testModules
      .filter((file) => file.state() === "passed")
      .map((file) => file.moduleId),
  );
  count = specs.length;
  if (
    process.exitCode ||
    result.unhandledErrors.length ||
    !count ||
    specs.some((spec) => !passed.has(spec.moduleId))
  )
    throw new Error("The Windows suite did not pass every test file");
} finally {
  await vitest.close();
}
if (workerFailed)
  throw new Error("A Windows test worker timed out during teardown");
console.log(`Verified all ${count} Windows test files`);

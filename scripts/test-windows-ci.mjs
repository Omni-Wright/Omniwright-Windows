import { createVitest } from "vitest/node";

const vitest = await createVitest({ run: true, watch: false });
try {
  const specs = await vitest.globTestSpecifications();
  const result = await vitest.start();
  const complete = new Set(
    result.testModules
      .filter((file) => file.state() === "passed")
      .map((file) => file.moduleId),
  );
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

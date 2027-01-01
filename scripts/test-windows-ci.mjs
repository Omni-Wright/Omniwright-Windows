import { createVitest } from "vitest/node";

// Vitest starts the next isolated worker before the previous one exits. Drain
// the pool between small groups so retired workers cannot exhaust the VM.
const batchSize = 8;
let files;
let verified = 0;
do {
  const vitest = await createVitest({ run: true, watch: false });
  try {
    files ??= (await vitest.globTestSpecifications()).map((spec) => spec.moduleId);
    const batch = files.slice(verified, verified + batchSize);
    if (!batch.length) throw new Error("No Windows test files found");
    const result = await vitest.start(batch);
    const passed = new Set(
      result.testModules
        .filter((file) => file.state() === "passed")
        .map((file) => file.moduleId),
    );
    if (
      process.exitCode ||
      result.unhandledErrors.length ||
      passed.size !== batch.length ||
      batch.some((file) => !passed.has(file))
    )
      throw new Error("The Windows suite did not pass every test file");
    verified += batch.length;
  } finally {
    await vitest.close();
  }
} while (verified < files.length);
console.log(`Verified all ${verified} Windows test files`);

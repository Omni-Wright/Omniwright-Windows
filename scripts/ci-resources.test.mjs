import { test } from "node:test";
import assert from "node:assert/strict";
import { buildJobs } from "./ci-resources.mjs";

test("compiler concurrency uses larger runners without exhausting smaller machines", () => {
  const gib = 1024 ** 3;
  assert.equal(buildJobs(2, 8 * gib), 2);
  assert.equal(buildJobs(16, 64 * gib), 16);
  assert.equal(buildJobs(32, 128 * gib), 32);
  assert.equal(buildJobs(32, 8 * gib), 2);
  assert.equal(buildJobs(1, gib), 1);
  for (const [cpu, memory] of [
    [0, gib],
    [1.5, gib],
    [4, 0],
    [4, NaN],
  ])
    assert.throws(() => buildJobs(cpu, memory), /Invalid/);
});

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const wrapper = join(import.meta.dirname, "graphify.mjs");

test("--repo queries that repository's graph using the shared environment", () => {
  const repository = mkdtempSync(join(tmpdir(), "omniwright-graphify-"));
  const output = join(repository, "graphify-out");
  const graph = join(output, "graph.json");
  mkdirSync(output);
  try {
    writeFileSync(
      graph,
      JSON.stringify({
        directed: true,
        multigraph: false,
        graph: { schema_version: 1 },
        nodes: [
          {
            id: "fixture",
            label: "FixtureSymbol",
            source_file: "fixture.ts",
            source_location: "L7",
          },
        ],
        links: [],
      }),
    );
    const result = spawnSync(
      process.execPath,
      [wrapper, "--repo", repository, "explain", "FixtureSymbol"],
      {
        encoding: "utf8",
        windowsHide: true,
      },
    );
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /fixture\.ts/);
    assert.match(result.stdout, /L7/);
  } finally {
    assert.equal(dirname(repository), tmpdir());
    assert.match(basename(repository), /^omniwright-graphify-/);
    rmSync(repository, { recursive: true, force: true });
  }
});

test("--repo without a directory reports usage", () => {
  const result = spawnSync(process.execPath, [wrapper, "--repo"], {
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Usage:/);
});

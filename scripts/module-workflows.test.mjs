import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  moduleWorkflows,
  modules,
  renderWorkflow,
} from "./module-workflows.mjs";
test("each repository owns a complete build and automatic R2 publisher with PR uploads excluded", () => {
  moduleWorkflows();
  const template = readFileSync(
    new URL("../.github/workflows/module-ci.yml", import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  for (const module of Object.keys(modules)) {
    const workflow = renderWorkflow(template, module);
    assert(!workflow.includes("inputs."));
    assert(!workflow.includes("secrets: inherit"));
    assert.match(
      workflow,
      /publish:\n    needs: build\n    if: >-\n      \(github.event_name == 'push'/,
    );
    assert.match(workflow, /github.event.repository.default_branch/);
    assert.match(workflow, /github.event_name == 'workflow_dispatch'/);
    assert.match(
      workflow,
      /name: Automatically save verified binaries and module packs in R2/,
    );
    assert.match(workflow, /ref: \$\{\{ needs.build.outputs.host-sha \}\}/);
    assert.match(workflow, new RegExp(`RELEASE_MODULE: ${module}`));
    assert.match(workflow, /node scripts\/publish-modules.mjs --prepare/);
    assert.match(workflow, /secrets.R2_SECRET_ACCESS_KEY/);
    assert.match(workflow, /repository: Omni-Wright\/Omniwright-Windows/);
    assert.match(workflow, /uses: actions\/create-github-app-token@v3/);
    assert.match(workflow, /permission-contents: read/);
    assert.match(
      workflow,
      /token: \$\{\{ steps.ci-token.outputs.token \|\| github.token \}\}/,
    );
    assert(
      !workflow.includes("Shubhodippal/"),
      "Transferred repositories must use the current organization",
    );
    assert.match(
      workflow,
      /BUILD_RUN_ATTEMPT: \$\{\{ needs.build.outputs.run-attempt \}\}/,
    );
  }
  assert.throws(() => renderWorkflow(template, "outside"), /Unknown/);
});

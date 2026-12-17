import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  moduleWorkflows,
  modules,
  renderWorkflow,
} from "./module-workflows.mjs";
test("main builds one portable plugin without publishing from pull requests", () => {
  moduleWorkflows();
  const template = readFileSync(
    new URL("../.github/workflows/module-ci.yml", import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  assert(
    template.indexOf("npm test") <
      template.indexOf("node scripts/fetch-modules.mjs"),
  );
  assert(
    template.indexOf("node scripts/fetch-modules.mjs") <
      template.indexOf("npm run desktop:build"),
  );
  assert.doesNotMatch(
    template,
    /design:prepare|rust-cache|windows-latest|ubuntu-latest/,
  );
  assert(template.includes("OMNIWRIGHT_CI_CHROMIUM=1"));
  assert.match(
    template,
    /playwright install chromium[^]*?npm run desktop:build/,
  );
  for (const module of Object.keys(modules)) {
    const workflow = renderWorkflow(template, module);
    assert.doesNotMatch(workflow, /inputs\.(module|host-ref)/);
    assert.equal((workflow.match(/runs-on:/g) ?? []).length, 1);
    assert.match(
      workflow,
      /runs-on: .*omni-spot-.*github.run_id, github.run_attempt/,
    );
    assert.doesNotMatch(
      workflow,
      /runs-on: .*ubuntu-|runs-on: .*windows-|concurrency:|USE_AZURE_SPOT/,
    );
    assert.match(workflow, /BUILD_TARGET: portable/);
    assert.match(workflow, /measure_cold:[^]*?type: boolean\s+default: false/);
    assert.match(
      workflow,
      /timeout-minutes: .*github.event_name == 'workflow_dispatch' && inputs.measure_cold && 45 \|\| 15/,
    );
    if (module === "code") {
      assert.match(workflow, /Cache Code native test dependencies/);
      assert.match(
        workflow,
        /cargo test --workspace --features developer-tools --locked/,
      );
    }
    assert.match(workflow, /Omni-Wright\/Omniwright-Windows/);
    assert.doesNotMatch(
      workflow,
      /fetch-modules|desktop:build|design:prepare|rust-cache/,
    );
    assert.match(workflow, new RegExp("CI_PRODUCT: " + module));
    assert.equal(
      (workflow.match(/scripts\/prepare-/g) ?? []).length,
      module === "code" ? 0 : 1,
    );
    assert(!workflow.includes("secrets: inherit"));
    assert(!workflow.includes("extend_measurement"));
    assert.match(workflow, /branches: \[main\]/);
    assert.doesNotMatch(
      workflow,
      /pull_request:|tags:|windows-latest|omniwright-windows-x64-8core/,
    );
    assert.doesNotMatch(
      workflow,
      /spot-control|SPOT_APP_KEY|id-token|azure\/login/,
    );
    assert.match(workflow, /environment: r2-release/);
    assert.match(workflow, /github.event_name == 'workflow_dispatch'/);
    assert.match(
      workflow,
      /name: Automatically save verified binaries and module packs in R2/,
    );
    assert.match(workflow, /ref: .*vars.OMNIWRIGHT_HOST_REF/);
    assert.match(workflow, new RegExp(`RELEASE_MODULE: ${module}`));
    assert.match(workflow, /node scripts\/publish-modules.mjs --prepare/);
    assert.match(workflow, /secrets.R2_SECRET_ACCESS_KEY/);
    assert.match(workflow, /repository: Omni-Wright\/Omniwright/);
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
    assert.match(workflow, /BUILD_RUN_ATTEMPT: \$\{\{ github.run_attempt \}\}/);
  }
  assert.throws(() => renderWorkflow(template, "outside"), /Unknown/);
});

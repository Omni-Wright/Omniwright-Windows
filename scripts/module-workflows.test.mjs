import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { nsisHash } from "./nsis-hash.mjs";
test("the standard user verifies the publisher before setup and checks both installed payloads", () => {
  const user = readFileSync(new URL("verify-nsis-user.ps1", import.meta.url), "utf8");
  const ci = readFileSync(new URL("verify-nsis-ci.ps1", import.meta.url), "utf8");
  for (const name of ["OMNIWRIGHT_CERT_THUMBPRINT", "OMNIWRIGHT_PUBLISHER_SUBJECT", "OMNIWRIGHT_WINDOWS_RELEASE"]) {
    assert(ci.includes("$env:" + name));
    assert(user.includes("$env:" + name + " = $qa["));
  }
  assert.equal(user.match(/verify-publisher\.ps1" -Candidate \$setup\s+Invoke-InstallerCheck \$setup/g)?.length, 2);
  assert.equal(user.match(/Invoke-InstallerCheck \$setup [^\n]*\s+Test-InstalledPublishers/g)?.length, 2);
  for (const file of ["$binary", "$uninstall", "(Join-Path $target 'uninstall-engine.exe')"])
    assert(user.includes('verify-publisher.ps1" -Candidate ' + file));
  assert(user.indexOf("-Candidate $binary") < user.indexOf("node scripts/verify-modules-native"));
});
import {
  moduleWorkflows,
  modules,
  renderWorkflow,
} from "./module-workflows.mjs";
test("NSIS hashes the whole payload with only the bundle tag changed", () => {
  const prefix = "__TAURI_BUNDLE_TYPE_VAR_";
  const before = Buffer.from("MZ" + prefix + "NSS" + prefix + "UNK\0tail");
  const installed = Buffer.from("MZ" + prefix + "NSS" + prefix + "NSS\0tail");
  const expected = createHash("sha256").update(installed).digest("hex");
  assert.equal(nsisHash(before), expected);
  assert.throws(() => nsisHash(installed), /one unbundled/);
  assert.throws(
    () => nsisHash(Buffer.concat([before, before])),
    /one unbundled/,
  );
  before[0] ^= 1;
  assert.notEqual(nsisHash(before), expected);
});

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
  const nsis = "shell: powershell\n        run: ./scripts/verify-nsis-ci.ps1";
  const preflight = template.indexOf(nsis + " -Preflight");
  assert(
    preflight >= 0 && preflight < template.indexOf("npm run desktop:build"),
  );
  const lifecycle = template.indexOf(nsis + "\n");
  assert.match(template, /npm run desktop:build:signed -- --prepared\n/);
  assert.match(template, /npm run desktop:build:signed -- --prepared --arm64/);
  assert.match(template, /vars.OMNIWRIGHT_WINDOWS_RELEASE \|\| 'unsigned'/);
  assert.match(template, /if: env.OMNIWRIGHT_WINDOWS_RELEASE == 'unsigned'\n        run: \|\n          npm run desktop:build -- --config src-tauri\/tauri.r2.conf.json\n[^\n]+\n          npm run desktop:build:arm64/);
  assert.equal(template.match(/if: env.OMNIWRIGHT_WINDOWS_RELEASE == 'signed'/g)?.length, 2);
  assert(
    template.indexOf("node scripts/build-signed.mjs --preflight") <
      template.indexOf("npm run build:prepared"),
  );
  const beforeInstall = template.indexOf(
    "node scripts/publish-modules.mjs --verify-windows",
  );
  assert(
    beforeInstall > template.indexOf("--prepared --arm64") &&
      beforeInstall < lifecycle,
  );
  assert(lifecycle > template.indexOf("npm run desktop:build"));
  const tools = readFileSync(new URL("../deploy/spot/windows-tools.ps1", import.meta.url), "utf8");
  assert(tools.includes('Assert-MicrosoftSigned "$root\\vs_buildtools.exe"'));
  assert(tools.includes("Microsoft.VisualStudio.Component.VC.Tools.ARM64"));
  assert(tools.includes("Microsoft.VisualStudio.Component.VC.Llvm.Clang"));
  assert(tools.includes("--default-toolchain 1.100.1 --profile minimal"));
  assert.equal(tools.match(/Install "\$root\\vs_buildtools.exe"/g)?.length, 1);
  assert(!template.includes("modify --installPath"));
  assert(template.includes("cargo build --locked --profile test --features developer-tools --example verify-update"));
  assert(template.includes("if: steps.compiled.outputs.cache-matched-key == ''"));
  const order = [
    "windows-tools.ps1?ref=$env:GITHUB_SHA",
    "Prepare temporary Windows build tools",
    "npm test",
    "node scripts/fetch-modules.mjs",
    "Restore compiled desktop dependencies",
    "Verify ARM64 tools and prepare Windows assets",
    "rustup target add aarch64-pc-windows-msvc",
    "npm run build:prepared",
    "vite build --mode editor-ci",
    'OMNIWRIGHT_EDITOR_FIXTURE: "1"',
    "node scripts/verify-desktop-ci.mjs",
    "npm run desktop:build",
    nsis + "\n",
    "node scripts/publish-modules.mjs --prepare",
  ];
  let previous = -1;
  for (const step of order) {
    assert(template.indexOf(step) > previous, step);
    previous = template.indexOf(step);
  }
  assert.match(template, /env.CARGO_HOME .*\/registry/);
  assert.match(
    template,
    /cache-matched-key != ''[^]*?npm ls --all[^]*?OMNIWRIGHT_VALIDATED_TREE=1/,
  );
  assert.match(
    template,
    /key: installed-.*runner.arch.*js-tools.outputs.node.*js-tools.outputs.npm.*package-lock.json.*github.sha/,
  );
  const primary = template.match(
    /key: (installed-.*)\$\{\{ github.sha \}\}/,
  )[1];
  assert(template.includes("restore-keys: |\n            " + primary + "\n"));
  assert(template.includes("node scripts/ci-install.mjs --previous-tree"));
  assert(template.includes("steps.js-tools.outputs.previous }}-"));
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
    assert.match(workflow, /^    timeout-minutes: 60$/m);
    assert.doesNotMatch(workflow, /900 seconds|45 min cap|15 min misses/);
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
    assert.doesNotMatch(workflow, /TAURI_SIGNING|OMNIWRIGHT_UPDATER_KEY_FILE/);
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
    assert.match(workflow, /OMNI_API_TOKEN: .*secrets.OMNI_API_PUBLISH/);
    assert.doesNotMatch(workflow, /AWS_SECRET_ACCESS_KEY|R2_SECRET_ACCESS_KEY/);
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

import { verifyDesktop } from "./verify-desktop-ci.mjs";

test("Windows leaves capacity for Chromium and Vite during Rust tests", async () => {
  const env = { OMNIWRIGHT_CI_CHROMIUM: "1", CARGO_BUILD_JOBS: "4" };
  const lanes = [];
  await verifyDesktop({
    cpus: 4,
    memory: 16 * 1024 ** 3,
    env,
    execute: async (_, exe, args, settings) => {
      lanes.push([exe === "cargo", settings.CARGO_BUILD_JOBS]);
    },
  });
  assert.deepEqual(lanes, [
    [false, "4"],
    [false, "4"],
    [false, "4"],
    [true, "3"],
    [false, "4"],
  ]);
});

test("desktop verification overlaps Rust and editors only with enough resources", async () => {
  const checks = [];
  const env = { CARGO_BUILD_JOBS: "4" };
  const execute = async (name, exe, args, settings) => {
    checks.push(name);
    if (exe === "cargo") {
      assert.equal(settings.CARGO_BUILD_JOBS, checks.length === 4 ? "3" : "4");
      assert.deepEqual(args, [
        "test",
        "--workspace",
        "--features",
        "developer-tools",
        "--locked",
        "--",
        "--test-threads=1",
      ]);
    }
  };
  await verifyDesktop({ execute, cpus: 4, memory: 16 * 1024 ** 3, env });
  const native = "Native harness and archive verification";
  assert.deepEqual(checks, [
    "UIUX",
    "Video",
    "Design workers",
    native,
    "Images",
  ]);
  checks.length = 0;
  await verifyDesktop({ execute, cpus: 2, memory: 8 * 1024 ** 3, env });
  assert.deepEqual(checks, [
    "UIUX",
    "Video",
    "Design workers",
    "Images",
    native,
  ]);
});

test("a failed UI/UX replay stops verification before the parallel checks start", async () => {
  const checks = [];
  await assert.rejects(
    verifyDesktop({
      cpus: 4,
      memory: 16 * 1024 ** 3,
      env: {},
      execute: async (name) => {
        checks.push(name);
        throw Error("UIUX failed");
      },
    }),
    /UIUX failed/,
  );
  assert.deepEqual(checks, ["UIUX"]);
});

test("a failed Video export stops verification before compilation", async () => {
  const checks = [];
  await assert.rejects(
    verifyDesktop({
      execute: async (name) => {
        checks.push(name);
        if (name === "Video") throw Error("download failed");
      },
    }),
    /download failed/,
  );
  assert.deepEqual(checks, ["UIUX", "Video"]);
});

test("failed parallel desktop checks prevent publication and wait for the other process", async () => {
  for (const failure of ["Design workers", "Native harness and archive verification"]) {
    let finished = false;
    await assert.rejects(
      verifyDesktop({
        cpus: 4,
        memory: 16 * 1024 ** 3,
        env: {},
        execute: async (name) => {
          if (name === "UIUX" || name === "Video") return;
          if (name === failure) throw Error("fixture");
          await new Promise((done) => setImmediate(done));
          finished = true;
        },
      }),
      AggregateError,
    );
    assert.equal(finished, true);
  }
});

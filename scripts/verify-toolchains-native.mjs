import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  realpathSync,
  readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
const release = process.argv.includes("--release");
const firstRun = process.argv.includes("--first-run");
const out =
  "artifacts/android-native/" +
  (release ? "release/" : "") +
  (firstRun ? "fresh-tools" : "toolchains");
mkdirSync(out, { recursive: true });
const root = realpathSync.native(mkdtempSync(resolve(out, "check-")));
const files = {
  "Cargo.toml":
    '[workspace]\n[package]\nname="qa"\nversion="0.1.0"\nedition="2021"\n[lib]\npath="lib.rs"\n',
  "lib.rs": "#[test] fn answer(){assert_eq!(6*7,42);}",
  "go.mod": "module example.test/qa\n\ngo 1.22\n",
  "team_test.go":
    'package qa\nimport "testing"\nfunc TestExample(t *testing.T){ if 6*7!=42 { t.Fail() } }\n',
  "pyproject.toml": "[tool.pytest.ini_options]\n",
  "test_qa.py": "def test_answer():\n    assert 6*7 == 42\n",
  "package.json": JSON.stringify({
    name: "qa",
    private: true,
    scripts: { test: "node -e \"console.log('NODE_TEST_OK')\"" },
  }),
};
for (const [name, source] of Object.entries(files))
  writeFileSync(join(root, name), source, { flag: "wx" });
const browser = await chromium.connectOverCDP(
  "http://127.0.0.1:" + (firstRun ? 9258 : release ? 9257 : 9256),
);
const results = [];
try {
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) =>
      release
        ? new URL(p.url()).hostname === "tauri.localhost"
        : p.url().includes(":1420"),
    );
  await page.setViewportSize({ width: 1510, height: 950 });
  page.setDefaultTimeout(60000);
  const invoke = (c, args = {}) =>
    page.evaluate(
      async ([c, args]) => {
        const qaInvoke = async (command, args) => {
          const runtime = window.__TAURI_INTERNALS__;
          if (
            command === "data_info" ||
            command === "auth_status" ||
            command.startsWith("plugin:")
          )
            return runtime.invoke(command, args);
          const info = await runtime.invoke("data_info");
          return runtime.invoke(command, {
            ...args,
            _ownerGeneration: info.ownerGeneration,
          });
        };
        return qaInvoke(c, args);
      },
      [c, args],
    );
  const info = await invoke("data_info");
  assert.match(
    info.path,
    firstRun
      ? /profiles[\\/]tools-qa-1212[\\/]/
      : /profiles[\\/]android-qa-1212[\\/]/,
  );
  const title = "Toolchain QA " + randomUUID().slice(0, 7);
  const owner = await invoke("create_conversation", {
    workspace: "code",
    projectRoot: null,
    title,
  });
  const db = new DatabaseSync(info.path);
  db.exec("PRAGMA busy_timeout=5000");
  const project = randomUUID(),
    canonical = "\\\\?\\" + root;
  db.prepare(
    "INSERT INTO agent_projects(id,name,workspace,root) VALUES(?,?,'code',?)",
  ).run(project, title, canonical);
  db.prepare(
    "UPDATE conversations SET project_id=? WHERE id=? AND workspace='code'",
  ).run(project, owner.id);
  db.close();
  const scope = { conversationId: owner.id };
  assert.equal(
    (await invoke("get_conversation_context", scope)).projectRoot,
    canonical,
  );
  await page.goto(new URL("/#/code", page.url()).href);
  await page.reload();
  await page.locator('.conversation-link[title="' + title + '"]').click();
  await page
    .getByRole("button", { name: "Build and test", exact: true })
    .click();
  await page.getByText("Language toolchains", { exact: false }).first().click();
  const tools = (await invoke("android_state", scope)).toolchains;
  assert.equal(tools.length, 4);
  if (firstRun) {
    assert.deepEqual(
      tools.map((t) => t.id),
      ["node", "python", "go", "rust"],
    );
    for (const tool of tools) {
      if (tool.installed) continue;
      const before = Date.now();
      const button = page.getByRole("button", {
        name: "Install " + tool.label,
        exact: true,
      });
      await button.click();
      const state = () => invoke("android_state", scope);
      await expect
        .poll(
          async () => {
            const s = await state();
            return (
              s.toolchains.find((t) => t.id === tool.id).installed ||
              (!s.progress.active && !!s.progress.error)
            );
          },
          { timeout: 300000, intervals: [500, 1000, 2000] },
        )
        .toBe(true);
      const s = await state();
      assert(
        s.toolchains.find((t) => t.id === tool.id).installed,
        s.progress.error,
      );
      await expect(button).toHaveCount(0, { timeout: 10000 });
      results.push({
        taskId: "install:" + tool.id,
        ok: true,
        bytes: tool.bytes,
        durationMs: Date.now() - before,
      });
      console.log(results.at(-1));
    }
  }
  assert(
    (await invoke("android_state", scope)).toolchains.every((t) => t.installed),
  );
  await page.screenshot({ path: out + "/tools.png" });
  for (const [taskId, expected] of [
    ["npm:test", "NODE_TEST_OK"],
    ["python:pytest", "1 passed"],
    ["cargo:test", "1 passed"],
    ["go:test", "example.test/qa"],
    ["cargo:clippy", "Finished"],
  ]) {
    for (const [name, source] of Object.entries(files))
      assert.equal(readFileSync(join(root, name), "utf8"), source);
    assert.equal((await invoke("pending_permissions")).length, 0);
    const run = invoke("code_check_run", { ...scope, taskId, jdk: null }).catch(
      (e) => ({ error: e }),
    );
    const dlg = page.getByRole("dialog", { name: "Agent permission" });
    await expect(dlg).toContainText("Run this project check once");
    await expect(dlg).toContainText("toolchains");
    await expect(dlg).toContainText(taskId);
    await expect(dlg).toContainText(root.split("\\").pop());
    await dlg
      .getByRole("button", { name: "Run check once", exact: true })
      .click();
    const outcome = await run;
    assert(!outcome?.error, JSON.stringify(outcome));
    const check = (await invoke("code_check_history", scope)).history[0];
    const ok =
      check.task === taskId &&
      check.status === "passed" &&
      check.output.includes(expected);
    if (!ok) console.log(check.output.slice(-1300));
    results.push({ taskId, ok, durationMs: check.durationMs });
    console.log(results.at(-1));
  }
  const term = await invoke("code_terminal_open", {
    ...scope,
    command: {
      program: "cmd.exe",
      args: [
        "/d",
        "/c",
        "where node && where python && where go && where cargo && echo TOOL_PATH_OK",
      ],
    },
    rows: 34,
    cols: 230,
  });
  let cursor = 0,
    output = "",
    answered = 0;
  try {
    await expect
      .poll(
        async () => {
          const row = await invoke("code_terminal_read", {
            ...scope,
            terminalId: term.id,
            cursor,
          });
          cursor = row.cursor;
          output += Buffer.from(row.data, "base64").toString("utf8");
          const count = (output.match(/\x1b\[6n/g) || []).length;
          while (answered < count) {
            await invoke("code_terminal_write", {
              ...scope,
              terminalId: term.id,
              input: "\x1b[1;1R",
            });
            answered++;
          }
          return output.includes("TOOL_PATH_OK");
        },
        { timeout: 20000 },
      )
      .toBe(true);
    for (const name of ["node", "python", "go", "rust"])
      assert(output.includes("toolchains\\" + name + "-"), name);
    results.push({ taskId: "terminal:paths", ok: true });
  } finally {
    await invoke("code_terminal_close", { ...scope, terminalId: term.id });
  }
  assert(results.every((t) => t.ok));
} finally {
  writeFileSync(out + "/results.json", JSON.stringify(results, null, 2));
  await browser.close();
}

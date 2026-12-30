// Verify the installed REA server through Omniwright's real native MCP transport.
import { chromium } from "@playwright/test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const output = "artifacts/rea-native";
mkdirSync(output, { recursive: true });
let browser;
const result = {};
try {
  browser = await chromium.connectOverCDP("http://127.0.0.1:9254");
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => p.url().includes(":1420"));
  assert(page);
  const invoke = (command, args) =>
    page.evaluate(
      async ({ command, args }) => {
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
        return qaInvoke(command, args);
      },
      { command, args },
    );
  assert.match(
    (await invoke("data_info")).path,
    /profiles[\\/]code-parity-e2e-/,
  );
  const owner = (await invoke("list_conversations")).find((c) =>
    c.title.startsWith("Native Code parity "),
  );
  assert(owner);
  const args = { conversationId: owner.id };
  const command = resolve(".tools/rea/runtime/node-v24.22.1-win-x64/node.exe"),
    script = resolve(
      ".tools/rea/npm-cache/_npx/af752b90495482d7/node_modules/rea-agents/scripts/rea.mjs",
    ),
    ghidra = resolve(".tools/rea/ghidra/ghidra_12.2_PUBLIC");
  for (const path of [command, script, ghidra, "E:/Applications/JAVA_SDK"])
    assert(existsSync(path), `Installed dependency missing: ${path}`);
  let server = (await invoke("code_mcp_servers", args)).find(
    (server) => server.name === "rea",
  );
  if (!server)
    server = await invoke("code_mcp_save", {
      ...args,
      server: {
        id: "",
        name: "rea",
        projectId: null,
        transport: "local",
        command,
        args: [script, "mcp"],
        env: {
          GHIDRA_INSTALL_DIR: ghidra,
          JAVA_HOME: resolve("E:/Applications/JAVA_SDK"),
        },
        url: "",
        headers: {},
        enabled: true,
        revision: 0,
      },
    });
  const tools = await invoke("code_mcp_tools", {
    ...args,
    serverId: server.id,
  });
  assert(tools.length > 200);
  assert(
    tools.some((tool) => /ghidra/i.test(tool.name + " " + tool.description)),
  );
  result.toolCount = tools.length;
  result.ghidraToolCount = tools.filter((tool) =>
    /ghidra/i.test(tool.name + " " + tool.description),
  ).length;
  result.server = "rea";
  result.transport = "real native MCP stdio";
  result.profile = "isolated Code QA";
  result.toolInvocation =
    "No tools executed; discovery only. Model calls retain native one-time approvals.";
  await invoke("code_mcp_disconnect", { ...args, serverId: server.id });
  console.log(JSON.stringify(result, null, 2));
} finally {
  writeFileSync(`${output}/results.json`, JSON.stringify(result, null, 2));
  await browser?.close();
}

// Read-only smoke check of the real Tauri WebView2 window, never a browser mock.
// For verification only, launch desktop:dev with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
// set to --remote-debugging-port=9226 --remote-debugging-address=127.0.0.1.
import { chromium } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
try {
  const pages = browser
    .contexts()
    .flatMap((context) => context.pages())
    .filter((page) => /127\.0\.0\.1:1420|tauri\.localhost/.test(page.url()));
  assert.equal(
    pages.length,
    1,
    "Expected exactly one native development WebView",
  );
  const page = pages[0];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.reload();
  await page
    .locator(".app-shell")
    .waitFor({ state: "visible", timeout: 20000 });
  const result = await page.evaluate(async () => {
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

    if (!window.__TAURI_INTERNALS__)
      throw new Error("The native Tauri runtime is absent.");
    const invoke = qaInvoke;
    const settings = await invoke("get_settings");
    const conversations = await invoke("list_conversations", { query: "" });
    const data = await invoke("data_info");
    const providers = await invoke("provider_status");
    return {
      nativeRuntime: true,
      settingsRead: typeof settings.memoryEnabled === "boolean",
      conversationRead: Array.isArray(conversations),
      memoryOptIn: settings.memoryEnabled,
      dataInfoRead: typeof data === "object" && data !== null,
      providers: providers.map(({ id, state, installed, eligible }) => ({
        id,
        state,
        installed,
        eligible,
      })),
      renderedTitle: document.title,
    };
  });
  assert.equal(result.settingsRead, true);
  assert.equal(result.conversationRead, true);
  assert.equal(result.dataInfoRead, true);
  assert.deepEqual(errors, [], "The native UI emitted a JavaScript error");
  mkdirSync("artifacts", { recursive: true });
  await page.screenshot({ path: "artifacts/native-desktop.png" });
  writeFileSync(
    "artifacts/native-window-check.json",
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close();
}

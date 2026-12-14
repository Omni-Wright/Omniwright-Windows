// Auto/Advanced layout check of the production frontend with controlled accounts.
// This is not native authentication or a live quota test. All external actions fail closed.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const server = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "preview",
    "--host",
    "127.0.0.1",
    "--port",
    "1424",
    "--strictPort",
  ],
  { cwd: process.cwd(), windowsHide: true, stdio: "ignore" },
);
mkdirSync("artifacts", { recursive: true });
let browser;
try {
  for (let n = 0; n < 60; n++) {
    try {
      if ((await fetch("http://127.0.0.1:1424")).ok) break;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  browser = await chromium.launch({
    executablePath:
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const rows = [];
    for (const provider of ["openai", "google", "claude"])
      for (const [n, label] of [
        [1, "Fixture personal"],
        [2, "Fixture work"],
      ]) {
        const id = n === 1 ? "default" : `fixture-${provider}`;
        rows.push({
          id,
          provider,
          label,
          selected: n === 1,
          signedIn: true,
          email: `${n === 1 ? "personal" : "work"}@${provider}.example.test`,
          emailSource: "provider",
          checkedAt: null,
          status: {
            id: provider,
            name: provider,
            state: "unverified",
            detail: "Controlled account fixture.",
            enabled: true,
            installed: true,
            eligible: true,
            lastSuccessfulAt: null,
            capabilities: ["native-agent"],
            models: [],
            quota: "Fixture",
          },
          connection: {
            provider,
            binaryPath: null,
            reportedEmail: null,
            model: "first",
            models: [
              {
                id: "first",
                name: "First fixture model",
                reasoningEfforts: ["low", "high"],
                recommendedEffort: "low",
              },
              {
                id: "shared",
                name: "Second fixture model",
                reasoningEfforts: [],
                recommendedEffort: null,
              },
            ],
            autoRouting: false,
            checkedAt: null,
          },
          usage: {
            windows:
              provider === "google"
                ? []
                : [
                    {
                      id: "five_hour",
                      label: "5 hour",
                      usedPercent: n === 1 ? 35 : 80,
                      remainingPercent: n === 1 ? 65 : 20,
                      resetsAt: 2000000000,
                    },
                  ],
            credits: null,
            checkedAt: "2026-11-14T00:00:00Z",
            note: "Controlled provider usage fixture.",
            requests: 12,
            inputTokens: 5000,
            outputTokens: 1200,
          },
        });
      }
    const settings = {
      defaultProvider: "openai",
      defaultMode: "auto",
      fallbackEnabled: true,
      confirmFallback: true,
      dailyLimit: 100,
      contextChars: 24000,
      compactionEnabled: true,
      compactionTriggerPercent: 80,
      compactionTargetChars: 4000,
      compactionKeepMessages: 8,
      timeoutSeconds: 180,
      onboardingComplete: true,
      rules: {},
      providers: ["openai", "google", "claude"].map((providerId) => ({
        providerId,
        enabled: true,
        dailyLimit: 100,
      })),
      memoryEnabled: false,
      memoryLimit: 5,
      projectContext: "",
      restoreConversation: true,
      showRoutingDetails: true,
      retryLimit: 1,
      windowWarmMinutes: 2,
    };
    window.fixtureCalls = [];
    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        window.fixtureCalls.push({ command, args });
        if (command === "get_settings") return structuredClone(settings);
        if (command === "save_settings") {
          Object.assign(settings, args.settings);
          return structuredClone(settings);
        }
        if (command === "provider_accounts") return structuredClone(rows);
        if (command === "provider_status")
          return ["openai", "google", "claude"].map(
            (id) => rows.find((a) => a.provider === id).status,
          );
        if (command === "provider_packages")
          return ["openai", "google", "claude"].map((id) => ({
            id,
            name: id,
            version: "fixture",
            installed: true,
            downloadBytes: 0,
            sourceUrl: "",
          }));
        if (command === "provider_install_status")
          return { active: false, items: [] };
        if (command === "configure_agent_provider") {
          const row = rows.find(
            (a) => a.provider === args.provider && a.id === args.accountId,
          );
          row.connection.model = args.model;
          return structuredClone(row.connection);
        }
        if (command === "refresh_provider_account")
          return structuredClone(
            rows.find(
              (a) => a.provider === args.provider && a.id === args.accountId,
            ),
          );
        if (
          [
            "list_conversations",
            "active_chats",
            "pending_permissions",
          ].includes(command)
        )
          return [];
        if (command === "plugin:event|listen") return 1;
        if (command === "plugin:event|unlisten") return;
        throw new Error(`External action disabled in fixture: ${command}`);
      },
    };
  });
  await page.goto("http://127.0.0.1:1424/#/");
  const picker = page.getByRole("combobox", { name: "Provider and model" });
  await picker.waitFor();
  assert.equal(await picker.innerText(), "Auto");
  const layouts = [];
  for (const width of [1280, 760, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await picker.click();
    const mode = page.getByRole("dialog", { name: "Choose routing mode" });
    await mode.waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: "Search models" }).count(),
      0,
    );
    const box = await mode.boundingBox();
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width);
    await page.screenshot({ path: `artifacts/routing-modes-${width}.png` });
    await page.getByRole("button", { name: /^Advanced/ }).click();
    const detail = page.getByRole("dialog", { name: "Choose a model" });
    await detail.waitFor();
    await page.getByRole("textbox", { name: "Search models" }).waitFor();
    const advancedBox = await detail.boundingBox();
    assert(advancedBox.x >= 0 && advancedBox.x + advancedBox.width <= width);
    assert.equal(await page.getByRole("option").count(), 4);
    await page.screenshot({ path: `artifacts/routing-advanced-${width}.png` });
    await page.keyboard.press("Escape");
    assert.equal(await picker.innerText(), "Auto");
    layouts.push({ width, modeBox: box, advancedBox });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await picker.click();
  await page.getByRole("button", { name: /^Advanced/ }).click();
  await page.getByRole("radio", { name: "High", exact: true }).click();
  assert.match(await picker.innerText(), /First fixture model/);
  assert.match(await picker.innerText(), /high/i);
  await picker.click();
  await page.getByRole("button", { name: /^Auto/ }).click();
  assert.equal(await picker.innerText(), "Auto");
  assert.deepEqual(errors, []);
  const calls = await page.evaluate(() => window.fixtureCalls);
  assert(
    !calls.some((c) =>
      [
        "start_chat",
        "configure_agent_provider",
        "select_provider_account",
      ].includes(c.command),
    ),
  );
  const report = {
    controlledFrontendFixture: true,
    nativeInferenceTested: false,
    autoAdvancedMenu: true,
    advancedExactModelAndThinking: true,
    selectingModeSendsNoRequests: true,
    layouts,
    pageErrors: errors,
  };
  writeFileSync(
    "artifacts/routing-modes-fixture.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} finally {
  await browser?.close();
  server.kill();
}

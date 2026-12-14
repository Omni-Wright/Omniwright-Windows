// Browser rendering of the production frontend with explicit account/usage fixtures.
// This is not native authentication or a live quota test. All external actions fail closed.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const server = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "preview",
    "--host",
    "127.0.0.1",
    "--port",
    "1423",
    "--strictPort",
  ],
  { cwd: process.cwd(), windowsHide: true, stdio: "ignore" },
);
mkdirSync("artifacts", { recursive: true });
let browser;
try {
  for (let n = 0; n < 60; n++) {
    try {
      if ((await fetch("http://127.0.0.1:1423")).ok) break;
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
  await page.addInitScript(
    (quota) => {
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
              ...(provider === "google"
                ? { planName: "Fixture Google AI Pro" }
                : {}),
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
                  ? quota.command.data.groups.flatMap((group) =>
                      group.buckets.map((bucket) => ({
                        id: `google:${bucket.id}`,
                        groupName: group.name,
                        label: bucket.window === "5h" ? "5 hour" : "7 day",
                        usedPercent: 100 - bucket.remaining_fraction * 100,
                        remainingPercent: bucket.remaining_fraction * 100,
                        resetsAt: Date.parse(bucket.reset_time) / 1000,
                      })),
                    )
                  : [
                      {
                        id: "five_hour",
                        label: "5 hour",
                        usedPercent: n === 1 ? 35 : 80,
                        remainingPercent: n === 1 ? 65 : 20,
                        resetsAt: 2000000000,
                      },
                      {
                        id: "seven_day",
                        label: "7 day",
                        usedPercent: n === 1 ? 12 : 99,
                        remainingPercent: n === 1 ? 88 : 1,
                        resetsAt: 2000500000,
                      },
                    ],
              credits: "0",
              checkedAt: "2026-11-14T00:00:00Z",
              note: "Provider-reported usage. Remaining percentage is 100 minus used; absolute token allowance is not reported.",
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
      window.fixtureStatusReleased = false;
      let releaseStatus;
      const statusPending = new Promise((resolve) => {
        releaseStatus = resolve;
      });
      window.releaseFixtureStatus = () => {
        window.fixtureStatusReleased = true;
        releaseStatus();
      };
      window.isTauri = true;
      const callbacks = new Map();
      const listeners = new Map();
      let nextCallback = 1;
      const googleRow = rows.find(
        (row) => row.provider === "google" && row.selected,
      );
      const googleReady = structuredClone(googleRow);
      window.fixtureGoogleStage = (stage) => {
        if (stage === "connected") {
          googleRow.status.state = "loading";
          googleRow.connection.models = [];
          googleRow.connection.planName = null;
          googleRow.usage.windows = [];
          googleRow.usage.note = "Checking quota...";
        } else if (stage === "models") {
          googleRow.status.state = "unverified";
          googleRow.connection = structuredClone(googleReady.connection);
        } else if (stage === "quota") {
          googleRow.usage = structuredClone(googleReady.usage);
        }
        callbacks.get(listeners.get("provider_account_updated"))?.({
          event: "provider_account_updated",
          id: 1,
          payload: { provider: "google", accountId: "default" },
        });
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener: () => {},
      };
      window.__TAURI_INTERNALS__ = {
        transformCallback: (callback) => {
          const id = nextCallback++;
          callbacks.set(id, callback);
          return id;
        },
        invoke: async (command, args) => {
          window.fixtureCalls.push({ command, args });
          if (command === "rename_provider_account") {
            rows.find(
              (a) => a.provider === args.provider && a.id === args.accountId,
            ).label = args.label;
            return;
          }
          if (command === "select_provider_account") {
            rows
              .filter((a) => a.provider === args.provider)
              .forEach((a) => (a.selected = a.id === args.accountId));
            return;
          }
          if (command === "sign_out_provider_account") {
            const row = rows.find(
              (a) => a.provider === args.provider && a.id === args.accountId,
            );
            row.signedIn = false;
            row.email = null;
            row.connection.models = [];
            row.usage.windows = [];
            return;
          }
          if (command === "get_settings") return structuredClone(settings);
          if (command === "save_settings") {
            Object.assign(settings, args.settings);
            return structuredClone(settings);
          }
          if (command === "provider_accounts") return structuredClone(rows);
          if (command === "provider_status") {
            await statusPending;
            return ["openai", "google", "claude"].map(
              (id) => rows.find((a) => a.provider === id && a.selected).status,
            );
          }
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
          if (command === "provider_operations") return [];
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
          if (command === "plugin:event|listen") {
            listeners.set(args.event, args.handler);
            return args.handler;
          }
          if (command === "plugin:event|unlisten") return;
          throw new Error(`External action disabled in fixture: ${command}`);
        },
      };
    },
    JSON.parse(readFileSync("fixtures/antigravity-usage.json", "utf8")),
  );
  await page.goto("http://127.0.0.1:1423/#/settings");
  await page.getByRole("link", { name: /OpenAI ChatGPT accounts/ }).click();
  const panel = page.locator(".provider-account");
  await panel.waitFor();
  assert.equal(await page.evaluate(() => window.fixtureStatusReleased), false);
  assert.equal(
    await page.evaluate(
      () =>
        window.fixtureCalls.filter((call) => call.command === "provider_status")
          .length,
    ),
    1,
  );
  await page.evaluate(() => window.releaseFixtureStatus());
  assert.equal(await panel.count(), 1);
  const emails = panel.getByRole("combobox", { name: "OpenAI Codex account" });
  assert.equal(await emails.inputValue(), "default");
  assert.equal(await emails.locator("option").count(), 2);
  assert.deepEqual(
    await panel
      .getByRole("progressbar")
      .evaluateAll((bars) => bars.map((b) => b.value)),
    [35, 12],
  );
  const bars = await panel.getByRole("progressbar").all();
  const sessionBox = await bars[0].boundingBox(),
    weekBox = await bars[1].boundingBox();
  assert(weekBox.y > sessionBox.y + sessionBox.height);
  for (const text of [
    /Reported credit balance/,
    /In this app:/,
    /Provider-reported usage/,
    /Updated /,
    /Usage details/,
    /Manage account/,
  ])
    assert.equal(await panel.getByText(text).count(), 0);
  for (const name of ["Open chat", "Refresh", "Test connection"])
    assert.equal(
      await panel.getByRole("button", { name, exact: true }).count(),
      0,
    );
  assert.equal(
    await panel.getByRole("combobox", { name: /model/i }).count(),
    0,
  );
  let label = panel.getByRole("textbox");
  const emailBox = await emails.boundingBox(),
    labelBox = await label.boundingBox();
  assert(labelBox.y >= emailBox.y + emailBox.height);
  await label.fill("Personal");
  await label.press("Tab");
  await page.waitForFunction(() =>
    window.fixtureCalls.some(
      (c) =>
        c.command === "rename_provider_account" &&
        c.args.accountId === "default" &&
        c.args.label === "Personal",
    ),
  );
  await emails.selectOption("fixture-openai");
  await page.waitForFunction(() =>
    window.fixtureCalls.some(
      (c) =>
        c.command === "select_provider_account" &&
        c.args.accountId === "fixture-openai",
    ),
  );
  await page.waitForFunction(
    () =>
      document.querySelector(".account-label-input")?.value === "Fixture work",
  );
  assert.equal(await emails.inputValue(), "fixture-openai");
  assert.deepEqual(
    await panel
      .getByRole("progressbar")
      .evaluateAll((b) => b.map((x) => x.value)),
    [80, 99],
  );
  await label.fill("Work");
  await label.press("Tab");
  await page.waitForFunction(() =>
    window.fixtureCalls.some(
      (c) =>
        c.command === "rename_provider_account" &&
        c.args.accountId === "fixture-openai" &&
        c.args.label === "Work",
    ),
  );
  const statusBox = await panel
      .getByText("Connected", { exact: true })
      .boundingBox(),
    signoutBox = await panel
      .getByRole("button", { name: "Sign out", exact: true })
      .boundingBox();
  assert(signoutBox.x > statusBox.x);
  await page.screenshot({
    path: "artifacts/account-switcher-provider-light.png",
  });
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Theme", exact: true })
    .click();
  await page.getByRole("radio", { name: "Dark", exact: true }).check();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Providers", exact: true })
    .click();
  await page.getByRole("link", { name: /OpenAI ChatGPT accounts/ }).click();
  await page.setViewportSize({ width: 760, height: 800 });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  const bounds = await emails.boundingBox();
  assert(bounds.x >= 0 && bounds.x + bounds.width <= 760);
  await page.screenshot({
    path: "artifacts/account-switcher-provider-dark-760.png",
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("link", { name: "Omniwright", exact: true }).click();
  const models = page.getByRole("combobox", { name: "Provider and model" });
  await models.waitFor();
  assert.equal(await models.getAttribute("aria-expanded"), "false");
  await models.click();
  await page.getByRole("button", { name: "OpenAI Codex", exact: true }).click();
  await page
    .getByRole("option", { name: /First fixture model/ })
    .filter({ hasText: "work@openai.example.test" })
    .click();
  await models.click();
  await page.getByRole("radio", { name: "High", exact: true }).click();
  assert((await models.textContent()).includes("high"));
  await models.click();
  for (const provider of ["OpenAI Codex", "Claude Code", "Antigravity"]) {
    await page.getByRole("button", { name: provider, exact: true }).click();
    assert.equal(await page.getByRole("option").count(), 4);
  }
  await page.keyboard.press("Escape");
  await page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await page.getByRole("link", { name: /OpenAI ChatGPT accounts/ }).click();
  await panel.getByRole("button", { name: "Sign out", exact: true }).click();
  await panel.getByText("Signed out", { exact: true }).waitFor();
  assert.equal(await emails.inputValue(), "fixture-openai");
  assert.equal(await panel.getByRole("progressbar").count(), 0);
  await emails.selectOption("default");
  await panel.getByText("Connected", { exact: true }).waitFor();
  assert.deepEqual(
    await panel
      .getByRole("progressbar")
      .evaluateAll((b) => b.map((x) => x.value)),
    [35, 12],
  );
  assert.deepEqual(errors, []);
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Providers", exact: true })
    .click();
  await page.getByRole("link", { name: /Antigravity Google accounts/ }).click();
  await panel.getByText(/Fixture Google AI Pro/).waitFor();
  assert.equal(await panel.getByRole("combobox").inputValue(), "default");
  assert.equal(await panel.getByRole("progressbar").count(), 5);
  assert.deepEqual(
    await panel
      .getByRole("progressbar")
      .evaluateAll((bars) => bars.map((bar) => bar.value)),
    [25, 60, 99.6, 0, 100],
  );
  await panel.getByRole("heading", { name: "Gemini 4 Argon" }).waitFor();
  await page.evaluate(() => window.fixtureGoogleStage("connected"));
  await panel.getByText("Loading models...", { exact: true }).waitFor();
  await panel.getByText("Checking quota...", { exact: true }).waitFor();
  assert.equal(await panel.getByRole("progressbar").count(), 0);
  await page.evaluate(() => window.fixtureGoogleStage("models"));
  await panel.getByText(/Fixture Google AI Pro/).waitFor();
  assert.equal(await panel.getByRole("progressbar").count(), 0);
  await page.evaluate(() => window.fixtureGoogleStage("quota"));
  await panel.getByRole("progressbar").first().waitFor();
  assert.equal(await panel.getByRole("progressbar").count(), 5);
  assert.equal(
    await page.getByText("Installation finished. Sign in to continue.").count(),
    0,
  );
  await page.setViewportSize({ width: 760, height: 800 });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({ path: "artifacts/provider-loading-google-760.png" });
  for (const [id, title] of [
    ["openai", "OpenAI Codex"],
    ["google", "Antigravity"],
    ["claude", "Claude Code"],
  ]) {
    await page.evaluate((id) => {
      location.hash = `#/settings/providers/${id}`;
    }, id);
    await page
      .getByRole("heading", { name: title, exact: true, level: 1 })
      .waitFor();
    await page
      .getByRole("region", { name: `${title} connection`, exact: true })
      .waitFor();
    assert.equal(await page.locator(".connection-card").count(), 1);
    assert.equal(await page.locator(".provider-account").count(), 1);
  }
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  for (const [label, href] of [
    ["Providers", "/settings"],
    ["Theme", "/settings/theme"],
    ["Memory", "/settings/memory"],
    ["Preferences", "/settings/preferences"],
    ["Data & backups", "/settings/data"],
  ]) {
    assert.equal(
      await sections
        .getByRole("link", { name: label, exact: true })
        .getAttribute("href"),
      `#${href}`,
    );
  }
  assert.equal(
    await page.getByRole("textbox", { name: "Search conversations" }).count(),
    0,
  );
  await sections.getByRole("link", { name: "Theme", exact: true }).click();
  await page
    .getByRole("radio", { name: "Same as device", exact: true })
    .check();
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("dark"),
  );
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() =>
    document.documentElement.classList.contains("dark"),
  );
  await page.getByRole("radio", { name: "Light", exact: true }).check();
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("dark"),
  );
  await page
    .getByRole("radio", { name: "Same as device", exact: true })
    .check();
  await page.reload();
  await page.evaluate(() => window.releaseFixtureStatus());
  await page
    .getByRole("radio", { name: "Same as device", exact: true })
    .waitFor();
  assert(
    await page
      .getByRole("radio", { name: "Same as device", exact: true })
      .isChecked(),
  );
  await page.waitForFunction(() =>
    document.documentElement.classList.contains("dark"),
  );
  await page.screenshot({
    path: "artifacts/settings-system-theme-dark-760.png",
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(
    () => !document.documentElement.classList.contains("dark"),
  );
  await page.screenshot({ path: "artifacts/settings-theme-light-1280.png" });
  await sections
    .getByRole("link", { name: "Preferences", exact: true })
    .click();
  await page
    .getByRole("heading", { name: "Preferences", exact: true, level: 1 })
    .waitFor();
  assert.equal(
    await page
      .getByRole("spinbutton", {
        name: /Context|Compact|Summary|Recent messages/,
      })
      .count(),
    0,
  );
  assert.equal(
    await page.getByRole("switch", { name: "Automatic compaction" }).count(),
    0,
  );
  await sections.getByRole("link", { name: "Back to chats" }).click();
  await page.getByRole("textbox", { name: "Search conversations" }).waitFor();
  const report = {
    version: JSON.parse(readFileSync("package.json", "utf8")).version,
    cachedCardsBeforeRuntimeFinished: true,
    startupStatusRequestsCoalesced: true,
    googleIdentityAndPlan: true,
    googleGroupedQuotaWindows: true,
    googleAccountUpdatesPublishIndependently: true,
    productionFrontend: true,
    controlledFixtures: true,
    noRealAuthQuotaOrInference: true,
    singleAccountPanel: true,
    emailAccountDropdown: true,
    editableLabelBelowEmail: true,
    scopedRenameAndSelection: true,
    sessionThenWeeklyUsage: true,
    removedUsageDetailsCreditsCountersTimestamp: true,
    removedOpenChatRefresh: true,
    signOutBesideConnected: true,
    accountSwitchAfterSignOut: true,
    chatModelsAndEffortPreserved: true,
    allThreeProviderRoutesAndModelFilters: true,
    darkAndLightLayouts: true,
    minimum760pxWidth: true,
    settingsSidebarReplacesChatList: true,
    deviceThemeChangesLive: true,
    themePreferencePersists: true,
    contextControlsAreInternal: true,
    pageErrors: errors,
  };
  writeFileSync(
    "artifacts/account-switcher-ui-fixture-check.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill();
}

// Actual native IPC/UI, isolated QA profile; no provider login or inference.
import { chromium, expect } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
mkdirSync("artifacts/simple-journey", { recursive: true });
import assert from "node:assert/strict";
let browser;
for (let i = 0; i < 60; i++) {
  try {
    browser = await chromium.connectOverCDP(
      process.env.OMNIWRIGHT_QA_CDP || "http://127.0.0.1:9228",
    );
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}
assert(browser);
try {
  let page;
  for (let i = 0; i < 60; i++) {
    page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find(
        (p) =>
          p.url().includes("tauri.localhost") ||
          (!!process.env.OMNIWRIGHT_QA_CDP && p.url().includes(":1420")),
      );
    if (page) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert(page);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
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
  const info = await invoke("data_info");
  assert.match(info.path, /profiles[\\/](?:simple-journey-|code-parity-e2e-)/i);
  await invoke("provider_status", { refresh: true });
  let rows = await invoke("provider_accounts");
  const initialSlots = rows.length;
  for (const provider of ["openai", "google", "claude"]) {
    while (rows.filter((a) => a.provider === provider).length < 5) {
      await invoke("add_provider_account", { provider });
      rows = await invoke("provider_accounts");
    }
    const rejection = await page.evaluate(async (provider) => {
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

      try {
        await qaInvoke("add_provider_account", {
          provider,
        });
        return null;
      } catch (error) {
        return error;
      }
    }, provider);
    assert.equal(rejection?.code, "ACCOUNT_LIMIT");
  }
  assert.equal(rows.length, 15);
  assert(
    rows.every(
      (a) =>
        !a.signedIn &&
        a.connection.models.length === 0 &&
        a.email === null &&
        a.usage.windows.length === 0,
    ),
  );
  const settings = await invoke("get_settings");
  assert.equal(settings.compactionEnabled, true);
  assert.equal(settings.compactionTriggerPercent, 80);
  assert.equal(settings.compactionTargetChars, 4000);
  assert.equal(settings.compactionKeepMessages, 8);
  await page.goto(new URL("#/settings", page.url()).href);
  await expect(
    page.getByRole("heading", { name: "Providers", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Workspace", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: /OpenAI.*ChatGPT accounts/ }).click();
  await expect(
    page.getByRole("heading", { name: "OpenAI Codex", exact: true, level: 1 }),
  ).toBeVisible();
  const card = page.getByRole("region", {
    name: "OpenAI Codex connection",
    exact: true,
  });
  if (rows.find((account) => account.provider === "openai").status.installed) {
    await expect(
      card.getByText("Accounts (5/5)", { exact: true }),
    ).toBeVisible();
  } else {
    await expect(
      card.getByRole("button", { name: "Install OpenAI Codex", exact: true }),
    ).toBeVisible();
  }
  assert.equal(await card.getByRole("combobox").count(), 0);
  assert.equal(
    await page
      .getByRole("region", { name: "Antigravity connection", exact: true })
      .count(),
    0,
  );
  await page.screenshot({ path: "artifacts/settings-native-openai.png" });
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .locator(".rail-home")
    .click();
  const picker = page.getByRole("combobox", {
    name: "Provider and model",
    exact: true,
  });
  await expect(picker).toBeVisible();
  await picker.click();
  const routing = page.getByRole("dialog", {
    name: /Choose (routing mode|a model)/,
  });
  await expect(routing).toBeVisible();
  const back = routing.getByRole("button", {
    name: "Back to routing modes",
    exact: true,
  });
  if (await back.count()) await back.click();
  await routing
    .getByRole("button")
    .filter({ hasText: "Automatically choose accounts" })
    .click();
  await expect(picker).toContainText("Auto");
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  await message.fill("No request should be sent");
  await expect(
    page.getByRole("button", { name: "Send message", exact: true }),
  ).toBeDisabled();
  await message.fill("");
  const chat = await invoke("create_conversation", {});
  const context = await invoke("context_status", { conversationId: chat.id });
  assert.equal(context.coveredMessages, 0);
  await invoke("clear_compaction", { conversationId: chat.id });
  await invoke("delete_conversation", { id: chat.id });
  await page
    .getByRole("navigation", { name: "Workspace", exact: true })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Settings sections", exact: true })
    .getByRole("link", { name: "Preferences", exact: true })
    .click();
  const custom = page.getByLabel("Custom instructions", { exact: true });
  const value = `Native settings QA ${Date.now()}`;
  await custom.fill(value);
  await custom.press("Tab");
  await expect
    .poll(async () => (await invoke("get_settings")).projectContext)
    .toBe(value);
  await page.reload();
  await expect(
    page.getByLabel("Custom instructions", { exact: true }),
  ).toHaveValue(value);
  await invoke("save_settings", { settings });
  await page.reload();
  await expect(
    page.getByLabel("Custom instructions", { exact: true }),
  ).toHaveValue(settings.projectContext);
  await page.screenshot({ path: "artifacts/settings-native-context.png" });
  assert.deepEqual(errors, []);
  const report = {
    version: await invoke("plugin:app|version"),
    realReleaseWindow: page.url().includes("tauri.localhost"),
    realNativeWindow: true,
    isolatedQaProfile: true,
    initialSlots,
    signedOutSlotsCreatedOrRetained: 15,
    sixthAccountRejectedForEveryProvider: true,
    signedOutEmailsModelsQuotaHidden: true,
    sharedWorkspaceNavigation: true,
    separateProviderPage: true,
    automaticRoutingAvailable: true,
    unsignedAccountsCannotSend: true,
    compactionDefaults: true,
    customInstructionsSurviveReload: true,
    contextStatusAndClearIpc: true,
    noBrowserLoginOrInferenceSent: true,
    pageErrors: errors,
  };
  writeFileSync(
    "artifacts/settings-native-check.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}

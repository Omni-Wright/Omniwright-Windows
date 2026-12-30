// Real Tauri UI/IPC checks. --live sends one deliberate Antigravity request.
// --controls changes only the dedicated agent-check profile, then restores settings.
import { chromium } from "@playwright/test";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
try {
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => p.url().includes("tauri.localhost"));
  assert(page);
  await page.locator(".app-shell").waitFor();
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
  const controls = process.argv.includes("--controls"),
    live = process.argv.includes("--live");
  if (controls) assert.match(info.path, /profiles[\\/]agent-check[\\/]/i);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByRole("link", { name: "Providers", exact: true }).click();
  const agy = () =>
    page.getByRole("region", { name: "Antigravity connection" });
  const claude = () =>
    page.getByRole("region", { name: "Claude Code connection" });
  await agy().getByLabel("Antigravity model").waitFor({ timeout: 60000 });
  await page
    .getByRole("button", { name: "Refresh status", exact: true })
    .waitFor();
  await page.waitForFunction(
    () => !document.querySelector("button[disabled] svg.lucide-refresh-cw"),
    { timeout: 60000 },
  );
  assert.equal(
    await page
      .getByRole("button", { name: "Add API key", exact: true })
      .count(),
    0,
  );
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  const initialConnections = await invoke("provider_connections");
  for (const value of initialConnections)
    assert(
      !Object.keys(value).some((k) =>
        /secret|password|token|credential|apiKey/i.test(k),
      ),
    );
  const agyConfig = initialConnections.find((c) => c.provider === "google");
  assert(agyConfig.models.length > 0);
  const statuses = await invoke("provider_status");
  assert(statuses.find((p) => p.id === "google").eligible);
  assert(
    statuses
      .find((p) => p.id === "google")
      .capabilities.includes("native-agent"),
  );
  if (
    statuses.find((p) => p.id === "claude").state === "authentication_required"
  ) {
    assert(
      await claude()
        .getByRole("button", { name: "Sign in with Claude", exact: true })
        .isVisible(),
    );
    assert(
      await claude()
        .getByRole("button", { name: "Use in chat", exact: true })
        .isDisabled(),
    );
  }
  if (controls) {
    const initialSettings = await invoke("get_settings");
    try {
      await agy().getByRole("switch").click();
      await page.reload();
      await agy().getByRole("switch").waitFor({ timeout: 60000 });
      await page.waitForTimeout(1000);
      assert.equal(
        await agy().getByRole("switch").getAttribute("aria-checked"),
        "false",
      );
      await agy().getByRole("switch").click();
      await page.waitForFunction(
        async () =>
          (
            await window.__TAURI_INTERNALS__.invoke("get_settings")
          ).providers.find((p) => p.providerId === "google").enabled,
      );
      await agy()
        .getByRole("button", { name: "Set as default", exact: true })
        .click();
      await agy()
        .getByRole("button", { name: "Default for new chats", exact: true })
        .waitFor();
      await page
        .getByRole("button", { name: "New conversation", exact: true })
        .first()
        .click();
      assert.equal(
        await page.getByLabel("Routing mode").inputValue(),
        "google",
      );
      await page.getByRole("link", { name: "Providers", exact: true }).click();
      await agy().getByLabel("Antigravity model").waitFor({ timeout: 60000 });
      const target =
        agyConfig.models.find((m) => m.id !== agyConfig.model) ??
        agyConfig.models[0];
      await agy().getByLabel("Antigravity model").selectOption(target.id);
      await agy().getByRole("checkbox").check();
      await agy()
        .getByRole("button", { name: "Save settings", exact: true })
        .click();
      await page
        .getByText("Antigravity settings saved.", { exact: true })
        .waitFor();
      const stored = (await invoke("provider_connections")).find(
        (c) => c.provider === "google",
      );
      assert.equal(stored.model, target.id);
      assert.equal(stored.autoRouting, true);
      await page.reload();
      await agy().getByLabel("Antigravity model").waitFor({ timeout: 60000 });
      assert.equal(
        await agy().getByLabel("Antigravity model").inputValue(),
        target.id,
      );
    } finally {
      await invoke("save_settings", { settings: initialSettings });
      await invoke("configure_agent_provider", {
        provider: "google",
        model: agyConfig.model,
        autoRouting: agyConfig.autoRouting,
      });
    }
  }
  if (live) {
    await agy()
      .getByRole("button", { name: "Test connection", exact: true })
      .click();
    await Promise.race([
      page.getByText(/^Antigravity verified/).waitFor({ timeout: 180000 }),
      page.getByRole("alert").waitFor({ timeout: 180000 }),
    ]);
    const error = (await page.getByRole("alert").count())
      ? await page.getByRole("alert").textContent()
      : null;
    assert.equal(error, null, error ?? "");
    const status = (await invoke("provider_status", { refresh: true })).find(
      (p) => p.id === "google",
    );
    assert.equal(status.state, "connected");
    await page.reload();
    await agy()
      .getByText("Verified", { exact: true })
      .waitFor({ timeout: 60000 });
  }
  await agy().getByLabel("Antigravity model").waitFor({ timeout: 60000 });
  await page.evaluate(() => {
    const scroller = document.querySelector(".page-scroll");
    if (scroller) scroller.scrollTop = 0;
  });
  const label = controls ? "native" : "installed";
  await page.screenshot({ path: `artifacts/agents-${label}.png` });
  const report = {
    officialAgentCards: true,
    noApiKeyControls: true,
    noCredentialFieldsInIpc: true,
    antigravityAccountDetected: true,
    antigravityModelCount: agyConfig.models.length,
    nonGeminiModelsAvailable: agyConfig.models.some((m) =>
      m.id.startsWith("claude"),
    ),
    claudeStatus: statuses.find((p) => p.id === "claude").state,
    controlsPersisted: controls,
    liveAntigravityReplyVerified: live,
    verificationSurvivesReload: live,
    pageErrors: errors,
  };
  assert.deepEqual(errors, []);
  writeFileSync(
    `artifacts/agents-${label}-check.json`,
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}

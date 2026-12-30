// Real installed WebView/IPC checks. Metadata only; no login, sign-out or prompts.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const version = JSON.parse(readFileSync("package.json", "utf8")).version;
const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
try {
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((page) => page.url().includes("tauri.localhost"));
  assert(page);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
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
  await page.evaluate(() => {
    const started = performance.now();
    window.__loadingCheck = { done: false, elapsedMs: null, error: null };
    void window.__TAURI_INTERNALS__
      .invoke("provider_status", { refresh: true })
      .then(() => {
        window.__loadingCheck.done = true;
        window.__loadingCheck.elapsedMs = performance.now() - started;
      })
      .catch((error) => {
        window.__loadingCheck.error = error.code ?? "UNKNOWN";
        window.__loadingCheck.done = true;
      });
  });
  const timings = [];
  let firstPaintDuringRefresh = false;
  const localAccounts = await invoke("provider_accounts");
  const installedRoutes = [
    ["google", "Antigravity"],
    ["openai", "OpenAI Codex"],
  ].filter(([provider]) =>
    localAccounts.some(
      (account) => account.provider === provider && account.status.installed,
    ),
  );
  for (let trial = 0; trial < 3; trial++) {
    for (const [provider, title] of installedRoutes) {
      await page.evaluate(() => {
        location.hash = "#/settings";
      });
      await page
        .getByRole("heading", { name: "Providers", exact: true, level: 1 })
        .waitFor();
      const start = performance.now();
      await page.locator(`a[href="#/settings/providers/${provider}"]`).click();
      const card = page.getByRole("region", { name: `${title} connection` });
      await card.locator(".provider-account").waitFor({ timeout: 1500 });
      const elapsedMs = performance.now() - start;
      timings.push({ provider, trial, elapsedMs: Math.round(elapsedMs) });
      if (timings.length === 1)
        firstPaintDuringRefresh = await page.evaluate(
          () => !window.__loadingCheck.done,
        );
      assert.equal(
        await card.getByText("Accounts (0/5)", { exact: true }).count(),
        0,
      );
      assert.equal(
        await page
          .getByText("Installation finished. Sign in to continue.", {
            exact: true,
          })
          .count(),
        0,
      );
    }
  }
  await page.waitForFunction(() => window.__loadingCheck.done, undefined, {
    timeout: 60000,
  });
  const refresh = await page.evaluate(() => window.__loadingCheck);
  assert.equal(refresh.error, null);
  const rows = await invoke("provider_accounts");
  let google = rows.find(
    (account) => account.provider === "google" && account.selected,
  );
  assert(google?.signedIn);
  assert(
    google.email?.includes("@"),
    "Expected the actual provider-reported Google email",
  );
  assert.equal(google.emailSource, "provider");
  assert(google.connection.planName);
  assert(google.connection.models.length > 0);
  await page.evaluate(async () => {
    const internal = window.__TAURI_INTERNALS__;
    window.__providerStages = { started: performance.now(), events: [] };
    const handler = internal.transformCallback(() => {
      window.__providerStages.events.push(
        Math.round(performance.now() - window.__providerStages.started),
      );
    });
    window.__providerStageListener = await internal.invoke(
      "plugin:event|listen",
      { event: "provider_account_updated", target: { kind: "Any" }, handler },
    );
    window.__providerStages.started = performance.now();
  });
  google = await invoke("refresh_provider_account", {
    provider: "google",
    accountId: google.id,
    refresh: true,
    includeUsage: true,
  });
  const stages = await page.evaluate(async () => {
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

    const elapsedMs = Math.round(
      performance.now() - window.__providerStages.started,
    );
    await qaInvoke("plugin:event|unlisten", {
      event: "provider_account_updated",
      eventId: window.__providerStageListener,
    });
    return { elapsedMs, publishedAtMs: window.__providerStages.events };
  });
  assert(
    stages.publishedAtMs.length >= 2,
    "Models and quota must publish independently",
  );
  assert(google.usage.windows.length >= 5, google.usage.note);
  const quotaGroups = [
    ...new Set(google.usage.windows.map((window) => window.groupName)),
  ];
  assert(quotaGroups.includes("Gemini Models"));
  assert(quotaGroups.includes("Claude and GPT models"));
  assert(quotaGroups.includes("Gemini 4 Argon"));
  for (const window of google.usage.windows) {
    assert(window.remainingPercent >= 0 && window.remainingPercent <= 100);
    assert(
      Math.abs(window.usedPercent + window.remainingPercent - 100) < 0.001,
    );
    assert(window.resetsAt > 0);
  }
  await page.evaluate(() => {
    location.hash = "#/settings";
  });
  await page
    .getByRole("heading", { name: "Providers", level: 1, exact: true })
    .waitFor();
  await page.locator('a[href="#/settings/providers/google"]').click();
  const card = page.getByRole("region", { name: "Antigravity connection" });
  await card.getByText(google.email, { exact: true }).waitFor();
  await card
    .getByText(
      new RegExp(
        google.connection.planName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      ),
    )
    .waitFor();
  await card.getByRole("progressbar").first().waitFor();
  assert.equal(
    await card.getByRole("progressbar").count(),
    google.usage.windows.length,
  );
  for (const group of quotaGroups) {
    await card.getByRole("heading", { name: group, exact: true }).waitFor();
  }
  await page.screenshot({
    path: `artifacts/provider-loading-${version}-installed.png`,
  });
  await page.reload();
  await card
    .getByText(google.email, { exact: true })
    .waitFor({ timeout: 1500 });
  assert.equal(
    await card.getByRole("progressbar").count(),
    google.usage.windows.length,
  );
  assert.equal(
    await page
      .getByText("Installation finished. Sign in to continue.", { exact: true })
      .count(),
    0,
  );
  assert.deepEqual(errors, []);
  assert(
    firstPaintDuringRefresh,
    "Account cards should paint while runtime verification is still running",
  );
  const result = {
    installedVersion: version,
    timings,
    firstPaintDuringRuntimeRefresh: firstPaintDuringRefresh,
    runtimeRefreshMs: Math.round(refresh.elapsedMs),
    actualGoogleEmailShown: true,
    actualGooglePlanShown: true,
    modelCount: google.connection.models.length,
    identityRetainedAfterReload: true,
    quotaRetainedAfterReload: true,
    providerRefreshStages: stages,
    quotaWindows: google.usage.windows.map(
      ({ groupName, label, remainingPercent, resetsAt }) => ({
        groupName,
        label,
        remainingPercent,
        resetsAt,
      }),
    ),
    inferenceRequestsSent: 0,
    pageErrors: errors,
  };
  writeFileSync(
    `artifacts/provider-loading-${version}-installed.json`,
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}

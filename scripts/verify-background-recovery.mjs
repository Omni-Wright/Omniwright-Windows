// Real release WebView2 and a controlled local ACP fixture. No model requests.
import { chromium } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
async function connect() {
  for (let i = 0; i < 60; i++) {
    try {
      const browser = await chromium.connectOverCDP("http://127.0.0.1:9226");
      const page = browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => /tauri\.localhost/.test(p.url()));
      if (page) return { browser, page };
      await browser.close();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The native window did not reappear");
}
let { browser, page } = await connect();
try {
  await page.locator(".app-shell").waitFor();
  const info = await page.evaluate(async () => {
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
    return qaInvoke("data_info");
  });
  assert.match(info.path, /profiles[\\/]benchmark[\\/]/i);
  const settings = await page.evaluate(async () => {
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
    return qaInvoke("get_settings");
  });
  await page.evaluate(async (settings) => {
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
    return qaInvoke("save_settings", {
      settings: { ...settings, windowWarmMinutes: 0 },
    });
  }, settings);
  const previousSelection = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("prompt-router-desktop-ui") || "{}").state
        ?.selected,
  );
  await page.getByLabel("New conversation", { exact: true }).click();
  await page.waitForFunction(
    (previous) =>
      JSON.parse(localStorage.getItem("prompt-router-desktop-ui") || "{}").state
        ?.selected !== previous,
    previousSelection,
  );
  await page
    .getByRole("heading", { name: "New conversation", exact: true })
    .waitFor();
  await page.getByLabel("Routing mode").selectOption("acp");
  await page
    .getByLabel("Message", { exact: true })
    .fill("background-recovery at 100 tok/s; controlled local test only");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page
    .getByRole("button", { name: "Confirm & send to Local ACP agent" })
    .click();
  await page.getByRole("button", { name: "Allow once", exact: true }).click();
  await page.locator(".markdown .code-line").first().waitFor();
  const active = await page.evaluate(async () => {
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
    return qaInvoke("active_chats");
  });
  assert.equal(active.length, 1);
  const job = active[0];
  await page
    .evaluate(async () => {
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
      return qaInvoke("hide_window");
    })
    .catch(() => {});
  await page.waitForTimeout(2500);
  assert.equal(
    page.isClosed(),
    false,
    "Active work must keep its WebView alive",
  );
  const hidden = await page.evaluate(async () => {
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
    return qaInvoke("window_state");
  });
  assert.equal(hidden.visible, false);
  assert.equal(hidden.windowCount, 1);
  await page.evaluate(async () => {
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
    return qaInvoke("show_window");
  });
  await page
    .getByRole("button", { name: "Stop generation", exact: true })
    .waitFor();
  const length = await page
    .locator(".markdown")
    .last()
    .evaluate((element) => element.textContent.length);
  await page.waitForFunction(
    (initial) =>
      (document.querySelector(".markdown")?.textContent.length || 0) >
      initial + 100,
    length,
    { timeout: 8000 },
  );
  await page
    .getByRole("button", { name: "Stop generation", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Stop generation", exact: true })
    .waitFor({ state: "hidden" });
  const detail = await page.evaluate(async (id) => {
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
    return qaInvoke("get_conversation", { id });
  }, job.conversationId);
  assert.equal(detail.messages.at(-1).status, "cancelled");
  assert(detail.messages.at(-1).content.length > 0);
  const db = new DatabaseSync(info.path, { readOnly: true });
  let calls;
  try {
    calls = db
      .prepare("SELECT COUNT(*) AS n FROM execution_logs WHERE message_id=?")
      .get(detail.messages.at(-1).id).n;
  } finally {
    db.close();
  }
  assert.equal(calls, 1, "Reopening must not rerun the agent");
  await page.evaluate(async (settings) => {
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
    return qaInvoke("save_settings", { settings });
  }, settings);
  await page.screenshot({ path: "artifacts/background-recovered.png" });
  const result = {
    nativeRelease: true,
    windowRetainedDuringStream: true,
    owningSubscriberRetained: true,
    subsequentBlocksReceived: true,
    stopAfterReopen: true,
    partialAnswerRetained: true,
    providerExecutions: calls,
    inferenceRequests: 0,
  };
  writeFileSync(
    "artifacts/background-recovery.json",
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser.close().catch(() => {});
}

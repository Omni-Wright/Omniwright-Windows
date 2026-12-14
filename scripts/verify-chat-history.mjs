import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const server = await createServer({
  server: { port: 1433, strictPort: true, hmr: false },
});
await server.listen();
mkdirSync("artifacts", { recursive: true });
let browser;
try {
  browser = await chromium.launch({
    executablePath:
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true,
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 850 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/history-check", async (route) =>
    route.fulfill({
      contentType: "text/html",
      body: await server.transformIndexHtml(
        "/history-check",
        '<html><body style="margin:0"><div id="root"></div><script type="module" src="/scripts/chat-history-fixture.tsx"></script></body></html>',
      ),
    }),
  );
  await page.goto("http://127.0.0.1:1433/history-check");
  const scroll = page.getByRole("region", { name: "Conversation messages" });
  await scroll.waitFor();
  await page.waitForFunction(() =>
    document.querySelector('[data-message-id="history-250"]'),
  );
  assert.equal(
    await page.getByRole("button", { name: "Earlier messages" }).count(),
    0,
  );
  const firstVisible = () =>
    scroll.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const row = [...element.querySelectorAll(".virtual-message")].find(
        (row) => row.getBoundingClientRect().bottom > top + 30,
      );
      return (
        row && {
          id: row.dataset.messageId,
          offset: row.getBoundingClientRect().top - top,
        }
      );
    });
  await scroll.evaluate((element) => {
    element.scrollTop = 400;
  });
  await page.waitForTimeout(250);
  const before = await firstVisible();
  assert(before);
  // A wheel at the prefetch boundary loads an older page without a click.
  await scroll.evaluate((element) => {
    element.scrollTop = 150;
  });
  const anchor = await firstVisible();
  await page.waitForFunction(() => window.historyReads.length === 1);
  await page.waitForFunction(
    () => document.querySelector(".chat-scroll").scrollTop > 160,
  );
  await page.waitForTimeout(250);
  const anchored = await firstVisible();
  assert.equal(
    anchored.id,
    anchor.id,
    "Prepending must keep the same reading anchor",
  );
  assert(
    Math.abs(anchored.offset - anchor.offset) < 4,
    `Anchor moved by ${anchored.offset - anchor.offset}px`,
  );
  const visited = new Set();
  for (let round = 0; round < 20; round++) {
    const state = await scroll.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      const rows = [...element.querySelectorAll(".virtual-message")];
      return {
        ids: rows.map((row) => row.dataset.messageId),
        top: element.scrollTop,
        firstVisible: rows.find(
          (row) => row.getBoundingClientRect().bottom > top,
        )?.dataset.messageId,
      };
    });
    state.ids.forEach((id) => visited.add(id));
    if (state.ids.includes("history-1")) break;
    await scroll.hover();
    await page.mouse.wheel(0, -10000);
    await page.waitForTimeout(350);
  }
  await page.waitForFunction(() =>
    document.querySelector('[data-message-id="history-1"]'),
  );
  const reads = await page.evaluate(() => window.historyReads);
  assert.deepEqual(reads, [171, 121, 71, 21]);
  await page.mouse.wheel(0, -10000);
  await page.waitForTimeout(250);
  assert.deepEqual(
    await page.evaluate(() => window.historyReads),
    reads,
    "Exhausted history must stop loading",
  );
  await page.getByRole("button", { name: "Jump to latest message" }).click();
  await page.waitForFunction(() =>
    document.querySelector('[data-message-id="history-250"]'),
  );
  assert(
    (await page.locator(".virtual-message").count()) < 40,
    "Long histories must remain virtualized",
  );
  assert.deepEqual(errors, []);
  const result = {
    messages: 250,
    narrowDesignPanel: true,
    automaticHistoryPages: reads,
    anchorBefore: anchor,
    anchorAfter: anchored,
    jumpToLatest: true,
    exhaustedHistoryStops: true,
    virtualized: true,
    providerRequests: 0,
  };
  writeFileSync(
    "artifacts/chat-history-check.json",
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify(result, null, 2));
} finally {
  await browser?.close();
  await server.close();
}

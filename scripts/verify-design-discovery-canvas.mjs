// Replays saved live-provider responses through the real editor; only IPC/persistence is synthetic.
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const report = JSON.parse(
  readFileSync(
    process.argv[2] ?? "artifacts/design-discovery-live.json",
    "utf8",
  ),
);
assert(report.liveProvider && report.results.every((result) => result.passed));
const server = await createServer({
  cacheDir: "node_modules/.vite-discovery-canvas",
  server: { port: 1449, strictPort: true, hmr: false },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    executablePath:
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({
    viewport: { width: 1800, height: 1000 },
    reducedMotion: "reduce",
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    if (window.top !== window && /^https?:$/.test(location.protocol))
      history.replaceState(null, "", location.pathname + "?webgl");
  });
  await page.route("**/discovery-replay", async (route) =>
    route.fulfill({
      contentType: "text/html",
      body: await server.transformIndexHtml(
        "/discovery-replay",
        '<html><body><script type="module" src="/scripts/design-studio-fixture.tsx"></script></body></html>',
      ),
    }),
  );
  await page.goto("http://127.0.0.1:1449/discovery-replay", {
    waitUntil: "domcontentloaded",
    timeout: 90_000,
  });
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.getByLabel("Project name").fill("Live product discovery replay");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector("iframe")?.dataset.projectReady,
    null,
    { timeout: 180_000 },
  );
  const frame = page.frameLocator('iframe[title="Design Studio editor"]');
  const engine = (method, params = {}) =>
    frame
      .locator("canvas")
      .evaluate(
        (_, { method, params }) => window.studio.request(method, params),
        { method, params },
      );
  const results = [];
  for (const result of report.results.filter(
    (result) => result.commandSchemaVerified,
  )) {
    const response = result.turns.at(-1).response;
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .fill(`Replay controlled live response: ${result.name}`);
    await page
      .getByRole("button", { name: "Send message", exact: true })
      .click();
    await page.waitForFunction(
      (name) =>
        window.lastChatInput?.content ===
        `Replay controlled live response: ${name}`,
      result.name,
    );
    const before = await page.evaluate(() => window.savedProject.revision);
    await page.evaluate(
      (content) => window.finishStudioText(content),
      response,
    );
    await page
      .waitForFunction(
        (revision) => window.savedProject.revision > revision,
        before,
        { timeout: 20_000 },
      )
      .catch(async (error) => {
        await page.screenshot({
          path: "artifacts/discovery-replay-failure.png",
        });
        console.error((await page.locator("body").innerText()).slice(-6000));
        throw error;
      });
    const document = await engine("document.inspect", { depth: 8 });
    const layers =
      document.pages.find((page) => page.id === document.currentPage)
        .children ?? [];
    writeFileSync(
      "artifacts/design-discovery-replay-document.json",
      JSON.stringify(document, null, 2),
    );
    if (result.name !== "Simple graphic") {
      const frames = layers.filter((node) => node.type === "FRAME");
      const blocks = [...response.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)];
      const planned = JSON.parse(blocks.at(-1)?.[1] ?? response).designBrief
        .screens;
      assert.equal(
        frames.length,
        planned.length,
        `${result.name}: editable screens match the agreed plan`,
      );
      if (result.name === "Specified mobile flow")
        assert.equal(frames.length, 4);
      assert(
        frames.every((frame) => frame.width === 390 && frame.height === 844),
        "actual frame dimensions follow the confirmed mobile viewport",
      );
      results.push({
        name: result.name,
        screens: frames.map(({ name, width, height }) => ({
          name,
          width,
          height,
        })),
        oneUndo: true,
      });
      // The engine's transient agent outlines linger for eight seconds after a batch.
      await page.waitForTimeout(8500);
      await page.screenshot({
        path: `artifacts/discovery-${result.name === "Vague food tracker" ? "after-questions" : "specified"}.png`,
      });
    } else {
      assert(
        layers.some(
          (node) =>
            node.type === "ELLIPSE" &&
            node.width === 120 &&
            node.height === 120,
        ),
      );
      results.push({ name: result.name, editableCircle: true, oneUndo: true });
    }
    await engine("engine.execute", { command: "edit.undo" });
    const undone = await engine("document.inspect");
    assert.equal(
      undone.pages.find((page) => page.id === undone.currentPage).children
        ?.length ?? 0,
      0,
    );
  }
  assert.equal(
    results.length,
    report.results.filter((result) => result.commandSchemaVerified).length,
  );
  assert.deepEqual(errors, []);
  writeFileSync(
    "artifacts/design-discovery-canvas.json",
    JSON.stringify(
      {
        source: "actual live-provider response replay",
        syntheticIPC: true,
        realEditor: true,
        realProjectWrites: false,
        results,
      },
      null,
      2,
    ),
  );
  console.log(
    "Verified live responses in the actual editor: agreed mobile screen flows, an editable circle, and atomic undo.",
  );
} finally {
  await browser?.close();
  await server.close();
}

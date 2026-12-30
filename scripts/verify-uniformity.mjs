import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { installLayoutFixture } from "./chat-layout-fixture.mjs";

// Real product UI with synthetic IPC; these checks do not exercise live providers.
const output = "artifacts/uniformity-review";
mkdirSync(output, { recursive: true });
const server = await createServer({
  cacheDir: "node_modules/.vite-uniformity",
  server: { host: "127.0.0.1", port: 1441, strictPort: true, hmr: false },
});
await server.listen();
let browser;
const results = [],
  errors = [];
try {
  browser = await chromium.launch({
    executablePath:
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    headless: true,
  });
  for (const theme of ["dark", "light"]) {
    const page = await browser.newPage({
      viewport: { width: 1454, height: 841 },
    });
    page.setDefaultTimeout(15000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(installLayoutFixture);
    await page.addInitScript((theme) => {
      localStorage.setItem(
        "prompt-router-desktop-ui",
        JSON.stringify({
          state: { selected: null, mode: "auto", theme },
          version: 0,
        }),
      );
    }, theme);
    await page.goto("http://127.0.0.1:1441/#/", {
      waitUntil: "domcontentloaded",
      timeout: 90000,
    });
    await page.locator(".workspace-rail .rail-home").waitFor();
    const navigate = async (route) => {
      if (route === "/") {
        if (!(await page.locator(".rail-home").getAttribute("aria-current")))
          await page.locator(".rail-home").click();
      } else if (route === "/settings/theme") {
        await page.locator(".rail-settings").click();
        const themeLink = page.locator(
          '.settings-sidebar-nav a[href="#/settings/theme"]',
        );
        if (!(await themeLink.isVisible()))
          await page
            .getByRole("button", { name: "Open navigation", exact: true })
            .click();
        await themeLink.click();
      } else await page.locator(`.workspace-rail a[href="#${route}"]`).click();
      await page.waitForFunction(
        (route) => location.hash === `#${route}`,
        route,
      );
      await page
        .locator(".main-shell")
        .evaluate(
          (el) =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
    };
    let expectedRail;
    for (const width of [1454, 1100, 760, 480]) {
      await page.setViewportSize({ width, height: 841 });
      expectedRail = null;
      let chatComposer;
      for (const route of [
        "/",
        "/code",
        "/uiux",
        "/images",
        "/video",
        "/settings",
        "/settings/theme",
      ]) {
        await navigate(route);
        const metrics = await page.evaluate(() => {
          const box = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect(),
              s = getComputedStyle(el);
            return {
              x: r.x,
              y: r.y,
              width: r.width,
              height: r.height,
              font: s.fontFamily,
              background: s.backgroundColor,
              radius: s.borderRadius,
              display: s.display,
            };
          };
          const app = document.querySelector(".app-shell"),
            styles = getComputedStyle(app);
          const prefix =
            location.hash === "#/"
              ? ".chat-surface"
              : ".code-workspace.agent-view";
          return {
            route: location.hash,
            width: innerWidth,
            background: styles.backgroundColor,
            font: styles.fontFamily,
            accent: styles.getPropertyValue("--pr-accent").trim(),
            overflow: document.documentElement.scrollWidth > innerWidth,
            rail: box(document.querySelector(".workspace-rail")),
            navigation: [
              ...document.querySelectorAll(
                ".workspace-rail .rail-control:not(.mobile-menu)",
              ),
            ].map(box),
            composer: ["#/", "#/code"].includes(location.hash)
              ? box(document.querySelector(`${prefix} .composer`))
              : null,
            header: ["#/", "#/code"].includes(location.hash)
              ? box(document.querySelector(`${prefix} .chat-toolbar`))
              : null,
            sidebar: box(document.querySelector(".sidebar")),
          };
        });
        assert.equal(
          metrics.overflow,
          false,
          `${theme}/${width}/${route} overflow`,
        );
        assert.equal(
          metrics.background,
          theme === "dark" ? "rgb(18, 15, 14)" : "rgb(253, 252, 250)",
        );
        assert.equal(metrics.accent, theme === "dark" ? "#da7c47" : "#b35017");
        assert.equal(metrics.rail.width, 44);
        assert.equal(metrics.rail.height, 841);
        const permanent = metrics.navigation.map(({ x, y, width, height }) => ({
          x,
          y,
          width,
          height,
        }));
        if (expectedRail)
          assert.deepEqual(
            permanent,
            expectedRail,
            `${route} moved navigation`,
          );
        else expectedRail = permanent;
        if (metrics.composer) {
          assert.equal(metrics.composer.radius, "12px");
          assert.equal(metrics.header.height, 44);
          assert.ok(metrics.composer.y > 650, "composer stays near bottom");
          assert.ok(
            metrics.composer.x + metrics.composer.width <= width,
            "composer fits viewport",
          );
          if (route === "/") chatComposer = metrics.composer;
          else {
            assert.equal(metrics.composer.height, chatComposer.height);
            assert.equal(metrics.composer.font, chatComposer.font);
            assert.equal(metrics.composer.background, chatComposer.background);
          }
        }
        if (metrics.sidebar && width >= 1000)
          assert.equal(metrics.sidebar.width, 292);
        if (width === 1454 || width === 480)
          await page.screenshot({
            path: `${output}/${theme}-${width}-${route.replaceAll("/", "") || "chat"}.png`,
          });
        results.push({ theme, ...metrics });
      }
    }
    await page.setViewportSize({ width: 1454, height: 841 });
    await navigate("/");
    await page
      .locator('.chat-surface textarea[aria-label="Message"]')
      .fill("Preserve the chat draft");
    await navigate("/code");
    await page
      .locator('.task-conversation textarea[aria-label="Message"]')
      .fill("Preserve the code draft");
    const railBefore = await page.locator(".workspace-rail").boundingBox();
    await page
      .getByRole("button", { name: "Hide task list", exact: true })
      .click();
    assert.deepEqual(
      await page.locator(".workspace-rail").boundingBox(),
      railBefore,
    );
    await page
      .getByRole("button", { name: "Toggle sessions", exact: true })
      .click();
    await navigate("/uiux");
    await navigate("/");
    assert.equal(
      await page
        .locator('.chat-surface textarea[aria-label="Message"]')
        .inputValue(),
      "Preserve the chat draft",
    );
    await navigate("/code");
    assert.equal(
      await page
        .locator('.task-conversation textarea[aria-label="Message"]')
        .inputValue(),
      "Preserve the code draft",
    );
    await page.close();
  }
  assert.deepEqual(errors, []);
  writeFileSync(`${output}/results.json`, JSON.stringify(results, null, 2));
  console.log(
    `Passed ${results.length} cross-workspace appearance checks, navigation stability, sidebar collapse and draft continuity.`,
  );
} finally {
  await browser?.close();
  await server.close();
}

import { signInForNativeCheck } from "./qa-account.mjs";
import { chromium, expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
mkdirSync("artifacts/system-repair", { recursive: true });
const browser = await chromium.connectOverCDP(
  process.env.OMNIWRIGHT_QA_CDP || "http://127.0.0.1:9226",
);
const result = { cases: [], errors: [], failures: [] };
try {
  const page = browser
    .contexts()
    .flatMap((c) => c.pages())
    .find((p) => p.url().includes(":1420"));
  assert(page, "Open the native QA app with CDP on port 9226.");
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(90000);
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
  assert.match(
    (await invoke("data_info")).path,
    /profiles[\\/](?:system-e2e-|code-parity-e2e-)/,
  );
  page.on("pageerror", (e) => result.errors.push(e.message));
  await signInForNativeCheck(page);
  const settings = await invoke("get_settings");
  await invoke("save_settings", {
    settings: { ...settings, onboardingComplete: true },
  });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto("http://127.0.0.1:1420/#/", {
    waitUntil: "domcontentloaded",
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  const rail = page.getByRole("navigation", { name: "Workspace", exact: true });
  const click = async (name) =>
    name === "Chat"
      ? rail.locator(".rail-home").click()
      : rail.getByRole("link", { name, exact: true }).click();
  const record = async (name, extra = {}) => {
    const state = await page.evaluate(() => {
      const info = (selector) =>
        [...document.querySelectorAll(selector)]
          .filter(
            (e) =>
              e.getBoundingClientRect().width > 0 &&
              e.getBoundingClientRect().height > 0,
          )
          .map((e) => ({
            class: e.className,
            box: e.getBoundingClientRect().toJSON(),
            display: getComputedStyle(e).display,
            position: getComputedStyle(e).position,
          }));
      return {
        hash: location.hash,
        width: innerWidth,
        overflow: document.documentElement.scrollWidth - innerWidth,
        text: document.body.innerText.slice(-700),
        main: info(".main-shell"),
        surfaces: info(".chat-surface,.task-surface,.design-surface"),
        task: info(".workspace-agent"),
        editor: info(".task-stage"),
        navigator: info(".workspace-project-nav"),
        sidebar: info(".sidebar"),
      };
    });
    result.cases.push({ name, ...extra, ...state });
    return state;
  };
  for (const destination of [
    "Chat",
    "Code",
    "UI/UX",
    "Images",
    "Video",
    "Settings",
    "Chat",
    "Code",
  ]) {
    await click(destination);
    await expect(page).toHaveURL(
      new RegExp(
        destination === "Chat"
          ? "#/$"
          : `#/${destination.toLowerCase().replace("/", "")}$`,
      ),
    );
    if (destination === "Code")
      await page
        .locator(".code-workspace")
        .waitFor({ state: "attached", timeout: 60000 });
    const state = await record(`route-${destination}`);
    if (destination === "Settings")
      await expect(
        page.getByRole("heading", { name: "Providers", exact: true }),
      ).toBeVisible();
    else
      assert.equal(
        state.surfaces.length,
        1,
        "A workspace destination must show exactly one main surface.",
      );
    await page.screenshot({
      path: `artifacts/system-repair/current-${destination.toLowerCase().replace("/", "")}.png`,
    });
  }
  const files = page.getByRole("button", {
    name: "Toggle project navigation",
    exact: true,
  });
  const toggle = async (button, value) => {
    if (((await button.getAttribute("aria-pressed")) === "true") !== value)
      await button.click();
  };
  for (const width of [1920, 1440, 1280, 1200, 1100, 1000, 900, 800, 760]) {
    await page.setViewportSize({ width, height: 860 });
    for (const nav of [false, true]) {
      await toggle(files, nav);
      const state = await record("layout", { nav });
      const main = state.main[0].box;
      const active = state.task[0]?.box;
      const floatingNav = state.navigator.some(
        (n) => n.position === "absolute",
      );
      const problems = [];
      if (!active || active.width < 300 || active.height < 250)
        problems.push("work surface missing or too small");
      if (state.overflow > 1) problems.push("window horizontal overflow");
      if (floatingNav && active && active.x - main.x > 2)
        problems.push("floating navigation reserves blank space");
      const toolbar = await page
        .locator(".code-workspace .chat-toolbar")
        .boundingBox();
      if (floatingNav && toolbar) {
        const panel = state.navigator[0].box;
        const headerBottom = toolbar.y + toolbar.height;
        if (panel.y < headerBottom - 2 || panel.y > headerBottom + 16)
          problems.push("floating navigation is misaligned with the toolbar");
        if (panel.bottom > main.bottom + 1 || panel.right > main.right + 1)
          problems.push("floating navigation extends outside the workspace");
      }
      if (active?.right > width + 1)
        problems.push("work surface extends outside window");
      const covered = await page
        .locator(".code-workspace .chat-toolbar")
        .evaluate((header) =>
          [...header.querySelectorAll("button, summary")]
            .filter((element) => {
              const box = element.getBoundingClientRect();
              if (!element.checkVisibility()) return false;
              if (!box.width || !box.height || element.disabled) return false;
              return !element.contains(
                document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2,
                ),
              );
            })
            .map(
              (element) =>
                element.getAttribute("aria-label") ||
                element.textContent.trim(),
            ),
        );
      if (covered.length)
        problems.push(`header controls covered: ${covered.join(", ")}`);
      if (problems.length) {
        result.failures.push({
          width,
          nav,
          problems,
          active,
          main,
        });
        await page.screenshot({
          path: `artifacts/system-repair/broken-${width}-${nav}.png`,
        });
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  const codeDraft = page.locator(
    '.code-workspace textarea[aria-label="Message"]',
  );
  await codeDraft.fill(
    "Preserve this task draft through Settings and browser history",
  );
  await click("Settings");
  for (const [section, heading] of [
    ["Theme", "Theme"],
    ["Memory", "Context & memory"],
    ["Preferences", "Preferences"],
    ["Data & backups", "Data & backups"],
    ["Providers", "Providers"],
  ]) {
    await page
      .getByRole("navigation", { name: "Settings sections", exact: true })
      .getByRole("link", { name: section, exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: heading, exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Return to Code", exact: true }),
    ).toBeVisible();
    await record(`settings-${section}`);
  }
  for (const name of ["Light", "Dark", "Same as device"]) {
    await page
      .getByRole("navigation", { name: "Settings sections", exact: true })
      .getByRole("link", { name: "Theme", exact: true })
      .click();
    await page.getByRole("radio", { name, exact: true }).check();
    await expect(page.getByRole("radio", { name, exact: true })).toBeChecked();
  }
  await page.getByRole("link", { name: "Return to Code", exact: true }).click();
  await expect(codeDraft).toHaveValue(
    "Preserve this task draft through Settings and browser history",
  );
  await click("UI/UX");
  await page.goBack({ waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/#\/code$/);
  await expect(codeDraft).toHaveValue(
    "Preserve this task draft through Settings and browser history",
  );
  await page.goForward({ waitUntil: "domcontentloaded" });
  await expect(page).toHaveURL(/#\/uiux$/);
  await click("Code");
  await codeDraft.fill("");
  await click("Chat");
  if (
    (await rail.locator(".rail-home").getAttribute("aria-expanded")) !== "true"
  )
    await rail.locator(".rail-home").click();
  await page
    .locator(".agent-sidebar-header")
    .getByRole("button", { name: "New conversation", exact: true })
    .click();
  await expect(
    page
      .locator(".chat-surface")
      .getByRole("link", { name: "Context & memory", exact: true }),
  ).toBeVisible();
  const collapse = rail.locator(".rail-home");
  if ((await collapse.getAttribute("aria-expanded")) === "true")
    await collapse.click();
  const context = page
    .locator(".chat-surface")
    .getByRole("link", { name: "Context & memory", exact: true });
  if (await context.count()) {
    await context.click();
    const state = await record("collapsed-chat-to-context-settings");
    if (!state.sidebar.length)
      result.failures.push({
        name: "Context settings",
        problems: [
          "settings navigation and Return link hidden after collapsed Chat",
        ],
      });
    await page.screenshot({
      path: "artifacts/system-repair/broken-settings-context.png",
    });
  }
  const project = await invoke("create_design_project", {
    name: `Navigation layout QA ${randomUUID().slice(0, 8)}`,
    description: "Isolated navigation audit",
    kind: "ui-ux",
  });
  await click("Chat");
  await click("UI/UX");
  await page
    .getByRole("button", { name: `Open ${project.name}`, exact: true })
    .first()
    .click();
  await expect(
    page.getByRole("heading", { name: project.name, exact: true }),
  ).toBeVisible();
  for (const width of [1280, 1000, 900, 760]) {
    await page.setViewportSize({ width, height: 860 });
    for (const open of [true, false]) {
      await toggle(
        page.getByRole("button", { name: "Toggle design agent", exact: true }),
        open,
      );
      const state = await page
        .locator(".design-runtime-shell")
        .evaluate((el) => {
          const studio = el.querySelector(".design-studio"),
            editor = el.querySelector(".design-studio-editor");
          return {
            studio: studio.getBoundingClientRect().toJSON(),
            editor: editor.getBoundingClientRect().toJSON(),
            rows: getComputedStyle(studio).gridTemplateRows,
          };
        });
      result.cases.push({ name: "design-layout", width, open, ...state });
      if (!open && Math.abs(state.studio.height - state.editor.height) > 2) {
        result.failures.push({
          name: "Design hidden task",
          width,
          problems: ["empty grid row remains after task panel is hidden"],
          ...state,
        });
        await page.screenshot({
          path: `artifacts/system-repair/broken-design-${width}.png`,
        });
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 860 });
  for (const name of ["Settings", "Chat", "Code", "UI/UX"]) {
    await click(name);
    await record(`design-return-${name.replace("/", "")}`);
  }
  writeFileSync(
    "artifacts/system-repair/navigation-audit.json",
    JSON.stringify(result, null, 2),
  );
  console.log(
    JSON.stringify(
      {
        cases: result.cases.length,
        failures: result.failures,
        errors: result.errors,
      },
      null,
      2,
    ),
  );
  assert.deepEqual(
    result.failures,
    [],
    "Native navigation and layout failures remain.",
  );
  assert.deepEqual(
    result.errors,
    [],
    "Native runtime errors occurred during navigation.",
  );
} finally {
  await browser.close();
}

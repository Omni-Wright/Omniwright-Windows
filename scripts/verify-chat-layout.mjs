import { installLayoutFixture } from "./chat-layout-fixture.mjs";
// Explicit synthetic UI fixtures. No real account, provider requests or inference.
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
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
  { windowsHide: true, stdio: "ignore" },
);
mkdirSync("artifacts", { recursive: true });
let browser, page;
try {
  for (let n = 0; n < 40; n++) {
    try {
      if ((await fetch("http://127.0.0.1:1424")).ok) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  browser = await chromium.launch({
    executablePath:
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true,
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 920 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(installLayoutFixture);
  await page.goto("http://127.0.0.1:1424/");
  const picker = page.getByRole("combobox", { name: "Provider and model" });
  async function openAdvancedPicker() {
    await picker.click();
    await page.getByRole("button", { name: /^Advanced/ }).click();
    await page.getByRole("textbox", { name: "Search models" }).waitFor();
  }
  await picker.waitFor();
  await page.getByRole("heading", { name: "What can I help with?" }).waitFor();
  assert.equal(await page.evaluate(() => window.fixtureConversationReads), 0);
  assert.equal(await page.locator(".conversation-link.selected").count(), 0);
  await page.getByText("Recents", { exact: true }).waitFor();
  const rail = page.getByRole("navigation", { name: "Workspace" });
  const message = page.getByRole("textbox", { name: "Message", exact: true });
  assert.equal(await message.getAttribute("placeholder"), "Ask Anything");
  assert.equal(await picker.textContent(), "Auto");
  assert.equal(await page.locator(".chat-toolbar").isVisible(), false);
  assert.equal(
    await page.getByRole("button", { name: "Send message" }).isVisible(),
    false,
  );
  await page.screenshot({ path: "artifacts/home-expanded-dark.png" });
  const expanded = await page.locator(".composer").boundingBox();
  assert(expanded.height <= 48, "An empty composer should fit on one line");
  await rail.getByRole("button", { name: "Hide sidebar" }).click();
  await rail.getByRole("button", { name: "Show sidebar" }).waitFor();
  assert.equal(await page.locator(".sidebar").isVisible(), false);
  assert.equal(
    await rail.getByRole("link", { name: "Settings" }).isVisible(),
    true,
  );
  const collapsed = await page.locator(".composer").boundingBox();
  assert(collapsed.x < expanded.x && collapsed.y === expanded.y);
  await page.screenshot({ path: "artifacts/home-collapsed-dark.png" });
  await page.keyboard.press("Control+k");
  await page.waitForFunction(
    () =>
      document.activeElement?.getAttribute("aria-label") ===
      "Search conversations",
  );
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Attach files" }).click(),
  ]);
  await chooser.setFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Local fixture notes"),
  });
  await page.waitForFunction(
    () => document.querySelector("textarea")?.value === "Local fixture notes",
  );
  await message.clear();
  await page.setViewportSize({ width: 390, height: 844 });
  await rail.getByRole("button", { name: "Open navigation" }).click();
  await page.getByRole("textbox", { name: "Search conversations" }).waitFor();
  await page.locator(".sidebar .mobile-menu").click();
  await page.locator(".sidebar").waitFor({ state: "hidden" });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.screenshot({ path: "artifacts/home-narrow-dark.png" });
  await page.setViewportSize({ width: 1440, height: 920 });
  await rail.getByRole("link", { name: "Design", exact: true }).click();
  await page
    .getByRole("heading", { name: "Design projects", exact: true })
    .waitFor();
  assert.equal(await page.locator(".sidebar").count(), 0);
  await rail.getByRole("button", { name: "Home", exact: true }).click();
  assert.equal(await page.locator(".sidebar").isVisible(), true);
  await page
    .getByRole("heading", { name: "What can I help with?", exact: true })
    .waitFor();
  // The old stored selection and restore flag are ignored on startup. History
  // remains available when the user explicitly opens a previous conversation.
  await page.getByRole("button", { name: /Previous conversation/ }).click();
  await page.waitForFunction(() => window.fixtureConversationReads > 0);
  await page.screenshot({ path: "artifacts/chat-reference-empty-dark.png" });
  const welcome = await page
      .getByRole("heading", { name: "What can I help with?" })
      .boundingBox(),
    composer = await page.locator(".composer").boundingBox();
  assert(
    composer.y > welcome.y && composer.y < 500,
    "Empty composer should be centered with the welcome",
  );
  assert.equal(
    await rail.getByRole("link", { name: "Code", exact: true }).isVisible(),
    true,
  );
  await openAdvancedPicker();
  for (const provider of ["openai", "claude", "google"]) {
    const logo = page.locator(
      `.model-provider-filters .provider-logo-${provider}`,
    );
    assert.equal(await logo.count(), 1);
    const image = await logo.evaluate((element) => {
      const style = getComputedStyle(element);
      return style.maskImage !== "none"
        ? style.maskImage
        : style.backgroundImage;
    });
    assert(image.includes("/providers/"));
    const url = image.match(/url\(["']?(.*?)["']?\)/)[1];
    assert((await page.request.get(url)).ok());
  }
  await page.getByRole("button", { name: "Antigravity", exact: true }).click();
  await page.getByRole("textbox", { name: "Search models" }).fill("argon");
  assert.equal(await page.getByRole("option").count(), 1);
  await page.getByRole("option").hover();
  await page
    .getByRole("button", { name: "Add Gemini 4 Argon to favorites" })
    .click();
  await page.screenshot({ path: "artifacts/chat-reference-model-picker.png" });
  await page.getByRole("radio", { name: "High", exact: true }).click();
  assert((await picker.textContent()).includes("high"));
  assert(!(await picker.textContent()).includes("(High)"));
  await openAdvancedPicker();
  assert.equal(await page.getByRole("option").count(), 2);
  assert.equal(
    await page
      .getByRole("radio", { name: "High", exact: true })
      .getAttribute("aria-checked"),
    "true",
  );
  await page.getByRole("option", { name: /Gemini 4 Hydrogen/ }).hover();
  assert.equal(await page.getByRole("radio").count(), 4);
  await page.getByRole("radio", { name: "XHigh", exact: true }).waitFor();
  await page.screenshot({
    path: "artifacts/chat-antigravity-grouped-thinking.png",
  });
  await page.keyboard.press("Escape");
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Hi! Help me think through a new idea.");
  await page.getByRole("button", { name: "Send message" }).click();
  await page.getByRole("button", { name: "Stop generation" }).waitFor();
  const request = await page.evaluate(() => window.fixtureLastInput);
  assert.equal(request.modelId, "gemini-4-argon-high");
  assert.equal(request.reasoningEffort, null);
  await page.getByText(/Working for/).waitFor();
  const activity = page.getByRole("button", { name: "Show working chats" });
  await activity.locator(".activity-dot").waitFor();
  await activity.click();
  await page.getByRole("img", { name: "Working" }).waitFor();
  assert.equal(await page.getByText("Recents", { exact: true }).count(), 0);
  await activity.click();
  await page.screenshot({ path: "artifacts/chat-reference-working.png" });
  assert(
    (await page.locator(".composer").boundingBox()).y > 650,
    "Active conversation composer belongs at the bottom",
  );
  await page.evaluate(() => window.finishFixtureReply());
  await page.getByText(/Hello! We can work/).waitFor();
  await page.locator(".routing-details summary").waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Send message" }).waitFor();
  await page.waitForFunction(() => !document.querySelector(".working-label"));
  await page.screenshot({
    path: "artifacts/chat-reference-conversation-dark.png",
  });
  const user = await page
      .locator(".user-message > div:last-child")
      .boundingBox(),
    reply = await page.locator(".assistant-body").boundingBox();
  assert(
    user.x > reply.x + 100,
    "User bubbles should align to the right of the reply column",
  );
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  await page.getByRole("button", { name: "Show sidebar" }).waitFor();
  assert.equal(
    await page
      .getByRole("textbox", { name: "Search conversations" })
      .isVisible(),
    false,
  );
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.setViewportSize({ width: 760, height: 800 });
  await openAdvancedPicker();
  const popup = await page
    .getByRole("dialog", { name: "Choose a model" })
    .boundingBox();
  assert(
    popup.x >= 0 &&
      popup.x + popup.width <= 760 &&
      popup.y >= 0 &&
      popup.y + popup.height <= 800,
  );
  await page.screenshot({ path: "artifacts/chat-reference-picker-760.png" });
  await page.keyboard.press("Escape");
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.setViewportSize({ width: 1440, height: 920 });
  await page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Theme", exact: true })
    .click();
  await page.getByRole("radio", { name: "Light", exact: true }).check();
  await page.getByRole("link", { name: "Back to chats", exact: true }).click();
  await page.screenshot({
    path: "artifacts/chat-reference-conversation-light.png",
  });
  await page
    .getByRole("navigation", { name: "Workspace" })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("link", { name: "Preferences", exact: true })
    .click();
  const instructions = page.getByRole("textbox", {
    name: "Custom instructions",
  });
  await instructions.waitFor();
  assert.equal(await instructions.inputValue(), "Keep answers concise.");
  assert.equal(
    await page
      .getByRole("switch", {
        name: /Restore last conversation|Show routing details/,
      })
      .count(),
    0,
  );
  assert.equal(
    await page.getByRole("spinbutton", { name: "Daily request limit" }).count(),
    0,
  );
  await instructions.fill("Use plain language.");
  await instructions.press("Tab");
  await page.waitForFunction(
    () => window.fixtureSavedSettings?.projectContext === "Use plain language.",
  );
  await page.screenshot({
    path: "artifacts/preferences-custom-instructions.png",
  });
  assert.deepEqual(errors, []);
  const report = {
    centeredEmptyComposer: true,
    bottomConversationComposer: true,
    rightAlignedUserBubbles: true,
    searchableModels: true,
    providerAndAccountSelection: true,
    groupedAntigravityThinking: true,
    antigravityVariantRequestId: request.modelId,
    supportedThinkingLevels: true,
    persistentModelFavorites: true,
    sidebarCollapse: true,
    homeRailAndCompactComposer: true,
    designGalleryDestination: true,
    workspaceFlowsCheckedBy: "verify-workspace.mjs",
    editorFlowsCheckedBy: "verify-design-studio.mjs",
    workingChatFilter: true,
    textFileInsertion: true,
    responsive760px: true,
    responsive390pxHome: true,
    lightAndDark: true,
    freshChatOnStartup: true,
    routingDetailsAlwaysAvailable: true,
    retiredPreferenceControlsRemoved: true,
    customInstructionsSaved: true,
    workingAndStopStates: true,
    controlledFixtures: true,
    realInferenceRequests: 0,
    pageErrors: errors,
  };
  writeFileSync(
    "artifacts/chat-layout-check.json",
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report));
} catch (error) {
  if (page)
    await page
      .screenshot({ path: "artifacts/design-workflow-failure.png" })
      .catch(() => {});
  throw error;
} finally {
  if (browser) await browser.close();
  server.kill();
}

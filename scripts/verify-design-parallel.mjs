// Real bundled editor and application UI, with controlled IPC/provider events or saved live proposals.
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const server = await createServer({
  cacheDir: "node_modules/.vite-design-parallel",
  server: { port: 1452, strictPort: true, hmr: false },
});
await server.listen();
let browser, page;
const errors = [];
mkdirSync("artifacts/design-parallel", { recursive: true });
try {
  browser = await chromium.launch({
    executablePath:
      process.platform === "win32" && !process.env.OMNIWRIGHT_CI_CHROMIUM
        ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
        : undefined,
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({
    viewport: { width: 1800, height: 1100 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(() => {
    if (window.top !== window && /^https?:$/.test(location.protocol))
      history.replaceState(null, "", location.pathname + "?webgl");
  });
  await page.route("**/parallel-check", async (route) =>
    route.fulfill({
      contentType: "text/html",
      body: await server.transformIndexHtml(
        "/parallel-check",
        '<html><body><script type="module" src="/scripts/design-studio-fixture.tsx"></script></body></html>',
      ),
    }),
  );
  await page.goto("http://127.0.0.1:1452/parallel-check", {
    timeout: 90000,
    waitUntil: "domcontentloaded",
  });
  await page
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.getByLabel("Project name").fill("Parallel design verification");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create project", exact: true })
    .click();
  await page.waitForFunction(
    () => document.querySelector("iframe")?.dataset.projectReady,
    null,
    { timeout: 180000 },
  );
  const engine = (method, params = {}) =>
    page
      .frameLocator('iframe[title="Design Studio editor"]')
      .locator("canvas")
      .evaluate((_, args) => window.studio.request(args.method, args.params), {
        method,
        params,
      });
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(
      "Design a detailed UX mobile app to log food. Create three linked screens with an empty and error state, a blue brand and parallel screen designers.",
    );
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.waitForFunction(() => window.lastChatInput);
  let plan, proposals, foundation, verifiedFlowRevision;
  if (process.argv[2]) {
    const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const turn = report.results[0].turns.at(-1);
    proposals = turn.proposals.filter(
      (m) =>
        m.content?.includes('"designStage":"screen"') &&
        m.status === "complete",
    );
    foundation = turn.proposals.find((m) =>
      m.content?.includes('"designStage":"foundation"'),
    );
    assert(
      foundation && proposals.length,
      "live report must contain a foundation and completed worker proposals",
    );
    plan = JSON.parse(
      [...foundation.content.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].at(
        -1,
      )[1],
    ).designBrief;
  } else {
    plan = await page.evaluate(() => ({
      ...window.designPlanFixture,
      scope: { value: "Three screens and two recovery states", source: { quote: "three linked screens" } },
      states: [
        { name: "Log food empty", screen: "Log food", trigger: "No food found", behavior: "Return to search" },
        { name: "Log food error", screen: "Log food", trigger: "Search failed", behavior: "Retry search" },
      ],
      flows: [
        { name: "Log a meal", steps: ["Today", "Log food", "Trends"] },
        { name: "No results", steps: ["Log food", "Log food empty", "Log food"] },
        { name: "Retry search", steps: ["Log food", "Log food error", "Log food"] },
      ],
      screens: ["Today", "Log food", "Trends"].map((name) => ({
        name,
        purpose: "Controlled parallel frame",
      })),
    }));
    foundation = {
      content: JSON.stringify({
        designStage: "foundation",
        designBrief: plan,
        commands: [],
        continueDesign: true,
      }),
    };
    proposals = [...plan.screens, ...plan.states].map((screen, i) => ({
      id: `parallel-${i}`,
      role: "assistant",
      status: "complete",
      content: JSON.stringify({
        designStage: "screen",
        assignedFrame: screen.name,
        designBrief: plan,
        commands: [
          {
            command: "frame.create",
            as: "screen",
            params: {
              name: screen.name,
              x: i * 530,
              y: 0,
              width: plan.viewport.width,
              height: plan.viewport.height,
              props: { fill: plan.designSystem.colors.background },
            },
          },
          {
            command: "instance.create",
            params: {
              component: "Primary button",
              x: 24,
              y: 144,
              parent: { $ref: "screen" },
            },
          },
          {
            command: "text.create",
            params: {
              parent: { $ref: "screen" },
              name: "Screen heading",
              text: screen.name,
              x: 24,
              y: 48,
              width: 330,
              props: {
                fontFamily: "Inter",
                fontSize: 32,
                fill: plan.designSystem.colors.text,
              },
            },
          },
        ],
      }),
    }));
  }
  await page.evaluate(
    (content) => window.finishStudioText(content, "complete", false),
    foundation.content,
  );
  await page.waitForFunction(
    () => window.savedProject?.document.designPlan,
    null,
    { timeout: 30000 },
  );
  const foundationRevision = await page.evaluate(
    () => window.savedProject.revision,
  );
  let doc = await engine("document.inspect", { depth: 3, allPages: true });
  assert(
    doc.pages.some((p) =>
      p.children?.some((n) => n.name === "Product design system"),
    ),
    "visible editable palette board precedes screens",
  );
  await page.screenshot({ path: "artifacts/design-parallel/foundation.png" });
  const foundationBoard = doc.pages
    .flatMap((p) => p.children ?? [])
    .find((n) => n.name === "Product design system");
  assert.equal(
    foundationBoard.children.filter((n) => n.type === "COMPONENT").length,
    3,
    "The design board supplies three native masters",
  );
  await page.evaluate((items) => {
    for (const item of items)
      window.designWorkerEvent({
        jobId: item.id,
        messageId: item.id,
        frame: JSON.parse(
          item.content.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ??
            item.content,
        ).assignedFrame,
        status: "queued",
      });
    window.designWorkerEvent({ jobId: "group", status: "started" });
    for (const item of items.slice(0, 3))
      window.designWorkerEvent({
        jobId: item.id,
        status: "designing",
        characters: 120,
      });
  }, proposals);
  await page.getByRole("region", { name: "Parallel design agents" }).waitFor();
  assert(
    await page.getByText("Designing in parallel", { exact: true }).count(),
  );
  await page.screenshot({
    path: "artifacts/design-parallel/agents-working.png",
  });
  await engine("engine.execute", {
    command: "text.create",
    params: {
      name: "Manual note preserved",
      text: "My manual note",
      x: -1280,
      y: 900,
      props: { fontSize: 24 },
    },
  });
  const buttonMaster = foundationBoard.children.find(
    (node) => node.type === "COMPONENT",
  );
  assert(buttonMaster);
  const manualMasterDetail = "Reviewed focus marker";
  // Deliver worker saves out of launch order while editing the shared master.
  const order = [proposals.at(-1), ...proposals.slice(0, -1)];
  for (const [index, message] of order.entries()) {
    await page.evaluate(
      (message) =>
        window.designWorkerEvent({
          jobId: message.id,
          messageId: message.id,
          status: "complete",
          message,
        }),
      message,
    );
    if (index === 0 && !process.argv[2]) {
      await page.waitForFunction(() =>
        document.querySelector('.design-worker-row[data-status="saved"]'),
      );
      // Keep the catalog name used by the other workers while editing the shared master.
      await engine("engine.execute", {
        command: "node.create",
        params: {
          type: "rectangle", name: manualMasterDetail, parent: buttonMaster.id,
          x: 4, y: 4, width: 10, height: 10,
        },
      });
    }
  }
  await page.evaluate(
    (message) =>
      window.designWorkerEvent({
        jobId: message.id,
        messageId: message.id,
        status: "complete",
        message,
      }),
    order[0],
  );
  await page.waitForFunction(
    (count) =>
      document.querySelectorAll('.design-worker-row[data-status="saved"]')
        .length === count,
    proposals.length,
    { timeout: 90000 },
  );
  const savedBeforeDone = await page.evaluate(
    () => window.savedProject.revision,
  );
  const receipts = await page.evaluate(async () => {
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
    return (
      await qaInvoke("get_conversation", {
        id: "studio-smoke",
      })
    ).interactionState.receipts;
  });
  for (const message of proposals)
    assert.equal(
      receipts.filter((receipt) => receipt.messageId === message.id).length,
      1,
      "each worker has exactly one confirmed save receipt",
    );
  assert(
    savedBeforeDone >= foundationRevision + proposals.length,
    "worker saves and independent manual autosaves advance the project revision",
  );
  // This replay verifies frame commits; keep prototype integration for a separate live turn.
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Review prototype connections");
  await page.evaluate(() => {
    window.designWorkerEvent({ jobId: "group", status: "complete" });
    window.finishStudioExecution();
  });
  await page.getByText("Design progress", { exact: true }).waitFor();
  if (!process.argv[2]) {
    await page.getByText(/Flow incomplete/).waitFor({ timeout: 10000 });
    const link = page.getByRole("button", { name: "Show Today → Log food" });
    await link.click({ timeout: 10000 });
    await page.waitForFunction(() =>
      document
        .querySelector(".design-flow-issues")
        ?.textContent.includes("Showing Today → Log food"),
    );
    assert.equal(
      await page.evaluate(() => window.savedProject.revision),
      savedBeforeDone,
    );
  }
  doc = await engine("document.inspect", { depth: 64, allPages: true });
  const roots = doc.pages.flatMap((p) => p.children ?? []);
  assert(
    roots.some((n) => n.name === "Manual note preserved"),
    "unrelated manual edits survive worker commits",
  );
  assert.equal(
    roots.filter((n) => n.name === "Product design system").length,
    1,
  );
  for (const message of proposals) {
    const name = JSON.parse(
      message.content.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ??
        message.content,
    ).assignedFrame;
    assert.equal(roots.filter((n) => n.name === name).length, 1, name);
    if (
      JSON.parse(
        message.content.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1] ??
          message.content,
      ).commands.some((c) => c.command === "instance.create")
    )
      assert(
        roots
          .find((n) => n.name === name)
          .children.some((n) => n.type === "INSTANCE"),
      );
  }
  if (!process.argv[2]) {
    const named = new Map(roots.map((node) => [node.name, node]));
    for (const flow of plan.flows) {
      for (let index = 1; index < flow.steps.length; index++) {
        const from = named.get(flow.steps[index - 1]);
        const to = named.get(flow.steps[index]);
        const button = await engine("engine.execute", {
          command: "node.create",
          params: {
            type: "rectangle", name: "Continue to " + to.name,
            parent: from.id, x: 24, y: 245 + index * 55, width: 240, height: 48,
          },
        });
        await engine("engine.execute", {
          command: "proto.interaction.add", params: { id: button.id, dest: to.id },
        });
      }
    }
    await page.waitForFunction((revision) => window.savedProject.revision > revision, savedBeforeDone);
    await page.waitForFunction(async () => {
      const status = await document.querySelector("iframe").contentWindow.studio.request("studio.status");
      return !status.dirty && !status.pending;
    });
    await page.getByRole("button", { name: "Back to UI/UX projects" }).click();
    // Closing the editor can finish another save before the gallery opens.
    const reopen = page.getByRole("button", { name: "Open Parallel design verification", exact: true });
    await reopen.waitFor({ state: "visible", timeout: 60000 });
    const revision = await page.evaluate(() => window.savedProject.revision);
    await reopen.click();
    await page.locator('iframe[title="Design Studio editor"][data-project-ready]').waitFor({ timeout: 60000 });
    await page.getByRole("button", { name: "Check saved flow" }).click();
    await page.getByText(new RegExp("Saved revision " + revision + " .* Flow checks passed"))
      .waitFor({ timeout: 15000 });
    const after = await engine("document.inspect", { depth: 64, allPages: true });
    const master = after.pages.flatMap((page) => page.children ?? [])
      .find((node) => node.id === foundationBoard.id)
      ?.children.find((node) => node.id === buttonMaster.id);
    assert(master?.children.some((node) => node.name === manualMasterDetail));
    verifiedFlowRevision = revision;
  }
  await engine("engine.execute", { command: "view.zoomFit" });
  const productRoots = roots.filter((node) =>
    plan.screens.some((screen) => screen.name === node.name),
  );
  await engine("engine.execute", {
    command: "select.set",
    params: { ids: productRoots.map((node) => node.id) },
  });
  await engine("engine.execute", { command: "view.zoomSelection" });
  await engine("engine.execute", { command: "select.none" });
  await page.waitForTimeout(8500);
  await page.screenshot({ path: "artifacts/design-parallel/canvas.png" });
  if (!process.argv[2]) {
    await page.getByRole("button", { name: "Layers and handoff" }).click();
    const review = page.getByRole("dialog", { name: "Layers and handoff" });
    await review.getByText("Shared palette", { exact: true }).click();
    const palette = { ...plan.designSystem.colors, primary: "#533bb5" };
    const upload = () =>
      review.getByLabel("Review palette").setInputFiles({
        name: "palette.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(palette)),
      });
    await upload();
    await review.getByText("Decline", { exact: true }).click();
    assert.deepEqual(
      await page.evaluate(
        () => window.savedProject.document.designPlan.designSystem.colors,
      ),
      plan.designSystem.colors,
    );
    await upload();
    await review.getByText("Apply palette", { exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector(".design-review [role=status]").innerText !==
        "Working…",
    );
    assert.equal(
      await review.getByRole("status").innerText(),
      "Palette saved.",
    );
    assert.deepEqual(
      await page.evaluate(
        () => window.savedProject.document.designPlan.designSystem.colors,
      ),
      palette,
    );
    await review.getByText("New frame", { exact: true }).click();
    await review.getByText("Layer list updated.").waitFor({ timeout: 10000 });
    assert(
      (await engine("document.inspect")).pages.some((p) =>
        p.children?.some((n) => n.name === "New frame"),
      ),
    );
    await review.getByRole("button", { name: "Undo", exact: true }).click();
    await review.getByText("Layer list updated.").waitFor();
    await review.getByText("Close", { exact: true }).click();
  }
  assert.deepEqual(errors, []);
  writeFileSync(
    "artifacts/design-parallel/verification.json",
    JSON.stringify(
      {
        actualEditor: true,
        liveProviderProposals: !!process.argv[2],
        foundationBeforeScreens: true,
        savedOutOfOrder: true,
        duplicateCompletionIgnored: true,
        manualEditPreserved: true,
        workerCount: proposals.length,
        ...(verifiedFlowRevision === undefined ? {} : {
          linkedScreens: 3, linkedStates: 2, manualMasterEdit: true, verifiedFlowRevision,
        }),
        foundationRevision,
        workerSaveRevision: savedBeforeDone,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    "Verified palette first, live worker statuses, out-of-order atomic saves, duplicate completion and manual-edit preservation.",
  );
} catch (error) {
  await page?.screenshot({ path: "artifacts/design-parallel/failure.png" });
  console.error((await page?.locator("body").innerText())?.slice(-9000));
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

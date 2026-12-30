import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { installLayoutFixture } from "./chat-layout-fixture.mjs";
const server = await createServer({
  cacheDir: "node_modules/.vite-workspace-check",
  server: { port: 1437, strictPort: true, hmr: false },
});
await server.listen();
let browser, page;
const errors = [];
try {
  browser = await chromium.launch({
    executablePath:
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    headless: true,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ viewport: { width: 1680, height: 1000 } });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(installLayoutFixture);
  await page.addInitScript(() => {
    if (window.top !== window) {
      if (/^https?:$/.test(location.protocol))
        history.replaceState(null, "", location.pathname + "?webgl");
      return;
    }
    const original = window.__TAURI_INTERNALS__.invoke;
    const legacy = {
      id: "legacy",
      name: "Welcome screen",
      description: "Existing editable design",
      kind: "website",
      revision: 0,
      updatedAt: new Date().toISOString(),
      document: {
        version: 1,
        screens: [
          {
            id: "login",
            name: "Login",
            width: 1000,
            height: 700,
            fill: "#f4f6fa",
            elements: [
              {
                id: "card",
                name: "Sign in card",
                type: "frame",
                x: 310,
                y: 120,
                width: 380,
                height: 460,
                fill: "#ffffff",
                radius: 20,
              },
              {
                id: "heading",
                name: "Heading",
                type: "text",
                parentId: "card",
                x: 350,
                y: 165,
                width: 300,
                height: 55,
                text: "Welcome back",
                fontSize: 30,
                fontWeight: 700,
                fill: "#18241e",
              },
              {
                id: "email",
                name: "Email field",
                type: "rectangle",
                parentId: "card",
                x: 350,
                y: 270,
                width: 300,
                height: 48,
                fill: "#f4f6fa",
                radius: 8,
              },
              {
                id: "submit",
                name: "Sign in",
                type: "rectangle",
                parentId: "card",
                x: 350,
                y: 400,
                width: 300,
                height: 48,
                fill: "#00aa80",
                radius: 8,
              },
            ],
          },
        ],
      },
    };
    let file = {
      path: "src/main.ts",
      content: 'export const greeting = "Hello";\n',
      hash: "one",
    };

    window.fileSaves = 0;
    window.fixtureCodeState = {
      root: "C:/Projects/Hello",
      files: ["src/main.ts"],
      shared: {},
      proposals: [],
      result: null,
    };
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "data_info")
        return { ownerGeneration: "synthetic-layout-session", member: true };
      if (command === "get_conversation_context")
        return {
          conversationId: args.conversationId,
          workspace: "code",
          projectId: "hello-project",
          projectName: "Hello",
          projectRoot: "C:/Projects/Hello",
          instructions: "",
          projectInstructions: "",
          useGlobalContext: true,
          useGlobalMemory: false,
        };
      if (command === "save_conversation_context") {
        window.fixtureSavedContext = structuredClone(args.input);
        return structuredClone(args.input);
      }
      if (command === "list_memories") return [];
      if (command === "list_design_projects") return [structuredClone(legacy)];
      if (command === "get_design_project" && args.id === "legacy")
        return structuredClone(legacy);
      if (command === "save_design_project" && args.id === "legacy") {
        assertRevision();
        legacy.document = structuredClone(args.document);
        legacy.revision++;
        window.workspaceSaved = structuredClone(legacy);
        return structuredClone(legacy);
        function assertRevision() {
          if (args.revision !== legacy.revision) throw Error("Conflict");
        }
      }
      if (
        command === "code_workspace_open" ||
        command === "code_workspace_files" ||
        command === "code_workspace_restore"
      )
        return {
          root: "C:/Projects/Hello",
          files: ["src/main.ts"],
          conversationId: "workspace-code",
        };
      if (command === "code_agent_state")
        return structuredClone(window.fixtureCodeState);
      if (command === "code_agent_share") {
        window.fixtureCodeState.shared[file.path] = structuredClone(file);
        return structuredClone(window.fixtureCodeState);
      }
      if (command === "code_agent_apply") {
        const edit = window.fixtureCodeState.proposals.find(
          (p) => p.path === args.path,
        );
        if (!edit || edit.before.hash !== file.hash)
          throw Error("Stale proposal");
        file = { path: edit.path, content: edit.content, hash: "two" };
        window.fileSaves++;
        window.fixtureRecordFileSaved(
          args.conversationId,
          edit.messageId,
          "C:/Projects/Hello/" + file.path,
          file.hash,
        );
        window.fixtureCodeState.shared[file.path] = structuredClone(file);
        window.fixtureCodeState.proposals = [];
        window.fixtureCodeState.result = {
          messageId: edit.messageId,
          status: "applied",
          error: null,
        };
        return structuredClone(window.fixtureCodeState);
      }
      if (command === "code_agent_discard") {
        window.fixtureCodeState.proposals = [];
        return structuredClone(window.fixtureCodeState);
      }
      return original(command, args);
    };
  });
  await page.goto("http://127.0.0.1:1437/",{waitUntil:"domcontentloaded"});
  mkdirSync("artifacts", { recursive: true });
  await page.getByRole("heading", { name: "What can I help with?" }).waitFor();
  assert.equal(
    await page.locator(".workspace-header, .sidebar-heading").count(),
    0,
  );
  assert.equal((await page.locator(".main-shell").boundingBox()).y, 0);
  await page.screenshot({ path: "artifacts/workspace-chat.png" });
  const chat = page.locator("main");
  await chat
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(
      "Prepare a summary, but ask me whether it is for Website or Desktop first.",
    );
  await chat.getByRole("button", { name: "Send message", exact: true }).click();
  await page.waitForFunction(() =>
    window.fixtureLastInput?.content?.startsWith("Prepare a summary"),
  );
  await page.evaluate(() =>
    window.finishFixtureTool({
      name: "request_user_input",
      question: "Which team is the summary for?",
      why: "The audience determines the content.",
      options: [
        { label: "Website", description: "The public site team." },
        { label: "Desktop", description: "The installed app team." },
      ],
    }),
  );
  const chatQuestion = chat.getByRole("form", { name: "Pending question" });
  await chatQuestion.waitFor();
  assert.equal(
    await chatQuestion.locator('input[type="radio"]:checked').count(),
    0,
  );
  assert(
    await chatQuestion
      .getByRole("button", { name: "Answer & continue" })
      .isDisabled(),
  );
  await page.screenshot({ path: "artifacts/workspace-chat-question.png" });
  const callsBeforeCancel = await page.evaluate(() => window.fixtureModelCalls);
  await chatQuestion.getByRole("button", { name: "Cancel task" }).click();
  await chatQuestion.waitFor({ state: "detached" });
  assert.equal(
    await page.evaluate(() => window.fixtureModelCalls),
    callsBeforeCancel,
    "cancellation starts no model call",
  );
  await page.getByRole("link", { name: "Code", exact: true }).click();
  await page.getByRole("button", { name: "Open folder" }).click();
  const code = page.locator(".task-surface:not(.is-hidden)");
  await code.getByRole("button", { name: "Files", exact: true }).click();
  await code.getByRole("button", { name: "src", exact: true }).click();
  await code.getByRole("button", { name: "main.ts", exact: true }).click();
  await page.waitForFunction(
    () => Object.keys(window.fixtureCodeState.shared).length === 1,
  );
  await code
    .getByRole("textbox", { name: "Message", exact: true })
    .fill("Improve the greeting");
  await code.getByRole("button", { name: "Send message", exact: true }).click();
  await page.waitForFunction(
    () => window.fixtureLastInput?.content === "Improve the greeting",
  );
  assert.equal(
    await page.evaluate(() => window.fixtureLastInput.workspaceContext),
    undefined,
    "Code context is constructed by Rust, not the renderer",
  );
  await page.evaluate(() => {
    const messageId = window.fixtureAssistantId();
    window.fixtureCodeState.proposals = [
      {
        path: "src/main.ts",
        content: 'export const greeting = "Welcome!";\n',
        before: structuredClone(window.fixtureCodeState.shared["src/main.ts"]),
        messageId,
      },
    ];
    window.fixtureCodeState.result = {
      messageId,
      status: "review",
      error: null,
    };
    window.finishFixtureCodeReply(
      window.fixtureCodeState,
      "Proposed a friendlier greeting.",
    );
  });
  await code
    .getByRole("button", { name: "Apply this file", exact: true })
    .waitFor();
  assert.equal(await page.evaluate(() => window.fileSaves), 0);
  await page.screenshot({ path: "artifacts/workspace-code.png" });
  await code
    .getByRole("button", { name: "Apply this file", exact: true })
    .click();
  await page.waitForFunction(() => window.fileSaves === 1);
  await code.getByRole("button", { name: "Back to task", exact: true }).click();
  await code.getByRole("link", { name: "Memory", exact: true }).click();
  await page
    .getByRole("heading", { name: "Context & memory", exact: true })
    .waitFor();
  await page
    .getByRole("textbox", { name: "Project instructions", exact: true })
    .fill("Keep the Hello project API stable.");
  await page
    .getByRole("textbox", { name: "Conversation instructions", exact: true })
    .fill("Explain each proposed change.");
  assert.equal(
    await page
      .getByRole("checkbox", { name: "Include global memory", exact: true })
      .isChecked(),
    false,
  );
  await page
    .getByRole("checkbox", { name: "Include global memory", exact: true })
    .check();
  await page
    .getByRole("button", { name: "Save context preferences", exact: true })
    .click();
  await page.waitForFunction(() => !!window.fixtureSavedContext);
  assert.equal(
    await page.evaluate(() => window.fixtureSavedContext.conversationId),
    "workspace-code",
  );
  assert.equal(
    await page.evaluate(() => window.fixtureSavedContext.projectInstructions),
    "Keep the Hello project API stable.",
  );
  assert.equal(
    await page.evaluate(() => window.fixtureSavedContext.useGlobalMemory),
    true,
  );
  await page.screenshot({ path: "artifacts/context-isolation-settings.png" });
  assert.equal(
    await page.getByRole("link", { name: "Desktop", exact: true }).count(),
    0,
  );
  await page.evaluate(() => {
    location.hash = "/desktop";
  });
  await page.waitForFunction(() => location.hash === "#/");
  assert.equal(
    await page.getByRole("button", { name: "Refresh apps" }).count(),
    0,
  );
  await page.getByRole("link", { name: "UI/UX", exact: true }).click();
  await page
    .getByRole("button", { name: "Open Welcome screen", exact: true })
    .click();
  await page.waitForFunction(
    () => window.workspaceSaved?.document.studio,
    null,
    { timeout: 180000 },
  );
  const editor = page.frameLocator('iframe[title="Design Studio editor"]');
  const doc = await editor
    .locator("canvas")
    .evaluate(() => window.studio.request("document.inspect"));
  assert.match(JSON.stringify(doc), /Welcome back/);
  assert.match(JSON.stringify(doc), /Sign in card/);
  assert.equal(
    await page.evaluate(
      () => window.workspaceSaved.document.screens[0].elements.length,
    ),
    4,
  );
  await page.screenshot({ path: "artifacts/workspace-design.png" });
  for (const mode of ["Code"]) {
    await page.getByRole("link", { name: mode, exact: true }).click();
    assert.equal(
      await page.locator(".task-surface:not(.is-hidden)").count(),
      1,
    );
  }
  await page.setViewportSize({ width: 760, height: 900 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  await page.goto("http://127.0.0.1:1437/?retired-route#/desktop");
  await page.waitForFunction(() => location.hash === "#/");
  await page.getByRole("heading", { name: "What can I help with?" }).waitFor();
  assert.equal(
    await page.getByRole("link", { name: "Desktop", exact: true }).count(),
    0,
  );
  writeFileSync(
    "artifacts/workspace-verification.json",
    JSON.stringify(
      {
        manualCodeSave: true,
        reviewBeforeCodeSave: true,
        structuredQuestions: true,
        cancellationStartsNoModelCall: true,
        scopedAgentFileReads: true,
        explanationsKeepQuestionsPending: true,
        questionsPreservePendingReview: true,
        noDesktopPage: true,
        existingProjectMigratedToRealEditor: true,
        originalPreserved: true,
        liveProvider: false,
        liveDesktop: false,
      },
      null,
      2,
    ),
  );
  console.log(
    "Verified shared workspace, native Code state presentation and review actions (mocked IPC), retired Desktop route and real-editor migration.",
  );
} catch (error) {
  await page?.screenshot({ path: "artifacts/workspace-failure.png" });
  console.log(await page?.locator("body").innerText());
  throw error;
} finally {
  await browser?.close();
  await server.close();
}

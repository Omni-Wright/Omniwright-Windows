// Run from the host root against a debug build with a dedicated QA Worker.
// Supply a JSON array of two disposable {email,password} objects on stdin.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { verifyPluginFixture } from "./verify-plugin-fixture.mjs";
import { signInForNativeCheck, signOutForNativeCheck } from "./qa-account.mjs";
import { qaMetrics } from "./qa-metrics.mjs";

const linux = process.platform === "linux";
const run = randomUUID();
const required = [
  "second profile instance refused",
  "G memory recovery",
  "B memory recovery",
  "A memory recovery",
  "A scoped model input",
  "B scoped model input",
  "guest default slots",
  "guest protected actions rejected",
  "guest draft saved through native UI",
  "A does not inherit guest draft",
  "native code gallery brief persists",
  "native images gallery brief persists",
  "native video gallery brief persists",
  "native uiux gallery brief persists",
  "member second provider slot",
  "G list",
  "G search",
  "G direct message",
  "guest draft recovers after member logout",
  "guest recovery",
  "B cannot read A or guest draft",
  "B provider slots isolated",
  "B list",
  "B search",
  "B direct message",
  "B direct project",
  "B projects",
  "B API",
  "B cannot read A workspace briefs",
  "B outbound context",
  "A-restored list",
  "A-restored search",
  "A-restored direct message",
  "A-restored direct project",
  "A-restored projects",
  "A-restored API",
  "A draft survives restart",
  "A provider slot restored",
  "native code brief recovers after restart",
  "native images brief recovers after restart",
  "native video brief recovers after restart",
  "native uiux brief recovers after restart",
  "native flow brief opens saved draft without sending",
  "model received created task",
  "chat task verified",
  "verified task not replayed",
  "native tasks page displays model task",
  "B cannot list A tasks",
  "native rejects missing and stale session",
  "A task restored after account switch",
  "G cannot edit A saved draft",
  "B cannot edit A saved draft",
  "A saved draft unchanged after denied writes",
  "B own draft survives restart",
  "B cannot change A task",
  "A and B receive identical test prompt",
  "A login reply sanitized",
  "B login reply sanitized",
];
const profile = "module-qa-" + run;
const report = {
  run,
  platform: process.platform,
  version: JSON.parse(readFileSync("package.json")).version,
  events: [],
  checks: {},
  cleanup: [],
  status: "blocked",
};
const metrics = qaMetrics(run, report.version);
const binary = resolve(
  process.env.OMNIWRIGHT_QA_BINARY ??
    join("src-tauri/target/debug", linux ? "omniwright" : "omniwright.exe"),
);
const staged = process.env.OMNIWRIGHT_QA_AUTH_URL;
const local = staged === "http://127.0.0.1:18794/auth/v1";
const profiles = new Set();
const port = process.env.OMNIWRIGHT_QA_CODE === "1" ? 9398 : 9397;
let trusted = false,
  page,
  browser,
  child,
  phase = "preflight";
let answer, requests, codeResponse, codeEvidence;
let promptRequests = 0;
let pendingChunk;
const pausedPrompt = randomUUID();
const delayedAnswer = randomUUID();
let inspectRestore = false;
const restartOffline = process.env.OMNIWRIGHT_QA_RESTART_OFFLINE === "1";
const recovery = process.env.OMNIWRIGHT_QA_RECOVERY === "1";
let recoveryReceipt;
let providerFailure = false;
let stallProvider = false;
let stalledCalls = 0;
let failedCalls = 0;
let modelOffline = false,
  offlineModelCalls = 0;
const restoredRequests = [];
const prompt = "Give me a project title";
let taskModelReply = "";
let taskMode = false,
  taskPhase = 0,
  modelTask;
let crossEditorPlan;
const testClipboard = process.env.OMNIWRIGHT_QA_CLIPBOARD === "1";
const testApiKeys = process.env.OMNIWRIGHT_QA_API_KEYS === "1";
const apiKeyNames = ["OMNIWRIGHT_QA_FIXTURE_API_A", "OMNIWRIGHT_QA_FIXTURE_API_B"];
const apiKeyMaterial = testApiKeys ? [randomUUID(), randomUUID()] : ["", ""];
if (linux && testApiKeys) {
  for (const [index, name] of apiKeyNames.entries()) process.env[name] = apiKeyMaterial[index];
}
const apiKeyReference = (index) => testApiKeys
  ? (linux ? "${env:" + apiKeyNames[index] + "}" : apiKeyMaterial[index])
  : "";
const publicApiKey = (index) => testApiKeys && !linux ? "${stored}" : apiKeyReference(index);
const credentialCounts = [0, 0];
let credentialMismatches = 0;
const model = createServer(async (request, response) => {
  if (testApiKeys) {
    const index = [firstEndpoint, secondEndpoint].findIndex((tag) => request.url.startsWith("/" + tag + "/"));
    if (index >= 0) {
      if (request.headers.authorization !== "Bearer " + apiKeyMaterial[index]) {
        credentialMismatches++;
        response.writeHead(401);
        return response.end();
      }
      credentialCounts[index]++;
    }
  }
  if (stallProvider) {
    stalledCalls++;
    request.resume();
    return;
  }
  if (providerFailure) {
    failedCalls++;
    response.writeHead(503, { "content-type": "application/json" });
    return response.end(JSON.stringify({ error: { message: "Fixture temporarily unavailable" } }));
  }
  if (modelOffline) {
    offlineModelCalls++;
    response.destroy();
    return;
  }
  let body = "";
  for await (const chunk of request) body += chunk;
  if (privateStoreMarkers.some((value) => body.includes(value)) ||
      (testApiKeys && apiKeyMaterial.some((value) => body.includes(value)))) {
    privateStoreLeaks++;
    response.writeHead(400);
    return response.end();
  }
  if (codeOwners?.privateValues.some((token) => body.includes(token))) {
    codeStorePromptLeak = true;
    response.writeHead(400);
    return response.end();
  }
  if (body.includes(prompt)) {
    promptRequests++;
    if (checkingOwner) {
      const own = contexts.get(checkingOwner);
      const foreign = [...contexts.values()].filter((v) => v !== own);
      modelInputs.push(
        media.checkPrompt(checkingOwner, body) &&
          [own.input.content, expectedInstructions].every((token) =>
          body.includes(token),
        ) &&
          foreign.every(
            (v) =>
              ![v.input.content, v.instructions, v.input.title].some((token) =>
                body.includes(token),
              ),
          ),
      );
    }
  }
  if (inspectRestore)
    restoredRequests.push({
      prompt: body.includes(prompt),
      history: body.includes(answer),
      foreign: [guest, guestDraft, bTitle, bDraft, bAnswer].some((value) =>
        body.includes(value),
      ),
    });
  requests.push(
    [answer, title, project, connection, memberDraft, privateDraft].some(
      (value) => body.includes(value),
    ),
  );
  let content = codeResponse ?? answer;
  if (taskMode) {
    if (taskPhase === 0)
      content = JSON.stringify({
        prompt_router_tool: {
          name: "create_task",
          plan: {
            goal: "Verify saved conversation from chat",
            steps: [
              {
                id: "read-current",
                title: "Check saved conversation",
                actionId: "host.conversation.inspect",
                pluginVersion: report.version,
                input: {},
                dependsOn: [],
                checks: ["snapshot_exists", "content_digest"],
              },
            ],
          },
        },
      });
    else if (taskPhase === 1) {
      const tasks = await invoke("agent_tasks");
      modelTask = tasks.find(
        (t) => t.goal === "Verify saved conversation from chat",
      );
      check(
        "model received created task",
        !!modelTask && body.includes(modelTask.id),
      );
      content = JSON.stringify({
        prompt_router_tool: { name: "run_task", id: modelTask?.id },
      });
    } else {
      taskModelReply = body;
      content =
        "The saved conversation check is verified. No new design or export was created.";
    }
    ++taskPhase;
  }
  if (crossEditorPlan) {
    const { plan, calls } = crossEditorPlan;
    crossEditorPlan.calls++;
    content = calls === 0
      ? JSON.stringify({ prompt_router_tool: { name: "create_task", plan } })
      : "The draft is saved. Review the selected projects in Tasks.";
  }
  content = media.reply(body) ?? (replyOwner === "B" ? bAnswer : content);
  response.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const done of [false, true]) {
    if (done && body.includes(pausedPrompt)) {
      await new Promise((release) => (pendingChunk = release));
      const late = {
        choices: [{ index: 0, delta: { content: delayedAnswer } }],
      };
      response.write("data: " + JSON.stringify(late) + "\n\n");
    }
    const delta = done ? {} : { content };
    const chunk = {
      id: "qa",
      object: "chat.completion.chunk",
      model: "audit-model",
      choices: [{ index: 0, delta, finish_reason: done ? "stop" : null }],
    };
    response.write("data: " + JSON.stringify(chunk) + "\n\n");
  }
  response.end("data: [DONE]\n\n");
});
async function invoke(cmd, args) {
  report.lastCommand = cmd;
  const result = await page.evaluate(
    async ([name, input]) => {
      try {
        const { call } = await import("/src/ui/api.ts");
        return { value: await call(name, input) };
      } catch (error) {
        const failure = String(error?.code ?? error?.message ?? error);
        const info = await window.__TAURI_INTERNALS__
          .invoke("data_info")
          .catch(() => null);
        return {
          failure,
          nativeGeneration: info?.ownerGeneration,
          nativeMember: info?.member,
          trace: window.__qaOwnerTrace?.slice(-20),
        };
      }
    },
    [cmd, args],
  );
  if (result.failure) {
    throw Object.assign(Error(result.failure), {
      command: cmd,
      ownerInfo: {
        nativeGeneration: result.nativeGeneration,
        member: result.nativeMember,
        trace: result.trace,
      },
    });
  }
  return result.value;
}
function check(name, condition) {
  report.checks[name] = Boolean(condition);
}
async function closeApp() {
  if (!page && !child && !browser) return;
  try {
    if (trusted && page && (await invoke("auth_status"))) {
      assert(await invoke("auth_logout"));
    }
  } finally {
    try {
      await browser?.close();
    } finally {
      if (child?.exitCode === null && child.pid) {
        const stopped = once(child, "exit");
        child.kill();
        await stopped;
      }
      trusted = false;
      page = browser = child = undefined;
    }
  }
}
async function open(profile, debugPort = port) {
  const started = performance.now();
  if (linux) {
    const { openWebKit } = await import("./webkit-native.mjs");
    page = browser = await openWebKit(binary, profile, []);
  } else {
    const endpoint = "http://127.0.0.1:" + debugPort;
    await expect
      .poll(
        () =>
          fetch(endpoint + "/json").then(
            () => false,
            () => true,
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    child = spawn(binary, [], {
      env: {
        ...process.env,
        OMNIWRIGHT_PROFILE: profile,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
          "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" +
          debugPort,
      },
      stdio: "ignore",
    });
    await once(child, "spawn");
    await expect
      .poll(
        () =>
          fetch(endpoint + "/json").then(
            (r) => r.ok,
            () => false,
          ),
        { timeout: 30000 },
      )
      .toBe(true);
    browser = await chromium.connectOverCDP(endpoint);
    await expect
      .poll(
        () => {
          page = browser
            .contexts()
            .flatMap((c) => c.pages())
            .find((p) => p.url().startsWith("http://127.0.0.1:1420/"));
          return Boolean(page);
        },
        { timeout: 30000 },
      )
      .toBe(true);
  }
  await expect
    .poll(() => page.evaluate(() => !!window.__TAURI_INTERNALS__), {
      timeout: 30000,
    })
    .toBe(true);
  const info = await invoke("data_info");
  assert.match(info.qaAuthProject, /^[a-z0-9-]{6,30}$/);
  assert.notEqual(info.qaAuthProject, "omniwright");
  assert.equal(
    resolve(info.path),
    join(base, profile, "owners", "guest-" + info.qaAuthProject, "router.db"),
  );
  assert.equal(info.qaAuthUrl, staged);
  assert.equal(info.qaProviderHomesScoped, true);
  trusted = true;
  assert.equal(await invoke("auth_status"), null);
  await page.getByRole("textbox", { name: "Message", exact: true }).waitFor({ timeout: 10000 });
  metrics.add("launch_to_guest_chat", started);
}
const base = resolve(
  linux
    ? process.env.XDG_DATA_HOME || join(process.env.HOME, ".local/share")
    : process.env.APPDATA,
  "com.promptrouter.desktop",
  "profiles",
);
let signedInEmail;
async function login(user, throughForm = false) {
  const started = performance.now();
  if (throughForm) await signInForNativeCheck(page, profile, user);
  const identity = throughForm
    ? await invoke("auth_status")
    : await invoke("auth_login", {
        email: user.email,
        password: user.password,
        signup: false,
      });
  assert.equal(identity.email, user.email);
  assert(
    Object.keys(identity).every((key) =>
      ["email", "id", "generation", "expiresAt", "storageKey"].includes(key),
    ),
  );
  assert.equal((await invoke("auth_status")).id, identity.id);
  const info = await invoke("data_info");
  assert.equal(info.qaProviderHomesScoped, true);
  assert.match(identity.storageKey, /^[0-9a-f-]{36}$/);
  assert.equal(
    info.path,
    join(base, profile, "owners", identity.storageKey, "router.db"),
  );
  signedInEmail = user.email;
  metrics.add("password_sign_in", started);
  return identity.id;
}
async function logout() {
  assert.equal(await signOutForNativeCheck(page, profile, signedInEmail), true);
  signedInEmail = undefined;
  assert.equal(await invoke("auth_status"), null);
  assert.equal((await invoke("data_info")).qaProviderHomesScoped, true);
}
let sequence = 0;
const marker = () =>
  createHash("sha256")
    .update(run + "/" + sequence++)
    .digest("hex")
    .slice(0, 32);
const privateStoreMarkers = Array.from({ length: 9 }, marker);
const [firstAlias, secondAlias, firstExtension, secondExtension, firstEndpoint, secondEndpoint, firstPreview, secondPreview, foreignEdit] = privateStoreMarkers;
let privateStoreLeaks = 0;
const contexts = new Map();
let checkingOwner, expectedInstructions;
const modelInputs = [];
import { privateMediaFixture } from "./qa-private-media.mjs";
const media = privateMediaFixture({ invoke, marker, contexts, requestCount: () => requests.length });
async function seedContext(owner, conversationId) {
  phase = owner + " create private memory and instructions";
  const settings = await invoke("get_settings");
  assert.equal(settings.memoryEnabled, false);
  if (owner !== "G") {
    const updated = await invoke("save_settings", {
      settings: { ...settings, memoryEnabled: true },
    });
    assert.equal(updated.memoryEnabled, true);
  }
  const context = await invoke("get_conversation_context", { conversationId });
  const instructions = marker();
  const saved = await invoke("save_conversation_context", {
    input: { ...context, instructions, useGlobalMemory: true },
  });
  assert.equal(saved.instructions, instructions);
  const input = {
    id: null,
    title: marker(),
    content: marker(),
    enabled: true,
    conversationId: null,
    projectId: null,
    project: "",
    expiresAt: null,
  };
  const memory = await invoke("save_memory", { input });
  assert.equal(memory.content, input.content);
  input.id = memory.id;
  contexts.set(owner, { input, instructions, conversationId });
  await media.prepare(owner, page);
  await inspectContext(owner);
}
async function inspectContext(owner) {
  assert.equal((await invoke("get_settings")).memoryEnabled, owner !== "G");
  const before = requests.length;
  for (const [source, { input, instructions, conversationId }] of contexts) {
    phase = owner + " check " + source + " memory and instructions";
    const rows = await invoke("list_memories", { query: input.content });
    if (source === owner) {
      assert.equal(rows.length, 1);
      assert.equal(rows[0].id, input.id);
      assert.equal(rows[0].content, input.content);
      const saved = await invoke("get_conversation_context", {
        conversationId,
      });
      assert.equal(saved.instructions, instructions);
    } else {
      assert.deepEqual(rows, []);
      await assert.rejects(
        invoke("get_conversation_context", { conversationId }),
        /NOT_FOUND|not found/i,
      );
      await assert.rejects(
        invoke("save_memory", { input }),
        /NOT_FOUND|not found/i,
      );
      assert.deepEqual(
        await invoke("list_memories", { query: input.content }),
        [],
      );
    }
  }
  assert.equal(requests.length, before);
}
async function codePromptProbe(owner, accountId, send) {
  // Probe a fresh thread so sending a second image cannot change the saved checkpoint.
  const { id } = await invoke("create_conversation", { workspace: "chat", title: marker() });
  const context = await invoke("get_conversation_context", { conversationId: id });
  const instructions = marker();
  await invoke("save_conversation_context", {
    input: { ...context, instructions, useGlobalMemory: true },
  });
  codeOwners.privateValues.push(contexts.get(owner).instructions);
  await checkModel(owner, () => send(id, accountId), instructions);
}

async function checkModel(owner, send, instructions = contexts.get(owner).instructions) {
  phase = owner + " check outgoing context";
  checkingOwner = owner;
  expectedInstructions = instructions;
  modelInputs.length = 0;
  try {
    await send();
    check(
      owner + " scoped model input",
      modelInputs.length > 0 && modelInputs.every(Boolean),
    );
  } finally {
    checkingOwner = undefined;
    expectedInstructions = undefined;
  }
}
const bAnswer = marker();
let replyOwner = "A";
const privateDraft = marker(),
  bDraft = marker();
const guestDraft = marker(),
  memberDraft = marker();
const guest = marker(),
  bTitle = marker(),
  project = marker(),
  connection = marker(),
  title = marker();
const list = async (query) =>
  (await invoke("list_conversations", { query })).some(
    (c) => c.title === title,
  );
const answerPresent = async (id) =>
  (await invoke("get_conversation", { id })).messages.some((m) =>
    m.content?.includes(answer),
  );
async function verifyEditorExports() {
  if (process.env.OMNIWRIGHT_QA_EDITOR_EXPORTS !== "1") return;
  const dir = join(base, profile);
  assert(trusted && local && profiles.has(dir));
  const before = requests.length;
  for (const [editor, extension, content] of [
    ["ui-ux", "json", JSON.stringify({ title: randomUUID() })],
    ["video", "srt", "1\n00:00:00,000 --> 00:00:01,000\n" + randomUUID() + "\n"],
  ]) {
    phase = editor + " native export";
    const name = "qa-" + randomUUID() + "." + extension;
    const file = join(dir, name);
    const { id, revision } = await invoke("create_design_project", { kind: editor, name, description: "QA" });
    const source = { id, revision, editor };
    async function select(text, version) {
      const picker = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          `& { ${readFileSync("scripts/qa-code-picker.ps1", "utf8")} } -ProcessId $env:QA_PID -Fixture $env:QA_FOLDER -Action Export`,
        ], { env: { ...process.env, QA_PID: String(child.pid), QA_FOLDER: dir }, windowsHide: true, stdio: "ignore" });
      const selection = once(picker, "exit").then(([status]) => assert.equal(status, 0));
      const data = Buffer.from(text).toString("base64");
      const [result] = await Promise.allSettled([invoke("export_artwork", { name, data, source: { ...source, revision: version } }), selection]);
      await selection;
      if (result.status === "rejected") throw result.reason;
      return result.value;
    }
    await assert.rejects(select(content, revision + 1), /saved artwork changed/);
    assert(!existsSync(file));
    const receipt = await select(content, revision);
    assert.deepEqual(receipt.source, { id, revision });
    assert.equal(resolve(receipt.path), file);
    assert.equal(readFileSync(file, "utf8"), content);
    await assert.rejects(select("replacement", revision), /already exists/);
    assert.equal(readFileSync(file, "utf8"), content);
    assert.equal(requests.length, before);
  }
  check("native editor exports verified with stale and duplicate denials", true);
}
const projectPresent = async () =>
  (await invoke("list_design_projects")).some((p) => p.name === project);
const apiPresent = async () =>
  (await invoke("api_models_json")).includes(connection);
async function inspectFavorites(owner) {
  if (!testClipboard || !media.enabled) return;
  phase = owner + " model picker isolation";
  const before = requests.length;
  // The fixture saves accounts through IPC, outside the settings screen's refresh callback.
  if (owner === "A" || owner === "B") {
    if (page.reloadFixture) await page.reloadFixture("#/");
    else await page.reload();
    await expect.poll(() => page.evaluate(() => !!window.__TAURI_INTERNALS__)).toBe(true);
    assert((await invoke("auth_status"))?.storageKey);
  }
  await page.evaluate(() => { location.hash = "#/"; });
  const picker = page.getByRole("combobox", { name: "Provider and model" });
  await picker.waitFor({ timeout: 15000 });
  await picker.click();
  await page.locator(".routing-mode-option:last-child").click();
  const dialog = page.locator("#chat-model-picker");
  const api = dialog.getByRole("button", { name: "API models", exact: true });
  if (owner === "G") {
    assert.equal(await api.count(), 0);
    assert(!(await dialog.innerText()).includes("QA model"));
  } else {
    await api.click();
    const favorite = dialog.locator(".model-favorite");
    await favorite.waitFor({ timeout: 15000 });
    const selected = () => page.evaluate(() =>
      document.querySelector("#chat-model-picker .model-favorite")?.getAttribute("aria-pressed"));
    assert.equal(await selected(), String(owner === "A-restored"));
    if (owner === "A") {
      await favorite.click();
      await expect.poll(selected).toBe("true");
    }
  }
  await picker.click();
  await dialog.waitFor({ state: "hidden", timeout: 10000 });
  assert.equal(requests.length, before);
}
async function inspectSecondary(owner, own) {
  if (!testClipboard || owner === "A-restored") return;
  phase = owner + " composer suggestions";
  const before = requests.length;
  const field = page.getByRole("textbox", { name: "Message", exact: true });
  await field.waitFor({ timeout: 20000 });
  const saved = await field.inputValue();
  await field.fill("@");
  const choices = page.getByRole("listbox", { name: "Skills and tools" });
  await choices.waitFor({ timeout: 10000 });
  const suggestions = await choices.innerText();
  assert(suggestions.includes("@web-search"));
  assert(![guest, title, bTitle, firstAlias, firstEndpoint, firstExtension, privateDraft]
    .some((value) => suggestions.includes(value)));
  await field.fill(saved);
  await choices.waitFor({ state: "hidden", timeout: 10000 });
  assert.equal(requests.length, before);
  if (!media.enabled) return;
  phase = owner + " isolated native export";
  const dir = join(base, profile);
  assert(trusted && local && profiles.has(dir));
  if (owner === "G") {
    await assert.rejects(invoke("export_data"), /LOGIN_REQUIRED|Sign in to Omniwright/);
    assert.equal(requests.length, before);
    check("G clean suggestions and backup export denied", true);
    return;
  }
  assert(!linux);
  const picker = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      `& { ${readFileSync("scripts/qa-code-picker.ps1", "utf8")} } -ProcessId $env:QA_PID -Fixture $env:QA_FOLDER -Action Export`,
    ], { env: { ...process.env, QA_PID: String(child.pid), QA_FOLDER: dir }, windowsHide: true, stdio: "ignore" });
  const selection = once(picker, "exit").then(([status]) => assert.equal(status, 0));
  const [exported] = await Promise.all([invoke("export_data"), selection]);
  assert(exported, "The dialog did not return a file");
  assert.match(exported, /omniwright-backup-[0-9a-f-]{36}\.db$/);
  assert.equal(resolve(exported, "..").toLowerCase(), dir.toLowerCase());
  assert.equal(requests.length, before);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(exported, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    const titles = db.prepare("SELECT title FROM conversations").all().map((row) => row.title);
    assert(titles.includes(own));
    assert([guest, title, bTitle].every((token) => token === own || !titles.includes(token)));
    const bytes = readFileSync(exported);
    assert(![title, answer, firstAlias, firstEndpoint, firstPreview, privateDraft, firstExtension]
      .some((token) => bytes.includes(token)));
  } finally {
    db.close();
    rmSync(exported);
  }
  check(owner + " clean suggestions and isolated SQLite export", true);
}
async function renderedHistory(owner) {
  await page.evaluate(() => {
    location.hash = "#/";
  });
  const search = page.getByLabel("Search conversations", { exact: true });
  await search.waitFor({ state: "visible", timeout: 15000 });
  const own = owner === "G" ? guest : owner === "B" ? bTitle : title;
  await expect.poll(() => page.evaluate((guest) => {
    return !!document.querySelector('.workspace-rail a[href="#/tasks"]') === !guest;
  }, owner === "G")).toBe(true);
  const matches = async (visible) => {
    await expect
      .poll(
        () =>
          page.evaluate(
            ({ visible, markers }) => {
              const rows = Array.from(
                document.querySelectorAll(".conversation-link"),
              ).filter(
                (row) =>
                  row.getClientRects().length && markers.includes(row.title),
              );
              return (
                rows.length === (visible ? 1 : 0) &&
                (!visible || rows[0].title === visible)
              );
            },
            { visible, markers: [guest, bTitle, title] },
          ),
        { timeout: 12000 },
      )
      .toBe(true);
  };
  // Alternate positive and negative results so a stale or empty sidebar cannot pass.
  phase = owner + " visible history search";
  await search.fill(own);
  await matches(own);
  phase = owner + " foreign history search";
  await search.fill(owner === "A-restored" ? bTitle : title);
  await matches(null);
  phase = owner + " visible history after clearing search";
  await search.fill("");
  await matches(own);
  await inspectSecondary(owner, own);
}
async function inspect(owner, id, projectId) {
  await renderedHistory(owner);
  const expected = owner === "A-restored";
  check(owner + " list", (await list(null)) === expected);
  check(owner + " search", (await list(title)) === expected);
  let visible;
  try {
    visible = await answerPresent(id);
  } catch (error) {
    if (
      !/not found|NOT_FOUND|does not exist/i.test(
        JSON.stringify(error) + String(error),
      )
    )
      throw error;
    visible = false;
  }
  check(owner + " direct message", visible === expected);
  const key = "conversation/" + id;
  if (expected) {
    check(
      "A saved draft unchanged after denied writes",
      (await invoke("chat_draft_read", { key })) === privateDraft,
    );
  } else {
    await assert.rejects(
      invoke("chat_draft_save", { key, text: marker() }),
      /NOT_FOUND|not in this account/,
    );
    check(owner + " cannot edit A saved draft", true);
  }
  if (owner === "G") {
    for (const command of ["list_design_projects", "api_models_json"]) {
      await assert.rejects(invoke(command), (error) =>
        /LOGIN_REQUIRED|Sign in to Omniwright to use this feature/.test(
          String(error?.message ?? error),
        ),
      );
    }
  } else {
    const direct = await invoke("get_design_project", { id: projectId }).then(
      (row) => row?.name === project,
      (error) => {
        if (!/not found|NOT_FOUND|does not exist/i.test(String(error)))
          throw error;
        return false;
      },
    );
    check(owner + " direct project", direct === expected);
    check(owner + " projects", (await projectPresent()) === expected);
    check(owner + " API", (await apiPresent()) === expected);
  }
}
async function seed(profile) {
  const dir = join(base, profile);
  mkdirSync(dir);
  profiles.add(dir);
  verifyPluginFixture(join(dir, "modules", catalog.build), catalog);
}
let catalog;
const deviceChecks = process.env.OMNIWRIGHT_QA_SHARED_DEVICE === "1";
let sharedModules;
const observedDevice = [];
async function checkDevice(owner, setTheme = false) {
  if (!deviceChecks) return;
  phase = "device controls for " + owner;
  if (owner === "G") {
    await assert.rejects(invoke("desktop_modules"), /Sign in to Omniwright|LOGIN_REQUIRED/);
  } else {
    const modules = await invoke("desktop_modules");
    assert.equal(modules.length, 4);
    assert.deepEqual(modules.map(m => m.id).sort(), catalog.modules.map(m => m.id).sort());
    assert(modules.every(m => m.installed && m.available && !m.pendingRestart));
    if (!sharedModules) sharedModules = modules;
    assert.deepEqual(modules, sharedModules);
  }
  // Recheck each installed file against the catalog without unpacking or installing.
  verifyPluginFixture(join(base, profile, "modules", catalog.build), catalog, true);
  if (setTheme) {
    await page.evaluate(() => { location.hash = "#/settings/theme"; });
    await expect.poll(() => page.evaluate(() => !!document.querySelector('input[name="theme"][value="dark"]'))).toBe(true);
    await page.evaluate(() => document.querySelector('input[name="theme"][value="dark"]').click());
  }
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("prompt-router-desktop-ui") ?? "{}").state;
    return state?.theme === "dark" && !("mode" in state) && document.documentElement.classList.contains("dark");
  })).toBe(true);
  if (setTheme) {
    await page.evaluate(() => { location.hash = "#/"; });
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
  }
  observedDevice.push(owner);
}
const kitRoot = process.env.OMNIWRIGHT_QA_KIT_DIR;
const restoreScreen = process.env.OMNIWRIGHT_QA_RESTORE_UI === "1";
const restoreCopy = process.env.OMNIWRIGHT_QA_RESTORE === "1";
const accessMatrix = process.env.OMNIWRIGHT_QA_ACCESS === "1";
const offlineLogout = process.env.OMNIWRIGHT_QA_OUTAGE === "1";
const accessChecks = [];
const checkDispatch = process.env.OMNIWRIGHT_QA_GUEST_DISPATCH === "1";
async function pickCodeFolder(folder) {
  const picker = spawn(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `& { ${readFileSync("scripts/qa-code-picker.ps1", "utf8")} } -ProcessId $env:QA_PID -Fixture $env:QA_FOLDER`,
    ],
    {
      windowsHide: true,
      env: { ...process.env, QA_PID: String(child.pid), QA_FOLDER: folder },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let diagnostics = "";
  picker.stdout.on("data", (chunk) => {
    diagnostics += chunk;
  });
  picker.stderr.on("data", (chunk) => {
    diagnostics += chunk;
  });
  const [opened] = await Promise.all([
    invoke("code_workspace_open"),
    once(picker, "exit").then(([status]) => {
      if (status !== 0)
        writeFileSync("artifacts/picker-" + run + ".log", diagnostics);
      assert.equal(status, 0);
    }),
  ]);
  return opened;
}
async function verifyGuestAccess() {
  const before = requests.length;
  const settings = await invoke("get_settings");
  if (checkDispatch) {
    phase = "reject guest routing and tool resumes before dispatch";
    const { id } = await invoke("create_conversation", { workspace: "chat", title: marker() });
    try {
      const usage = await invoke("get_usage");
      const catalog = await invoke("agent_catalog", { conversationId: id });
      assert.deepEqual(catalog.available, []);
      assert(catalog.unavailable.length > 0);
      assert(catalog.unavailable.every((action) => action.reason === "login_required"));
      check("guest discovery contains no dispatchable actions", true);
      const guards = [
        { mode: "api" }, { mode: "orchestrator" }, { mode: "acp" },
        ...["openai", "google", "claude"].map(mode => ({
          mode, accountId: "11111111-1111-4111-8111-111111111111",
        })),
        { workspace: "code" }, { workspace: "design" }, { workspaceContext: marker() },
        { content: null, interactionReply: { requestId: marker(), kind: "tool_result", content: marker() } },
      ];
      for (const guard of guards) {
        const blocked = await page.evaluate(async input => {
          const { stream } = await import("/src/ui/api.ts");
          let events = 0;
          try {
            await stream(input, () => { ++events; }, AbortSignal.timeout(8000));
            return false;
          } catch (error) {
            return events === 0 && /sign in|LOGIN_REQUIRED/i.test(error.message);
          }
        }, { conversationId: id, mode: "auto", content: marker(), workspace: "chat", ...guard });
        assert(blocked);
      }
      for (const mode of ["acp", "api", "orchestrator"])
        await assert.rejects(invoke("routing_preview", { mode, content: marker() }),
          /LOGIN_REQUIRED|Sign in/i);
      assert.deepEqual((await invoke("get_conversation", { id })).messages, []);
      assert.deepEqual(await invoke("get_usage"), usage);
      assert.equal(requests.length, before);
    } finally {
      await invoke("delete_conversation", { id });
    }
  }
  const providers = [
    "openai",
    "google",
    "claude",
    "gpt",
    "codex",
    "chatgpt",
    "OpenAI",
    "gemini",
    "antigravity",
    "anthropic",
    "claude-code",
    "openai:default",
    "acp",
    "api",
    "orchestrator",
  ];
  let denied = 0;
  async function deny(command, args) {
    phase = "guest denies " + command + " " + (args?.provider ?? "");
    await assert.rejects(
      invoke(command, args),
      /Sign in to Omniwright|LOGIN_REQUIRED/,
    );
    denied++;
  }
  for (const provider of providers) {
    const account = { provider, accountId: "second" };
    await deny("add_provider_account", { provider });
    await deny("select_provider_account", account);
    await deny("sign_in_provider", account);
    await deny("configure_agent_provider", {
      ...account,
      model: "audit-model",
      autoRouting: true,
    });
  }
  for (const provider of ["openai", "google", "claude"]) {
    const slot = { provider, accountId: "second" };
    await deny("rename_provider_account", { ...slot, label: marker() });
  }
  for (const defaultProvider of ["api", "orchestrator"])
    await deny("save_settings", { settings: { ...settings, defaultProvider } });
  for (const name of [
    "api_models_json",
    "save_api_models_json",
    "test_api_model",
    "orchestrators",
    "save_orchestrators",
    "agent_extension_connect",
    "agent_extension_reply",
    "desktop_modules",
    "module_check",
    "agent_invoke",
    "agent_tasks",
    "agent_task_create",
    "agent_task_get",
    "agent_task_bind",
    "agent_task_run",
    "agent_task_attach_png",
    "agent_task_skip",
    "agent_task_cancel",
    "code_workspace_open",
    "code_workspace_restore",
    "code_workspace_save",
    "code_workspace_import_png",
    "code_terminal_open",
    "code_mcp_save",
    "code_mcp_tools",
    "code_schedule_save",
    "code_schedule_run_now",
    "module_install",
    "module_remove",
    "module_rollback",
    "plugin_hardware",
    "list_design_projects",
    "create_design_project",
    "save_design_project",
    "export_artwork",
    "choose_legacy",
    "import_legacy",
    "export_data",
  ])
    await deny(name);
  const routes = [
    "code",
    "uiux",
    "images",
    "video",
    "tasks",
    "plugins",
    "settings/plugins",
    "settings/extensions",
    "settings/providers/api",
    "settings/providers/api/new",
    "settings/orchestrators",
    "settings/data",
  ];
  const restoreRoutes = process.env.OMNIWRIGHT_QA_RESTORED_ROUTES === "1";
  const checks = routes.map(route => ({ route, restored: false }));
  if (restoreRoutes) checks.push(...routes.map(route => ({ route, restored: true })));
  for (const { route, restored } of checks) {
    phase = (restored ? "restored guest route " : "guest route ") + route;
    if (restored) {
      await page.evaluate(path => history.replaceState(null, "", "#/" + path), route);
      await page.reload({ waitUntil: "domcontentloaded" });
    } else {
      await page.evaluate((path) => (location.hash = "#/" + path), route);
    }
    await page
      .getByRole("heading", { name: "Sign in to Omniwright", exact: true })
      .waitFor({ timeout: 5000 });
    await page
      .getByRole("button", { name: "Continue as guest", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .waitFor({ timeout: 5000 });
  }
  const verifyProviderViews = process.env.OMNIWRIGHT_QA_GUEST_PROVIDER_VIEWS === "1";
  const canonicalProviders = { openai: "OpenAI Codex", google: "Antigravity", claude: "Claude Code" };
  if (verifyProviderViews) {
    assert(restoreRoutes && checkDispatch);
    for (const [provider, title] of Object.entries(canonicalProviders)) {
      phase = "guest provider settings " + provider;
      await page.evaluate(id => { location.hash = "#/settings/providers/" + id; }, provider);
      await page.locator(`.connection-card[aria-label="${title} connection"]`).waitFor({ timeout: 12000 });
      await expect.poll(() => page.evaluate(name => {
        const card = Array.from(document.querySelectorAll(".connection-card"))
          .find(node => node.getAttribute("aria-label") === name + " connection");
        const accountLimit = card?.querySelector(".account-heading strong");
        return accountLimit?.textContent?.trim() === "Accounts (1/1)" ||
          (!accountLimit && card?.querySelector(".status-pill")?.textContent?.trim() === "Not installed");
      }, title)).toBe(true);
      assert(!(await page.getByRole("button", { name: "Connect another account", exact: true }).count()));
    }
    await page.evaluate(() => { location.hash = "#/"; });
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor({ timeout: 12000 });
  }
  phase = "guest unchanged";
  assert.deepEqual(
    (await invoke("provider_accounts"))
      .map((row) => row.provider + "/" + row.id)
      .sort(),
    ["claude/default", "google/default", "openai/default"],
  );
  assert.deepEqual(await invoke("get_settings"), settings);
  assert.deepEqual(await invoke("provider_operations"), []);
  assert.deepEqual(await invoke("active_chats"), []);
  assert.equal(requests.length, before);
  accessChecks.push({
    ...(checkDispatch ? { dispatchDenied: 10, previewDenied: 3, usageUnchanged: true } : {}),
    providers: providers.length,
    denied,
    routes: routes.length,
    ...(restoreRoutes ? { restoredRoutes: routes.length } : {}),
    ...(verifyProviderViews ? { canonicalProviders: Object.keys(canonicalProviders) } : {}),
  });
}
const reviewDecision = process.env.OMNIWRIGHT_QA_DECISION === "1";
const testAssets = process.env.OMNIWRIGHT_QA_ASSETS === "1";
const testOtp = process.env.OMNIWRIGHT_QA_OTP === "1";
const testCode = process.env.OMNIWRIGHT_QA_CODE === "1";
const testCodeOwners = process.env.OMNIWRIGHT_QA_CODE_OWNERS === "1";
const testTimed = process.env.OMNIWRIGHT_QA_TIMED === "1";
const testTaskFlow = process.env.OMNIWRIGHT_QA_TASK_FLOW === "1";
const codeFolders = new Set();
let codeOwners;
let codeStorePromptLeak = false;
let codeOwnerEvidence;
let timedVideoEvidence;
let crossEditorEvidence;
const testSharing = process.env.OMNIWRIGHT_QA_SHARING === "1";
const testOnboarding = process.env.OMNIWRIGHT_QA_ONBOARDING === "1";
let onboarding;
let granted, sharingEvidence;
// The same synthetic project key must resolve to different media in each
// live account. Use the identity returned by the desktop for every access.
async function assetCheck(operation, value) {
  if (!testAssets) return;
  const identity = await invoke("auth_status");
  const owner = identity?.storageKey ?? "guest";
  if (identity) assert.match(owner, /^[0-9a-f-]{36}$/);
  const ok = await page.evaluate(
    async ({ owner, id, operation, value }) => {
      const { designStore, projectThumbnail, clearRecovery } =
        await import("/src/ui/design-recovery.ts");
      const db = await designStore(owner);
      if (operation === "clear") await clearRecovery(id, Infinity, owner);
      if (operation === "write") {
        await new Promise((resolve, reject) => {
          const tx = db.transaction("projects", "readwrite");
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          const store = tx.objectStore("projects");
          store.put("data:image/png;base64," + btoa(value), "thumbnail:" + id);
          store.put(
            new Map([["/files/source", new Blob([value])]]),
            "video:" + id,
          );
        });
      }
      const thumbnail = await projectThumbnail(id, owner);
      const clips = await new Promise((resolve, reject) => {
        const req = db
          .transaction("projects")
          .objectStore("projects")
          .get("video:" + id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (operation === "empty" || operation === "clear")
        return thumbnail === undefined && clips === undefined;
      return (
        thumbnail === "data:image/png;base64," + btoa(value) &&
        clips?.size === 1 &&
        (await clips.get("/files/source").text()) === value
      );
    },
    { owner, id: "qa-" + run, operation, value: value ?? "" },
  );
  assert.equal(ok, true, "Unexpected account asset state");
}
const kits = ["Java", "Python", "Rust", "TypeScript"];
const kitButton = (name) => page.getByRole("button", { name, exact: true });
async function openExtensions() {
  await page.evaluate(() => {
    location.hash = "#/plugins";
  });
  await page
    .getByRole("heading", { name: "Desktop plugins", exact: true })
    .waitFor();
  await page.locator("details.plugin-local > summary").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          !!document.querySelector(
            "details.plugin-local[open] input[type=file]",
          ),
      ),
    )
    .toBe(true);
}
async function runKitCommand(name, input, expected) {
  await page.evaluate((value) => {
    const field = document.querySelector("details.plugin-local textarea");
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, input);
  await kitButton(name).click();
  await expect
    .poll(() =>
      page.evaluate(
        (value) =>
          document.querySelector("details.plugin-local output")?.textContent ===
          value,
        expected,
      ),
    )
    .toBe(true);
}
const kitProofs = process.env.OMNIWRIGHT_QA_KIT_PROOFS;
async function extensionTask(id, owner, expected) {
  const { id: conversationId } = await invoke("create_conversation", {
    workspace: "chat", title: marker(),
  });
  const discover = async () => (await invoke("agent_catalog", { conversationId }))
    .available.filter((entry) => entry.plugin === id);
  const available = await discover();
  assert.deepEqual(available.map((action) => action.id.split(".").at(-1)), ["greet", "recall"]);
  const goal = "Read " + id + " for " + owner;
  const steps = available.map((action, index) => ({
    id: "command-" + index, title: index ? "Read my saved text" : "Greet my example",
    actionId: action.id, pluginVersion: action.pluginVersion,
    input: {text: index ? "" : "World", revision: action.inputSchema.properties.revision.const},
    checks: ["snapshot_exists", "content_digest"], dependsOn: [],
  }));
  const task = await invoke("agent_task_create", { conversationId, plan: {goal, steps} });
  const read = () => invoke("agent_task_get", {id: task.id});
  assert(task.steps.every(s => s.status === "waiting_for_input" && !s.attempts));
  const unapproved = await invoke("agent_task_run", {id: task.id});
  assert(unapproved.steps.every(s => !s.attempts && !s.receipt));
  await page.evaluate((id) => { location.hash = "#/tasks?task=" + id; }, task.id);
  await page.getByRole("heading", {name: goal, exact: true}).waitFor({ timeout: 15000 });
  for (const step of steps) {
    const panel = page.locator(".agent-task-steps > li")
      .filter({has: page.getByRole("heading", {name: step.title, exact: true})});
    await panel.getByRole("button", {name: "Approve extension read"}).click({timeout: 15000});
    await expect.poll(async () => !!(await read()).steps.find((row) => row.spec.id === step.id).binding).toBe(true);
  }
  await page.getByRole("button", {name: "Run eligible checks"}).click();
  await expect.poll(async () => (await read()).status, {timeout: 30000}).toBe("verified");
  const verified = await read();
  assert.deepEqual(verified.steps.map(row => row.receipt.output.text), ["Hello, World!", expected]);
  assert(verified.steps.every(s => s.attempts === 1 && s.receipt.verification === "worker_result"));
  const repeated = await invoke("agent_task_run", {id: task.id});
  assert.equal(repeated.revision, verified.revision);
  assert.deepEqual(repeated.steps.map(s => s.attemptId), verified.steps.map(s => s.attemptId));
  await openExtensions();
  return async (disabled) => {
    const commands = await discover();
    assert.deepEqual(commands.map(a => a.id.split(".").at(-1)), disabled ? [] : ["greet"]);
  };
}

async function verifyKits(owner = "A") {
  if (owner === "A") await openExtensions();
  const state = owner === "A" ? firstExtension : secondExtension;
  for (const lang of owner === "A" ? kits : [kits.at(-1)]) {
    phase = "local extension " + lang;
    const id = "example." + lang.toLowerCase();
    const source = readFileSync(
      join(kitRoot, lang, "build", id + "-0.1.0.owplugin"),
      "utf8",
    );
    assert.equal(JSON.parse(source).manifest.id, id);
    const receipt = kitProofs ? readFileSync(join(kitProofs, id + ".json"), "utf8") : null;
    await page.evaluate(({source, receipt}) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([source], "example.owplugin"));
      if (receipt) transfer.items.add(new File([receipt], "example.owplugin.release.json"));
      const input = document.querySelector(
        "details.plugin-local input[type=file]",
      );
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, {source, receipt});
    phase = "review " + lang;
    if (receipt)
      await kitButton("Approve and install").waitFor({ timeout: 15000 });
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              !!document.querySelector(
                "details.plugin-local h3,details.plugin-local output:not(:empty)",
              ),
          ),
        { timeout: 15000 },
      )
      .toBe(true);
    const previewFailure = await page.evaluate(() => {
      const output =
        document
          .querySelector("details.plugin-local output")
          ?.textContent?.trim() || "";
      if (document.querySelector("details.plugin-local h3")) return "";
      if (/unexpected sdk fields/i.test(output)) return "SDK_FIELDS";
      if (/crypto|digest|undefined is not an object/i.test(output))
        return "SDK_DIGEST_API";
      if (/checksum/i.test(output)) return "SDK_CHECKSUM";
      if (/wasm|webassembly|compile/i.test(output)) return "SDK_WEBASSEMBLY";
      if (/file|json/i.test(output)) return "SDK_FILE";
      return output ? "SDK_OTHER" : "";
    });
    if (previewFailure) throw Error(previewFailure);
    await kitButton("Approve and install").click();
    phase = "commands " + lang;
    await runKitCommand("Greet", " World ", "Hello, World!");
    await runKitCommand("Remember text", " " + state + " ", state);
    await runKitCommand("Make a slug", "Stored Text", "stored-text");
    await runKitCommand("Recall text", "", state);
    phase = "verified worker discovery and task " + owner + " " + lang;
    const verifyVisibility = kitProofs ? await extensionTask(id, owner, state) : undefined;
    await page.getByLabel("Allow private storage", { exact: true }).click();
    if (verifyVisibility) await verifyVisibility(false);
    await runKitCommand(
      "Remember text",
      "denied",
      "Required access was revoked. Review this command's permissions.",
    );
    await runKitCommand("Greet", "World", "Hello, World!");
    await kitButton("Disable").click();
    if (verifyVisibility) await verifyVisibility(true);
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll("details.plugin-local button")].some(
            (b) => b.textContent.trim() === "Recall text" && b.disabled,
          ),
        ),
      )
      .toBe(true);
    if (lang !== kits.at(-1)) {
      await kitButton("Remove and erase extension data").click();
      await expect(kitButton("Recall text")).toHaveCount(0);
      if (verifyVisibility) await verifyVisibility(true);
    }
  }
}
try {
  if (accessMatrix) assert(local && !linux && !restoreCopy && !kitRoot);
  if (offlineLogout || checkDispatch || process.env.OMNIWRIGHT_QA_RESTORED_ROUTES === "1") assert(accessMatrix);
  if (restartOffline)
    assert(offlineLogout && local && process.connected && !testOtp);
  if (media.enabled) assert(local);
  if (testAssets || deviceChecks) assert(local);
  if (testApiKeys) assert(local && !restoreCopy);
  if (testClipboard) assert(local && !restoreCopy && !accessMatrix);
  if (restoreScreen) assert(local && testAssets && restoreCopy);
  if (testOtp) assert(local && process.connected);
  if (testCode) assert(local && !linux && !restoreCopy && !accessMatrix);
  if (testCodeOwners) {
    assert(testCode);
    const { checkCodeOwners } = await import("./qa-code-owner.mjs");
    codeOwners = checkCodeOwners({
      invoke, marker, stage: (detail) => { phase = detail; },
      requests: () => requests.length,
    });
  }
  if (testSharing)
    assert(local && !linux && !restoreCopy && !accessMatrix);
  if (testOnboarding) assert(testSharing && testCode);
  if (testTimed) assert(testOnboarding);
  if (testTaskFlow) assert(testTimed);
  if (reviewDecision) assert(local && restoreCopy && !linux);
  if (
    !local &&
    (!staged ||
      !/^https:\/\/[a-z0-9.-]+\/auth\/v1$/.test(staged) ||
      /(^|\.)(omniwright\.in|omniwright\.com)$/.test(new URL(staged).hostname))
  )
    throw Error("Staging required");
  report.environment = local ? "local fixture" : "staging";
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const users = JSON.parse(input);
  assert(Array.isArray(users) && users.length === 2);
  const [a, b] = users;
  for (const u of users) {
    assert(/^[a-z0-9-]+@qa\.omniwright\.invalid$/.test(u.email));
    assert(typeof u.password === "string" && u.password.length >= 12);
  }
  assert.notEqual(a.email, b.email);
  catalog = JSON.parse(readFileSync("artifacts/module-packs/catalog.json"));
  const control = "module-qa-" + randomUUID();
  report.controlProfile = control;
  assert.equal(
    JSON.parse(readFileSync("src-tauri/tauri.conf.json")).identifier,
    "com.promptrouter.desktop",
  );
  mkdirSync(base, { recursive: true });
  await seed(profile);
  await seed(control);
  requests = [];
  answer = marker();
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  phase = "control seed";
  const sentinel = marker();
  await open(control);
  await invoke("create_conversation", { workspace: "chat", title: sentinel });
  await closeApp();
  phase = "guest";
  await open(profile);
  if (process.env.OMNIWRIGHT_QA_KEYBOARD === "1") {
    assert(local);
    const focus = async (selector) => {
      for (let count = 0; count < 40; count++) {
        if (await page.evaluate(sel => document.activeElement?.matches(sel), selector)) return;
        await page.keyboard.press("Tab");
      }
      throw Error("Keyboard target unavailable");
    };
    phase = "keyboard reach account";
    await focus("a.rail-settings");
    await page.keyboard.press("Enter");
    await focus('.settings-sidebar-nav a[href="#/settings/account"]');
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Sign in to Omniwright", exact: true }).waitFor();
    phase = "keyboard choose email code";
    await focus(".account-alternatives button:first-child");
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Get a sign-in code", exact: true }).waitFor();
    await focus("input[name=email]");
    phase = "keyboard invalid email";
    await page.keyboard.press("a");
    await page.keyboard.press("Enter");
    await expect.poll(() => page.evaluate(() => {
      const email = document.querySelector("input[name=email]");
      return email === document.activeElement && email.validity.typeMismatch && !!email.validationMessage;
    })).toBe(true);
    phase = "keyboard correct email";
    for (const key of "@example.org") await page.keyboard.press(key);
    assert(await page.evaluate(() => document.activeElement?.validity?.valid));
    phase = "keyboard cancel sign-in";
    await focus(".account-guest button:last-child");
    await page.keyboard.press("Enter");
    await page.getByRole("textbox", { name: "Message", exact: true }).waitFor();
    assert.equal(await invoke("auth_status"), null);
    assert.equal(requests.length, 0);
    writeFileSync("artifacts/keyboard-native-" + run + ".json", JSON.stringify({
      run, keyboardOnly: true, method: "email", invalidEmail: true, corrected: true, cancelled: true,
      guest: true, modelRequests: 0,
    }));
  }
  const slots = await invoke("provider_accounts");
  check(
    "guest default slots",
    slots.length === 3 &&
      ["openai", "google", "claude"].every((provider) =>
        slots.some((row) => row.provider === provider && row.id === "default"),
      ),
  );
  for (const provider of ["openai", "google", "claude"]) {
    await assert.rejects(
      invoke("add_provider_account", { provider }),
      /Sign in to Omniwright/,
    );
  }
  for (const command of [
    "orchestrators",
    "save_api_models_json",
    "module_install",
    "plugin_hardware",
  ]) {
    await assert.rejects(invoke(command), /Sign in to Omniwright/);
  }
  check("guest protected actions rejected", true);
  if (accessMatrix) await verifyGuestAccess();
  const guestChat = await invoke("create_conversation", {
    workspace: "chat",
    title: guest,
  });
  await seedContext("G", guestChat.id);
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(guestDraft);
  await expect
    .poll(() => invoke("chat_draft_read", { key: "new/home" }))
    .toBe(guestDraft);
  phase = "cancel sign-in with a guest draft";
  await page
    .getByRole("button", { name: "Sign in", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Continue as guest", exact: true })
    .click();
  const composer = page.getByRole("textbox", { name: "Message", exact: true });
  await expect.poll(() => composer.inputValue()).toBe(guestDraft);
  await composer.fill(guestDraft + "x");
  await expect
    .poll(() => invoke("chat_draft_read", { key: "new/home" }))
    .toBe(guestDraft + "x");
  await composer.fill(guestDraft);
  await expect
    .poll(() => invoke("chat_draft_read", { key: "new/home" }))
    .toBe(guestDraft);
  assert.equal(await invoke("auth_status"), null);
  const clipboard = async (owner) => {
    if (!testClipboard) return;
    phase = "clipboard isolation " + owner;
    const count = requests.length;
    const field = page.getByRole("textbox", { name: "Message", exact: true });
    await page.evaluate(() => { location.hash = "#/"; });
    await field.waitFor({ timeout: 20000 });
    const names = () => page.evaluate(() =>
      Array.from(document.querySelectorAll(".message-image-drafts img"), img => img.alt));
    await expect.poll(names).toEqual([]);
    if (owner === "G-restored" || owner === "A-restored") return;
    const name = marker() + ".png";
    privateStoreMarkers.push(name);
    await page.evaluate((name) => {
      const field = [...document.querySelectorAll("textarea")].find(el =>
        el.getClientRects().length && el.getAttribute("aria-label") === "Message");
      if (!field) throw Error("Missing chat composer");
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 12;
      const data = canvas.toDataURL("image/png").split(",")[1];
      const bytes = Uint8Array.from(atob(data), char => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], name, { type: "image/png" }));
      const event = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: transfer });
      field.dispatchEvent(event);
    }, name);
    await expect.poll(names).toEqual([name]);
    assert.equal(requests.length, count);
  };
  await clipboard("G");
  check("guest draft saved through native UI", true);
  report.events.push("G");
  if (recovery) {
    assert(restartOffline && local);
    phase = "Worker 503 leaves guest active";
    const started = performance.now();
    await assert.rejects(login(a), { message: "AUTH_SERVICE_UNAVAILABLE" });
    assert.equal(await invoke("auth_status"), null);
    assert.equal(await invoke("chat_draft_read", { key: "new/home" }), guestDraft);
    assert.equal(requests.length, 0);
    recoveryReceipt = { run, workerStatus: 503, guestDraft: true,
      workerFailureMs: Math.round(performance.now() - started) };
  }
  phase = "member A";
  const loginStarted = performance.now();
  const uid = await login(a, true);
  if (recovery) recoveryReceipt.workerRecoveryMs = Math.round(performance.now() - loginStarted);
  await clipboard("A");
  check("A login reply sanitized", !("token" in (await invoke("auth_status"))));
  assert(uid);
  report.events.push("A");
  await checkDevice("A", true);
  check(
    "A does not inherit guest draft",
    (await invoke("chat_draft_read", { key: "new/home" })) === null,
  );
  await page
    .getByRole("textbox", { name: "Message", exact: true })
    .fill(memberDraft);
  await expect
    .poll(() => invoke("chat_draft_read", { key: "new/home" }))
    .toBe(memberDraft);
  const briefs = [
    ["code", "Intended change"],
    ["images", "What should the image communicate?"],
    ["video", "What story should this video tell?"],
    ["uiux", "What should people be able to do?"],
  ];
  const briefKey = (route) =>
    route === "code"
      ? "new/code/brief"
      : `new/design/${route === "uiux" ? "ui-ux" : route}`;
  const briefTags = new Map(briefs.map(([route]) => [route, marker()]));
  const briefMarker = (route) => briefTags.get(route);
  for (const [route, label] of briefs) {
    phase = "member A workspace brief " + route;
    await page.evaluate((route) => {
      location.hash = "#/" + route;
    }, route);
    await page.getByLabel(label, { exact: true }).fill(briefMarker(route));
    await expect
      .poll(async () => {
        const saved = await invoke("chat_draft_read", { key: briefKey(route) });
        return saved
          ? route === "code"
            ? JSON.parse(saved).change
            : JSON.parse(saved).fields.brief
          : null;
      })
      .toBe(briefMarker(route));
    check(`native ${route} gallery brief persists`, true);
  }
  async function privateSlot(label) {
    const accountId = await invoke("add_provider_account", { provider: "openai" });
    await invoke("rename_provider_account", { provider: "openai", accountId, label });
    const rows = await invoke("provider_accounts");
    assert(rows.some(row => row.id === accountId && row.label === label));
    return accountId;
  }
  async function rejectSlot(accountId) {
    const count = requests.length;
    await assert.rejects(invoke("rename_provider_account", {
      provider: "openai", accountId, label: foreignEdit,
    }));
    assert.equal(requests.length, count);
    assert(!(await invoke("provider_accounts")).some(row => row.id === accountId || row.label === foreignEdit));
  }
  const secondAccount = await invoke("add_provider_account", {
    provider: "openai",
  });
  check(
    "member second provider slot",
    (await invoke("provider_accounts")).some(
      (row) => row.provider === "openai" && row.id === secondAccount,
    ),
  );
  await invoke("rename_provider_account", { provider: "openai", accountId: secondAccount, label: firstAlias });
  assert((await invoke("provider_accounts")).some(row => row.id === secondAccount && row.label === firstAlias));
  phase = "member A create project";
  await assetCheck("empty");
  await assetCheck("write", firstPreview);
  const created = await invoke("create_design_project", {
    kind: "images",
    name: project,
    description: "QA",
  });
  const config = {
    schemaVersion: 1,
    connections: [
      {
        name: connection,
        format: "openai-chat",
        url:
          "http://127.0.0.1:" + model.address().port + "/" + firstEndpoint + "/v1/chat/completions",
        apiKey: apiKeyReference(0),
        enabled: true,
        models: [
          {
            id: "audit-model",
            name: "QA model",
            contextWindow: 65536,
            maxOutputTokens: 4096,
            vision: media.enabled,
            reasoningEfforts: [],
          },
        ],
      },
    ],
  };
  phase = "member A configure scripted API";
  const saved = await invoke("save_api_models_json", {
    json: JSON.stringify(config),
  });
  const accountId = JSON.parse(saved).connections[0].id;
  assert(JSON.parse(saved).connections[0].apiKey === publicApiKey(0), "Unexpected public API key field");
  assert((await invoke("api_models_json")).includes(firstEndpoint));
  phase = "member A create conversation";
  const { id } = await invoke("create_conversation", {
    workspace: "chat",
    title,
  });
  async function send(
    conversationId,
    accountId,
    content = prompt,
    workspaceRoot,
  ) {
    const firstText = await page.evaluate(
      async (input) => {
        const { stream } = await import("/src/ui/api.ts");
        const began = performance.now();
        let first;
        await stream(input, (event) => {
          if (first === undefined && event.type === "blocks" && event.data.textDelta)
            first = Math.round(performance.now() - began);
        }, AbortSignal.timeout(30000));
        return first ?? null;
      },
      {
        conversationId,
        accountId,
        images: media.images(checkingOwner),
        workspace: workspaceRoot ? "code" : "chat",
        workspaceRoot,
        mode: "api",
        modelId: "audit-model",
        content,
        retryMessageId: null,
        confirmedProvider: null,
        confirmFallback: false,
        reasoningEffort: null,
      },
    );
    if (firstText !== null) metrics.addDuration("model_first_text", firstText);
  }
  await seedContext("A", id);
  await checkModel("A", () => send(id, accountId));
  await inspectFavorites("A");
  phase = "A create and verify attachment and checkpoint";
  await media.compact("A", accountId, send);
  await media.inspect("A", (detail) => { phase = detail; });
  await invoke("chat_draft_save", {
    key: "conversation/" + id,
    text: privateDraft,
  });
  phase = "second instance in the same profile";
  const contender = spawnSync(binary, [], {
    env: { ...process.env, OMNIWRIGHT_PROFILE: profile },
    timeout: 8000,
    windowsHide: true,
    encoding: "utf8",
  });
  assert.equal(contender.error, undefined);
  assert.match(contender.stderr, /This Omniwright profile is already open/);
  assert.equal((await invoke("auth_status")).id, uid);
  check("second profile instance refused", true);
  if (process.env.OMNIWRIGHT_QA_TWO_PROFILES === "1") {
    assert(local);
    phase = "two native windows with separate profiles";
    const main = { page, browser, child, trusted, signedInEmail };
    page = browser = child = signedInEmail = undefined;
    trusted = false;
    try {
      await open(control, port + 10);
      const list = await invoke("list_conversations", { query: null });
      assert.deepEqual(list.map((row) => row.title), [sentinel]);
      await assert.rejects(invoke("get_conversation", { id }), /NOT_FOUND|not found/i);
    } finally {
      try {
        await closeApp();
      } finally {
        ({ page, browser, child, trusted, signedInEmail } = main);
      }
    }
    assert.equal((await invoke("auth_status")).id, uid);
    assert((await invoke("get_conversation", { id })).messages.length > 0);
    writeFileSync("artifacts/two-profiles-" + run + ".json", JSON.stringify({
      run, sameProfileRefused: true, separateWindows: true,
      guestMarkerPreserved: true, foreignConversationDenied: true,
      mainMemberUnchanged: true,
    }, null, 2));
  }
  const aPrompt = promptRequests;
  assert(
    (await answerPresent(id)) &&
      (await list(title)) &&
      (await projectPresent()) &&
      (await apiPresent()),
  );
  assert(requests.length > 0);
  if (accessMatrix) {
    phase = offlineLogout ? "offline logout" : "lost logout confirmation";
    modelOffline = restartOffline;
    const previous = (await invoke("data_info")).ownerGeneration;
    assert.equal(await invoke("auth_logout"), false);
    signedInEmail = undefined;
    assert.equal(await invoke("auth_status"), null);
    assert.notEqual((await invoke("data_info")).ownerGeneration, previous);
    await assert.rejects(invoke("agent_tasks"), /Sign in to Omniwright/);
    assert.equal(await invoke("auth_logout"), true);
  } else await logout();
  await clipboard("G-restored");
  phase = "guest after A";
  report.events.push("G");
  await checkDevice("G");
  await rejectSlot(secondAccount);
  check("G denied A provider alias mutation", true);
  if (restartOffline) {
    phase = "restart disconnected after member edit";
    await closeApp();
    await open(profile);
    await assert.rejects(login(a), { message: "AUTH_CONNECTION" });
    assert.equal(await invoke("auth_status"), null);
    await assert.rejects(
      invoke("chat_draft_read", { key: "conversation/" + id }),
      { message: "NOT_FOUND" },
    );
    assert.equal(
      await invoke("chat_draft_read", { key: "new/home" }),
      guestDraft,
    );
    await assert.rejects(
      invoke("agent_tasks"),
      /Sign in to Omniwright|LOGIN_REQUIRED/,
    );
  }
  await inspect("G", id, created.id);
  await inspectFavorites("G");
  await inspectContext("G");
  await media.inspect("G", (detail) => { phase = detail; });
  check("G memory recovery", true);
  if (accessMatrix) await verifyGuestAccess();
  await assetCheck("empty");
  check(
    "guest draft recovers after member logout",
    (await invoke("chat_draft_read", { key: "new/home" })) === guestDraft,
  );
  check(
    "guest recovery",
    (await invoke("list_conversations", { query: guest })).some(
      (c) => c.title === guest,
    ),
  );
  if (restartOffline) {
    phase = "reconnect and verify prior work";
    assert.equal(offlineModelCalls, 0);
    const restored = once(process, "message");
    process.send("reconnect");
    const [ok] = await Promise.race([
      restored,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("Fixture timeout")), 5000).unref(),
      ),
    ]);
    assert.equal(ok, "connected");
    process.disconnect();
    modelOffline = false;
    const recoveryStarted = performance.now();
    assert.equal(await login(a), uid);
    assert.equal(
      await invoke("chat_draft_read", { key: "conversation/" + id }),
      privateDraft,
    );
    assert((await answerPresent(id)) && (await projectPresent()));
    assert.equal((await invoke("get_design_project", { id: created.id })).revision, created.revision);
    metrics.add("offline_owner_recovery", recoveryStarted);
    if (recovery) {
      phase = "provider unavailable after offline restart";
      const control = await invoke("create_conversation", { workspace: "chat", title: marker() });
      const started = performance.now();
      providerFailure = true;
      try {
        await send(control.id, accountId, marker());
      } finally {
        providerFailure = false;
      }
      assert(failedCalls > 0 && failedCalls <= 3);
      assert.equal(await answerPresent(control.id), false);
      assert.deepEqual(await invoke("active_chats"), []);
      const preserved = await invoke("get_design_project", { id: created.id });
      assert.equal(preserved.revision, created.revision);
      assert.equal(await invoke("chat_draft_read", { key: "conversation/" + id }), privateDraft);
      const retry = performance.now();
      await send(control.id, accountId, marker());
      assert(await answerPresent(control.id));
      assert.equal((await invoke("get_design_project", { id: created.id })).revision, preserved.revision);
      assert.equal(await invoke("chat_draft_read", { key: "conversation/" + id }), privateDraft);
      Object.assign(recoveryReceipt, { providerStatus: 503, failedCalls,
        providerFailureMs: Math.round(retry - started),
        providerRecoveryMs: Math.round(performance.now() - retry),
        preservedRevision: preserved.revision, draftIntact: true, retryVerified: true });
      await invoke("delete_conversation", { id: control.id });
      check("Worker and provider recovered after separate failures", true);
    }
    await logout();
  }
  phase = "member B";
  assert.notEqual(await login(b, true), uid);
  await clipboard("B");
  check("B login reply sanitized", !("token" in (await invoke("auth_status"))));
  report.events.push("B");
  await checkDevice("B");
  check(
    "B cannot read A or guest draft",
    (await invoke("chat_draft_read", { key: "new/home" })) === null,
  );
  check(
    "B provider slots isolated",
    !(await invoke("provider_accounts")).some(
      (row) => row.id === secondAccount,
    ),
  );
  const bChat = await invoke("create_conversation", {
    workspace: "chat",
    title: bTitle,
  });
  await inspect("B", id, created.id);
  await assetCheck("empty");
  await assetCheck("write", secondPreview);
  await rejectSlot(secondAccount);
  const bSlot = await privateSlot(secondAlias);
  assert.notEqual(bSlot, secondAccount);
  assert(!(await invoke("api_models_json")).includes(firstEndpoint));
  check(
    "B cannot read A workspace briefs",
    (
      await Promise.all(
        briefs.map(([route]) =>
          invoke("chat_draft_read", { key: briefKey(route) }),
        ),
      )
    ).every((value) => value === null),
  );
  config.connections[0].name = marker();
  config.connections[0].url = config.connections[0].url.replace(firstEndpoint, secondEndpoint);
  config.connections[0].apiKey = apiKeyReference(1);
  const second = await invoke("save_api_models_json", {
    json: JSON.stringify(config),
  });
  assert(JSON.parse(second).connections[0].apiKey === publicApiKey(1), "Unexpected public API key field");
  assert((await invoke("api_models_json")).includes(secondEndpoint));
  await inspectFavorites("B");
  requests = [];
  replyOwner = "B";
  await seedContext("B", bChat.id);
  await media.inspect("B", (detail) => { phase = detail; });
  await checkModel("B", () =>
    send(bChat.id, JSON.parse(second).connections[0].id),
  );
  check("B distinct endpoint and provider alias, zero private store prompt leaks", privateStoreLeaks === 0);
  phase = "B create and verify attachment and checkpoint";
  await media.compact("B", JSON.parse(second).connections[0].id, send);
  await media.inspect("B", (detail) => { phase = detail; });
  await invoke("chat_draft_save", {
    key: "conversation/" + bChat.id,
    text: bDraft,
  });
  check(
    "A and B receive identical test prompt",
    aPrompt > 0 && promptRequests > aPrompt,
  );
  assert(requests.length > 0);
  check("B outbound context", !requests.some(Boolean));
  await logout();
  await closeApp();
  replyOwner = "A";
  phase = "restart";
  report.events.push("restart");
  await open(profile);
  assert.equal(await login(a), uid);
  report.events.push("A");
  await clipboard("A-restored");
  if (testClipboard) check("private pasted previews stayed inside their original session", true);
  await checkDevice("A-restored");
  await inspect("A-restored", id, created.id);
  await verifyEditorExports();
  await inspectFavorites("A-restored");
  if (testClipboard && media.enabled) check("model favorites scoped across guest, member and restart", true);
  await inspectContext("A");
  await media.inspect("A", (detail) => { phase = detail; });
  check("A memory recovery", true);
  await assetCheck("read", firstPreview);
  check(
    "A draft survives restart",
    (await invoke("chat_draft_read", { key: "new/home" })) === memberDraft,
  );
  check(
    "A provider slot restored",
    (await invoke("provider_accounts")).some((row) => row.id === secondAccount),
  );
  await rejectSlot(bSlot);
  const restoredSlots = await invoke("provider_accounts");
  assert(restoredSlots.some(row => row.id === secondAccount && row.label === firstAlias));
  assert(!restoredSlots.some(row => row.label === secondAlias || row.label === foreignEdit));
  const recoveredApi = await invoke("api_models_json");
  assert(recoveredApi.includes(firstEndpoint) && !recoveredApi.includes(secondEndpoint));
  if (testApiKeys) {
    assert(JSON.parse(recoveredApi).connections[0].apiKey === publicApiKey(0), "A recovered its own key reference");
    assert(!apiKeyMaterial.some((value) => recoveredApi.includes(value)), "Public API config contains key material");
  }
  check("A endpoint and account label recovered after rejected cross-owner changes", true);
  phase = "chat-driven durable task";
  for (const [route, label] of briefs) {
    phase = `recovered ${route} brief`;
    const saved = await invoke("chat_draft_read", { key: briefKey(route) });
    assert(
      saved &&
        (route === "code"
          ? JSON.parse(saved).change
          : JSON.parse(saved).fields.brief) === briefMarker(route),
    );
    await page.evaluate((route) => {
      location.hash = "#/" + route;
    }, route);
    await page.getByLabel(label, { exact: true }).waitFor({ timeout: 30000 });
    await expect
      .poll(() => page.getByLabel(label, { exact: true }).inputValue())
      .toBe(briefMarker(route));
    check(`native ${route} brief recovers after restart`, true);
  }
  const requestCount = requests.length;
  await page
    .getByRole("button", { name: "Prepare flow brief", exact: true })
    .click();
  await page
    .getByRole("heading", { name: briefMarker("uiux"), exact: true })
    .waitFor({ state: "visible", timeout: 30000 });
  const prepared = (await invoke("list_design_projects")).find(
    (row) => row.name === briefMarker("uiux"),
  );
  assert(prepared);
  check(
    "native flow brief opens saved draft without sending",
    (
      await invoke("chat_draft_read", { key: `conversation/${prepared.id}` })
    ).startsWith(briefMarker("uiux")) &&
      (await invoke("get_conversation", { id: prepared.id })).messages
        .length === 0 &&
      requests.length === requestCount,
  );
  const taskConversation = await invoke("create_conversation", {
    title: "Task proof",
    workspace: "chat",
  });
  taskMode = true;
  await send(
    taskConversation.id,
    accountId,
    "Create a durable task that checks this saved conversation, run it, and report the actual saved-state receipt. Do not create or export files.",
  );
  taskMode = false;
  assert.equal(taskPhase, 3);
  assert(modelTask);
  const task = await invoke("agent_task_get", { id: modelTask.id });
  const verifiedStep = task.steps[0];
  assert(
    taskModelReply.includes(task.id) && taskModelReply.includes("nextAction"),
  );
  assert(taskModelReply.includes("verified"));
  for (const field of [
    verifiedStep.operationId,
    verifiedStep.attemptId,
    verifiedStep.generation,
    verifiedStep.receipt?.outputDigest,
  ]) {
    assert(
      field && !taskModelReply.includes(field),
      "Private task data reached the model",
    );
  }
  taskModelReply = "";
  check(
    "chat task verified",
    task.status === "verified" &&
      task.steps[0].attempts === 1 &&
      task.steps[0].receipt?.conversationId === taskConversation.id,
  );
  const repeated = await invoke("agent_task_run", { id: task.id });
  assert.equal(repeated.revision, task.revision);
  check(
    "verified task not replayed",
    repeated.steps[0].attemptId === task.steps[0].attemptId &&
      repeated.steps[0].attempts === 1,
  );
  await page.evaluate(() => {
    location.hash = "#/tasks";
  });
  await page
    .getByRole("heading", { name: "Verify saved conversation from chat" })
    .waitFor({ state: "visible", timeout: 30000 });
  check("native tasks page displays model task", true);
  if (testOnboarding) {
    const { checkOnboarding } = await import("../../Omniwright-UIUX/scripts/qa-onboarding-flow.mjs");
    onboarding = await checkOnboarding({ page, invoke, metrics, expect, stage: (detail) => { phase = detail; } });
  }
  if (testSharing) {
    phase = "open Images in native app";
    const button = (name) => page.getByRole("button", { name, exact: true });
    await page.evaluate(() => {
      location.hash = "#/images";
    });
    await button("Open " + project).click({ timeout: 10000 });
    if (testTimed) {
      phase = "create native hero artwork";
      const surface = page.locator(".design-studio-surface[data-project-ready] .graphics-editor");
      await surface.waitFor({ timeout: 45000 });
      const before = await invoke("get_design_project", { id: created.id });
      await surface.evaluate(async (element) => {
        await element.studio.execute("artboard.setProps", { index: 0, width: 1600, height: 900 });
        await element.studio.execute("shape.rectangle", {
          x: 60, y: 60, width: 1320, height: 640,
        });
        await element.studio.execute("text.create", {
          x: 120, y: 360, text: "Welcome aboard", size: 84,
        });
      });
      await expect.poll(async () =>
        (await invoke("get_design_project", { id: created.id })).revision,
        { timeout: 20000 },
      ).toBeGreaterThan(before.revision);
      await expect.poll(async () =>
        (await surface.evaluate((element) => element.studio.request("studio.status"))).dirty,
        { timeout: 20000 },
      ).toBe(false);
    }
    phase = "render PNG from saved project";
    const exportStarted = performance.now();
    await button("Share PNG with Video and Code").click({ timeout: 35000 });
    await expect(page.locator(".design-notice")).toContainText("Shared a", {
      timeout: 15000,
    });
    phase = "share a separate original PNG for Video";
    const picker = page.getByLabel("Choose or replace original PNG for Video");
    const original = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 45;
      const paint = canvas.getContext("2d");
      paint.fillStyle = "#2465c2";
      paint.fillRect(0, 0, 80, 45);
      return canvas.toDataURL("image/png").split(",")[1];
    });
    const bytes = Buffer.from(original, "base64");
    await picker.setInputFiles({ name: "original.png", mimeType: "image/png", buffer: bytes });
    await expect(page.locator(".design-notice")).toContainText("Shared the original PNG");
    phase = "confirm replacement of an existing original grant";
    const existing = () => page.evaluate(async (project) => {
      const { call } = await import("/src/ui/api.ts");
      const { videoChoices } = await import("/src/ui/shared-png.ts");
      const owner = (await call("auth_status")).storageKey;
      return (await videoChoices(call, owner)).find(({ ref }) => ref.project === project && ref.original)?.ref;
    }, created.id);
    const originalGrant = await existing();
    assert(originalGrant);
    const replace = async (approve) => {
      await page.evaluate((approve) => {
        const restore = window.confirm;
        window.confirm = (text) => {
          window.confirm = restore;
          if (!text.includes("original PNG shared with Video")) throw Error("Wrong approval");
          return approve;
        };
      }, approve);
      await picker.setInputFiles({ name: "original.png", mimeType: "image/png", buffer: bytes });
      await expect(page.locator(".design-notice")).toContainText(
        approve ? "Shared the original PNG" : "The existing share was kept.",
      );
    };
    await replace(false);
    assert.deepEqual(await existing(), originalGrant);
    await replace(true);
    const replacementGrant = await existing();
    assert.notEqual(replacementGrant.id, originalGrant.id);
    assert.equal(replacementGrant.digest, originalGrant.digest);
    phase = "select approved PNG";
    await button("Back to Image gallery").click();
    await page.evaluate(() => {
      location.hash = "#/video";
    });
    const label = "Approved PNG " + run.slice(0, 8);
    let replacement;
    if (testTimed) {
      const { approveReplacement } = await import("./qa-video-derivative.mjs");
      replacement = await approveReplacement({
        page: () => page, invoke, label, stage: (detail) => { phase = detail; },
        restart: async () => {
          await logout();
          await closeApp();
          await open(profile);
          assert.equal(await login(a), uid);
        },
      });
    }
    await button("Choose from Images").click({ timeout: 10000 });
    granted = await page.evaluate(async ({id, original}) => {
      const { call } = await import("/src/ui/api.ts");
      const { videoChoices } = await import("/src/ui/shared-png.ts");
      const owner = (await call("auth_status")).storageKey;
      const choices = (await videoChoices(call, owner)).filter(({ref}) => ref.project === id);
      const source = choices.find(({ref}) => ref.original)?.ref;
      const rendered = choices.find(({ref}) => !ref.original)?.ref;
      const { videoPng } = await import("/src/ui/shared-png.ts");
      if (!source || !rendered || source.codeImport || !rendered.codeImport ||
          source.revision !== rendered.revision || source.sourceDigest !== rendered.sourceDigest ||
          source.digest === rendered.digest || source.id === rendered.id ||
          source.width !== 80 || source.height !== 45)
        throw Error("Original and rendered grants must be independent.");
      const file = await videoPng(call, owner, source);
      if (btoa(String.fromCharCode(...new Uint8Array(await file.arrayBuffer()))) !== original)
        throw Error("The original PNG changed.");
      for (const invalid of [{ ...source, codeImport: true }, { ...source, original: undefined }]) {
        if (await videoPng(call, owner, invalid).then(() => true, () => false))
          throw Error("An original grant expanded scope.");
      }
      return rendered;
    }, { id: created.id, original });
    assert.equal(granted.project, created.id);
    metrics.add("verified_export", exportStarted);
    assert.equal(granted.use, "video.import");
    assert.equal(granted.type, "image/png");
    if (testTimed) assert.deepEqual([granted.width, granted.height], [1600, 900]);
    await page
      .getByRole("combobox", { name: "Shared PNG", exact: true })
      .selectOption(granted.id, { timeout: 7000 });
    await page
      .getByLabel("What story should this video tell?", { exact: true })
      .fill(label);
    await button("Prepare video plan").click();
    phase = "verify Video media bin";
    await expect
      .poll(
        () =>
          page.evaluate((digest) => {
            const win = document.querySelector(
              'iframe[title="Video editor"]',
            )?.contentWindow;
            return (
              win?.filmcraft
                ?.files()
                .some(
                  (item) =>
                    item.kind === "blob" &&
                    item.path.includes(digest.slice(0, 16)),
                ) ?? false
            );
          }, granted.digest),
        { timeout: 35000 },
      )
      .toBe(true);
    const restoredVideo = page.locator('.design-studio-surface[data-project-ready] iframe[title="Video editor"]');
    phase = "save imported timeline";
    await restoredVideo.waitFor({ timeout: 60000 });
    await button("Back to Video timelines").click({ timeout: 15000 });
    phase = "reload the Video gallery";
    await page.reload({ waitUntil: "domcontentloaded" });
    await button("Open " + label).click({ timeout: 30000 });
    phase = "verify imported media after reopening";
    await restoredVideo.waitFor({ timeout: 60000 });
    await expect
      .poll(
        () =>
          page.evaluate(async (digest) => {
            const win = document.querySelector(
              'iframe[title="Video editor"]',
            )?.contentWindow;
            const row = win?.filmcraft
              ?.files()
              .find((item) => item.path.includes(digest.slice(0, 16)));
            if (!row) return false;
            const bytes = await win.filmcraft.readFile(row.path);
            return (
              Array.from(
                new Uint8Array(
                  await crypto.subtle.digest("SHA-256", bytes),
                ),
                (byte) => byte.toString(16).padStart(2, "0"),
              ).join("") === digest
            );
          }, granted.digest),
        { timeout: 22000 },
      )
      .toBe(true);
    if (testTimed) {
      const { checkVideoDerivative } = await import("./qa-video-derivative.mjs");
      timedVideoEvidence = await checkVideoDerivative({
        page, invoke, label, run, replacement, artwork: granted, metrics,
        stage: (detail) => { phase = detail; },
      });
    }
    await button("Back to Video timelines").click({ timeout: 10000 });
    sharingEvidence = {
      run,
      width: granted.width,
      height: granted.height,
      digest: granted.digest,
      originalVerified: true, originalScopeDenied: true,
      replacementReviewed: true,
      reopened: true,
    };
  }
  if (testCode) {
    phase = "native folder picker";
    const folder = resolve("artifacts/qa", "code-test-" + run);
    mkdirSync(folder);
    codeFolders.add(folder);
    try {
      const path = "index.html";
      const initial = '<img src="before.svg" alt="Logo">\n';
      const manual = "<!-- keep manual edit -->\n";
      const png = granted ? "image-" + granted.digest.slice(0, 16) + ".png" : "after.png";
      const next = initial.replace("before.svg", png);
      if (!granted) {
      const image = await page.evaluate(async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 16;
        const context = canvas.getContext("2d");
        context.fillStyle = "#2570ab";
        context.fillRect(0, 0, 32, 16);
        const logo = new Image();
        logo.src = canvas.toDataURL("image/png");
        await logo.decode();
        if (logo.naturalWidth !== 32 || logo.naturalHeight !== 16)
          throw Error("Invalid test image");
        return logo.src.split(",")[1];
      });
      writeFileSync(join(folder, "after.png"), Buffer.from(image, "base64"));
      }
      writeFileSync(
        join(folder, "package.json"),
        JSON.stringify({
          private: true,
          scripts: {
            test: "node check.cjs",
            "test:missing": "node check.cjs --missing",
          },
        }),
      );
      writeFileSync(join(folder, path), initial);
      writeFileSync(
        join(folder, "check.cjs"),
        `
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const html=readFileSync("index.html","utf8");
console.log("Revision",require("node:crypto").createHash("sha256").update(html).digest("hex"));
assert(html.includes('src="${png}"'));
assert(html.includes("keep manual edit"));
assert.equal(readFileSync("${png}").readUInt32BE(16),${granted?.width ?? 32});
${granted ? `assert.equal(require("node:crypto").createHash("sha256").update(readFileSync("${png}")).digest("hex"),"${granted.digest}");` : ""}
if(process.argv.includes("--missing"))assert(html.includes("missing.png"),"Restore missing.png before retrying");
`,
      );
      writeFileSync(join(folder, "unrelated.txt"), randomUUID());
      const git = (args) => {
        const result = spawnSync("git", args, {
          cwd: folder,
          windowsHide: true,
          encoding: "utf8",
        });
        assert.equal(result.status, 0);
        return result.stdout.trim();
      };
      git(["init", "--quiet"]);
      git(["-c", "core.autocrlf=false", "add", "--", path, "check.cjs"]);
      assert.equal(git(["ls-files"]).split("\n").length, 2);
      const snapshot = () =>
        Object.fromEntries(
          [path, "check.cjs", "unrelated.txt", png, "package.json"].map(
            (file) => [
              file,
              createHash("sha256")
                .update(readFileSync(join(folder, file)))
                .digest("hex"),
            ],
          ),
        );
      const test = (cwd) =>
        spawnSync(process.execPath, ["check.cjs"], {
          cwd,
          windowsHide: true,
          timeout: 10000,
        }).status;
      const baselineExit = test(folder);
      assert.equal(baselineExit, 1);
      const opened = await pickCodeFolder(folder);
      const { conversationId, root } = opened;
      assert(conversationId && root.replace(/^\\\\\?\\/, "") === folder);
      const sessionTitle = "Review logo " + run.slice(0, 8);
      await invoke("update_conversation", {
        id: conversationId,
        data: { title: sessionTitle },
      });
      const reopen = async () => {
        await page.evaluate(() => {
          location.hash = "#/code";
        });
        await page.reload({ waitUntil: "domcontentloaded" });
        const link = page.locator(
          '.conversation-link[title="' + sessionTitle + '"]',
        );
        await link.click({ timeout: 12000 });
      };
      if (granted) {
        phase = "Code image picker";
        await reopen();
        const button = (name) => page.getByRole("button", { name, exact: true });
        const session = button("Session");
        if ((await session.getAttribute("aria-pressed")) !== "true") await session.click();
        await button("Choose PNG from Images").click({ timeout: 12000 });
        await page.getByRole("combobox", { name: "Shared PNG for Code" }).selectOption(granted.id);
        for (const action of ["Cancel", "Approve"]) {
          phase = "Code PNG " + action;
          const dialog = spawn("powershell.exe", [
            "-NoProfile", "-NonInteractive", "-Command",
            `& { ${readFileSync("scripts/qa-code-picker.ps1", "utf8")} } -ProcessId $env:QA_PID -Fixture $env:QA_FOLDER -Action ${action}`,
          ], {
            windowsHide: true,
            env: { ...process.env, QA_PID: String(child.pid), QA_FOLDER: folder },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let dialogResult = "";
          dialog.stdout.on("data", (chunk) => { dialogResult += chunk; });
          dialog.stderr.on("data", (chunk) => { dialogResult += chunk; });
          const closed = once(dialog, "exit");
          await button("Review PNG copy").click({ timeout: 5000 });
          const [status] = await closed;
          if (status !== 0) {
            report.dialog = dialogResult.slice(0, 200);
            report.copyStatus = await page.evaluate(() => {
              const status = document.querySelector(".code-session-section [role=status]")?.textContent || "";
              return ["changed", "shared", "already exists", "unavailable", "busy", "approval", "cancelled", "error"].find((text) => status.toLowerCase().includes(text)) ?? (status ? "other" : "pending");
            });
          }
          assert.equal(status, 0);
          const notice = action === "Cancel" ? "Copy cancelled." : "Copied " + png;
          await page.getByText(notice, { exact: true }).waitFor({ timeout: 8000 });
          assert.equal(existsSync(join(folder, png)), action === "Approve");
        }
        assert.equal(snapshot()[png], granted.digest);
        phase = "Code PNG duplicate";
        await button("Choose PNG from Images").click();
        await page.getByRole("combobox", { name: "Shared PNG for Code" }).selectOption(granted.id);
        await button("Review PNG copy").click();
        await page.getByText(/file already exists/).waitFor({ timeout: 8000 });
        assert.equal(snapshot()[png], granted.digest);
      }
      const before = snapshot();
      const args = { conversationId, path };
      const propose = async (content) => {
        const shared = await invoke("code_agent_share", args);
        assert.equal(shared.shared[path].hash, snapshot()[path]);
        codeResponse = JSON.stringify({ files: [{ path, content }] });
        await send(
          conversationId,
          accountId,
          `Update the logo reference to the verified ${png} in index.html. Preserve manual edits. Propose only.`,
          root,
        );
        codeResponse = undefined;
        const state = await invoke("code_agent_state", { conversationId });
        assert.equal(state.proposals.length, 1);
        assert.equal(state.proposals[0].before.hash, snapshot()[path]);
        assert.equal(state.proposals[0].content, content);
      };
      phase = "code proposal and discard";
      await propose(next);
      const staged = snapshot();
      assert.deepEqual(staged, before);
      const verifyTask = async (partial) => {
        const { checkCrossEditorTask } = await import("./qa-cross-editor-task.mjs");
        return checkCrossEditorTask({
          page, invoke, partial, stage: (detail) => { phase = detail; },
          restart: partial ? undefined : async () => {
            await logout();
            await closeApp();
            await open(profile);
            assert.equal(await login(a), uid);
            return page;
          },
          targets: {
            uiux: { id: onboarding.id, revision: onboarding.revision },
            image: { id: granted.project, revision: granted.revision, digest: granted.digest },
            video: { id: timedVideoEvidence.project, revision: timedVideoEvidence.revision },
            code: { id: conversationId },
          },
          async ask(plan, brief) {
            crossEditorPlan = { plan, calls: 0 };
            try {
              await send(taskConversation.id, accountId, brief);
              assert.equal(crossEditorPlan.calls, 2);
            } finally {
              crossEditorPlan = undefined;
            }
          },
        });
      };
      if (testTaskFlow) {
        crossEditorEvidence = { partial: await verifyTask(true) };
        assert.deepEqual(snapshot(), before);
        assert.equal((await invoke("code_agent_state", { conversationId })).proposals.length, 1);
      }
      await invoke("code_agent_discard", { conversationId });
      const discarded = snapshot();
      assert.deepEqual(discarded, before);
      phase = "code concurrent edit";
      await propose(next);
      writeFileSync(join(folder, path), initial + manual);
      const changed = snapshot();
      await assert.rejects(invoke("code_agent_apply", args), {
        message: "WORKSPACE",
      });
      assert.deepEqual(snapshot(), changed);
      await invoke("code_agent_discard", { conversationId });
      phase = "code refreshed proposal";
      await propose(next + manual);
      const restored = await invoke("code_workspace_restore", {
        conversationId,
      });
      assert.equal(restored.root, root);
      const preview = join(folder, ".git", "isolated-preview");
      mkdirSync(preview);
      writeFileSync(
        join(preview, png),
        readFileSync(join(folder, png)),
      );
      writeFileSync(
        join(preview, "check.cjs"),
        readFileSync(join(folder, "check.cjs")),
      );
      writeFileSync(
        join(preview, path),
        (await invoke("code_agent_state", { conversationId })).proposals[0]
          .content,
      );
      const previewExit = test(preview);
      assert.equal(previewExit, 0);
      assert.deepEqual(snapshot(), changed);
      phase = "code reopen";
      await reopen();
      phase = "code review";
      const review = page.locator(".file-review");
      await expect(review).toBeVisible({ timeout: 10000 });
      for (const text of [
        path,
        "before.svg",
        png,
        changed[path].slice(0, 12),
        "npm run test",
      ])
        await expect(review).toContainText(text);
      assert.deepEqual(snapshot(), changed);
      phase = "code explicit apply";
      await review
        .getByRole("button", { name: "Apply this file" })
        .click({ timeout: 5000 });
      await expect(review).toHaveCount(0);
      const appliedState = await invoke("code_agent_state", { conversationId });
      assert.equal(appliedState.result.status, "applied");
      const applied = snapshot();
      assert.deepEqual(applied, {
        ...before,
        [path]: createHash("sha256")
          .update(next + manual)
          .digest("hex"),
      });
      const appliedExit = test(folder);
      assert.equal(appliedExit, 0);
      assert.equal(appliedState.shared[path].hash, applied[path]);
      await assert.rejects(invoke("code_agent_apply", args), {
        message: "CODE_AGENT",
      });
      assert.deepEqual(snapshot(), applied);
      const duplicate = snapshot();
      phase = "code switch and return";
      await page
        .getByRole("button", { name: "Back to task", exact: true })
        .click({ timeout: 5000 });
      await page.evaluate((id) => {
        location.hash = "#/tasks?task=" + id;
      }, task.id);
      await page
        .getByRole("heading", { name: "Verify saved conversation from chat" })
        .waitFor({ timeout: 10000 });
      await reopen();
      phase = "code build panel";
      await page
        .getByRole("button", { name: "Build and test", exact: true })
        .click({ timeout: 7000 });
      const checks = [];
      for (const [name, expected] of [
        ["test:missing", "failed"],
        ["test", "passed"],
      ]) {
        phase = "code " + name + " approval";
        const panel = page.locator(".project-checks");
        await panel
          .getByRole("button", { name: "Run npm run " + name, exact: true })
          .click({ timeout: 9000 });
        const permission = page.getByRole("dialog", {
          name: "Agent permission",
        });
        await expect(permission).toContainText("code-test-" + run);
        await expect(permission).toContainText("npm:" + name);
        await expect(permission).toContainText("node check.cjs");
        assert.deepEqual(snapshot(), applied);
        await permission
          .getByRole("button", { name: "Run check once", exact: true })
          .click();
        phase = "code " + name + " result";
        const result = panel.locator(".check-result");
        await expect(result).toContainText(expected, { timeout: 15000 });
        await expect(result).toContainText(applied[path]);
        if (expected === "failed") {
          await expect(result).toContainText(
            "Restore missing.png before retrying",
          );
          await expect(
            result.getByRole("button", { name: "Run again" }),
          ).toBeEnabled();
        }
        const { history } = await invoke("code_check_history", {
          conversationId,
        });
        const item = history[0];
        assert.equal(item.task, "npm:" + name);
        assert.equal(item.status, expected);
        assert.equal(item.exitCode, expected === "passed" ? 0 : 1);
        assert.deepEqual(snapshot(), applied);
        checks.push({
          id: item.id,
          task: item.task,
          status: item.status,
          exit: item.exitCode,
          revision: applied[path],
        });
      }
      if (codeOwners) await codeOwners.seed("A", opened, folder);
      codeEvidence = {
        run,
        ...(granted ? { sharedPng: { digest: granted.digest, revision: granted.revision, cancelled: true, duplicateBlocked: true } } : {}),
        picker: true,
        before,
        staged,
        discarded,
        changed,
        applied,
        duplicate,
        baselineExit,
        previewExit,
        appliedExit,
        checks,
      };
      if (testTaskFlow) {
        const full = await verifyTask(false);
        crossEditorEvidence.full = full;
        assert.deepEqual(snapshot(), applied);
        phase = "hold old Code receipt after a manual edit";
        const operation = full.receipts.find((receipt) => receipt.step === "code").operationId;
        const verifyOpen = () => invoke("agent_task_get", { id: full.id, openOperation: operation });
        assert.equal((await verifyOpen()).revision, full.revision);
        const amended = next + manual + "<!-- reviewer edit -->";
        try {
          writeFileSync(join(folder, path), amended);
          const changedTask = await verifyOpen();
          assert.equal(changedTask.steps[3].reason, "source_revision_changed");
          assert.equal(changedTask.steps[3].receipt, null);
          assert.equal(changedTask.steps[3].previousReceipts.length, 1);
          assert(changedTask.steps.slice(0, 3).every((entry) => entry.status === "verified"));
          assert.equal(readFileSync(join(folder, path), "utf8"), amended);
          full.staleCodeAfterEdit = { recheckRequired: true, retained: 3, manualEditPreserved: true };
        } finally {
          writeFileSync(join(folder, path), next + manual);
        }
      }
    } finally {
      codeResponse = undefined;
      if (!codeOwners) {
        rmSync(folder, { recursive: true, maxRetries: 8, retryDelay: 250 });
        codeFolders.delete(folder);
      }
    }
  }
  const completedTaskId = crossEditorEvidence?.full.id;
  if (process.env.OMNIWRIGHT_QA_TASK_TIMEOUT === "1") {
    assert(local && completedTaskId);
    phase = "timeout without replaying saved editor checks";
    const saved = await invoke("agent_task_get", { id: completedTaskId });
    const settings = await invoke("get_settings");
    const { id: timed } = await invoke("create_conversation", { workspace: "chat", title: marker() });
    let durationMs, attemptCalls;
    try {
      await invoke("save_settings", { settings: { ...settings, timeoutSeconds: 10, retryLimit: 0 } });
      const before = stalledCalls;
      const started = performance.now();
      stallProvider = true;
      await send(timed, accountId, marker());
      durationMs = Math.round(performance.now() - started);
      attemptCalls = stalledCalls - before;
      assert.equal(attemptCalls, 1);
      assert(durationMs >= 9000 && durationMs < 30000);
      const output = (await invoke("get_conversation", { id: timed })).messages.at(-1);
      assert.equal(output.status, "error");
      assert.equal(output.errorCode, "TIMEOUT");
      assert.deepEqual(await invoke("active_chats"), []);
      assert.deepEqual(await invoke("agent_task_get", { id: completedTaskId }), saved);
    } finally {
      stallProvider = false;
      await invoke("save_settings", { settings });
      await invoke("delete_conversation", { id: timed });
    }
    writeFileSync("artifacts/task-timeout-" + run + ".json", JSON.stringify({
      run, task: completedTaskId, durationMs, attemptCalls, priorTaskUnchanged: true, activeWorkers: 0,
    }, null, 2));
    check("provider timeout leaves the saved four-editor task unchanged", true);
  }
  if (kitRoot) {
    assert(local, "SDK tests require the local Auth fixture");
    await verifyKits();
  }
  const oldGeneration = (await invoke("data_info")).ownerGeneration;
  await logout();
  if (codeOwners) await codeOwners.denied("G", "A");
  await assetCheck("empty");
  await assert.rejects(
    invoke("agent_tasks"),
    /Sign in to Omniwright|LOGIN_REQUIRED/,
  );
  assert.notEqual(await login(b), uid);
  if (codeOwners) {
    await codeOwners.denied("B", "A");
    phase = "B model request after A terminal and schedules";
    const before = requests.length;
    replyOwner = "B";
    try {
      await codePromptProbe("B", JSON.parse(second).connections[0].id, send);
      assert.equal(requests.length, before + 1);
      assert.equal(codeStorePromptLeak, false);
    } finally {
      replyOwner = "A";
    }
    phase = "native folder picker B";
    const folder = resolve("artifacts/qa", "code-test-" + randomUUID() + "-用例");
    mkdirSync(folder);
    codeFolders.add(folder);
    await codeOwners.seed("B", await pickCodeFolder(folder), folder);
  }
  check(
    "B cannot list A tasks",
    !(await invoke("agent_tasks")).some((t) => t.id === task.id),
  );
  check(
    "B own draft survives restart",
    (await invoke("chat_draft_read", { key: "conversation/" + bChat.id })) ===
      bDraft,
  );
  await assert.rejects(
    invoke("agent_task_cancel", { id: task.id, revision: task.revision }),
    /NOT_FOUND|not found/i,
  );
  check("B cannot change A task", true);
  if (testTaskFlow) {
    phase = "foreign task receipts after sign-out";
    const foreign = crossEditorEvidence;
    for (const task of [foreign.partial, foreign.full]) {
      assert(!(await invoke("agent_tasks")).some((row) => row.id === task.id));
      await assert.rejects(invoke("agent_task_get", { id: task.id }), /TASK_NOT_FOUND|not found/i);
      await assert.rejects(invoke("agent_task_run", { id: task.id }), /TASK_NOT_FOUND|not found/i);
    }
    check("B cannot list, reopen or replay either cross-editor task", true);
  }
  if (testSharing) {
    phase = "foreign PNG";
    assert(
      await page.evaluate(async (ref) => {
        const { call } = await import("/src/ui/api.ts");
        const { videoChoices, videoPng } =
          await import("/src/ui/shared-png.ts");
        const owner = (await call("auth_status")).storageKey;
        if ((await videoChoices(call, owner)).length) return false;
        return videoPng(call, owner, ref).then(
          () => false,
          () => true,
        );
      }, granted),
    );
    sharingEvidence.foreignDenied = true;
  }
  await inspectContext("B");
  await media.inspect("B", (detail) => { phase = detail; });
  check("B memory recovery", true);
  await assetCheck("read", secondPreview);
  await assetCheck("clear");
  await assert.rejects(
    invoke("agent_task_get", { id: task.id }),
    /NOT_FOUND|not found/i,
  );
  const stale = await page.evaluate(async (gen) => {
    const results = [];
    for (const args of [{}, { _ownerGeneration: gen }]) {
      try {
        await window.__TAURI_INTERNALS__.invoke("create_conversation", {
          ...args,
          title: "stale owner write",
        });
        results.push(false);
      } catch (error) {
        results.push(error?.code === "OWNER_CHANGED");
      }
    }
    return results;
  }, oldGeneration);
  check("native rejects missing and stale session", stale.every(Boolean));
  if (kitRoot) {
    phase = "B extension isolation";
    await openExtensions();
    assert.equal(await kitButton("Enable").count(), 0);
    assert.equal(await kitButton("Recall text").count(), 0);
    await verifyKits("B");
    check("B extension state and permission written independently", true);
  }
  await logout();
  assert.equal(await login(a), uid);
  check(
    "A task restored after account switch",
    (await invoke("agent_task_get", { id: task.id })).status === "verified",
  );
  if (codeOwners) {
    await codeOwners.denied("A", "B");
    await codeOwners.recover("A");
    phase = "A model request after B terminal and schedules";
    const before = requests.length;
    await codePromptProbe("A", accountId, send);
    assert.equal(requests.length, before + 1);
    await logout();
    assert.notEqual(await login(b), uid);
    await codeOwners.recover("B");
    assert.equal(codeStorePromptLeak, false);
    await logout();
    assert.equal(await login(a), uid);
    codeOwnerEvidence = {
      run, guestDenied: true, foreignDenied: ["A", "B"],
      recovered: ["A", "B"], oldTerminalsResumed: 0, schedulesResumed: 0,
      unicodeProject: true,
      pinnedFiles: 2, liveTerminalMarkers: 2, outboundLeaks: 0, foreignRequestControls: 2,
    };
  }
  if (testSharing) {
    phase = "missing PNG derivative";
    assert(await page.evaluate(async (ref) => {
      const { call } = await import("/src/ui/api.ts");
      const { designStore } = await import("/src/ui/design-recovery.ts");
      const { videoPng } = await import("/src/ui/shared-png.ts");
      const owner = (await call("auth_status")).storageKey;
      const db = await designStore(owner);
      const key = "video-png:" + ref.project;
      const update = (file) => new Promise((resolve, reject) => {
        const transaction = db.transaction("projects", "readwrite");
        const store = transaction.objectStore("projects");
        const read = store.get(key);
        read.onsuccess = () => file ? store.put(file, key) : store.delete(key);
        transaction.onabort = () => reject(transaction.error);
        transaction.oncomplete = () => resolve(read.result);
      });
      const file = await update(null);
      if (!(file instanceof Blob)) return false;
      try {
        return await videoPng(call, owner, ref).then(
          () => false,
          async () => (await call("get_design_project", { id: ref.project })).revision === ref.revision,
        );
      } finally {
        await update(file);
      }
    }, granted));
    sharingEvidence.missingDenied = true;
    phase = "invalid and stale PNG";
    assert(
      await page.evaluate(async (ref) => {
        const { call } = await import("/src/ui/api.ts");
        const { videoPng, revokePng } = await import("/src/ui/shared-png.ts");
        const owner = (await call("auth_status")).storageKey;
        if (!(await videoPng(call, owner, ref)).size) return false;
        for (const invalid of [
          { ...ref, type: "text/html" },
          { ...ref, revision: ref.revision + 1 },
          { ...ref, digest: "0".repeat(64) },
        ]) {
          if (
            await videoPng(call, owner, invalid).then(
              () => true,
              () => false,
            )
          )
            return false;
        }
        const { designStore } = await import("/src/ui/design-recovery.ts");
        const db = await designStore(owner);
        const read = (name) =>
          new Promise((resolve, reject) => {
            const req = db
              .transaction("projects")
              .objectStore("projects")
              .get(name);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
          });
        const video = (await call("list_design_projects")).find(
          (row) => row.kind === "video",
        );
        const origin = await read("video-source:" + video.id);
        if (
          !origin ||
          origin.digest !== ref.digest ||
          origin.revision !== ref.revision ||
          origin.project !== ref.project
        )
          return false;
        const source = await call("get_design_project", { id: ref.project });
        const updated = await call("save_design_project", {
          id: source.id,
          document: source.document,
          revision: source.revision,
        });
        if (updated.revision <= ref.revision) return false;
        if (
          await videoPng(call, owner, ref).then(
            () => true,
            () => false,
          )
        )
          return false;
        await revokePng(call, owner, ref.project);
        if (
          (await read("video-grant:original:" + ref.project)) ||
          (await read("video-png:original:" + ref.project)) ||
          (await read("video-grant:" + ref.project)) ||
          (await read("video-png:" + ref.project))
        )
          return false;
        const copy = (await read("video:" + video.id)).get(origin.path);
        const { verifyPng } = await import("/src/ui/shared-png.ts");
        return (
          (await verifyPng(new Uint8Array(await copy.arrayBuffer()))).digest ===
          ref.digest
        );
      }, granted),
    );
    sharingEvidence.staleDenied = true;
    sharingEvidence.copyPreserved = true;
    sharingEvidence.tamperedDenied = 3;
  }
  if (kitRoot) {
    phase = "A extension recovery";
    await openExtensions();
    await kitButton("Enable").click();
    await runKitCommand(
      "Recall text",
      "",
      "Required access was revoked. Review this command's permissions.",
    );
    await page.getByLabel("Allow private storage", { exact: true }).click();
    await runKitCommand("Recall text", "", firstExtension);
    await kitButton("Remove and erase extension data").click();
    assert.equal(await kitButton("Recall text").count(), 0);
  }
  if (process.env.OMNIWRIGHT_QA_LEGACY === "1") {
    assert(local && !restoreCopy && !accessMatrix && profiles.has(join(base, profile)));
    phase = "prepare a previous device with unassigned history";
    const { DatabaseSync } = await import("node:sqlite");
    const file = join(base, profile, "router.db");
    const legacyId = marker();
    const legacyTitle = marker();
    const legacyBody = marker();
    privateStoreMarkers.push(legacyTitle, legacyBody);
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    const legacy = new DatabaseSync(file);
    try {
      legacy.exec(readFileSync("fixtures/legacy-schema.sql", "utf8"));
      legacy.prepare("INSERT INTO Conversation(id,title,createdAt,updatedAt) VALUES(?,?,1700000000000,1700000000000)")
        .run(legacyId, legacyTitle);
      legacy.prepare("INSERT INTO Message(id,conversationId,role,content,status,createdAt) VALUES(?,?,'user',?,'complete',1700000000000)")
        .run(marker(), legacyId, legacyBody);
    } finally {
      legacy.close();
    }
    const digest = createHash("sha256").update(readFileSync(file)).digest("hex");
    const preview = await invoke("choose_legacy", { previousDevice: true });
    assert.equal(preview.restore, false);
    assert.equal(preview.conversations, 1);
    assert.equal(preview.messages, 1);
    assert.equal(preview.fingerprint, digest);
    const args = { ticket: preview.ticket, fingerprint: digest, preferences: false };
    await assert.rejects(invoke("import_legacy", { ...args, approved: false }), /IMPORT_APPROVAL|approve/i);
    assert.deepEqual(await invoke("list_conversations", { query: legacyTitle }), []);
    phase = "approve previous device migration for A";
    const imported = await invoke("import_legacy", { ...args, approved: true });
    assert.equal(imported.importedConversations, 1);
    assert.equal(imported.importedMessages, 1);
    assert.equal(imported.skipped, 0);
    // VACUUM INTO normalizes the page layout. Verify the backup against its own journal.
    const journal = readFileSync(imported.journal, "utf8").trim().split("\n").map(line => JSON.parse(line));
    const snapshot = journal.find(row => row.phase === "snapshots_ready");
    assert.equal(createHash("sha256").update(readFileSync(imported.sourceBackup)).digest("hex"), snapshot.sourceDigest);
    const backup = new DatabaseSync(imported.sourceBackup, { readOnly: true });
    try {
      assert.equal(backup.prepare("SELECT content FROM Message WHERE conversationId=?").get(legacyId).content, legacyBody);
      assert.equal(backup.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    } finally {
      backup.close();
    }
    assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), digest);
    await assert.rejects(invoke("import_legacy", { ...args, approved: true }), /IMPORT|expired/i);
    await logout();
    assert.deepEqual(await invoke("list_conversations", { query: legacyTitle }), []);
    assert.notEqual(await login(b), uid);
    assert.deepEqual(await invoke("list_conversations", { query: legacyTitle }), []);
    await assert.rejects(invoke("get_conversation", { id: legacyId }), /NOT_FOUND|not found/i);
    await logout();
    await closeApp();
    await open(profile);
    assert.equal(await login(a), uid);
    const importedHistory = await invoke("get_conversation", { id: legacyId });
    assert.equal(importedHistory.messages.length, 1);
    assert.equal(importedHistory.messages[0].content, legacyBody);
    assert.equal((await invoke("list_conversations", { query: legacyTitle })).length, 1);
    assert.equal((await invoke("chat_draft_read", { key: "conversation/" + id })), privateDraft);
    assert.equal((await invoke("choose_legacy", { previousDevice: true })).alreadyImported, true);
    check("legacy import remained private after restart with the unsent draft intact", true);
  }
  if (restoreCopy) {
    phase = "snapshot isolated owner";
    assert(local && profiles.has(join(base, profile)));
    const { DatabaseSync, backup } = await import("node:sqlite");
    const source = (await invoke("data_info")).path;
    const owner = (await invoke("auth_status")).storageKey;
    assert.match(owner, /^[0-9a-f-]{36}$/);
    assert.equal(source, join(base, profile, "owners", owner, "router.db"));
    const file = join(base, profile, "router.db");
    writeFileSync(file, "", { flag: "wx", mode: 0o600 });
    const snapshot = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(snapshot, file);
    } finally {
      snapshot.close();
    }
    const afterSnapshot = marker();
    await invoke("create_conversation", {
      workspace: "chat",
      title: afterSnapshot,
    });
    phase = "approve restore of own snapshot";
    const preview = await invoke("choose_legacy", { previousDevice: true });
    assert.equal(preview.restore, true);
    const approve = {
      ticket: preview.ticket,
      fingerprint: preview.fingerprint,
      preferences: false,
    };
    await assert.rejects(
      invoke("import_legacy", { ...approve, approved: false }),
      /IMPORT_APPROVAL|approve/i,
    );
    const beforeRestore = (await invoke("data_info")).restoreId;
    assert.equal(beforeRestore, null);
    let editorInventorySha256;
    if (testAssets) {
      phase = "inventory local editor records";
      const expected = createHash("sha256").update(firstPreview).digest("hex");
      const verified = await page.evaluate(async ({ ticket, fingerprint, expected }) => {
        const { call } = await import("/src/ui/api.ts");
        const { recordEditorInventory } = await import("/src/ui/editor-inventory.ts");
        const { designStore, editorWrite, pauseEditorWrites } =
          await import("/src/ui/design-recovery.ts");
        const db = await designStore((await call("auth_status")).storageKey);
        // A pending writer must commit before the cursor, and a late writer must fail.
        const fixtureKey = "revision:inventory-control:" + ticket;
        const keyHash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fixtureKey));
        const reference = Array.from(new Uint8Array(keyHash),
          (byte) => byte.toString(16).padStart(2, "0")).join("");
        const first = editorWrite(db, "strict");
        first.objectStore("projects").put("fixture", fixtureKey);
        const resume = pauseEditorWrites();
        let journal;
        try {
          const inventory = recordEditorInventory(call, ticket, fingerprint);
          let blocked = false;
          try {
            const late = editorWrite(db);
            late.abort();
          } catch (error) {
            blocked = error.message.includes("restore is in progress");
          }
          journal = await inventory;
          if (!blocked || !journal.records.some((record) => record.kind === "revision" && record.ref === reference)) return false;
        } finally {
          resume();
        }
        await new Promise((resolve, reject) => {
          const cleanup = editorWrite(db);
          cleanup.oncomplete = () => resolve();
          cleanup.onabort = () => reject(cleanup.error);
          cleanup.objectStore("projects").delete(fixtureKey);
        });
        const digest = await crypto.subtle.digest("SHA-256",
          new TextEncoder().encode(JSON.stringify(journal.records)));
        const inventory = Array.from(new Uint8Array(digest),
          (byte) => byte.toString(16).padStart(2, "0")).join("");
        const valid = journal.version === 2 && journal.inventorySha256 === inventory &&
          journal.counts.media === 1 && journal.counts.thumbnail === 1 &&
          Object.values(journal.counts).reduce((total, count) => total + count, 0) === journal.records.length &&
          journal.records.some((r) => r.kind === "media" && r.blocks?.[0] === expected) &&
          journal.records.some((r) => r.kind === "thumbnail" && !!r.sha256) &&
          !JSON.stringify(journal).includes("/files/");
        return valid ? inventory : null;
      }, { ...approve, expected });
      assert.match(verified, /^[a-f0-9]{64}$/);
      editorInventorySha256 = verified;
    }
    phase = "activate reviewed backup";
    const restoreStarted = performance.now();
    let journalTicket = approve.ticket;
    if (restoreScreen) {
      await invoke("cancel_import", { ticket: approve.ticket });
      await page.evaluate(() => { location.hash = "#/"; });
      await page.getByRole("textbox", { name: "Message", exact: true }).fill(memberDraft);
      await expect.poll(() => invoke("chat_draft_read", { key: "new/home" })).toBe(memberDraft);
      await page.evaluate(() => { location.hash = "#/settings/data"; });
      await page.getByRole("button", { name: "Review earlier device data" }).click();
      await expect(page.getByText("Review backup restoration", { exact: true })).toBeVisible();
      phase = "unsaved draft blocks native restore before inventory";
      await page.getByRole("button", { name: "Replace data & restore backup" }).click();
      await expect(page.getByText(/Save your edits, send or clear chat drafts/)).toBeVisible();
      assert.equal((await invoke("data_info")).restoreId, null);
      await page.getByRole("button", { name: "Cancel import", exact: true }).click();
      phase = "clear disposable drafts before approving restore";
      for (const [route, label] of briefs) {
        await page.evaluate(route => { location.hash = "#/" + route; }, route);
        await page.getByLabel(label, { exact: true }).fill("");
      }
      await page.evaluate(() => { location.hash = "#/"; });
      await page.getByRole("textbox", { name: "Message", exact: true }).fill("");
      await expect.poll(() => invoke("chat_draft_read", { key: "new/home" })).toBeFalsy();
      await page.evaluate(() => { location.hash = "#/settings/data"; });
      await page.getByRole("button", { name: "Review earlier device data" }).click();
      phase = "confirm native restore through Data and backups";
      const reloaded = page.waitForEvent("load", { timeout: 30000 });
      await page.getByRole("button", { name: "Replace data & restore backup" }).click();
      await reloaded;
      phase = "confirm restored account after desktop reload";
      if (!(await invoke("auth_status"))) assert.equal(await login(a), uid);
      await expect.poll(() => invoke("data_info").then(info => info.restoreId).catch(() => null),
        { timeout: 30000 }).toMatch(/^[0-9a-f-]{36}$/);
      const inventory = await page.evaluate(async ({ owner, ticket, fingerprint }) => {
        const { designStore } = await import("/src/ui/design-recovery.ts");
        const db = await designStore(owner);
        const prefix = "before-import:";
        return new Promise((resolve, reject) => {
          const found = [];
          const scan = db.transaction("projects").objectStore("projects")
            .openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
          scan.onsuccess = () => {
            const row = scan.result;
            if (!row) return resolve(found.length === 1 ? found[0] : null);
            const key = String(row.key).slice(prefix.length);
            if (key !== ticket && row.value.fingerprint === fingerprint &&
                row.value.version === 2 && row.value.counts?.media === 1 &&
                row.value.counts?.thumbnail === 1) found.push({ key, digest: row.value.inventorySha256 });
            row.continue();
          };
          scan.onerror = () => reject(scan.error);
        });
      }, { owner, ...approve });
      journalTicket = inventory?.key;
      assert(journalTicket && journalTicket !== approve.ticket);
      const backups = join(base, profile, "owners", owner, "backups");
      const journals = readdirSync(backups).filter(name => /^restore-[a-f0-9-]{36}[.]jsonl$/.test(name));
      const linked = journals.some(name => {
        const entries = readFileSync(join(backups, name), "utf8").trim().split("\n")
          .map(line => JSON.parse(line));
        return entries[0].fingerprint === approve.fingerprint &&
          entries.some(entry => entry.phase === "verified" && entry.editorInventorySha256 === inventory.digest);
      });
      assert(linked);
    } else {
      const result = await invoke("import_legacy", { ...approve, approved: true, editorInventorySha256 });
      if (testAssets) {
        const event = readFileSync(result.journal, "utf8").trim().split("\n")
          .map(line => JSON.parse(line)).find(record => record.phase === "verified");
        assert.equal(event.editorInventorySha256, editorInventorySha256);
      }
    }
    metrics.add("isolated_restore", restoreStarted);
    const restoredId = (await invoke("data_info")).restoreId;
    assert.match(restoredId, /^[0-9a-f-]{36}$/);
    await assert.rejects(
      invoke("import_legacy", { ...approve, approved: true }),
      /IMPORT|expired/i,
    );
    for (let pass = 1; pass <= 2; pass++) {
      phase = "restored account restart " + pass;
      await logout();
      assert.equal((await invoke("data_info")).restoreId, null);
      await closeApp();
      await open(profile);
      assert.equal(await login(a), uid);
      assert.equal((await invoke("data_info")).restoreId, restoredId);
      if (testAssets) {
        assert(await page.evaluate(async ({ owner, ticket, fingerprint }) => {
          const { designStore } = await import("/src/ui/design-recovery.ts");
          const db = await designStore(owner);
          return new Promise((resolve, reject) => {
            const q = db.transaction("projects").objectStore("projects").get("before-import:" + ticket);
            q.onsuccess = () => resolve(q.result?.fingerprint === fingerprint && q.result.records.length >= 2);
            q.onerror = () => reject(q.error);
          });
        }, { owner, ...approve, ticket: journalTicket }));
      }
      assert.equal(
        (await invoke("list_conversations", { query: afterSnapshot })).length,
        0,
      );
      const matches = await invoke("list_conversations", { query: title });
      assert.equal(matches.length, 1);
      assert.equal(matches[0].id, id);
      assert(await answerPresent(id));
      assert(await projectPresent());
      const restored = await invoke("agent_task_get", { id: task.id });
      assert(restored.restored);
      assert.equal(restored.status, "waiting_for_input");
      assert.equal(restored.steps[0].receipt, null);
      assert.equal(restored.steps[0].previousReceipts.length, 1);
      await assert.rejects(
        invoke("agent_task_run", { id: task.id }),
        /TASK_REVIEW_REQUIRED|review/i,
      );
      assert((await invoke("auth_status")).storageKey === owner);
      if (reviewDecision) {
        phase = "reopen pending decision " + pass;
        await page.evaluate(() => {
          location.hash = "#/tasks";
        });
        await page
          .getByRole("heading", { name: task.goal, exact: true })
          .waitFor();
        await expect(
          page.getByRole("button", { name: "Run eligible checks" }),
        ).toBeDisabled();
        assert.equal(
          await page.evaluate(
            (key) => localStorage.getItem("omniwright.pending-task:" + key),
            owner,
          ),
          task.id,
        );
        if (pass === 1) {
          // Make the original decision second in the list before restarting.
          await invoke("agent_task_create", {
            conversationId: taskConversation.id,
            plan: { goal: "A more recent task", steps: [task.steps[0].spec] },
          });
          assert.notEqual((await invoke("agent_tasks"))[0].id, task.id);
        }
      }
    }
    phase = "restored provider opt-in";
    const disabled = JSON.parse(await invoke("api_models_json"));
    assert.equal(disabled.connections.length, 1);
    assert.equal(disabled.connections[0].enabled, false);
    config.connections[0].name = connection;
    const resumed = JSON.parse(
      await invoke("save_api_models_json", { json: JSON.stringify(config) }),
    );
    inspectRestore = true;
    await send(id, resumed.connections[0].id);
    inspectRestore = false;
    assert(restoredRequests.some((r) => r.prompt && r.history));
    assert(!restoredRequests.some((r) => r.foreign));
    const restored = await invoke("agent_task_get", { id: task.id });
    await logout();
    phase = "B denied restored task";
    assert.notEqual(await login(b), uid);
    if (reviewDecision) {
      await page.evaluate(() => {
        location.hash = "#/tasks";
      });
      await page.getByText(/No saved tasks yet/).waitFor();
      assert.equal(
        await page.getByRole("heading", { name: task.goal }).count(),
        0,
      );
    }
    assert(!(await list(title)));
    for (const command of [
      "agent_task_run",
      "agent_task_bind",
      "agent_task_skip",
      "agent_task_cancel",
    ]) {
      await assert.rejects(
        invoke(command, {
          id: task.id,
          revision: restored.revision,
          stepId: "read-current",
          conversationId: bChat.id,
        }),
        /NOT_FOUND|not found/i,
      );
    }
    await logout();
    assert.equal(await login(a), uid);
    assert.deepEqual(await invoke("agent_task_get", { id: task.id }), restored);
    if (reviewDecision) {
      phase = "keyboard review after switch";
      await page.evaluate(() => {
        location.hash = "#/tasks";
      });
      await page
        .getByRole("heading", { name: task.goal, exact: true })
        .waitFor();
      const review = page.getByRole("button", {
        name: "Review saved conversation",
      });
      const runButton = page.getByRole("button", {
        name: "Run eligible checks",
      });
      await expect(runButton).toBeDisabled();
      for (
        let i = 0;
        i < 60 &&
        !(await review.evaluate((el) => document.activeElement === el));
        i++
      )
        await page.keyboard.press("Tab");
      await expect(review).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(runButton).toBeEnabled();
      const reviewed = await invoke("agent_task_get", { id: task.id });
      assert.equal(reviewed.restored, false);
      assert.equal(reviewed.steps[0].attempts, 0);
      assert(reviewed.steps[0].binding.approvedAt > 0);
      await page.getByText(/Approval expires at/).waitFor({ timeout: 5000 });
      assert.equal(
        reviewed.steps[0].binding.conversationId,
        taskConversation.id,
      );
      assert.equal(
        await page.evaluate(
          (key) => localStorage.getItem("omniwright.pending-task:" + key),
          owner,
        ),
        null,
      );
      phase = "task approval expires on same-owner reauthentication";
      await logout();
      assert.equal(await login(a), uid);
      const expired = await invoke("agent_task_run", { id: task.id });
      assert.equal(expired.status, "waiting_for_input");
      assert.equal(expired.steps[0].binding, null);
      assert.equal(expired.steps[0].attempts, 0);
      assert.equal(expired.steps[0].receipt, null);
      assert.equal(expired.steps[0].previousReceipts.length, 1);
    }
  }
  await assetCheck("read", firstPreview);
  await assetCheck("clear");
  if (accessMatrix) {
    phase = "pause A before final chunk";
    const count = requests.length;
    let settled = false;
    const pending = send(id, accountId, pausedPrompt)
      .then(
        () => true,
        () => false,
      )
      .finally(() => (settled = true));
    await expect.poll(() => !!pendingChunk, { timeout: 10000 }).toBe(true);
    phase = "logout during stream";
    await page.evaluate(() => (location.hash = "#/settings/account"));
    const signOut = page.getByRole("button", {
      name: "Sign out of Omniwright",
      exact: true,
    });
    for (const accept of [false, true]) {
      phase = accept
        ? "confirm stopping active chat"
        : "cancel stopping active chat";
      await signOut.click({ timeout: 6000 });
      const dialog = page.getByRole("dialog", { name: "Sign out now?" });
      await dialog.waitFor({ timeout: 6000 });
      assert.match(await dialog.innerText(), /Stop all active chat/);
      const stay = dialog.getByRole("button", { name: "Stay signed in" });
      assert(await stay.evaluate((el) => el === document.activeElement));
      if (accept)
        await dialog.getByRole("button", { name: "Sign out now" }).click();
      else await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 6000 });
      if (!accept) {
        assert.equal((await invoke("auth_status")).id, uid);
        assert.equal((await invoke("active_chats")).length, 1);
      }
    }
    await expect.poll(() => invoke("auth_status")).toBeNull();
    signedInEmail = undefined;
    await page
      .getByRole("textbox", { name: "Message", exact: true })
      .waitFor({ timeout: 5000 });
    assert.notEqual(await login(b), uid);
    phase = "release stale stream under B";
    const bUsage = await invoke("get_usage");
    pendingChunk();
    await expect.poll(() => settled, { timeout: 5000 }).toBe(true);
    assert.equal(await pending, true);
    assert.deepEqual(await invoke("get_usage"), bUsage);
    assert.deepEqual(await invoke("active_chats"), []);
    assert.deepEqual(await invoke("agent_tasks"), []);
    const bMessages = (await invoke("get_conversation", { id: bChat.id }))
      .messages;
    for (const text of [pausedPrompt, delayedAnswer]) {
      assert(!JSON.stringify(bMessages).includes(text));
      assert(!(await page.locator("body").innerText()).includes(text));
    }
    phase = "verify B outgoing prompt after late work";
    privateStoreMarkers.push(pausedPrompt, delayedAnswer);
    replyOwner = "B";
    await send(bChat.id, JSON.parse(second).connections[0].id);
    assert.equal(privateStoreLeaks, 0);
    replyOwner = "A";
    await logout();
    assert.equal(await login(a), uid);
    const messages = (await invoke("get_conversation", { id })).messages;
    assert(!JSON.stringify(messages).includes(delayedAnswer));
    assert.equal(messages.filter((m) => m.content === pausedPrompt).length, 1);
    assert.equal(
      await invoke("chat_draft_read", { key: "conversation/" + id }),
      privateDraft,
    );
    assert.equal(requests.length, count + 2);
    assert.equal(accessChecks.length, 2);
    check("late stream leaves the next owner's usage and execution history unchanged", true);
  }
  if (process.env.OMNIWRIGHT_QA_EXPIRY_MATRIX === "1") {
    assert(local && process.connected);
    const { checkForcedExpiry } = await import("./qa-forced-expiry.mjs");
    await checkForcedExpiry({
      page, invoke, login, a, b, uid, marker,
      stage: (name) => { phase = name; },
      logout: async (email) => {
        signedInEmail = email;
        await logout();
      },
    });
    process.disconnect();
  }
  await logout();
  if (process.env.OMNIWRIGHT_QA_BROWSER === "1") {
    phase = "native browser return";
    const browserStarted = performance.now();
    const { verifyBrowserReturn } = await import("./verify-browser-return.mjs");
    report.browserReturn = await verifyBrowserReturn({
      invoke, page: () => page, uid, staged, open, closeApp, profile, logout, a,
      async withPeer(checkPeer) {
        const main = { page, browser, child, trusted, signedInEmail };
        page = browser = child = signedInEmail = undefined;
        trusted = false;
        try {
          await open(control, port + 10);
          return await checkPeer();
        } finally {
          try {
            await closeApp();
          } finally {
            ({ page, browser, child, trusted, signedInEmail } = main);
          }
        }
      },
      signedIn: () => { signedInEmail = a.email; },
    });
    metrics.add("browser_return", browserStarted);
  }
  if (testOtp) {
    phase = "native email code on protected destination";
    const otpStarted = performance.now();
    const received = once(process, "message");
    await page.evaluate(() => {
      location.hash = "#/images";
    });
    await page.getByRole("button", { name: "Email code", exact: true }).click();
    await page.getByLabel("Email", { exact: true }).fill(a.email);
    await page.getByRole("button", { name: "Send code", exact: true }).click();
    const field = page.getByLabel("Email code", { exact: true });
    await field.waitFor({ timeout: 10000 });
    const [{ proof }] = await Promise.race([
      received,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("Missing local delivery")), 5000).unref(),
      ),
    ]);
    assert(/^\d{8}$/.test(proof));
    await field.fill(proof === "00000000" ? "00000001" : "00000000");
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("alert", {}).waitFor({ timeout: 10000 });
    assert.equal(await invoke("auth_status"), null);
    assert((await field.inputValue()) === "");
    await field.fill(proof);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page
      .getByLabel("What should the image communicate?", { exact: true })
      .waitFor({ timeout: 15000 });
    const account = await invoke("auth_status");
    assert(
      account.id === uid && account.email === a.email && !("token" in account),
    );
    signedInEmail = a.email;
    await logout();
    metrics.add("email_code_return", otpStarted);
    phase = "native email code replay";
    await assert.rejects(
      invoke("auth_code", { email: a.email, code: proof }),
      /AUTH_CODE_INVALID_OR_EXPIRED|expired/i,
    );
    assert.equal(await invoke("auth_status"), null);
    process.disconnect();
  }
  await closeApp();
  check("no alias, private preview, local extension value or endpoint marker in any request", privateStoreLeaks === 0);
  if (testApiKeys) {
    check("A and B used distinct credentials at their own loopback endpoints",
      credentialMismatches === 0 && credentialCounts.every((count) => count > 0));
  }
  phase = "control reopen";
  await open(control);
  const rows = await invoke("list_conversations", { query: null });
  assert(rows.length === 1 && rows[0].title === sentinel);
  report.controlPassed = true;
  assert.deepEqual(report.events, ["G", "A", "G", "B", "restart", "A"]);
  report.missing = required.filter((name) => !(name in report.checks));
  report.status =
    !report.missing.length && Object.values(report.checks).every(Boolean)
      ? "passed"
      : "failed";
} catch (error) {
  report.blockedAt = phase;
  report.failure = error?.name ?? "unknown";
  report.automationPhase = error.qaPhase;
  report.automationCode = error.cause?.code;
  report.failedCommand = error.command;
  report.ownerFailure = error.ownerInfo;
  if (/^[A-Z][A-Z0-9_]{1,80}$/.test(error.message || ""))
    report.failureCode = error.message;
  if (page) {
    report.failureView = await page
      .evaluate(() => ({
        route: location.hash,
        codeVisible: !!document.querySelector(".code-start-brief")?.getClientRects().length,
        codeGate: !!document.querySelector(".task-surface .panel-loading"),
        codeSelected: !!document.querySelector(".task-surface .workspace-agent [role=log]"),
        codeMounted: !!document.querySelector(".task-surface .workspace-agent"),
        codeLink: !!document.querySelector('a[href="#/code"]'),
        ...(document.querySelector(".brief-video")
          ? {
              pngOptions: document.querySelectorAll(
                'select[aria-label="Shared PNG"] option',
              ).length,
              editorReady: !!document.querySelector(
                'iframe[title="Video editor"]',
              )?.contentWindow?.filmcraft,
              hasMedia: !!document
                .querySelector('iframe[title="Video editor"]')
                ?.contentWindow?.filmcraft?.files()
                .some((item) => item.kind === "blob"),
            }
          : {}),
        alertCount: document.querySelectorAll('[role="alert"]').length,
        briefs: [
          ...document.querySelectorAll(
            ".code-start-brief textarea,.workspace-brief textarea",
          ),
        ].map((node) => ({
          label: node.closest("label")?.textContent?.trim(),
          characters: node.value.length,
        })),
      }))
      .catch(() => null);
  }
  report.line = String(error?.stack ?? "").match(
    /verify-account-isolation\.mjs:(\d+)/,
  )?.[1];
} finally {
  try {
    await closeApp();
  } catch {
    report.status = "blocked";
  }
  for (const folder of codeFolders) {
    try {
      rmSync(folder, { recursive: true, maxRetries: 8, retryDelay: 250 });
    } catch (error) {
      report.cleanupError = error.code;
      report.status = "blocked";
    }
  }
  for (const dir of profiles) {
    try {
      // The WebView can release its profile files after the desktop process exits.
      for (let attempt = 0; ; attempt++) {
        try {
          rmSync(dir, {
            recursive: true,
            force: true,
            maxRetries: 4,
            retryDelay: 125,
          });
          break;
        } catch (error) {
          if (
            attempt >= 4 ||
            !["EPERM", "EBUSY", "ENOTEMPTY"].includes(error.code)
          )
            throw error;
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      report.cleanup.push(true);
    } catch (error) {
      report.cleanup.push(false);
      report.cleanupError = error.code;
      report.status = "blocked";
    }
  }
  pendingChunk?.();
  model.closeAllConnections();
  model.close();
  if (trusted || report.cleanup.length) metrics.write();
  const result = JSON.stringify(report, null, 2);
  if (recovery && report.status === "passed")
    writeFileSync("artifacts/recovery-" + run + ".json", JSON.stringify(recoveryReceipt, null, 2));
  if (accessMatrix && report.status === "passed")
    writeFileSync(
      "artifacts/access-native-" + run + ".json",
      JSON.stringify(
        {
          run,
          accessChecks,
          ...(offlineLogout
            ? { offlineLogout: true }
            : { lostLogoutReply: true }),
          repeatedLogout: true,
          ...(restartOffline
            ? {
                offlineRestart: true,
                signInBlocked: true,
                guestDraftIntact: true,
                memberRecovered: true,
                offlineModelCalls,
              }
            : {}),
          confirmAndCancel: true,
          lateReplyDiscarded: true,
        },
        null,
        2,
      ),
    );
  if (deviceChecks && report.status === "passed") {
    assert.deepEqual(observedDevice, ["A", "G", "B", "A-restored"]);
    writeFileSync("artifacts/device-native-" + run + ".json", JSON.stringify({
      run, observed: observedDevice, theme: "dark", modulesVerified: sharedModules.length,
      reinstalled: false, sharedMode: false,
    }, null, 2));
  }
  if (report.status === "passed") {
    if (timedVideoEvidence) {
      writeFileSync("artifacts/video-native-" + run + "/receipt.json",
        JSON.stringify(timedVideoEvidence, null, 2));
    }
    if (crossEditorEvidence) {
      writeFileSync("artifacts/four-editor-task-" + run + ".json",
        JSON.stringify({ run, ...crossEditorEvidence }, null, 2));
    }
    if (codeOwnerEvidence) {
      writeFileSync("artifacts/code-owner-" + run + ".json", JSON.stringify({
        ...codeOwnerEvidence, projectFixturesRemoved: true,
      }, null, 2));
    }
    if (onboarding) {
      writeFileSync("artifacts/onboarding-native-" + run + ".json", JSON.stringify({
        run, ...onboarding,
      }, null, 2));
    }
    if (testSharing)
      writeFileSync(
        "artifacts/sharing-native-" + run + ".json",
        JSON.stringify(sharingEvidence),
      );
    if (testCode)
      writeFileSync(
        "artifacts/code-native-" + run + ".json",
        JSON.stringify(codeEvidence),
      );
    if (testOtp) {
      writeFileSync(
        "artifacts/otp-native-" + run + ".json",
        JSON.stringify({
          run,
          wrongCodeCleared: true,
          ownerMatched: true,
          destination: "images",
          replayDenied: true,
        }),
      );
    }
    writeFileSync(
      "artifacts/task-model-" + run + ".json",
      JSON.stringify({
        run,
        progressVisible: true,
        privateFieldsExcluded: 4,
        unchangedRevision: true,
      }),
    );
  }
  if (reviewDecision && report.status === "passed") {
    writeFileSync(
      "artifacts/decision-native-" + run + ".json",
      JSON.stringify(
        {
          run,
          olderTaskResumed: true,
          reauthenticationRevokedApproval: true,
          otherOwnerEmpty: true,
          keyboardOnly: true,
          attemptsAfterReview: 0,
          selectionCleared: true,
        },
        null,
        2,
      ),
    );
  }
  if (testAssets && report.status === "passed") {
    writeFileSync(
      "artifacts/assets-native-" + run + ".json",
      JSON.stringify(
        {
          run,
          sameProjectKey: true,
          thumbnail: true,
          videoBlob: true,
          guestEmpty: true,
          restart: true,
          independentDeletion: true,
          ...(restoreCopy ? { linkedInventory: true } : {}),
        },
        null,
        2,
      ),
    );
  }
  if (restoreCopy && report.status === "passed") {
    writeFileSync(
      "artifacts/restored-native-" + run + ".json",
      JSON.stringify(
        {
          run,
          restarts: 2,
          search: true,
          historyInRequest: true,
          foreignMarkers: false,
          replayRejected: true,
          otherOwnerDenied: ["run", "bind", "skip", "cancel"],
        },
        null,
        2,
      ),
    );
  }
  if (kitRoot && report.status === "passed") {
    writeFileSync(
      "artifacts/sdk-native-" + run + ".json",
      JSON.stringify(
        {
          run,
          kits,
          manual: true,
          ...(kitProofs ? { localSignedExamples: true, taskReads: 10, automaticRunsBeforeReview: 0, duplicateAttempts: 0 } : {}),
          revocation: true,
          ownerSwitch: true,
          removal: true,
        },
        null,
        2,
      ),
    );
  }
  console.log(result);
  if ((testOtp || restartOffline || process.env.OMNIWRIGHT_QA_EXPIRY_MATRIX === "1") && process.connected) process.disconnect();
  mkdirSync("artifacts", { recursive: true });
  writeFileSync("artifacts/isolation-" + run + ".json", result);
  process.exitCode = { passed: 0, failed: 1, blocked: 2 }[report.status];
}

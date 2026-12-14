// Real desktop WebDriver test. Requires an already built native binary and tauri-driver on port 4444.
// No browser-only substitute and no mocked IPC are used by this script.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const binary = resolve(
  process.env.OMNIWRIGHT_E2E_BINARY ||
    process.env.PROMPT_ROUTER_E2E_BINARY ||
    "src-tauri/target/x86_64-pc-windows-msvc/release/omniwright.exe",
);
if (!existsSync(binary))
  throw new Error(
    "BLOCKED: build the native desktop executable before running desktop end-to-end tests.",
  );
const endpoint = "http://127.0.0.1:4444";
let session;
async function call(path, method = "GET", body) {
  const r = await fetch(endpoint + path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await r.json();
  if (!r.ok || result.value?.error)
    throw new Error(result.value?.message || "WebDriver request failed.");
  return result.value;
}
async function execute(script, args = []) {
  return call(`/session/${session}/execute/sync`, "POST", { script, args });
}
async function waitFor(script) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await execute(script)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Desktop UI did not reach the expected state.");
}
try {
  const value = await call("/session", "POST", {
    capabilities: { alwaysMatch: { "tauri:options": { application: binary } } },
  });
  session = value.sessionId;
  if (!session)
    throw new Error("tauri-driver did not return a session identifier.");
  await waitFor("return document.querySelector('.app-shell') !== null");
  const runtime = await execute("return !!window.__TAURI_INTERNALS__");
  assert.equal(runtime, true, "Expected the real Tauri runtime");
  const screenshot = await call(`/session/${session}/screenshot`);
  mkdirSync("artifacts", { recursive: true });
  writeFileSync(
    "artifacts/native-desktop.png",
    Buffer.from(screenshot, "base64"),
  );
  console.log(
    "PASS: actual Tauri process launched, Solid UI initialized, and native-runtime screenshot captured. Inference, import, cancellation, restart and installer scenarios require the documented follow-up desktop acceptance checks.",
  );
} finally {
  if (session) await call(`/session/${session}`, "DELETE");
}

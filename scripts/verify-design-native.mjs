import { signInForNativeCheck } from "./qa-account.mjs";
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import { createServer, preview } from "vite";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifyPluginFixture } from "./verify-plugin-fixture.mjs";
const reload = process.argv.includes("--reload");
const release = process.argv.includes("--release");
const origin = release ? "http://tauri.localhost" : "http://127.0.0.1:1420";
const address = { host: "127.0.0.1", port: 1420, strictPort: true };
const server = release
  ? undefined
  : reload
    ? await preview({ preview: address })
    : await createServer({ server: address });
let app;
try {
  if (!reload) await server?.listen();
  const profile = "system-e2e-" + randomUUID().slice(0, 8),
    url = "http://127.0.0.1:9387";
  if (
    await fetch(url + "/json").then(
      () => true,
      () => false,
    )
  )
    throw Error("QA port 9387 is already in use");
  const build = release ? "x86_64-pc-windows-msvc/release" : "debug";
  const catalog = JSON.parse(
    readFileSync("artifacts/module-packs/catalog.json", "utf8"),
  );
  const data = process.env.APPDATA;
  verifyPluginFixture(
    join(
      data,
      "com.promptrouter.desktop",
      "profiles",
      profile,
      "modules",
      catalog.build,
    ),
    catalog,
  );
  app = spawn(`src-tauri/target/${build}/omniwright.exe`, [], {
    env: {
      ...process.env,
      OMNIWRIGHT_PROFILE: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        (reload || release ? "--force-renderer-accessibility " : "") +
        "--remote-debugging-address=127.0.0.1 --remote-debugging-port=9387",
    },
    stdio: "ignore",
    windowsHide: true,
  });
  console.log("QA", profile, app.pid);
  let ok = false;
  for (let i = 0; i < 90; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      if (
        (await (await fetch(url + "/json")).json()).some((t) =>
          t.url.startsWith(origin + "/"),
        )
      ) {
        ok = true;
        break;
      }
    } catch {}
  }
  if (app.exitCode !== null || !ok) throw Error("No QA page");
  await new Promise((r) => setTimeout(r, 7000));
  const browser = await chromium.connectOverCDP(url);
  try {
    const page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => p.url().startsWith(origin + "/"));
    await signInForNativeCheck(page, profile);
  } finally {
    await browser.close();
  }
  for (const name of process.argv.includes("--video-4k")
    ? ["video-4k"]
    : process.argv.includes("--video")
      ? ["video"]
      : reload
        ? ["images"]
        : ["ui-ux", "images", "video"]) {
    let child = spawn(
      process.execPath,
      [
        join(
          "..",
          "Omniwright-" +
            (name === "ui-ux" ? "UIUX" : name === "images" ? "Image" : "Video"),
          "scripts",
          "verify-" + name + "-native.mjs",
        ),
        ...(reload ? ["--reload"] : []),
      ],
      {
        env: {
          ...process.env,
          OMNIWRIGHT_QA_CDP: url,
          OMNIWRIGHT_QA_ORIGIN: origin,
          OMNIWRIGHT_QA_PROFILE: profile,
          OMNIWRIGHT_QA_PID: release ? String(app.pid) : "",
        },
        stdio: "inherit",
        windowsHide: true,
        timeout: 600000,
      },
    );
    const [code, signal] = await once(child, "exit");
    if (code !== 0) throw Error(`${name} failed (${signal ?? code})`);
  }
} finally {
  app?.kill();
  await server?.close();
}

import {
  signInForNativeCheck,
  signOutForNativeCheck,
  superviseNative,
  nativeDataHome,
} from "./qa-account.mjs";
// Production asset protocol, one isolated QA profile. Disposable Omniwright login, no provider requests.
import { chromium, expect } from "@playwright/test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { verifyPluginFixture } from "./verify-plugin-fixture.mjs";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  rmSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import assert from "node:assert/strict";
const catalog = JSON.parse(
  readFileSync("artifacts/module-packs/catalog.json", "utf8"),
);
assert.equal(
  catalog.bundled,
  false,
  "Build the host and its optional plugin archives first",
);
const qualifyEditors = process.argv.includes("--qualify-editors");
if (qualifyEditors) {
  assert(
    process.argv.includes("--installed") &&
      process.argv.includes("--live-download"),
    "Editor qualification requires an installed desktop and pinned downloads",
  );
  assert.equal(
    catalog.host,
    JSON.parse(readFileSync("package.json", "utf8")).version,
  );
  assert.equal(
    catalog.target,
    (process.platform === "linux" ? "linux-" : "windows-") + process.arch,
  );
}
const expectedSessions = qualifyEditors ? 4 : 3;
const artifact = resolve(
  qualifyEditors ? "artifacts/editor-qualification" : "artifacts/module-native",
);
mkdirSync(artifact, { recursive: true });
rmSync(join(artifact, "result.json"), { force: true });
if (!process.send) {
  const profile = await superviseNative(process.argv[1], process.argv.slice(2));
  const result = join(artifact, "result.json");
  const report = JSON.parse(readFileSync(result, "utf8"));
  assert.equal(report.profile, profile);
  assert.equal(report.cleanup.revokedSessions, expectedSessions);
  report.cleanup.profileRemoved = true;
  writeFileSync(result, JSON.stringify(report, null, 2));
  process.exit(0);
}
const linux = process.platform === "linux";
const binary = resolve(
  linux
    ? "src-tauri/target/x86_64-unknown-linux-gnu/release/omniwright"
    : process.argv.includes("--installed")
      ? join(process.env.RUNNER_TEMP, "Omniwright-test", "omniwright.exe")
      : process.argv.includes("--release")
        ? "src-tauri/target/x86_64-pc-windows-msvc/release/omniwright.exe"
        : "src-tauri/target/debug/omniwright.exe",
);
const binaryDigest = () =>
  createHash("sha256").update(readFileSync(binary)).digest("hex");
const beforeLaunch = qualifyEditors ? binaryDigest() : undefined;
const profile = process.env.OMNIWRIGHT_QA_PROFILE,
  port = 9397,
  errors = [];
const qaIdentity = {
  email: process.env.OMNIWRIGHT_QA_EMAIL,
  password: process.env.OMNIWRIGHT_QA_PASSWORD,
};
delete process.env.OMNIWRIGHT_QA_EMAIL;
delete process.env.OMNIWRIGHT_QA_PASSWORD;
delete process.env.OMNIWRIGHT_QA_PROFILE;
let child,
  browser,
  page,
  pendingLogin,
  signedIn = false;
let revokedSessions = 0;
const base = nativeDataHome();
assert(
  qaIdentity.email && qaIdentity.password,
  "Missing protected native QA credentials",
);
let failureStage = "profile creation";
let cancelled = false,
  stopping;
assert.match(profile, /^module-qa-[a-f0-9-]{36}$/);
async function start() {
  if (cancelled) throw Error("QA cancelled");
  stopping = undefined;
  failureStage = "desktop launch";
  if (linux) {
    const { openWebKit } = await import("./webkit-native.mjs");
    page = await openWebKit(binary, profile, errors);
    browser = page;
  } else {
    const installed = process.argv.includes("--installed");
    const userData = installed
      ? join(base, "com.promptrouter.desktop", "profiles", profile, "webview")
      : undefined;
    if (installed) mkdirSync(userData, { recursive: true });
    child = spawn(binary, [], {
      env: {
        ...process.env,
        OMNIWRIGHT_PROFILE: profile,
        ...(installed ? { WEBVIEW2_USER_DATA_FOLDER: userData } : {}),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${process.argv.includes("--software-gpu") ? "--use-angle=swiftshader --enable-unsafe-swiftshader --enable-unsafe-webgpu " : ""}--disable-backgrounding-occluded-windows --disable-renderer-backgrounding --disable-background-timer-throttling --remote-debugging-address=127.0.0.1 --remote-debugging-port=${port}`,
      },
      windowsHide: true,
      stdio: "inherit",
    });
    let startup = "waiting for the WebView2 endpoint";
    await expect
      .poll(
        async () => {
          if (child.exitCode !== null)
            throw Error("QA desktop exited with code " + child.exitCode);
          try {
            const response = await fetch(`http://127.0.0.1:${port}/json`, {
              signal: AbortSignal.timeout(3000),
            });
            startup = "HTTP " + response.status;
            const targets = await response.json();
            startup += ", targets " + targets.length;
            return targets.some((t) => t.url.includes("tauri.localhost"));
          } catch (error) {
            startup = error.cause?.code ?? error.name;
            return false;
          }
        },
        { timeout: 60000 },
      )
      .toBe(true)
      .catch((error) => {
        const initialized =
          installed && existsSync(join(userData, "EBWebView"));
        console.error("WebView2 startup", { startup, installed, initialized });
        throw error;
      });
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    // WebView2 can advertise its target before Playwright sees the first navigation.
    await expect
      .poll(
        () => {
          page = browser
            .contexts()
            .flatMap((context) => context.pages())
            .find(
              (candidate) =>
                new URL(candidate.url()).hostname === "tauri.localhost",
            );
          return Boolean(page);
        },
        { timeout: 15000, message: "Waiting for the native Tauri page" },
      )
      .toBe(true);
    page.setDefaultTimeout(30000);
    if (installed) await page.setViewportSize({ width: 1280, height: 860 });
    page.on("pageerror", (error) => errors.push(error.message));
  }
  await page
    .getByRole("button", { name: /Hide sidebar|Show sidebar/ })
    .waitFor();
  failureStage = "wrong profile or existing session";
  const info = await page.evaluate(() =>
    window.__TAURI_INTERNALS__.invoke("data_info"),
  );
  assert(
    resolve(info.path, "../../..") ===
      resolve(base, "com.promptrouter.desktop", "profiles", profile),
    "Unexpected native QA profile",
  );
  assert(
    (await page.evaluate(() =>
      window.__TAURI_INTERNALS__.invoke("auth_status"),
    )) === null,
    "Expected a fresh guest profile before QA login",
  );
  if (cancelled) throw Error("QA cancelled");
  failureStage = "verified sign-in";
  pendingLogin = signInForNativeCheck(page, profile, qaIdentity, (stage) => {
    failureStage = stage;
  });
  await pendingLogin;
  signedIn = true;
  failureStage = "module checks";
  return page.evaluate(async () => {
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
    return {
      path: (await qaInvoke("data_info")).path,
      modules: await qaInvoke("desktop_modules"),
    };
  });
}
function stop() {
  return (stopping ??= stopOnce());
}
async function stopOnce() {
  try {
    if (pendingLogin) {
      failureStage = "session revocation";
      const revoked = await signOutForNativeCheck(
        page,
        profile,
        qaIdentity.email,
        pendingLogin,
      );
      assert(!signedIn || revoked, "Missing QA session at logout");
      if (revoked) revokedSessions++;
    }
  } finally {
    signedIn = false;
    pendingLogin = undefined;
    try {
      await browser?.close();
    } finally {
      page = browser = undefined;
      await stopProcess();
    }
  }
}
async function stopProcess() {
  browser = undefined;
  if (linux) return;
  if (child && child.exitCode === null) {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exited;
  }
  child = undefined;
  await expect
    .poll(
      async () => {
        try {
          await fetch(`http://127.0.0.1:${port}/json`);
          return false;
        } catch {
          return true;
        }
      },
      { timeout: 15000 },
    )
    .toBe(true);
}
async function activate(control) {
  if (linux || !process.argv.includes("--installed")) return control.click();
  // Use the keyboard in the service desktop, retaining visibility and enabled checks.
  await control.waitFor();
  await expect(control).toBeEnabled({ timeout: 30000 });
  await control.press("Enter");
}
async function cancel() {
  if (cancelled) return;
  cancelled = true;
  process.exitCode = 1;
  try {
    await stop();
  } catch {
    console.error("QA cancellation could not confirm all revocations.");
  } finally {
    console.error("Native test cancelled", {
      revokedSessions,
    });
    process.exit(1);
  }
}
process.once("SIGINT", cancel);
process.once("SIGTERM", cancel);
try {
  const first = await start();
  console.log("Opened production base desktop");
  assert(first.path.includes(profile));
  assert(first.modules.every((row) => !row.available && !row.installed));
  const code = catalog.modules.find((m) => m.id === "code").listing;
  const codeLink = () =>
    page.getByRole("link", { name: code.name, exact: true });
  for (const name of [code.name, "UI/UX", "Images", "Video"])
    assert.equal(
      await page.getByRole("link", { name, exact: true }).count(),
      0,
    );
  assert.equal(await page.locator(".code-workspace").count(), 0);
  failureStage = "open plugins";
  await activate(page.getByRole("link", { name: "Plugins", exact: true }));
  await page.getByRole("heading", { name: "Desktop plugins" }).waitFor();
  await expect
    .poll(() =>
      page
        .getByRole("button", { name: "Download and install", exact: true })
        .count(),
    )
    .toBe(4);
  for (const row of first.modules) {
    const listing = catalog.modules.find((m) => m.id === row.id).listing;
    assert.deepEqual(row.listing, listing);
    assert(
      await page.evaluate(({ name, description, logo }) => {
        const card = Array.from(document.querySelectorAll(".plugin-card")).find(
          (item) => item.getAttribute("aria-label") === name,
        );
        return (
          card?.querySelector("p")?.textContent === description &&
          card.querySelector(".plugin-icon path")?.getAttribute("d") ===
            logo.path
        );
      }, listing),
    );
  }
  await activate(page.locator("details.plugin-local > summary"));
  const hardware = await page.evaluate(async () => {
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
    return qaInvoke("plugin_hardware");
  });
  assert.equal(hardware.os, linux ? "linux" : "windows");
  failureStage = "extension lifecycle";
  assert(hardware.workers > 0 && hardware.totalMiB > 0);
  await page.evaluate(
    (source) => {
      const file = new File([source], "example.owplugin");
      const transfer = new DataTransfer();
      transfer.items.add(file);
      const input = document.querySelector('input[accept^=".owplugin"]');
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
    readFileSync("sdk/example/example.echo-0.1.0.owplugin", "utf8"),
  );
  await activate(page.getByRole("button", { name: "Approve and install" }));
  await page.evaluate(() => {
    const input = document.querySelector(".settings-block textarea");
    input.value = "SDK command passed";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await activate(page.getByRole("button", { name: "Echo text" }));
  await expect
    .poll(() =>
      page.evaluate(
        () => document.querySelector(".settings-block output")?.textContent,
      ),
    )
    .toBe("SDK command passed");
  await page.evaluate(
    (source) => {
      const pack = JSON.parse(source);
      pack.manifest.version = "0.1.1";
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(pack)], "update.owplugin"));
      const input = document.querySelector('input[accept^=".owplugin"]');
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    },
    readFileSync("sdk/example/example.echo-0.1.0.owplugin", "utf8"),
  );
  await activate(page.getByRole("button", { name: "Approve update" }));
  await activate(page.getByRole("button", { name: "Disable", exact: true }));
  await activate(
    page.getByRole("button", { name: "Approve rollback to 0.1.0" }),
  );
  await activate(page.getByRole("button", { name: "Enable", exact: true }));
  await activate(
    page.getByRole("button", { name: "Remove and erase extension data" }),
  );
  console.log("Verified native hardware API and local extension lifecycle");
  await page.screenshot({ path: join(artifact, "base-desktop.png") });
  const liveDownload = process.argv.includes("--live-download");
  async function installModules() {
    for (const module of catalog.modules) {
      failureStage = "install " + module.id;
      const heading = module.listing.name;
      // The native install may finish before the UI unlocks the next action.
      await expect
        .poll(
          () =>
            page.evaluate((name) => {
              const article = Array.from(
                document.querySelectorAll("article"),
              ).find((el) => el.querySelector("h2")?.textContent === name);
              const button = Array.from(
                article?.querySelectorAll("button") ?? [],
              ).find((b) => b.textContent.trim() === "Download and install");
              if (!button || button.disabled) return false;
              button.click();
              return true;
            }, heading),
          {
            timeout: 15000,
            message: "Wait for enabled install button for " + heading,
          },
        )
        .toBe(true);
      await expect
        .poll(
          async () =>
            page.evaluate(async (id) => {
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

              const error = document.querySelector('[role="alert"]');
              if (error) throw Error(error.textContent);
              const rows = await qaInvoke("desktop_modules");
              return rows.find((r) => r.id === id)?.installed;
            }, module.id),
          { timeout: 180000 },
        )
        .toBe(true);
      console.log("Verified native download", module.id, module.sha256);
    }
  }
  if (liveDownload) await installModules();
  await stop();
  const root = join(dirname(first.path), "..", "..", "modules", catalog.build);
  verifyPluginFixture(root, catalog, liveDownload);
  const second = await start();
  console.log("Opened desktop with verified packs");
  if (liveDownload) {
    for (const m of catalog.modules) {
      const offered = await page.evaluate(async (id) => {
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
        return qaInvoke("module_check", { id });
      }, m.id);
      if (offered) {
        assert.equal(offered.id, m.id);
        assert.match(offered.sha256, /^[a-f0-9]{64}$/);
      }
      console.log(
        "Verified live update lookup",
        m.id,
        offered?.version ?? "current",
      );
    }
  }
  assert(second.modules.every((row) => row.available && row.installed));
  const status = await page.evaluate(async (catalog) => {
    const results = [];
    for (const module of catalog.modules) {
      const file =
        module.files.find((row) => row.path.endsWith(".wasm.gz")) ??
        module.files.find((row) => row.path.endsWith(".wasm")) ??
        module.files.find((row) => row.path.endsWith(".js"));
      const response = await fetch("/" + file.path);
      const data = new Uint8Array(await response.arrayBuffer());
      const hash = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", data)),
      )
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      results.push({
        id: module.id,
        status: response.status,
        sha256: hash,
        expected: file.sha256,
      });
    }
    return results;
  }, catalog);
  for (const row of status) {
    assert.equal(row.status, 200);
    assert.equal(row.sha256, row.expected);
  }
  console.log("Verified module assets through the native resource protocol");
  await codeLink().waitFor();
  assert.equal(
    await page.evaluate(() =>
      document.querySelector('a[href="#/code"] svg path')?.getAttribute("d"),
    ),
    code.logo.path,
  );
  await activate(codeLink());
  await page
    .getByRole("button", { name: "Open folder", exact: true })
    .waitFor();
  assert.equal(await page.locator(".code-workspace").count(), 1);
  await page.screenshot({ path: join(artifact, "installed-code.png") });
  const projects = await page.evaluate(
    async (kinds) => {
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

      const items = [];
      for (const kind of kinds)
        items.push(
          await qaInvoke("create_design_project", {
            name: "Plugin " + kind,
            description: "Isolated module QA",
            kind,
          }),
        );
      return items;
    },
    ["ui-ux", "images", "video"],
  );
  async function reopenEditors() {
    for (const project of projects) {
      failureStage = "reopen " + project.kind;
      const [name, title] = {
        "ui-ux": ["UI/UX", "UI/UX projects"],
        images: ["Images", "Image gallery"],
        video: ["Video", "Video timelines"],
      }[project.kind];
      await activate(
        page
          .getByRole("navigation", { name: "Workspace" })
          .getByRole("link", { name, exact: true }),
      );
      for (const other of projects.filter(
        (item) => item.kind !== project.kind,
      )) {
        await expect(
          page.getByRole("button", { name: "Open " + other.name, exact: true }),
        ).toHaveCount(0);
      }
      console.log("Opening native editor", project.kind);
      await activate(
        page.getByRole("button", { name: "Open " + project.name, exact: true }),
      );
      await expect
        .poll(
          () =>
            page
              .locator(
                '.design-studio-surface[data-project-ready="' +
                  project.id +
                  '"]',
              )
              .count(),
          { timeout: 90000 },
        )
        .toBe(1);
      if (linux) {
        assert(
          await page.evaluate(() => {
            function bounded(doc) {
              return (
                [...doc.querySelectorAll("canvas")].every(
                  (el) => el.width < 6000 && el.height < 6000,
                ) &&
                [...doc.querySelectorAll("iframe")].every(
                  (frame) =>
                    frame.contentDocument && bounded(frame.contentDocument),
                )
              );
            }
            return bounded(document);
          }),
          "Editor canvas must remain bounded to the viewport",
        );
      } else
        for (const frame of page.frames())
          for (const canvas of await frame.locator("canvas").all())
            assert(
              await canvas.evaluate(
                (element) => element.width < 6000 && element.height < 6000,
              ),
              "Editor canvas must remain bounded to the viewport",
            );
      await page.screenshot({
        path: join(artifact, "installed-" + project.kind + ".png"),
      });
      console.log("Opened native editor", project.kind);
      await activate(
        page.getByRole("button", { name: "Back to " + title, exact: true }),
      );
    }
  }
  await reopenEditors();
  // Only module assets are scheduled for deletion; the session and its storage remain native.
  const removed = qualifyEditors ? catalog.modules.map((m) => m.id) : ["code"];
  const kept = await page.evaluate(async (ids) => {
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

    const invoke = qaInvoke;
    const conversation = await invoke("create_conversation", {
      title: "Plugin removal keeps this chat",
      workspace: "chat",
      projectRoot: null,
    });
    for (const id of ids) await invoke("module_remove", { id });
    return conversation.id;
  }, removed);
  const pending = await page.evaluate(async () => {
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
    return qaInvoke("desktop_modules");
  });
  for (const id of removed) {
    const row = pending.find((item) => item.id === id);
    assert(row.available && row.pendingRestart && !row.installed);
  }
  await stop();
  const third = await start();
  for (const row of third.modules) {
    assert.equal(row.available, !removed.includes(row.id));
    assert.equal(row.installed, row.available);
    assert(!row.pendingRestart);
  }
  assert.equal(await codeLink().count(), 0);
  const stored = await page.evaluate(async (id) => {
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
    return qaInvoke("get_conversation", { id });
  }, kept);
  assert.equal(stored.title, "Plugin removal keeps this chat");
  for (const id of removed) assert(!existsSync(join(root, id)));
  if (qualifyEditors) {
    await activate(page.getByRole("link", { name: "Plugins", exact: true }));
    await installModules();
    await stop();
    verifyPluginFixture(root, catalog, true);
    const fourth = await start();
    assert(
      fourth.modules.every(
        (row) => row.available && row.installed && !row.pendingRestart,
      ),
    );
    await activate(codeLink());
    await page
      .getByRole("button", { name: "Open folder", exact: true })
      .waitFor();
    await reopenEditors();
  }
  await stop();
  assert(
    !cancelled && errors.length === 0,
    "Native view interrupted or reported an error",
  );
  assert.equal(
    revokedSessions,
    expectedSessions,
    "Expected logout after every native phase",
  );
  if (qualifyEditors)
    assert.equal(binaryDigest(), beforeLaunch, "Test executable changed");
  writeFileSync(
    join(artifact, "result.json"),
    JSON.stringify(
      {
        profile,
        cleanup: { revokedSessions, profileRemoved: false },
        graphics: process.argv.includes("--software-gpu")
          ? "software"
          : "default",
        editorOrder: projects.map((project) => project.kind),
        removed,
        reinstalled: qualifyEditors,
        ...(qualifyEditors
          ? {
              host: catalog.host,
              target: catalog.target,
              installedBinary: beforeLaunch,
            }
          : {}),
        reopenedAfterReinstall: qualifyEditors
          ? projects.map((project) => project.kind)
          : [],
        build: catalog.build,
        passed: true,
        assetChecks: status,
        verified:
          "base desktop, missing module gates, exact installed asset hashes, native Code/UIUX/Images/Video workspaces, restart removal and preserved chat",
        liveDownload,
        packages: catalog.modules.map(({ id, version, sha256 }) => ({
          id,
          version,
          sha256,
        })),
        notVerified: liveDownload
          ? "deployed GitHub Actions"
          : "live R2 download or deployed GitHub Actions",
      },
      null,
      2,
    ),
  );
  console.log(
    "PASS optional base desktop, installed asset protocol, native Code workspace and safe removal",
  );
} catch {
  console.error("Native module verification failed", {
    failureStage,
    errors: errors.length,
    revokedSessions,
  });
  throw Error(
    "Native module verification failed. No page contents were retained.",
  );
} finally {
  try {
    await stop();
  } finally {
    qaIdentity.email = qaIdentity.password = undefined;
    console.log("Native QA cleanup", {
      revokedSessions,
    });
  }
}

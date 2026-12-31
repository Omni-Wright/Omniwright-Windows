import assert from "node:assert/strict";
import { mkdirSync, rmSync, lstatSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";

function checkIdentity(identity, email) {
  assert(
    identity &&
      typeof identity.id === "string" &&
      identity.id &&
      typeof identity.generation === "string" &&
      identity.generation &&
      typeof identity.storageKey === "string" &&
      identity.storageKey &&
      Number.isSafeInteger(identity.expiresAt) &&
      identity.expiresAt > 0 &&
      identity.email === email.trim().toLowerCase(),
    "Native QA sign-in returned an unexpected identity",
  );
  assert(
    Object.keys(identity).every((key) =>
      ["id", "email", "generation", "storageKey", "expiresAt"].includes(key),
    ),
    "Native QA identity must not expose a bearer or private fields",
  );
}

export function nativeDataHome() {
  return process.platform === "linux"
    ? process.env.XDG_DATA_HOME || join(process.env.HOME, ".local/share")
    : process.env.APPDATA;
}

export function preflightProfile() {
  const remove = reserveProfile("module-qa-" + randomUUID(), nativeDataHome());
  remove();
  console.log("Disposable native profile creation and cleanup passed");
}

// Keep the reservation outside the native worker. A hard kill skips its finally.
export async function superviseNative(
  script,
  args,
  base = nativeDataHome(),
  revoke,
) {
  const profile = "module-qa-" + randomUUID();
  const remove = reserveProfile(profile, base);
  const linux = process.platform === "linux";
  let worker;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    worker?.kill("SIGTERM");
  };
  process.on("SIGTERM", cancel);
  process.on("SIGINT", cancel);
  try {
    worker = fork(script, args, {
      env: { ...process.env, OMNIWRIGHT_QA_PROFILE: profile },
      execArgv: [],
      detached: linux,
      windowsHide: true,
    });
    delete process.env.OMNIWRIGHT_QA_EMAIL;
    delete process.env.OMNIWRIGHT_QA_PASSWORD;
    const status = await new Promise((resolve, reject) => {
      worker.once("error", reject);
      worker.once("exit", resolve);
    });
    assert(
      status === 0 && !cancelled,
      "Native QA interrupted or failed, revocation unconfirmed",
    );
    return profile;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
    try {
      if (linux && worker?.pid) {
        // The WebKit driver and its desktop may outlive a killed worker.
        try {
          process.kill(-worker.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") throw error;
        }
      }
    } finally {
      try {
        // A fixture that owns the session can retry a lost logout acknowledgement.
        if (revoke) {
          try {
            await revoke();
          } catch {
            await revoke();
          }
        }
      } finally {
        remove();
        console.log("Native supervisor removed the disposable profile");
      }
    }
  }
}

export function reserveProfile(profile, base) {
  assert(base && isAbsolute(base), "Expected an absolute test profile base");
  assert(
    /^module-qa-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(profile),
    "Expected a disposable profile ID",
  );
  const parent = resolve(base, "com.promptrouter.desktop", "profiles");
  mkdirSync(parent, { recursive: true });
  const path = join(parent, profile);
  mkdirSync(path);
  const created = lstatSync(path, { bigint: true });
  return () => {
    const current = lstatSync(path, { bigint: true });
    assert(
      current.isDirectory() &&
        current.dev === created.dev &&
        current.ino === created.ino,
      "QA directory changed during test",
    );
    rmSync(path, { recursive: true, maxRetries: 15, retryDelay: 250 });
  };
}

export async function signOutForNativeCheck(
  page,
  profile,
  email,
  pendingLogin,
) {
  // A cancelled login can still commit its session before the UI settles.
  if (pendingLogin) await Promise.allSettled([pendingLogin]);
  const { path, generation, user } = await page.evaluate(async () => {
    const runtime = window.__TAURI_INTERNALS__;
    const info = await runtime.invoke("data_info");
    return {
      path: info.path,
      generation: info.ownerGeneration,
      user: await runtime.invoke("auth_status"),
    };
  });
  assert(
    /^module-qa-[0-9a-f-]+$/.test(profile) &&
      path.replaceAll("\\", "/").endsWith("/router.db") &&
      path.replaceAll("\\", "/").split("/").slice(-5, -3).join("/") ===
        "profiles/" + profile,
    "Refusing cleanup outside the isolated profile",
  );
  if (!user) return false;
  assert(
    user.email === email.trim().toLowerCase(),
    "Native QA sign-in returned an unexpected identity",
  );
  assert(user.generation === generation, "QA owner changed before logout");
  const revoked = await page.evaluate(async (generation) => {
    const runtime = window.__TAURI_INTERNALS__;
    const result = await runtime.invoke("auth_logout", {
      _ownerGeneration: generation,
      resultVersion: 2,
    });
    return (
      result.revoked === true &&
      (await runtime.invoke("auth_status")) === null &&
      result.generation === (await runtime.invoke("data_info")).ownerGeneration
    );
  }, generation);
  assert(revoked === true, "QA session revocation was not confirmed");
  checkIdentity(user, email);
  return true;
}

// A verified QA user is required. Never bypass verification for test addresses.
export async function signInForNativeCheck(
  page,
  expectedProfile,
  credentials,
  stage = () => {},
) {
  const { path, user } = await page.evaluate(async () => {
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
    return {
      path: (await invoke("data_info")).path,
      user: await invoke("auth_status"),
    };
  });
  const profile =
    /[\\/]profiles[\\/]((?:module-qa|system-e2e|code-parity-e2e)-[\da-f-]+)(?:[\\/]|$)/i.exec(
      path,
    )?.[1];
  assert(
    profile && (!expectedProfile || profile === expectedProfile),
    "Expected an isolated desktop test profile",
  );
  const { email, password } = credentials ?? {
    email: process.env.OMNIWRIGHT_QA_EMAIL,
    password: process.env.OMNIWRIGHT_QA_PASSWORD,
  };
  if (user) {
    assert(!credentials, "Expected a fresh guest profile before QA login");
    checkIdentity(user, email || user.email);
    return;
  }
  assert(
    email && password,
    "Provide a verified Firebase test login via OMNIWRIGHT_QA_EMAIL and OMNIWRIGHT_QA_PASSWORD",
  );
  stage("open account link");
  const account = page.getByRole("link", {
    name: "Sign in to Omniwright",
    exact: true,
  });
  await account.waitFor();
  stage("activate account link");
  // WebView2 in a non-interactive Windows session has no desktop pointer.
  if (process.platform === "win32" && account.press)
    await account.press("Enter");
  else await account.click();
  stage("account form");
  await page.getByRole("heading", { name: "Sign in to Omniwright" }).waitFor();
  stage("submit account form");
  await page.evaluate(
    ({ email, password }) => {
      const form = document.querySelector("form.ow-account");
      for (const [name, value] of Object.entries({ email, password })) {
        const input = form.elements.namedItem(name);
        input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (!form.checkValidity()) throw Error("Invalid QA form");
      form.requestSubmit();
      return true;
    },
    { email, password },
  );
  stage("wait for signed-in account");
  try {
    await page
      .getByRole("link", { name: "Omniwright account", exact: true })
      .waitFor();
  } catch (error) {
    // Keep all page contents, including the QA identity, out of the transcript.
    const category = await page
      .evaluate(() => {
        const alert =
          document.querySelector('form.ow-account [role="alert"]')
            ?.textContent ?? "";
        if (alert.includes("Could not reach Omniwright")) return "connection";
        if (alert.includes("Invalid email or password")) return "credentials";
        if (alert.includes("Too many attempts")) return "rate limit";
        if (alert.includes("service unavailable")) return "service";
        return alert ? "form error" : "no alert";
      })
      .catch(() => "page unavailable");
    const known = [
      "connection",
      "credentials",
      "rate limit",
      "service",
      "form error",
      "no alert",
    ];
    stage(
      "account response " +
        (known.includes(category) ? category : "unavailable"),
    );
    throw error;
  }
  stage("verify signed-in identity");
  const identity = await page.evaluate(async () => {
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
    return qaInvoke("auth_status");
  });
  checkIdentity(identity, email);
}

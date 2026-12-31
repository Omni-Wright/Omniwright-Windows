import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  signInForNativeCheck,
  signOutForNativeCheck,
  reserveProfile,
  superviseNative,
} from "./qa-account.mjs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const profile = "module-qa-5b429de9-1095-44c0-9c8e-8b19ca5e7134";
const path = "C:/qa/profiles/" + profile + "/owners/guest/router.db";
const credentials = {
  email: "QA@example.invalid",
  password: "Synthetic fixture password only",
};

test("missing credentials fail in a clean child before sign-in UI interaction", () => {
  const env = { ...process.env };
  delete env.OMNIWRIGHT_QA_EMAIL;
  delete env.OMNIWRIGHT_QA_PASSWORD;
  const script = `
    import assert from 'node:assert/strict';
    import { signInForNativeCheck } from ${JSON.stringify(new URL("./qa-account.mjs", import.meta.url).href)};
    let interactions=0;
    const page={evaluate:async()=>({path:${JSON.stringify(path)},user:null}),getByRole(){interactions++;throw Error('UI must not be used')}};
    await assert.rejects(signInForNativeCheck(page,${JSON.stringify(profile)}),/Provide a verified Firebase test login/);
    assert.equal(interactions,0);
    process.stdout.write('missing-credentials-blocked');
  `;
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "--eval", script],
    {
      env,
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    },
  );
  assert.equal(child.status, 0);
  assert.equal(child.stdout, "missing-credentials-blocked");
});

test("real and mismatched profiles are rejected before a credential reaches the page", async () => {
  for (const candidate of [
    "C:/qa/router.db",
    path.replace(profile, "module-qa-deadbeef"),
  ]) {
    let interactions = 0;
    const page = {
      evaluate: async () => ({ path: candidate, user: null }),
      getByRole() {
        interactions++;
        throw Error("Unexpected interaction");
      },
    };
    await assert.rejects(
      signInForNativeCheck(page, profile, credentials),
      /Expected an isolated desktop test profile/,
    );
    assert.equal(interactions, 0);
  }
});

function loginPage(token) {
  let evaluations = 0,
    submissions = 0;
  return {
    page: {
      async evaluate(_fn, input) {
        evaluations++;
        if (evaluations === 1) return { path, user: null };
        if (evaluations === 2) {
          assert.deepEqual(input, credentials);
          submissions++;
          return true;
        }
        return {
          id: "fixture-uid",
          email: "qa@example.invalid",
          generation: "fixture-generation",
          storageKey: "fixture-owner",
          expiresAt: 2000000000,
          ...(token ? { token } : {}),
        };
      },
      getByRole() {
        return { click: async () => {}, waitFor: async () => {} };
      },
    },
    submissions: () => submissions,
  };
}

test("fresh sign-in accepts Firebase email normalization and returns no bearer", async () => {
  const fixture = loginPage();
  assert.equal(
    await signInForNativeCheck(fixture.page, profile, credentials),
    undefined,
  );
  assert.equal(fixture.submissions(), 1);
});

test("sign-in diagnostics never record page contents or a secret", async () => {
  const { page } = loginPage();
  const role = page.getByRole;
  page.getByRole = (kind, options) =>
    options.name === "Omniwright account"
      ? {
          waitFor: async () => {
            throw Error("timeout");
          },
        }
      : role();
  const evaluate = page.evaluate;
  page.evaluate = async (...args) => {
    const value = await evaluate(...args);
    return value?.id ? credentials.password : value;
  };
  const stages = [];
  await assert.rejects(
    signInForNativeCheck(page, profile, credentials, (name) =>
      stages.push(name),
    ),
    /timeout/,
  );
  assert.equal(stages.at(-1), "account response unavailable");
  assert(!JSON.stringify(stages).includes(credentials.password));
});

test("a bearer in the rendered native identity fails the release helper", async () => {
  const fixture = loginPage("synthetic-token-never-a-real-secret");
  await assert.rejects(
    signInForNativeCheck(fixture.page, profile, credentials),
    /Native QA identity must not expose a bearer/,
  );
});

test("a nested value cannot carry a bearer through an approved identity field", async () => {
  const fixture = loginPage();
  const evaluate = fixture.page.evaluate;
  fixture.page.evaluate = async (...args) => {
    const value = await evaluate(...args);
    return value?.id ? { ...value, storageKey: { token: "fixture" } } : value;
  };
  await assert.rejects(
    signInForNativeCheck(fixture.page, profile, credentials),
    /unexpected identity/,
  );
});

test("a killed native worker leaves no disposable profile and cannot pass", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "ow-qa-kill-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const worker = join(base, "worker.mjs");
  const { writeFileSync, readdirSync } = await import("node:fs");
  writeFileSync(
    worker,
    `
    import { writeFileSync } from "node:fs";
    import { join } from "node:path";
    writeFileSync(join(process.argv[2], process.env.OMNIWRIGHT_QA_PROFILE, "fixture"), "test");
    process.kill(process.pid, "SIGKILL");
  `,
  );
  const parent = join(base, "com.promptrouter.desktop", "profiles");
  await assert.rejects(
    superviseNative(worker, [parent], base),
    /revocation unconfirmed/,
  );
  assert.deepEqual(readdirSync(parent), []);
});

test("exclusive QA profile ownership rejects reuse and a replaced folder", (t) => {
  const base = mkdtempSync(join(tmpdir(), "ow-qa-check-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const folder = join(base, "com.promptrouter.desktop", "profiles", profile);
  assert.throws(() => reserveProfile("../wrong", base));
  const cleanup = reserveProfile(profile, base);
  assert.throws(() => reserveProfile(profile, base), { code: "EEXIST" });
  cleanup();
  assert.equal(existsSync(folder), false);
  const next = reserveProfile(profile, base);
  renameSync(folder, folder + "-saved");
  mkdirSync(folder);
  assert.throws(next, /changed during test/);
  assert(existsSync(folder));
});

test("cancellation waits for an in-flight login before checking the session", async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const page = {
    async evaluate() {
      calls.push("status");
      return { path, generation: "member", user: null };
    },
  };
  const logout = signOutForNativeCheck(
    page,
    profile,
    credentials.email,
    pending.promise,
  );
  await new Promise(setImmediate);
  assert.deepEqual(calls, []);
  pending.reject(Error("Sign-in interrupted"));
  assert.equal(await logout, false);
  assert.deepEqual(calls, ["status"]);
});

test("native sign-out requires both server revocation and a fresh guest generation", async (t) => {
  let generation = "member",
    revoked = false,
    calls = 0;
  const user = {
    id: "qa-id",
    email: "qa@example.invalid",
    generation,
    storageKey: "fixture-owner",
    expiresAt: 2000000000,
  };
  const original = globalThis.window;
  t.after(() => {
    globalThis.window = original;
  });
  globalThis.window = {
    __TAURI_INTERNALS__: {
      async invoke(command, args) {
        if (command === "data_info")
          return { path, ownerGeneration: generation };
        if (command === "auth_status")
          return generation === "member" ? user : null;
        assert.equal(command, "auth_logout");
        assert.deepEqual(args, {
          _ownerGeneration: "member",
          resultVersion: 2,
        });
        calls++;
        generation = "guest";
        return { revoked, generation };
      },
    },
  };
  const page = { evaluate: (fn, arg) => fn(arg) };
  const out = (p = profile) =>
    signOutForNativeCheck(page, p, credentials.email);
  await assert.rejects(out("module-qa-bad"), /outside/);
  await assert.rejects(
    signOutForNativeCheck(page, profile, "other@qa.invalid"),
    /unexpected identity/,
  );
  assert.equal(calls, 0);
  await assert.rejects(out(), /revocation was not confirmed/);
  generation = "member";
  revoked = true;
  assert.equal(await out(), true);
  assert.equal(await out(), false);
  assert.equal(calls, 2);
  generation = "member";
  user.token = "unexpected-field";
  await assert.rejects(out(), /must not expose a bearer/);
  assert.equal(calls, 3);
  assert.equal(generation, "guest");
});

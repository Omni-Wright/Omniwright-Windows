import assert from "node:assert/strict";

export async function verifyBrowserReturn({ invoke, page, uid, staged, open, closeApp, profile, logout, a, withPeer, signedIn }) {
  assert.equal(staged, "http://127.0.0.1:18794/auth/v1");
  const proof = process.env.OMNIWRIGHT_QA_BROWSER_FIXTURE;
  assert.match(proof, /^[a-f0-9-]{36}$/);
  const origin = new URL(staged).origin;
  const parse = ({ url, attempt }) => {
    const pending = new URL(url);
    assert.equal(pending.origin, origin);
    const port = /^#desktop=(\d+)\.([\da-f]{32})\.([\w-]{43})$/.exec(pending.hash);
    assert(port);
    return { attempt, port: port[1], nonce: port[2], challenge: port[3] };
  };
  const issue = async (request) => {
    const response = await fetch(staged + "/browser", {
      method: "POST", headers: {
        Authorization: "Bearer " + proof,
        ...(request ? { "X-Desktop-Challenge": request.challenge } : {}),
      },
    });
    assert.equal(response.status, 200);
    const reply = await response.json();
    assert.equal(reply.email, a.email);
    assert.equal(!!reply.bound, !!request);
    assert.match(reply.code, /^[\w-]{43}$/);
    return reply.code;
  };
  const toImages = () => page().evaluate(() => { location.hash = "#/images"; });
  await toImages();
  const old = parse(await invoke("auth_browser_begin"));
  const abandoned = await issue(old);
  await invoke("auth_browser_cancel", { attempt: old.attempt });
  const next = parse(await invoke("auth_browser_begin"));
  await assert.rejects(invoke("auth_code", { email: null, code: abandoned, attempt: next.attempt }), /AUTH_CODE_INVALID_OR_EXPIRED/);
  await assert.rejects(invoke("auth_code", { email: null, code: abandoned, attempt: old.attempt }), /AUTH_RETURN_EXPIRED/);
  assert.equal(await invoke("auth_status"), null);
  const cleanup = await fetch(staged + "/cancel-browser", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: abandoned, challenge: old.challenge }) });
  assert(cleanup.ok);
  const code = await issue(next);
  await withPeer(async () => {
    const peer = parse(await invoke("auth_browser_begin"));
    try {
      assert.notEqual(peer.attempt, next.attempt);
      await assert.rejects(
        invoke("auth_code", { email: null, code, attempt: next.attempt }),
        /AUTH_RETURN_EXPIRED/,
      );
      assert.equal(await invoke("auth_status"), null);
    } finally {
      await invoke("auth_browser_cancel", { attempt: peer.attempt });
    }
  });
  assert.equal(await invoke("auth_status"), null);
  const pending = invoke("auth_browser_wait", { attempt: next.attempt });
  const returnCode = () => fetch("http://127.0.0.1:" + next.port + "/desktop", {
    method: "POST", headers: { "Content-Type": "text/plain", Origin: origin },
    body: next.nonce + "." + code, signal: AbortSignal.timeout(2000),
  });
  assert.equal((await returnCode()).status, 204);
  assert.equal(await pending, code);
  await assert.rejects(returnCode());
  const identity = await invoke("auth_code", { email: null, code, attempt: next.attempt });
  assert.equal(identity.id, uid);
  assert(!("token" in identity));
  signedIn();
  await logout();
  await closeApp();
  await open(profile);
  assert.equal(await invoke("auth_status"), null);
  await assert.rejects(invoke("auth_code", { email: null, code, attempt: next.attempt }), /AUTH_RETURN_EXPIRED/);
  await toImages();
  const manual = await issue(null);
  await page().getByRole("button", { name: "Enter a desktop sign-in code", exact: true }).click();
  await page().getByLabel("Desktop sign-in code", { exact: true }).fill(manual);
  await page().getByRole("button", { name: "Continue", exact: true }).click();
  await page().getByLabel("What should the image communicate?", { exact: true }).waitFor({ timeout: 15000 });
  assert.equal((await invoke("auth_status")).id, uid);
  signedIn();
  await logout();
  return { wrongAttemptDenied: true, cancelled: true, automatic: true, replayDenied: true,
    retainedBrowserProofDoesNotUnlock: true, legacyManualReturnsToImages: true,
    concurrentWindowDenied: true };
}

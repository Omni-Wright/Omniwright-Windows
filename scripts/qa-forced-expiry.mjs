import assert from "node:assert/strict";
import { once } from "node:events";

async function fixture(action) {
  const answer = once(process, "message", { signal: AbortSignal.timeout(5000) });
  process.send(action);
  return (await answer)[0];
}

export async function checkForcedExpiry({ page, invoke, login, logout, a, b, uid, marker, stage }) {
  assert(process.connected);
  for (const scenario of ["disabled", "offline"]) {
    stage("local session " + scenario);
    const account = await invoke("auth_status");
    assert.equal(account.id, uid);
    const { id } = await invoke("create_conversation", { title: marker(), workspace: "chat" });
    const draft = marker();
    const key = "conversation/" + id;
    await invoke("chat_draft_save", { key, text: draft });
    assert.equal(await invoke("chat_draft_read", { key }), draft);
    const started = performance.now();
    assert.equal(await fixture(scenario), "armed");
    const dialog = page.getByRole("dialog", { name: "Session expired. Sign in to continue." });
    await dialog.waitFor({ timeout: scenario === "offline" ? 315000 : 135000 });
    const elapsed = Math.round(performance.now() - started);
    const details = await fixture("restore");
    assert(details.scenario === scenario && details.probes > 0);
    assert(details.remaining === 1 || (scenario === "disabled" && details.remaining === 0));
    console.log("Expired by", scenario, "elapsedMs", elapsed, "probes", details.probes, "fixtureSessions", details.remaining);
    if (scenario === "offline") {
      assert(details.probes >= 2);
      assert(elapsed >= 290000 && elapsed <= 310000);
    }
    assert.equal(await invoke("auth_status"), null);
    assert.equal((await invoke("data_info")).member, false);
    await assert.rejects(invoke("agent_tasks"), /Sign in to Omniwright|LOGIN_REQUIRED/);
    await assert.rejects(invoke("chat_draft_read", { key }), /NOT_FOUND|not found/i);
    assert(!(await page.locator("body").innerText()).includes(draft));
    stage("expired session sign-in as B");
    await dialog.locator('input[name="email"]').fill(b.email);
    await dialog.locator('input[name="password"]').fill(b.password);
    await page.evaluate(() => {
      const form = document.querySelector(".account-expired form.ow-account");
      if (!(form instanceof HTMLFormElement)) throw Error("Expiry sign-in form is unavailable");
      form.requestSubmit();
    });
    await dialog.waitFor({ state: "hidden", timeout: 15000 });
    const next = await invoke("auth_status");
    assert(next && next.id !== uid && next.generation !== account.generation);
    await assert.rejects(invoke("chat_draft_read", { key }), /NOT_FOUND|not found/i);
    await logout(b.email);
    stage("restore A draft after " + scenario);
    assert.equal(await login(a), uid);
    assert.notEqual((await invoke("auth_status")).generation, account.generation);
    assert.equal(await invoke("chat_draft_read", { key }), draft);
    assert.equal((await invoke("get_conversation", { id })).messages.length, 0);
    console.log("Lease scenario", scenario, "elapsedMs", elapsed, "rechecks", details.probes, "draftRecovered", true);
  }
}

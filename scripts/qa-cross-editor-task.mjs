import assert from "node:assert/strict";
import { expect } from "@playwright/test";

const destinations = [
  ["uiux", "Onboarding flow", "project.inspect"],
  ["image", "Hero artwork", "project.inspect"],
  ["video", "Captioned preview", "project.inspect"],
  ["code", "Website patch", "session.inspect"],
];
const brief = "Use the approved brand kit to design a three-screen onboarding flow, export a 1600 × 900 hero PNG, produce a 15-second captioned preview and prepare a website patch for my review.";

export async function checkCrossEditorTask({ page, invoke, ask, stage, targets, partial, restart }) {
  const goal = partial ? "Check retained deliverables" : "Check all four deliverables";
  const modules = await invoke("desktop_modules");
  const steps = destinations.map(([id, title, action]) => {
    const plugin = modules.find((entry) => entry.id === id && entry.installed && entry.available);
    assert(plugin?.version);
    return {
      id, title, actionId: id + "." + action, pluginVersion: plugin.version,
      input: {}, checks: ["snapshot_exists", "content_digest"],
      dependsOn: id === "video" || id === "code" ? ["image"] : [],
    };
  });
  stage("create " + goal);
  await ask({ goal, steps }, brief);
  const row = (await invoke("agent_tasks")).find((task) => task.goal === goal);
  assert(row);
  const read = () => invoke("agent_task_get", { id: row.id });
  const initial = await read();
  assert.equal(initial.steps.length, 4);
  assert(initial.steps.every((entry) => !entry.attempts && !entry.receipt));
  if (restart) {
    stage("restart after editor saves and before task verification");
    page = await restart();
    const restored = await read();
    assert.equal(restored.revision, initial.revision);
    assert.deepEqual(restored.steps, initial.steps);
  }
  await page.evaluate((id) => { location.hash = "#/tasks?task=" + id; }, row.id);
  await page.getByRole("heading", { name: goal, exact: true }).waitFor({ timeout: 20000 });
  const panel = (title) => page.locator(".agent-task-steps > li:nth-child(" +
    (destinations.findIndex((entry) => entry[1] === title) + 1) + ")");
  for (const [id, title] of destinations.slice(0, partial ? 2 : 4)) {
    stage("approve " + goal + " " + id);
    await panel(title).getByRole("heading", { name: title, exact: true }).waitFor();
    const picker = panel(title).getByRole("combobox", { name: "Project for " + title });
    if (page.reloadFixture) {
      await expect.poll(() => page.evaluate(({ title, id }) => {
        const input = document.querySelector('select[aria-label="Project for ' + title + '"]');
        if (!input || ![...input.options].some((option) => option.value === id)) return false;
        input.value = id;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        return true;
      }, { title, id: targets[id].id })).toBe(true);
    } else await picker.selectOption(targets[id].id, { timeout: 15000 });
    await panel(title).getByRole("button", { name: "Review selected project" }).click();
    await expect.poll(async () =>
      (await read()).steps.find((step) => step.spec.id === id).binding?.conversationId,
    ).toBe(targets[id].id);
  }
  if (partial) {
    await panel("Captioned preview").getByRole("button", { name: "Skip check" }).click();
    await expect.poll(async () => (await read()).steps[2].status).toBe("skipped");
  }
  stage("execute " + goal);
  const button = page.getByRole("button", { name: "Run eligible checks" });
  await button.click();
  const count = partial ? 2 : 4;
  await expect.poll(() => page.evaluate((count) =>
    document.body.innerText.includes(count + " / 4 checks verified"), count),
    { timeout: 20000 }).toBe(true);
  stage("verify shared hero PNG in Tasks");
  const hero = panel("Hero artwork");
  await hero.getByRole("button", { name: "Attach verified PNG" }).click({ timeout: 15000 });
  const preview = hero.getByRole("img", { name: "Verified PNG from Images" });
  await preview.waitFor({ timeout: 15000 });
  const dimensions = await page.evaluate(async () => {
    const image = document.querySelector('img[alt="Verified PNG from Images"]');
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  assert.deepEqual(dimensions, [192, 108]);
  const checked = await read();
  const artwork = checked.steps[1].artwork;
  assert.deepEqual([artwork.width, artwork.height], [1600, 900]);
  assert.equal(artwork.digest, targets.image.digest);
  assert.equal(artwork.revision, targets.image.revision);
  assert.equal(artwork.project, targets.image.id);
  if (partial) {
    assert.equal(checked.steps[2].status, "skipped");
    assert.equal(checked.steps[3].status, "waiting_for_input");
    assert(checked.steps.slice(2).every((step) => !step.attempts && !step.receipt));
  } else assert.equal(checked.status, "verified");
  const receipts = checked.steps.slice(0, count).map((step) => {
    const target = targets[step.spec.id];
    assert.equal(step.status, "verified");
    assert.equal(step.attempts, 1);
    assert.equal(step.receipt.conversationId, target.id);
    assert.equal(step.receipt.output.revision, target.revision);
    if (step.spec.id === "code") {
      assert.equal(step.receipt.output.proposalStatus, "applied");
      assert.equal(step.receipt.output.savedFiles, 1);
      assert.match(step.receipt.output.sessionDigest, /^[0-9a-f]{64}$/);

    }
    assert.match(step.receipt.outputDigest, /^[a-f0-9]{64}$/);
    return {
      step: step.spec.id, operationId: step.operationId, attemptId: step.attemptId,
      project: target.id, revision: target.revision, digest: step.receipt.outputDigest,
    };
  });
  if (!partial) await expect.poll(() => panel("Website patch").innerText()).toContain("applied files matched");
  const repeated = await invoke("agent_task_run", { id: row.id });
  assert.equal(repeated.revision, checked.revision);
  assert.deepEqual(repeated.steps.map((step) => step.attemptId),
    checked.steps.map((step) => step.attemptId));
  return { id: row.id, revision: checked.revision, status: checked.status, receipts,
    artwork: { dimensions, bytes: artwork.bytes, digest: artwork.digest },
    restartedBeforeReceipt: Boolean(restart),
    statuses: checked.steps.map((step) => step.status) };
}

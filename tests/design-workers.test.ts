import { expect, it, vi } from "vitest";
import {
  DesignWorkerQueue,
  type DesignWorker,
  type DesignWorkerEvent,
} from "../src/ui/design-workers";

const complete = (id: string): DesignWorkerEvent => ({
  jobId: id,
  frame: id,
  status: "complete",
  message: {
    id,
    role: "assistant",
    status: "complete",
    content: `{"assignedFrame":"${id}","commands":[{}]}`,
  },
});
function setup(apply = vi.fn(async (_job: DesignWorker) => {})) {
  let jobs: DesignWorker[] = [];
  const settled = vi.fn(),
    failed = vi.fn();
  const queue = new DesignWorkerQueue({
    apply,
    change: (value) => {
      jobs = value;
    },
    settled,
    failed,
  });
  queue.receive({ jobId: "group", status: "started" });
  return { queue, apply, settled, failed, jobs: () => jobs };
}

it("waits for the saved foundation and applies completed screens in arrival order with one save in flight", async () => {
  let release!: () => void;
  const firstSave = new Promise<void>((resolve) => {
    release = resolve;
  });
  const apply = vi.fn(async (_job: DesignWorker) => {
    if (apply.mock.calls.length === 1) await firstSave;
  });
  const { queue, settled, jobs } = setup(apply);
  queue.receive(complete("Trends"));
  queue.receive(complete("Today"));
  queue.receive({ jobId: "group", status: "complete" });
  expect(apply).not.toHaveBeenCalled();
  expect(settled).not.toHaveBeenCalled();
  queue.foundationSaved();
  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0][0].frame).toBe("Trends");
  expect(jobs().map((job) => job.status)).toEqual(["saving", "ready"]);
  release();
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(apply.mock.calls.map(([job]) => job.frame)).toEqual([
    "Trends",
    "Today",
  ]);
  expect(jobs().map((job) => job.status)).toEqual(["saved", "saved"]);
});

it("does not replay duplicate completions or let late progress downgrade a saved screen", async () => {
  const { queue, apply, jobs } = setup();
  queue.foundationSaved();
  queue.receive(complete("Today"));
  queue.receive(complete("Today"));
  await vi.waitFor(() => expect(jobs()[0].status).toBe("saved"));
  queue.receive({ jobId: "Today", status: "designing", characters: 800 });
  queue.receive(complete("Today"));
  expect(apply).toHaveBeenCalledOnce();
  expect(jobs()[0].status).toBe("saved");
});

it("keeps saved siblings and stops queued merges after an apply or save failure", async () => {
  const apply = vi.fn(async (job: DesignWorker) => {
    if (job.frame === "Add food")
      throw Error("The design changed while this screen was being saved.");
  });
  const { queue, failed, settled, jobs } = setup(apply);
  for (const frame of ["Today", "Add food", "Trends"])
    queue.receive(complete(frame));
  queue.foundationSaved();
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(apply.mock.calls.map(([job]) => job.frame)).toEqual([
    "Today",
    "Add food",
  ]);
  expect(jobs().map((job) => job.status)).toEqual([
    "saved",
    "error",
    "cancelled",
  ]);
  expect(failed).toHaveBeenCalledOnce();
  expect(jobs()[1].error).toContain("design changed");
});

it("allows a successful independent screen to save when another generator fails", async () => {
  const { queue, jobs, settled, failed } = setup();
  queue.receive({
    jobId: "Trends",
    frame: "Trends",
    status: "error",
    error: "Provider quota reached",
  });
  queue.receive(complete("Today"));
  queue.receive({ jobId: "group", status: "complete" });
  queue.foundationSaved();
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(jobs().map((job) => job.status)).toEqual(["error", "saved"]);
  expect(failed).not.toHaveBeenCalled();
});

it("finishes an in-flight atomic save when stopped and never applies the remaining queue", async () => {
  let release!: () => void;
  const save = new Promise<void>((resolve) => {
    release = resolve;
  });
  const { queue, jobs, apply, settled } = setup(
    vi.fn(async (_job: DesignWorker) => save),
  );
  queue.foundationSaved();
  queue.receive(complete("Today"));
  queue.receive(complete("Trends"));
  queue.cancel();
  expect(settled).not.toHaveBeenCalled();
  release();
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(apply).toHaveBeenCalledOnce();
  expect(jobs().map((job) => job.status)).toEqual(["saved", "cancelled"]);
  queue.receive(complete("Another"));
  expect(apply).toHaveBeenCalledOnce();
});

it("rejects a completed worker without a complete proposal", () => {
  const { queue, jobs, apply } = setup();
  queue.foundationSaved();
  queue.receive({ jobId: "Today", frame: "Today", status: "complete" });
  expect(jobs()[0].status).toBe("error");
  expect(apply).not.toHaveBeenCalled();
});

it("uses exact saved receipts on reattach without applying completed screens twice", async () => {
  const { queue, apply, jobs, settled } = setup();
  queue.receive({ jobId: "group", status: "started", foundationSaved: true });
  queue.receive({ ...complete("Today"), saved: true });
  queue.receive(complete("Trends"));
  queue.receive({ jobId: "group", status: "complete" });
  await vi.waitFor(() => expect(settled).toHaveBeenCalledOnce());
  expect(apply.mock.calls.map(([job]) => job.frame)).toEqual(["Trends"]);
  expect(jobs().map((job) => job.status)).toEqual(["saved", "saved"]);
});

it("settles a group setup failure even before the foundation gate opens", () => {
  const { queue, apply, jobs, settled } = setup();
  queue.receive(complete("Today"));
  queue.receive({
    jobId: "group",
    status: "error",
    error: "The confirmed plan changed.",
  });
  expect(settled).toHaveBeenCalledOnce();
  expect(apply).not.toHaveBeenCalled();
  expect(jobs().map((job) => job.status)).toEqual(["cancelled", "error"]);
});

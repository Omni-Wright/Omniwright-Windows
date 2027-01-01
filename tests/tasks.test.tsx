import { beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { TaskConsole } from "../src/ui/tasks";
import type { AgentTask, TaskStep, ActionReceipt } from "../src/ui/agent-types";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/ui/api", () =>
  (() => {
    const api = {
      call: mock.call,
      errorMessage: (e: unknown) =>
        e instanceof Error ? e.message : String(e),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
const receipt: ActionReceipt = {
  schemaVersion: 1,
  operationId: "operation",
  actionId: "image.project.inspect",
  pluginVersion: "0.3.2",
  conversationId: "image-a",
  verification: "persisted_snapshot",
  outputDigest: "digest",
  output: { name: "Saved hero", revision: 4 },
  completedAt: "2026-12-27T00:00:00Z",
  elapsedMs: 1,
  costMicrounits: 0,
};
function step(id: string, status: TaskStep["status"]): TaskStep {
  return {
    spec: {
      id,
      title: id,
      actionId: "image.project.inspect",
      pluginVersion: "0.3.2",
      input: {},
      dependsOn: [],
      checks: ["snapshot_exists"],
    },
    operationId: id,
    attemptId: null,
    generation: null,
    attempts: 0,
    status,
    reason: null,
    binding: null,
    receipt: status === "verified" ? { ...receipt, operationId: id } : null,
    previousReceipts: [],
  };
}
function task(
  id = "task-a",
  steps = [step("hero", "waiting_for_input")],
): AgentTask {
  return {
    schemaVersion: 1,
    id,
    conversationId: "chat-a",
    goal: "Review the launch assets",
    revision: 5,
    status: "waiting_for_input",
    restored: false,
    steps,
    createdAt: "2026-12-27T00:00:00Z",
    updatedAt: "2026-12-27T00:00:00Z",
  };
}
it("names the exact extension recipient, input and permitted local data before approval", async () => {
  const item = step("read", "waiting_for_input");
  item.spec.actionId = "extension.example.tools.recall";
  item.spec.input = { text: "Only this phrase", revision: "b".repeat(64) };
  item.extensionGrants = ["storage.local", "member", "verified_publisher"];
  current = task("task-a", [item]);
  render(() => <TaskConsole onOpen={() => {}} />);
  expect(await screen.findByText("Only this phrase")).toBeVisible();
  expect(screen.getByText(/It can read its saved private data/)).toBeVisible();
  expect(screen.getByText("extension.example.tools.recall", { selector: "strong" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Approve extension read" })).toBeEnabled();
  expect(mock.call.mock.calls.some(([command]) => command === "agent_task_bind")).toBe(false);
});

let current: AgentTask;
beforeEach(() => {
  cleanup();
  location.hash = "#/tasks";
  mock.call.mockReset();
  current = task();
  mock.call.mockImplementation(async (name, args) => {
    if (name === "agent_tasks")
      return [
        {
          id: current.id,
          conversationId: current.conversationId,
          goal: current.goal,
          revision: current.revision,
          status: current.status,
          verified: current.steps.filter((s) => s.status === "verified").length,
          total: current.steps.length,
          updatedAt: current.updatedAt,
        },
      ];
    if (name === "agent_task_get") return JSON.parse(JSON.stringify(current));
    if (name === "list_design_projects")
      return [
        { id: "image-a", name: "Saved hero", kind: "images", revision: 4 },
        { id: "image-b", name: "Alternate hero", kind: "images", revision: 8 },
        { id: "video-a", name: "Saved clip", kind: "video", revision: 1 },
      ];
    if (name === "list_conversations") return [];
    if (name === "agent_task_bind") {
      current = {
        ...current,
        revision: 6,
        status: "ready",
        steps: current.steps.map((s) => ({
          ...s,
          status: "ready",
          binding: {
            conversationId: args.conversationId,
            approvedAt: Math.floor(Date.now() / 1000),
            generation: "generation",
            inputDigest: "digest",
          },
        })),
      };
      return current;
    }
    if (name === "agent_task_cancel") {
      current = {
        ...current,
        revision: 7,
        status: "cancelled",
        steps: current.steps.map((s) => ({ ...s, status: "cancelled" })),
      };
      return current;
    }
    if (name === "agent_task_run") {
      current = {
        ...current,
        revision: 7,
        status: "verified",
        steps: current.steps.map((s) => ({
          ...s,
          status: "verified",
          receipt,
        })),
      };
      return current;
    }
    throw Error("Unexpected test command " + name);
  });
});
it("preserves focus and the selected project across refreshes without announcing unchanged status again", async () => {
  render(() => <TaskConsole onOpen={() => {}} />);
  const picker = await screen.findByRole("combobox", {
    name: "Project for hero",
  });
  fireEvent.change(picker, { target: { value: "image-a" } });
  expect(screen.getByText("Selected revision 4.")).toBeVisible();
  picker.focus();
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Review hero");
  expect(screen.getByText(/Images · image.project.inspect/)).toBeVisible();
  const changed = vi.fn();
  const observer = new MutationObserver(changed);
  observer.observe(status, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  current = { ...current, revision: 6, goal: "Refreshed task" };
  fireEvent.click(screen.getByRole("button", { name: "Refresh tasks" }));
  await screen.findByRole("heading", { name: "Refreshed task" });
  expect(picker).toHaveFocus();
  expect(picker).toHaveValue("image-a");
  expect(changed).not.toHaveBeenCalled();
  observer.disconnect();
});
it("requires review of the actual conversation after restoring a task", async () => {
  const check = step("history", "waiting_for_input");
  check.spec.actionId = "host.conversation.inspect";
  check.reason = "restored_task_requires_review";
  check.previousReceipts = [receipt];
  current = { ...task("restore", [check]), restored: true };
  render(() => <TaskConsole onOpen={() => {}} />);
  const review = await screen.findByRole("button", {
    name: "Review saved conversation",
  });
  expect(
    screen.getByRole("button", { name: "Run eligible checks" }),
  ).toBeDisabled();
  expect(screen.queryByText("Saved-state check verified")).toBeNull();
  fireEvent.click(review);
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("agent_task_bind", {
      id: "restore",
      revision: 5,
      stepId: "history",
      conversationId: "chat-a",
    }),
  );
  expect(mock.call).not.toHaveBeenCalledWith(
    "agent_task_run",
    expect.anything(),
  );
});
it("reopens the pending decision only for its owner without persisting picks or approving it", async () => {
  const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const bookmark = "omniwright.pending-task:" + owner;
  const original = mock.call.getMockImplementation()!;
  const newer = { ...task("recent"), status: "ready", goal: "Newer work" };
  let available = true;
  mock.call.mockImplementation(async (name, args) => {
    if (name === "agent_tasks") {
      const first = { ...newer, total: 1, verified: 0 };
      return [first, ...(available ? await original(name, args) : [])];
    }
    if (name === "agent_task_get" && args.id === newer.id) return newer;
    return original(name, args);
  });
  const mount = (key: string) =>
    render(() => <TaskConsole owner={key} onOpen={() => {}} />);
  const view = mount(owner);
  fireEvent.click(
    await screen.findByRole("button", { name: /Review the launch assets/ }),
  );
  await screen.findByRole("heading", { name: "Review the launch assets" });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "image-a" },
  });
  expect(localStorage.getItem(bookmark)).toBe("task-a");
  view.unmount();
  const next = mount(other);
  await screen.findByRole("heading", { name: "Newer work" });
  next.unmount();
  const resumed = mount(owner);
  await screen.findByRole("heading", { name: "Review the launch assets" });
  expect(screen.getByRole("combobox")).toHaveValue("");
  expect(
    mock.call.mock.calls.some(([cmd]) =>
      ["agent_task_run", "agent_task_bind"].includes(cmd),
    ),
  ).toBe(false);
  resumed.unmount();
  available = false;
  mock.call.mockClear();
  const expired = mount(owner);
  await screen.findByRole("heading", { name: "Newer work" });
  expect(mock.call).not.toHaveBeenCalledWith("agent_task_get", {
    id: "task-a",
  });
  expired.unmount();
  localStorage.removeItem(bookmark);
});
it("never labels a staged or skipped receipt as verified", async () => {
  current = task("partial", [
    { ...step("pending", "staged"), receipt },
    { ...step("ignored", "skipped"), receipt },
  ]);
  render(() => <TaskConsole onOpen={() => {}} />);
  await screen.findByRole("heading", { name: "pending" });
  expect(screen.queryByText("Saved-state check verified")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Open saved result" }),
  ).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("0 / 2 checks verified");
});
it("keeps project review explicit and runs checks only after the user starts them", async () => {
  render(() => <TaskConsole onOpen={() => {}} />);
  await screen.findByRole("heading", { name: "hero", level: 3 });
  expect(mock.call).not.toHaveBeenCalledWith(
    "agent_task_bind",
    expect.anything(),
  );
  const picker = screen.getByRole("combobox", { name: "Project for hero" });
  expect(
    within(picker).queryByRole("option", { name: "Saved clip" }),
  ).toBeNull();
  fireEvent.change(picker, { target: { value: "image-a" } });
  expect(mock.call).not.toHaveBeenCalledWith(
    "agent_task_bind",
    expect.anything(),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Review selected project" }),
  );
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("agent_task_bind", {
      id: "task-a",
      revision: 5,
      stepId: "hero",
      conversationId: "image-a",
      expectedRevision: 4,
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Run eligible checks" }),
    ).toBeEnabled(),
  );
  expect(mock.call).not.toHaveBeenCalledWith(
    "agent_task_run",
    expect.anything(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Run eligible checks" }));
  await screen.findByText("Saved-state check verified");
  expect(
    screen.getByRole("progressbar", { name: "Verified task checks" }),
  ).toHaveAttribute("value", "1");
});
it("keeps a changed selection from dispatching against a previous approval", async () => {
  const hero = step("hero", "ready");
  hero.binding = {
    conversationId: "image-a",
    approvedAt: Math.floor(Date.now() / 1000),
    generation: "gen",
    inputDigest: "digest",
  };
  hero.spec.input = { expectedRevision: 4 };
  current = task("ready", [hero]);
  render(() => <TaskConsole onOpen={() => {}} />);
  const picker = await screen.findByRole("combobox", {
    name: "Project for hero",
  });
  expect(screen.getByText(/Reviewed revision 4/)).toHaveTextContent(
    "Approval expires at",
  );
  const run = screen.getByRole("button", { name: "Run eligible checks" });
  fireEvent.change(picker, { target: { value: "image-b" } });
  expect(run).toBeDisabled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Review the changed project",
  );
  fireEvent.click(run);
  expect(mock.call).not.toHaveBeenCalledWith(
    "agent_task_run",
    expect.anything(),
  );
  fireEvent.change(picker, { target: { value: "image-a" } });
  expect(run).toBeEnabled();
});
it("shows skipped and blocked work separately from verified checks", async () => {
  current = task("partial", [
    step("saved", "verified"),
    step("missing", "blocked"),
    step("skipped", "skipped"),
  ]);
  current.status = "blocked";
  render(() => <TaskConsole onOpen={() => {}} />);
  await screen.findByRole("heading", { name: "missing", level: 3 });
  expect(
    screen.getByRole("progressbar", { name: "Verified task checks" }),
  ).toHaveAttribute("value", "1");
  expect(
    screen.getByRole("progressbar", { name: "Verified task checks" }),
  ).toHaveAttribute("max", "3");
  expect(screen.getByRole("status")).toHaveTextContent("1 / 3 checks verified");
  expect(screen.getByText("Skipped")).toBeVisible();
});
it("allows cancellation during a pending run and ignores its late completion", async () => {
  let complete!: (value: AgentTask) => void;
  const original = mock.call.getMockImplementation()!;
  mock.call.mockImplementation((name, args) =>
    name === "agent_task_run"
      ? new Promise((resolve) => {
          complete = resolve;
        })
      : original(name, args),
  );
  render(() => <TaskConsole onOpen={() => {}} />);
  await screen.findByRole("heading", { name: "hero", level: 3 });
  fireEvent.click(screen.getByRole("button", { name: "Run eligible checks" }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("agent_task_run", { id: "task-a" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel task" }));
  await waitFor(() =>
    expect(screen.getByRole("status")).toHaveTextContent("Cancelled"),
  );
  complete({
    ...task(),
    status: "verified",
    steps: [step("late", "verified")],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByRole("status")).toHaveTextContent("Cancelled");
  expect(screen.queryByText("Saved-state check verified")).toBeNull();
});
it("drops private task responses when the account view closes", async () => {
  let complete!: (value: AgentTask) => void;
  const original = mock.call.getMockImplementation()!;
  mock.call.mockImplementation((name, args) =>
    name === "agent_task_get"
      ? new Promise((resolve) => {
          complete = resolve;
        })
      : original(name, args),
  );
  const view = render(() => <TaskConsole onOpen={() => {}} />);
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("agent_task_get", { id: "task-a" }),
  );
  view.unmount();
  complete({ ...task(), goal: "Private owner A" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText("Private owner A")).toBeNull();
});
it("rechecks a saved receipt before navigation and blocks a changed source", async () => {
  current = task("verified", [step("hero", "verified")]);
  current.status = "verified";
  const open = vi.fn();
  render(() => <TaskConsole onOpen={open} />);
  const button = await screen.findByRole("button", {
    name: "Open saved result",
  });
  current = {
    ...current,
    status: "waiting_for_input",
    revision: 6,
    steps: current.steps.map((s) => ({
      ...s,
      status: "waiting_for_input",
      receipt: null,
      previousReceipts: [receipt],
    })),
  };
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This saved result changed",
  );
  expect(open).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Open saved result" }),
  ).toBeNull();
});
it("rejects a substituted project even if a refresh reuses the operation and output digest", async () => {
  current = task("verified", [step("hero", "verified")]);
  current.status = "verified";
  const open = vi.fn();
  render(() => <TaskConsole onOpen={open} />);
  const button = await screen.findByRole("button", {
    name: "Open saved result",
  });
  current.steps[0].receipt!.conversationId = "different-project";
  current.revision++;
  fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "This saved result changed",
  );
  expect(open).not.toHaveBeenCalled();
});
it("rechecks the exact Code operation on open and never describes a proposal as applied", async () => {
  const site = step("site", "verified");
  site.spec.actionId = "code.session.inspect";
  site.receipt = {
    ...site.receipt!, actionId: site.spec.actionId, conversationId: "code-a",
    output: { proposalStatus: "review", savedFiles: 0, sessionDigest: "b".repeat(64) },
  };
  current = task("code-task", [site]);
  current.status = "verified";
  const open = vi.fn();
  render(() => <TaskConsole onOpen={open} />);
  expect(await screen.findByText(/Proposal awaiting Apply/)).toBeVisible();
  fireEvent.click(await screen.findByRole("button", {name: "Open saved result"}));
  await waitFor(() => expect(mock.call).toHaveBeenCalledWith("agent_task_get", {
    id: "code-task", openOperation: "site",
  }));
  expect(open).toHaveBeenCalledWith("code-a", "code.session.inspect", undefined);
});

it("opens the verified source in its workspace and reports a blocked navigation", async () => {
  current = task("verified", [step("hero", "verified")]);
  current.status = "verified";
  const open = vi.fn(async () => {
    throw Error("Save the current draft before switching.");
  });
  render(() => <TaskConsole onOpen={open} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open saved result" }),
  );
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("image-a", "image.project.inspect", 4),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Save the current draft",
  );
});

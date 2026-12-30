import { beforeEach, expect, it, vi } from "vitest";
import type { ChatInput } from "../src/bindings";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) =>
    command === "data_info"
      ? Promise.resolve({ ownerGeneration: "test-generation" })
      : invoke(command, args),
  isTauri: () => true,
  Channel: class {
    onmessage: unknown;
  },
}));
import { resumeStream, stream, type NativeEvent } from "../src/ui/api";
beforeEach(() => {
  invoke.mockReset();
});
it("never starts native inference when already stopped", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    stream({} as ChatInput, () => {}, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(invoke).not.toHaveBeenCalled();
});

it("does not attach to or cancel a background execution when already stopped", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    resumeStream("existing", () => {}, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(invoke).not.toHaveBeenCalled();
});

for (const resume of [false, true]) {
  it(`settles ${resume ? "reattached" : "new"} streams when the UI event handler fails`, async () => {
    let channel!: { onmessage: (event: NativeEvent) => void };
    invoke.mockImplementation(async (command, args) => {
      if (command === "cancel_execution") return true;
      channel = args.onEvent;
      return resume ? true : "execution";
    });
    const observer = vi.fn(() => {
      throw Error("Render failed");
    });
    const signal = new AbortController().signal;
    const work = resume
      ? resumeStream("execution", observer, signal)
      : stream({} as ChatInput, observer, signal);
    const outcome = expect(work).rejects.toThrow("Render failed");
    await Promise.resolve();
    await vi.waitFor(() => expect(channel).toBeDefined());
    const event = {
      executionId: "execution",
      conversationId: "chat",
      type: "progress",
      data: {},
    };
    expect(() => channel.onmessage(event)).not.toThrow();
    await outcome;
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "cancel_execution",
        expect.anything(),
      ),
    );
    expect(invoke).toHaveBeenCalledWith("cancel_execution", {
      executionId: "execution",
      _ownerGeneration: "test-generation",
    });
    channel.onmessage({ ...event, type: "done" });
    expect(observer).toHaveBeenCalledTimes(1);
  });
}

it("drops late stream events after done and removes cancellation listeners", async () => {
  let channel!: { onmessage: (event: NativeEvent) => void };
  invoke.mockImplementation(async (_command, args) => {
    channel = args.onEvent;
    return "execution";
  });
  const controller = new AbortController();
  const observer = vi.fn();
  const work = stream({} as ChatInput, observer, controller.signal);
  const done = {
    executionId: "execution",
    conversationId: "chat",
    type: "done",
    data: {},
  };
  await vi.waitFor(() => expect(channel).toBeDefined());
  channel.onmessage(done);
  await work;
  channel.onmessage({ ...done, type: "progress" });
  controller.abort();
  expect(observer).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(1);
});

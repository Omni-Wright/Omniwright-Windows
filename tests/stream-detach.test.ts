import { beforeEach, expect, it, vi } from "vitest";
import type { ChatInput } from "../src/bindings";
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as { onmessage?: (event: any) => void }[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: unknown) =>
    command === "data_info"
      ? Promise.resolve({ ownerGeneration: "test-generation" })
      : native.invoke(command, args),
  isTauri: () => true,
  Channel: class {
    onmessage?: (event: any) => void;
    constructor() {
      native.channels.push(this);
    }
  },
}));
import { call, resumeStream, stream } from "../src/ui/api";
beforeEach(() => {
  native.channels = [];
  native.invoke.mockReset();
});
it("detaches observation without cancelling the authorized native job, including a late launch acknowledgement", async () => {
  let launch!: (id: string) => void;
  native.invoke.mockImplementation((command) =>
    command === "start_chat"
      ? new Promise<string>((resolve) => {
          launch = resolve;
        })
      : Promise.resolve(),
  );
  const stop = new AbortController(),
    view = new AbortController(),
    event = vi.fn();
  const running = stream(
    { conversationId: "session" } as ChatInput,
    event,
    stop.signal,
    view.signal,
  );
  await vi.waitFor(() => expect(launch).toBeDefined());
  view.abort();
  await running;
  launch("execution");
  await Promise.resolve();
  native.channels[0].onmessage?.({
    executionId: "execution",
    conversationId: "session",
    type: "complete",
    data: {},
  });
  expect(event).not.toHaveBeenCalled();
  expect(
    native.invoke.mock.calls.some(
      ([command]) => command === "cancel_execution",
    ),
  ).toBe(false);
});
it("explicit Stop still cancels the native execution", async () => {
  native.invoke.mockResolvedValue("execution");
  const stop = new AbortController();
  const running = stream(
    { conversationId: "session" } as ChatInput,
    () => {},
    stop.signal,
  );
  await Promise.resolve();
  await vi.waitFor(() =>
    expect(native.invoke).toHaveBeenCalledWith("start_chat", expect.anything()),
  );
  stop.abort();
  await vi.waitFor(() =>
    expect(native.invoke).toHaveBeenCalledWith(
      "cancel_execution",
      expect.anything(),
    ),
  );
  expect(native.invoke).toHaveBeenCalledWith("cancel_execution", {
    executionId: "execution",
    _ownerGeneration: "test-generation",
  });
  native.channels[0].onmessage?.({
    executionId: "execution",
    conversationId: "session",
    type: "done",
    data: {},
  });
  await running;
});

it("settles new and resumed streams on an owner change without a final event", async () => {
  native.invoke.mockImplementation(async (command) => {
    if (command === "auth_status") return {
      generation: "next-generation",
      storageKey: "30535309-d66f-427f-9e1a-4a5006af9926",
    };
    return command === "attach_execution" ? true : "execution";
  });
  const signal = new AbortController().signal;
  const receive = vi.fn();
  const pending = Promise.all([
    stream({} as ChatInput, receive, signal),
    resumeStream("existing", receive, signal),
  ]);
  await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledTimes(2));
  await call("auth_status");
  for (const channel of native.channels)
    channel.onmessage?.({ type: "progress", data: {} });
  expect(receive).not.toHaveBeenCalled();
  await pending;
  expect(native.invoke).toHaveBeenCalledTimes(3);
});

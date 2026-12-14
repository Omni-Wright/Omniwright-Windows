import { beforeEach, expect, it, vi } from "vitest";
import type { ChatInput } from "../src/bindings";
const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  channels: [] as { onmessage?: (event: any) => void }[],
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: native.invoke,
  isTauri: () => true,
  Channel: class {
    onmessage?: (event: any) => void;
    constructor() {
      native.channels.push(this);
    }
  },
}));
import { stream } from "../src/ui/api";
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
  stop.abort();
  expect(native.invoke).toHaveBeenCalledWith("cancel_execution", {
    executionId: "execution",
  });
  native.channels[0].onmessage?.({
    executionId: "execution",
    conversationId: "session",
    type: "done",
    data: {},
  });
  await running;
});

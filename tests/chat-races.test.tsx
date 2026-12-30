import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import { createSignal, For } from "solid-js";
import { Chat, type ChatProps } from "../src/ui/chat";
import { flushTextDrafts } from "../src/ui/draft-queue";
import { documentContext } from "../src/ui/document-input";
import { studioPrompt } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";
import { accountFixture } from "./account-fixtures";
import type {
  ConversationDetail,
  Message,
  ProviderStatus,
} from "../src/bindings";

const mocks = vi.hoisted(() => ({
  call: vi.fn(),
  stream: vi.fn(),
  resumeStream: vi.fn(),
}));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      ...mocks,
      errorMessage: (error: unknown) => String(error),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
vi.mock("../src/ui/virtual-messages.tsx", () => ({
  VirtualMessages: (props: any) => (
    <div>
      <For each={props.messages}>
        {(message: Message) => props.render(message)}
      </For>
    </div>
  ),
}));
vi.mock("../src/ui/message.tsx", () => ({
  MessageView: (props: any) => (
    <article data-block-count={props.message.blocks?.length ?? 0}>
      {props.message.content}
      {props.message.status === "confirmation" && (
        <button onClick={props.confirm}>Approve recipient</button>
      )}
      {props.message.role === "assistant" && (
        <button onClick={() => props.retry()}>Regenerate fixture</button>
      )}
    </article>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function message(id: string, sequence: number): Message {
  return {
    id: `${id}-${sequence}`,
    conversationId: id,
    role: "user",
    content: `${id} message ${sequence}`,
    providerId: null,
    modelId: null,
    category: null,
    routingReason: null,
    status: "complete",
    errorCode: null,
    providerConversationId: null,
    createdAt: "2026-11-16T00:00:00Z",
    sequence,
    blocks: [],
  };
}
function detail(
  id: string,
  from = 1,
  count = 1,
  hasMore = false,
): ConversationDetail {
  return {
    workspace: "chat",
    id,
    title: id,
    favorite: false,
    createdAt: "2026-11-16T00:00:00Z",
    updatedAt: "2026-11-16T00:00:00Z",
    messages: Array.from({ length: count }, (_, index) =>
      message(id, from + index),
    ),
    hasMore,
    totalMessages: from + count - 1,
  };
}
const pages = new Map<string, ConversationDetail>();
function setup(
  initial: string | null = "A",
  providers: ProviderStatus[] = [],
  extra: Partial<ChatProps> = {},
) {
  let change!: (id: string | null) => void;
  let mode!: (id: any) => void;
  const Harness = () => {
    const [selected, setSelected] = createSignal(initial);
    const [provider, setProvider] = createSignal<any>("openai");
    change = setSelected;
    mode = setProvider;
    return (
      <Chat
        selected={selected()}
        select={setSelected}
        mode={provider()}
        setMode={setProvider}
        modelId="first"
        providers={providers}
        accounts={[accountFixture("openai"), accountFixture("claude")]}
        refreshChats={async () => {}}
        refreshProviders={async () => {}}
        {...extra}
      />
    );
  };
  const result = render(Harness);
  return {
    ...result,
    change: (id: string | null) => change(id),
    mode: (id: string) => mode(id),
  };
}
it("routes the Code review control to the workspace without leaving the conversation", async () => {
  const review = vi.fn();
  setup(null, [], {
    workspace: "code",
    compact: true,
    onReviewChanges: review,
  });
  const originalHash = location.hash;
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(review).toHaveBeenCalledOnce();
  expect(location.hash).toBe(originalHash);
  expect(document.querySelector(".task-conversation")).not.toBeNull();
});

it("discards queued editor events and completion refreshes after its owner view unmounts", async () => {
  const reply = deferred<void>();
  let receive!: (event: any) => void;
  mocks.stream.mockImplementation((_input, handler) => {
    receive = handler;
    return reply.promise;
  });
  const onCodeState = vi.fn(),
    onDesignEvent = vi.fn(),
    refreshProviders = vi.fn();
  const app = setup("A", [], {
    workspace: "code",
    onCodeState,
    onDesignEvent,
    refreshProviders,
  });
  await screen.findByText("A message 1");
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "Private task" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
  app.unmount();
  mocks.call.mockClear();
  for (const type of ["code_state", "design_job"])
    receive({
      executionId: "late",
      conversationId: "A",
      type,
      data: { marker: "private" },
    });
  reply.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(onCodeState).not.toHaveBeenCalled();
  expect(onDesignEvent).not.toHaveBeenCalled();
  expect(refreshProviders).not.toHaveBeenCalled();
  expect(mocks.call).not.toHaveBeenCalled();
});

it("isolates clipboard previews and drops an unfinished paste when the owner view closes", async () => {
  const paste = (name: string) => {
    const file = new File(["fixture"], name, { type: "image/png" });
    fireEvent.paste(screen.getByLabelText("Message", { exact: true }), {
      clipboardData: { files: [file] },
    });
  };
  const first = setup("A");
  await screen.findByText("A message 1");
  paste("private-A.png");
  expect(await screen.findByAltText("private-A.png")).toBeVisible();
  paste("late-A.png");
  first.unmount();
  setup("B");
  await screen.findByText("B message 1");
  paste("private-B.png");
  expect(await screen.findByAltText("private-B.png")).toBeVisible();
  expect(screen.queryByAltText("private-A.png")).toBeNull();
  expect(screen.queryByAltText("late-A.png")).toBeNull();
  expect(mocks.stream).not.toHaveBeenCalled();
});

it("never starts a provider when its owner view closes during conversation creation", async () => {
  const created = deferred<ConversationDetail>();
  const original = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation((name, args) =>
    name === "create_conversation" ? created.promise : original(name, args),
  );
  const refreshProviders = vi.fn();
  const app = setup(null, [], { refreshProviders });
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "A private draft" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith(
      "create_conversation",
      expect.anything(),
    ),
  );
  app.unmount();
  mocks.call.mockClear();
  created.resolve(detail("late-creation"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mocks.stream).not.toHaveBeenCalled();
  expect(mocks.call).not.toHaveBeenCalled();
  expect(refreshProviders).not.toHaveBeenCalled();
});
it("keeps full Code replies and native markdown blocks while hiding raw file proposals", async () => {
  const answer: Message = {
    ...message("A", 2),
    role: "assistant",
    content:
      "Use the shared layout.\n\n```rust\nfn main() {}\n```\n\nKeep the footer.",
    blocks: [
      {
        id: 1,
        node: {
          kind: "codeBlock",
          text: "fn main() {}",
          href: null,
          level: 0,
          language: "rust",
          start: null,
          checked: null,
          children: [],
          lines: [],
        },
      },
    ],
  };
  pages.set("A", { ...detail("A"), messages: [answer] });
  const view = setup("A", [], { workspace: "code", compact: true });
  await screen.findByText(/Keep the footer/);
  expect(document.querySelector("article")).toHaveAttribute(
    "data-block-count",
    "1",
  );
  pages.set("B", {
    ...detail("B"),
    messages: [
      {
        ...answer,
        id: "B-2",
        conversationId: "B",
        content: '{"files":[{"path":"main.rs","content":"secret proposal"}]}',
      },
    ],
  });
  view.change("B");
  await screen.findByText(/Proposal \(application not confirmed\)/);
  expect(screen.queryByText(/secret proposal/)).toBeNull();
  expect(document.querySelector("article")).toHaveAttribute(
    "data-block-count",
    "0",
  );
});
it("recovers a guest text draft after remount and never sends it automatically", async () => {
  const original = mocks.call.getMockImplementation()!;
  let saved = "Guest unsent request";
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "chat_draft_read") return saved;
    if (command === "chat_draft_save") {
      saved = args.text;
      return;
    }
    return original(command, args);
  });
  const first = setup(null, [], { storageKey: "guest" });
  const input = await screen.findByLabelText("Message", { exact: true });
  await waitFor(() => expect(input).toHaveValue("Guest unsent request"));
  fireEvent.input(input, { target: { value: "My edited guest prompt" } });
  await waitFor(() => expect(saved).toBe("My edited guest prompt"));
  first.unmount();
  setup(null, [], { storageKey: "guest" });
  await waitFor(() =>
    expect(screen.getByLabelText("Message", { exact: true })).toHaveValue(
      "My edited guest prompt",
    ),
  );
  expect(mocks.stream).not.toHaveBeenCalled();
});
it("never writes over a saved draft when recovery fails and retries the read", async () => {
  const original = mocks.call.getMockImplementation()!;
  let failed = false;
  mocks.call.mockImplementation(async (command, args) => {
    if (command !== "chat_draft_read") return original(command, args);
    if (failed) return "Recovered private draft";
    failed = true;
    throw Error("Unavailable");
  });
  setup(null, [], { storageKey: "guest", guest: true });
  const retry = await screen.findByRole("button", {
    name: "Retry draft recovery",
  });
  expect(
    mocks.call.mock.calls.some(([name]) => name === "chat_draft_save"),
  ).toBe(false);
  fireEvent.click(retry);
  await waitFor(() =>
    expect(screen.getByLabelText("Message", { exact: true })).toHaveValue(
      "Recovered private draft",
    ),
  );
  expect(mocks.stream).not.toHaveBeenCalled();
});
it.each([true, false])(
  "adds guest text only on a second explicit decision (%s)",
  async (allow) => {
    const original = mocks.call.getMockImplementation()!;
    const dismiss = vi.fn();
    mocks.call.mockImplementation(async (command, args) =>
      command === "chat_draft_read" ? "Member draft" : original(command, args),
    );
    setup(null, [], {
      workspace: "home",
      storageKey: "member",
      guest: false,
      guestCopy: "Guest draft",
      copyRecipient: "member@example.org",
      dismissGuestCopy: dismiss,
    });
    const input = screen.getByLabelText("Message", { exact: true });
    await waitFor(() => expect(input).toHaveValue("Member draft"));
    expect(screen.getByText(/member@example.org/)).toBeVisible();
    expect(JSON.stringify(mocks.call.mock.calls)).not.toContain("Guest draft");
    fireEvent.click(
      screen.getByRole("button", {
        name: allow ? "Add guest text" : "Keep separate",
      }),
    );
    const expected = allow ? "Member draft\n\nGuest draft" : "Member draft";
    expect(input).toHaveValue(expected);
    await waitFor(() =>
      expect(mocks.call).toHaveBeenCalledWith("chat_draft_save", {
        key: "new/home",
        text: expected,
      }),
    );
    expect(dismiss).toHaveBeenCalledOnce();
    expect(mocks.stream).not.toHaveBeenCalled();
  },
);
it("holds account changes while a draft edit is waiting for recovery", async () => {
  const original = mocks.call.getMockImplementation()!;
  const pending = deferred<string>();
  mocks.call.mockImplementation(async (command, args) =>
    command === "chat_draft_read" ? pending.promise : original(command, args),
  );
  setup(null, [], { storageKey: "guest", guest: true });
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "Keep until recovery" },
  });
  await expect(flushTextDrafts()).rejects.toThrow(/finish recovering/);
  pending.resolve("");
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith("chat_draft_save", {
      key: "new/home",
      text: "Keep until recovery",
    }),
  );
  await expect(flushTextDrafts()).resolves.toBeUndefined();
});
it("does not replace a new typed draft with a delayed saved draft", async () => {
  const original = mocks.call.getMockImplementation()!;
  const saved = deferred<string>();
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "chat_draft_read") return saved.promise;
    if (command === "chat_draft_save") return;
    return original(command, args);
  });
  setup(null, [], { storageKey: "guest" });
  const input = screen.getByLabelText("Message", { exact: true });
  fireEvent.input(input, { target: { value: "New intentional draft" } });
  saved.resolve("Older recovered text");
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith("chat_draft_save", {
      key: "new/home",
      text: "New intentional draft",
    }),
  );
  expect(input).toHaveValue("New intentional draft");
  expect(mocks.stream).not.toHaveBeenCalled();
});
beforeEach(() => {
  pages.clear();
  pages.set("A", detail("A"));
  pages.set("B", detail("B"));
  mocks.call.mockReset();
  mocks.stream.mockReset();
  mocks.resumeStream.mockReset();
  mocks.stream.mockResolvedValue(undefined);
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "get_conversation")
      return pages.get(args.id) ?? detail(args.id, 1, 0);
    if (command === "context_status")
      return {
        budgetChars: 128000,
        windowTokens: 128000,
        estimatedTokens: 0,
        usedChars: 0,
        triggerPercent: 80,
        automatic: true,
        summary: "",
        coveredMessages: 0,
        updatedAt: null,
      };
    return [];
  });
});

it("keeps the first draft through setup, disconnect and unavailable quota until one explicit send", async () => {
  const drafts = new Map<string, string>();
  let owner = "guest";
  const [accounts, setAccounts] = createSignal<
    ReturnType<typeof accountFixture>[]
  >([]);
  const original = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "chat_draft_read")
      return drafts.get(owner + "/" + args.key) ?? "";
    if (command === "chat_draft_save") {
      drafts.set(owner + "/" + args.key, args.text);
      return;
    }
    if (command === "create_conversation") return detail("first", 1, 0);
    return original(command, args);
  });
  mocks.stream.mockImplementation(async (input, receive) => {
    const result = detail("first", 1, 2);
    result.messages[0].content = input.content;
    result.messages[1].role = "assistant";
    result.messages[1].content = "First fixture reply";
    pages.set("first", result);
    for (const data of result.messages)
      receive({ conversationId: "first", type: data.role, data });
  });
  const start = () =>
    setup(null, [], {
      workspace: "home",
      storageKey: owner,
      guest: owner === "guest",
      mode: "auto",
      get accounts() {
        return accounts();
      },
    });
  let view = start();
  const message = () => screen.getByLabelText("Message", { exact: true });
  const submit = () => screen.getByRole("button", { name: "Send message" });
  await waitFor(() => expect(message()).toBeEnabled());
  const field = message();
  fireEvent.input(field, { target: { value: "First fixture request" } });
  expect(
    screen.getByRole("link", { name: "Connect a chat provider" }),
  ).toHaveAttribute("href", "#/settings/providers");
  expect(screen.getByText(/Use one account per provider/)).toBeVisible();
  expect(submit()).toBeDisabled();
  await flushTextDrafts();
  view.unmount();
  view = start();
  await waitFor(() => expect(message()).toHaveValue("First fixture request"));
  setAccounts([accountFixture("openai", "default", "Account 1", false)]);
  expect(screen.getByText(/Provider disconnected/)).toBeVisible();
  const limited = accountFixture();
  limited.status.eligible = false;
  limited.status.quota = "Exhausted";
  setAccounts([limited, accountFixture("api"), accountFixture("orchestrator")]);
  expect(
    screen.getByRole("link", { name: "Review provider connection" }),
  ).toBeVisible();
  expect(submit()).toBeDisabled();
  fireEvent.submit(message().closest("form")!);
  expect(
    mocks.call.mock.calls.some(([cmd]) => cmd === "create_conversation"),
  ).toBe(false);
  await flushTextDrafts();
  view.unmount();
  owner = "member";
  view = start();
  await waitFor(() => expect(message()).toBeEnabled());
  await flushTextDrafts();
  expect(message()).toHaveValue("");
  view.unmount();
  owner = "guest";
  start();
  await waitFor(() => expect(message()).toHaveValue("First fixture request"));
  setAccounts([accountFixture()]);
  expect(screen.getByText(/Provider connected/)).toBeVisible();
  expect(mocks.stream).not.toHaveBeenCalled();
  fireEvent.click(submit());
  expect(await screen.findByText("First fixture reply")).toBeVisible();
  expect(screen.getAllByText("First fixture request")).toHaveLength(1);
  expect(mocks.stream).toHaveBeenCalledTimes(1);
  expect(
    mocks.call.mock.calls.filter(([cmd]) => cmd === "create_conversation"),
  ).toHaveLength(1);
});
it("appends a guest outline without replacing text or sending it", () => {
  const dismissOutline = vi.fn();
  setup(null, [], {
    workspace: "home",
    guest: true,
    outlineFor: "Video",
    dismissOutline,
  });
  const field = screen.getByLabelText("Message", {
    exact: true,
  }) as HTMLTextAreaElement;
  fireEvent.input(field, { target: { value: "My draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Add to draft" }));
  expect(field.value).toMatch(
    /^My draft\n\nOutline the steps for my Video task/,
  );
  expect(dismissOutline).toHaveBeenCalledOnce();
  expect(mocks.stream).not.toHaveBeenCalled();
});
it("keeps a task and its review open when the workspace rejects deletion", async () => {
  setup("A", [], {
    compact: true,
    beforeDelete: async () => {
      throw Error("Review pending proposals first");
    },
  });
  await screen.findByText("A message 1");
  fireEvent.click(screen.getByRole("button", { name: "Task actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete conversation" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Delete conversation",
    }),
  );
  await screen.findByText(/Review pending proposals first/);
  expect(screen.getByRole("dialog")).toBeVisible();
  expect(screen.getByText("A message 1")).toBeVisible();
  expect(
    mocks.call.mock.calls.some(
      ([command]) => command === "delete_conversation",
    ),
  ).toBe(false);
});
it("does not clear a newly selected task after an older deletion completes", async () => {
  const pending = deferred<void>();
  const original = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation((command, args) =>
    command === "delete_conversation"
      ? pending.promise
      : original(command, args),
  );
  const view = setup("A");
  await screen.findByText("A message 1");
  fireEvent.click(screen.getByRole("button", { name: "Conversation actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete conversation" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Delete conversation",
    }),
  );
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith("delete_conversation", { id: "A" }),
  );
  view.change("B");
  await screen.findByText("B message 1");
  pending.resolve();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByText("B message 1")).toBeVisible();
});
it("clears the previous conversation before a slow destination load and never merges its history", async () => {
  const pending = deferred<ConversationDetail>();
  const original = mocks.call.getMockImplementation()!;
  let reads = 0;
  mocks.call.mockImplementation((command, args) => {
    if (command === "get_conversation" && args.id === "B")
      return ++reads === 1
        ? pending.promise
        : Promise.resolve(detail("B", 101));
    return original(command, args);
  });
  const view = setup("A");
  await screen.findByText("A message 1");
  view.change("B");
  expect(screen.queryByText("A message 1")).toBeNull();
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "Message for B" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText("B message 101");
  pending.resolve(detail("B", 101));
  await Promise.resolve();
  expect(screen.queryByText("A message 1")).toBeNull();
});

it("reports drafts in other conversations until they are cleared", async () => {
  const changed = vi.fn();
  const view = setup("A", [], { onDraftChange: changed });
  await screen.findByText("A message 1");
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "Unsent A" },
  });
  expect(changed).toHaveBeenLastCalledWith(true);
  view.change("B");
  await screen.findByText("B message 1");
  expect(changed).toHaveBeenLastCalledWith(true);
  view.change("A");
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "" },
  });
  expect(changed).toHaveBeenLastCalledWith(false);
});

it("does not retain the new-conversation draft after its message is sent", async () => {
  const changed = vi.fn();
  const original = mocks.call.getMockImplementation()!;
  mocks.call.mockImplementation((command, args) =>
    command === "create_conversation"
      ? Promise.resolve(detail("created"))
      : original(command, args),
  );
  setup(null, [], { onDraftChange: changed });
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "My first request" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
  await waitFor(() => expect(changed).toHaveBeenLastCalledWith(false));
});

it("shows streamed design output without claiming an unfinished screen was applied", async () => {
  const reply = deferred<void>();
  mocks.stream.mockImplementation((input, receive) => {
    const assistant = {
      ...message("A", 3),
      role: "assistant",
      status: "running",
      content: "",
    };
    receive({
      conversationId: input.conversationId,
      type: "assistant",
      data: assistant,
    });
    receive({
      conversationId: input.conversationId,
      type: "blocks",
      data: {
        messageId: assistant.id,
        textDelta: 'Done one screen.\n```json\n{"commands":[',
        diff: { from: 0, blocks: [] },
      },
    });
    return reply.promise;
  });
  setup("A", [], { designTarget: "web", designContext: () => "{}" });
  await screen.findByText("A message 1");
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "Create a screen" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await screen.findByText(/Generating a design proposal/);
  expect(screen.queryByText(/Done one screen/)).toBeNull();
  pages.set("A", {
    ...detail("A"),
    messages: [
      message("A", 1),
      {
        ...message("A", 3),
        role: "assistant",
        status: "error",
        content: 'Done one screen.\n```json\n{"commands":[',
      },
    ],
  });
  reply.resolve();
  await screen.findByText(/incomplete proposal was not applied/);
});

it.each(["ui-ux", "pixel", "vector"] as const)(
  "continues a staged %s design once after a confirmed save, preserving a user's draft",
  async (engine) => {
    const [result, setResult] = createSignal<ChatProps["designResult"]>();
    const assistant = {
      ...message("A", 2),
      role: "assistant",
      content: '{"commands":[{"command":"frame.create","params":{}}]}',
    };
    pages.set("A", { ...detail("A"), messages: [message("A", 1), assistant] });
    setup("A", [], {
      designEngine: engine,
      designTarget: "web",
      designContext: () => "current canvas",
      get designResult() {
        return result();
      },
    });
    expect(screen.getByLabelText("Message", { exact: true })).toHaveAttribute(
      "placeholder",
      expect.stringContaining(engine === "ui-ux" ? "screen" : "artwork"),
    );
    await screen.findByText(/application not confirmed/);
    setResult({
      messageId: assistant.id,
      status: "unsaved",
      continueDesign: true,
    });
    await screen.findByText(/could not be saved/);
    expect(mocks.stream).not.toHaveBeenCalled();
    setResult({
      messageId: assistant.id,
      status: "applied",
      continueDesign: true,
    });
    await waitFor(() => expect(mocks.stream).toHaveBeenCalledTimes(1));
    expect(mocks.stream.mock.calls[0][0].content).toMatch(
      engine === "ui-ux"
        ? /^Continue the agreed design/
        : /^Continue the agreed artwork/,
    );
    if (engine !== "ui-ux")
      expect(mocks.stream.mock.calls[0][0].content).not.toMatch(
        /screen|prototype|designPlan/,
      );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Send message" }),
      ).toBeDisabled(),
    );
    setResult({
      messageId: assistant.id,
      status: "applied",
      continueDesign: true,
    });
    expect(mocks.stream).toHaveBeenCalledTimes(1);
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "My next change" },
    });
    setResult({
      messageId: "another",
      status: "applied",
      continueDesign: true,
    });
    expect(screen.getByLabelText("Message", { exact: true })).toHaveValue(
      "My next change",
    );
    expect(mocks.stream).toHaveBeenCalledTimes(1);
  },
);
describe("chat request and pagination races", () => {
  it.each(["home", "code", "design"] as const)(
    "restores a pending question in %s without choosing a default, and sends explanations separately",
    async (workspace) => {
      const conversation = detail("A", 1, 2);
      conversation.messages[1].role = "assistant";
      conversation.messages[1].status = "interaction";
      conversation.messages[1].content = "Application question";
      conversation.interactionState = {
        objective: "Prepare the report",
        receipts: [],
        requests: [
          {
            id: "decision-1",
            conversationId: "A",
            messageId: "A-2",
            status: "pending",
            reply: null,
            createdAt: "2026-11-20T00:00:00Z",
            tool: {
              name: "request_user_input",
              question: "Which repository?",
              why: "The destination matters.",
              options: [
                { label: "Website", description: "The site." },
                { label: "Desktop", description: "The app." },
              ],
            },
          },
        ],
      };
      pages.set("A", conversation);
      const app = setup("A", [], { workspace });
      await screen.findByRole("form", { name: "Pending question" });
      expect(mocks.stream).not.toHaveBeenCalled();
      expect(
        screen.getByRole("button", { name: "Answer & continue" }),
      ).toBeDisabled();
      app.change("B");
      await screen.findByText("B message 1");
      app.change("A");
      await screen.findByRole("form", { name: "Pending question" });
      fireEvent.click(screen.getByRole("button", { name: "Explain choices" }));
      await waitFor(() =>
        expect(mocks.stream).toHaveBeenCalledWith(
          expect.objectContaining({
            content: null,
            interactionReply: {
              requestId: "decision-1",
              kind: "explain",
              content: null,
            },
            workspace,
          }),
          expect.any(Function),
          expect.any(AbortSignal),
          ...(workspace === "code" ? [expect.any(AbortSignal)] : []),
        ),
      );
      expect(
        await screen.findByRole("form", { name: "Pending question" }),
      ).toBeVisible();
    },
  );

  it("resumes paused coding tools through the native stream without executing reads in the renderer", async () => {
    const conversation = detail("A", 1, 2);
    conversation.messages[1].role = "assistant";
    conversation.messages[1].status = "interaction";
    conversation.interactionState = {
      objective: "Inspect main.ts",
      receipts: [],
      requests: [
        {
          id: "read-1",
          conversationId: "A",
          messageId: "A-2",
          status: "pending",
          reply: null,
          createdAt: "2026-11-20T00:00:00Z",
          tool: {
            name: "read_workspace_files",
            root: "C:/project",
            paths: ["main.ts"],
          },
        },
      ],
    };
    pages.set("A", conversation);
    setup("A", [], { workspace: "code" });
    await screen.findByRole("button", { name: "Continue tools" });
    expect(mocks.stream).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continue tools" }));
    await waitFor(() =>
      expect(mocks.stream).toHaveBeenCalledWith(
        expect.objectContaining({
          content: null,
          interactionReply: {
            requestId: "read-1",
            kind: "tool_result",
            content: "Continue the requested coding tool.",
          },
        }),
        expect.any(Function),
        expect.any(AbortSignal),
        expect.any(AbortSignal),
      ),
    );
  });

  it("reports only confirmed file writes as saved rather than repeating model execution claims", async () => {
    const conversation = detail("A", 1, 2);
    const reply = conversation.messages[1];
    reply.role = "assistant";
    reply.content =
      'I saved the file and ran tests.\n```json\n{"files":[{"path":"main.ts","content":"edit"}]}\n```';
    conversation.interactionState = {
      objective: "Fix main.ts",
      requests: [],
      receipts: [
        {
          id: "receipt",
          conversationId: "A",
          messageId: "A-2",
          kind: "file_saved",
          target: "C:/project/main.ts",
          detail: "verified-hash",
          createdAt: "2026-11-20T00:00:00Z",
        },
      ],
    };
    pages.set("A", conversation);
    setup("A", [], { workspace: "code" });
    expect(
      await screen.findByText("The reviewed file changes were saved."),
    ).toBeVisible();
    expect(
      screen.queryByText("I saved the file and ran tests."),
    ).not.toBeInTheDocument();
  });
  it.each([
    ["applying", "Applying changes to the canvas"],
    ["rejected", "Changes were not applied to the canvas."],
    ["unsaved", "Changes are on the canvas, but could not be saved."],
  ] as const)(
    "reports a design batch as %s instead of repeating an unverified success claim",
    async (status, expected) => {
      const conversation = detail("A", 1, 2);
      conversation.messages[1].role = "assistant";
      conversation.messages[1].content = "Created the Food Tracker dashboard.";
      pages.set("A", conversation);
      setup("A", [], {
        designTarget: "web",
        designResult: { messageId: "A-2", status, error: "Design conflict" },
      });
      expect(await screen.findByText(new RegExp(expected))).toBeVisible();
      expect(
        screen.queryByText("Created the Food Tracker dashboard."),
      ).not.toBeInTheDocument();
    },
  );
  it("sends a short design brief separately from a large live canvas and command catalog", async () => {
    const context = JSON.stringify({
      commands: [{ id: "node.create", params: "schema ".repeat(5000) }],
    });
    const brief = "create a login auth design flow all the page";
    setup("A", [], {
      designTarget: "web",
      designPrompt: studioPrompt,
      designContext: async () => context,
    });
    await screen.findByText("A message 1");
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: brief },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    const input = mocks.stream.mock.calls[0][0];
    expect(input.content).toBe(brief);
    expect(input.workspaceContext.length).toBeGreaterThan(16000);
    expect(input.content + input.workspaceContext).toBe(
      studioPrompt(brief, "web", context),
    );
    expect(input.retryMessageId).toBeNull();
  });
  it.each([
    ["Create a card", false],
    [
      "Continue the agreed design with the next unfinished screen, interaction state or prototype connection from the saved designPlan.",
      true,
    ],
  ])(
    "regenerates %s from a fresh canvas with the correct continuation context",
    async (brief, continuation) => {
      const conversation = detail("A", 1, 2);
      conversation.messages[0].content = `${brief}\n\n[Omniwright UI design instructions]\nold canvas`;
      conversation.messages[1].role = "assistant";
      pages.set("A", conversation);
      const designContext = vi.fn(async () => "current canvas");
      setup("A", [], {
        designTarget: "web",
        designPrompt: (brief, _target, context) => `${brief}: ${context}`,
        designContext,
      });
      await screen.findByText("Regenerate fixture");
      fireEvent.click(screen.getByText("Regenerate fixture"));
      await waitFor(() =>
        expect(mocks.stream).toHaveBeenCalledWith(
          expect.objectContaining({
            content: brief,
            workspaceContext: ": current canvas",
            retryMessageId: null,
          }),
          expect.any(Function),
          expect.any(AbortSignal),
        ),
      );
      expect(designContext).toHaveBeenCalledWith({ continuation });
    },
  );
  it("shows recovery progress and replaces an interrupted answer in the same message", async () => {
    const reply = deferred<void>();
    let receive!: (event: any) => void;
    mocks.stream.mockImplementation((_input, handler) => {
      receive = handler;
      return reply.promise;
    });
    const app = setup();
    app.mode("auto");
    await screen.findByText("A message 1");
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Continue" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    const partial = {
      ...message("A", 2),
      role: "assistant",
      status: "running",
      content: "Interrupted draft",
    };
    const emit = (type: string, data: any) =>
      receive({ executionId: "request", conversationId: "A", type, data });
    emit("snapshot", partial);
    emit("progress", {
      messageId: partial.id,
      text: "The answer was interrupted. Auto is rebuilding a complete answer with another route, preserving context and memories...",
    });
    expect(screen.getByText("Interrupted draft")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "rebuilding a complete answer",
    );
    emit("snapshot", { ...partial, content: "" });
    emit("complete", {
      ...partial,
      status: "complete",
      content: "Complete replacement",
    });
    expect(screen.queryByText("Interrupted draft")).toBeNull();
    expect(screen.getAllByText("Complete replacement")).toHaveLength(1);
    reply.resolve();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Stop generation" }),
      ).toBeNull(),
    );
  });
  it("confirms the reviewed Auto recipient without substituting a selected account", async () => {
    const chat = detail("A", 1, 2);
    Object.assign(chat.messages[1], {
      role: "assistant", status: "confirmation", providerId: "claude", modelId: "target-model",
    });
    pages.set("A", chat);
    const app = setup();
    app.mode("auto");
    fireEvent.click(await screen.findByRole("button", { name: "Approve recipient" }));
    await waitFor(() => expect(mocks.stream).toHaveBeenCalledTimes(1));
    expect(mocks.stream.mock.calls[0][0]).toMatchObject({
      mode: "auto", accountId: null, modelId: null, retryMessageId: "A-2",
      confirmFallback: true, confirmedProvider: "claude", content: null,
    });
  });
  it("sends Auto without pinning a previous account, model or reasoning effort", async () => {
    const app = setup();
    await screen.findByText("A message 1");
    app.mode("auto");
    expect(screen.getByRole("combobox")).toHaveTextContent("Auto");
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Solve this equation" },
    });
    expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    expect(mocks.stream.mock.calls[0][0]).toMatchObject({
      mode: "auto",
      modelId: null,
      accountId: null,
      reasoningEffort: null,
    });
  });
  it("keeps the current draft and errors separate from a request in another chat", async () => {
    const reply = deferred<void>();
    mocks.stream.mockImplementation((input, receive) => {
      receive({
        executionId: "request",
        conversationId: input.conversationId,
        type: "user",
        data: message(input.conversationId, 2),
      });
      return reply.promise;
    });
    const app = setup();
    await screen.findByText("A message 1");
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Original A request" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    app.change("B");
    await screen.findByText("B message 1");
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "New B draft" },
    });
    reply.reject(new Error("Failure belonging to A"));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Stop generation" }),
      ).toBeNull(),
    );
    expect(screen.getByLabelText("Message", { exact: true })).toHaveValue(
      "New B draft",
    );
    expect(screen.queryByText(/Failure belonging to A/)).toBeNull();
    expect(screen.getByText("B message 1")).toBeVisible();
  });
  it("ignores a stale initial detail response after streaming starts", async () => {
    const initial = deferred<ConversationDetail>();
    const reply = deferred<void>();
    const ordinary = mocks.call.getMockImplementation()!;
    let first = true;
    mocks.call.mockImplementation((command, args) => {
      if (command === "get_conversation" && first) {
        first = false;
        return initial.promise;
      }
      return ordinary(command, args);
    });
    mocks.stream.mockImplementation((input, receive) => {
      receive({
        executionId: "request",
        conversationId: input.conversationId,
        type: "user",
        data: message("A", 50),
      });
      return reply.promise;
    });
    setup();
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Live question" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await screen.findByText("A message 50");
    initial.resolve(detail("A"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText("A message 50")).toBeVisible();
    expect(screen.queryByText("A message 1")).toBeNull();
    pages.set("A", detail("A", 50));
    reply.resolve();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Stop generation" }),
      ).toBeNull(),
    );
  });
  it("ignores an older page after switching conversations", async () => {
    pages.set("A", detail("A", 100, 1, true));
    const older = deferred<ConversationDetail>();
    const ordinary = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation((command, args) =>
      command === "get_conversation" && args.before
        ? older.promise
        : ordinary(command, args),
    );
    const app = setup();
    await screen.findByText("A message 100");
    fireEvent.wheel(
      screen.getByRole("region", { name: "Conversation messages" }),
      { deltaY: -120 },
    );
    app.change("B");
    await screen.findByText("B message 1");
    older.resolve(detail("A", 1, 1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.queryByText("A message 1")).toBeNull();
    expect(screen.getByText("B message 1")).toBeVisible();
  });
  it("preserves the latest messages when loading more than 160 messages", async () => {
    pages.set("A", detail("A", 101, 80, true));
    const ordinary = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation((command, args) =>
      command === "get_conversation" && args.before
        ? Promise.resolve(
            args.before === 101
              ? detail("A", 51, 50, true)
              : detail("A", 1, 50, false),
          )
        : ordinary(command, args),
    );
    setup();
    await screen.findByText("A message 180");
    fireEvent.wheel(
      screen.getByRole("region", { name: "Conversation messages" }),
      { deltaY: -120 },
    );
    await screen.findByText("A message 51");
    fireEvent.wheel(
      screen.getByRole("region", { name: "Conversation messages" }),
      { deltaY: -120 },
    );
    await screen.findByText("A message 1");
    expect(screen.getByText("A message 180")).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(180);
    expect(
      screen.queryByRole("button", { name: "Earlier messages" }),
    ).toBeNull();
    fireEvent.wheel(
      screen.getByRole("region", { name: "Conversation messages" }),
      { deltaY: -120 },
    );
    expect(
      mocks.call.mock.calls.filter(
        ([name, args]) => name === "get_conversation" && args.before,
      ),
    ).toHaveLength(2);
  });
  it("loads near the top once per page and retries a failed page without losing history", async () => {
    pages.set("A", detail("A", 100, 1, true));
    const pending = deferred<ConversationDetail>();
    const ordinary = mocks.call.getMockImplementation()!;
    let attempts = 0;
    mocks.call.mockImplementation((command, args) => {
      if (command !== "get_conversation" || !args.before)
        return ordinary(command, args);
      attempts++;
      return attempts === 1
        ? pending.promise
        : Promise.resolve(detail("A", 1, 99, false));
    });
    setup();
    await screen.findByText("A message 100");
    const scroll = screen.getByRole("region", {
      name: "Conversation messages",
    });
    Object.defineProperties(scroll, {
      scrollHeight: { configurable: true, value: 2000 },
      clientHeight: { configurable: true, value: 500 },
    });
    scroll.scrollTop = 20;
    fireEvent.scroll(scroll);
    fireEvent.wheel(scroll, { deltaY: -120 });
    fireEvent.keyDown(scroll, { key: "Home" });
    expect(attempts).toBe(1);
    expect(screen.getByRole("status")).toHaveTextContent("Loading messages");
    pending.reject(Error("History unavailable"));
    await screen.findByText("Error: History unavailable");
    expect(screen.getByText("A message 100")).toBeVisible();
    fireEvent.keyDown(scroll, { key: "PageUp" });
    await screen.findByText("A message 1");
    expect(attempts).toBe(2);
    expect(screen.getAllByRole("article")).toHaveLength(100);
    expect(screen.getByText("A message 100")).toBeVisible();
  });
  it("keeps the submitted model and does not steal a newly selected chat while creation waits", async () => {
    const created = deferred<ConversationDetail>();
    const ordinary = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation((command, args) =>
      command === "create_conversation"
        ? created.promise
        : ordinary(command, args),
    );
    const app = setup(null);
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Original question" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    app.change("B");
    app.mode("claude");
    await screen.findByText("B message 1");
    created.resolve(detail("created", 1, 0));
    await waitFor(() =>
      expect(mocks.stream).toHaveBeenCalledWith(
        expect.objectContaining({
          conversationId: "created",
          mode: "openai",
          modelId: "first",
          accountId: "default",
          content: "Original question",
        }),
        expect.any(Function),
        expect.any(AbortSignal),
      ),
    );
    expect(screen.getByText("B message 1")).toBeVisible();
  });
  it("does not offer disabled provider models", async () => {
    setup("A", [{ ...accountFixture("openai").status, enabled: false }]);
    await screen.findByText("A message 1");
    fireEvent.click(
      screen.getByRole("combobox", { name: "Provider and model" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("button", { name: "OpenAI Codex" }));
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Claude Code" }));
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });
});

it("a new Code workspace must not attach to the existing Home chat stream", async () => {
  let active = false;
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "active_chats")
      return active ? [{ executionId: "job-A", conversationId: "A" }] : [];
    if (command === "get_conversation")
      return {
        id: args.id,
        title: "A",
        messages: [],
        hasMore: false,
        totalMessages: 0,
      };
    if (command === "context_status")
      return {
        automatic: true,
        budgetChars: 128000,
        usedChars: 0,
        estimatedTokens: 0,
        windowTokens: 128000,
        triggerPercent: 80,
        summary: "",
        coveredMessages: 0,
      };
    return [];
  });
  mocks.stream.mockImplementation(() => {
    active = true;
    return new Promise(() => {});
  });
  mocks.resumeStream.mockResolvedValue(undefined);
  const props = {
    selected: "A",
    select: () => {},
    mode: "openai",
    setMode: () => {},
    modelId: "first",
    providers: [],
    accounts: [accountFixture("openai")],
    refreshChats: async () => {},
    refreshProviders: async () => {},
  } as ChatProps;
  render(() => <Chat {...props} workspace="home" />);
  await waitFor(() =>
    expect(mocks.call).toHaveBeenCalledWith(
      "get_conversation",
      expect.anything(),
    ),
  );
  fireEvent.input(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Start work in Home" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
  render(() => <Chat {...props} selected={null} workspace="code" />);
  await waitFor(() =>
    expect(
      mocks.call.mock.calls.filter(([command]) => command === "active_chats"),
    ).toHaveLength(1),
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(mocks.resumeStream).not.toHaveBeenCalled();
});

it("reconnects after selecting the owning conversation and ignores stale job lookups", async () => {
  const lookup = deferred<any[]>();
  const complete = deferred<void>();
  const original = mocks.call.getMockImplementation()!;
  let first = true;
  mocks.call.mockImplementation((command, args) => {
    if (command !== "active_chats") return original(command, args);
    if (first) {
      first = false;
      return lookup.promise;
    }
    return Promise.resolve([{ executionId: "job-A", conversationId: "A" }]);
  });
  mocks.resumeStream.mockReturnValue(complete.promise);
  const view = setup("A");
  await waitFor(() => expect(mocks.call).toHaveBeenCalledWith("active_chats"));
  view.change("B");
  lookup.resolve([{ executionId: "job-A", conversationId: "A" }]);
  await screen.findByText("B message 1");
  expect(mocks.resumeStream).not.toHaveBeenCalled();
  view.change("A");
  await waitFor(() =>
    expect(mocks.resumeStream).toHaveBeenCalledWith(
      "job-A",
      expect.any(Function),
      expect.any(AbortSignal),
    ),
  );
  complete.resolve();
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Stop generating" }),
    ).toBeNull(),
  );
});

it("keeps every selected file in the original chat and separates references from user instructions", async () => {
  const view = setup("A");
  await screen.findByText("A message 1");
  const make = (name: string, body: string) =>
    new File([body], name, { type: "text/plain" });
  const input = document.querySelector('input[type="file"]')!;
  fireEvent.change(input, {
    target: {
      files: [
        make("first.md", "First\nbody"),
        make("second.txt", "Second body"),
      ],
    },
  });
  await screen.findByLabelText("Remove document second.txt");
  view.change("B");
  await screen.findByText("B message 1");
  expect(screen.queryByLabelText("Remove document first.md")).toBeNull();
  view.change("A");
  await screen.findByText("A message 1");
  expect(screen.getByLabelText("Remove document first.md")).toBeVisible();
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "Compare sources" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
  const sent = mocks.stream.mock.calls[0][0];
  expect(sent.content).toBe("Compare sources");
  expect(sent.workspaceContext).toBeUndefined();
  expect(sent.documents.map((f: { text: string }) => f.text)).toEqual([
    "First\nbody",
    "Second body",
  ]);
});
it("does not reroute a pinned account when another account offers the same model", async () => {
  setup("A", [], {
    accountId: "gone",
    accounts: [accountFixture("openai", "replacement")],
  });
  await screen.findByText("A message 1");
  fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
    target: { value: "private draft" },
  });
  expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();
  fireEvent.submit(document.querySelector(".composer")!);
  expect(mocks.stream).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Message", { exact: true })).toHaveValue(
    "private draft",
  );
});
it("reports a bad file without sending a partial batch or losing an earlier draft", async () => {
  setup("A");
  await screen.findByText("A message 1");
  const input = document.querySelector('input[type="file"]')!;
  fireEvent.change(input, {
    target: { files: [new File(["data"], "earlier.txt")] },
  });
  await screen.findByLabelText("Remove document earlier.txt");
  fireEvent.change(input, {
    target: {
      files: [new File(["data"], "next.txt"), new File(["oops"], "bad.exe")],
    },
  });
  await screen.findByText(/No files from this selection/);
  expect(screen.queryByLabelText("Remove document next.txt")).toBeNull();
  expect(screen.getByLabelText("Remove document earlier.txt")).toBeVisible();
});
it("drops an unfinished file read when navigation changes the active chat", async () => {
  const ui = setup("A");
  await screen.findByText("A message 1");
  const pending = deferred<string>();
  const file = new File(["confidential"], "private.txt");
  Object.defineProperty(file, "text", { value: () => pending.promise });
  fireEvent.drop(document.querySelector(".composer")!, {
    dataTransfer: { files: [file] },
  });
  ui.change("B");
  pending.resolve("confidential");
  await screen.findByText("B message 1");
  expect(screen.queryByText(/private.txt/)).toBeNull();
});
it.each(["code", "design"] as const)(
  "reuses the exact reference snapshots on %s regeneration",
  async (workspace) => {
    const conversation = detail("A", 1, 2);
    const files = [
      { name: "brief.txt", description: "UTF-8 text", text: "Alder details" },
    ];
    const images = [{ name: "asset.png", mime: "image/png", data: "AQID" }];
    conversation.messages[0].content =
      "Revise" +
      (workspace === "design"
        ? "\n\n[Omniwright UI design instructions]\nold canvas"
        : "") +
      documentContext(files) +
      "\n[Image attachment: asset.png]";
    conversation.messages[1].role = "assistant";
    pages.set("A", conversation);
    const original = mocks.call.getMockImplementation()!;
    mocks.call.mockImplementation((cmd, args) =>
      cmd === "message_images" ? Promise.resolve(images) : original(cmd, args),
    );
    setup("A", [], {
      workspace,
      ...(workspace === "design"
        ? {
            designTarget: "web" as const,
            designPrompt: (brief: string) => brief + " fresh canvas",
          }
        : {}),
    });
    await screen.findByText("Regenerate fixture");
    fireEvent.click(screen.getByText("Regenerate fixture"));
    await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
    const sent = mocks.stream.mock.calls[0][0];
    expect(sent.content).toBe("Revise");
    expect(sent.documents).toEqual(files);
    expect(sent.images).toEqual(images);
    expect(sent.retryMessageId).toBeNull();
  },
);
it("keeps a newer draft and documents when the preceding message fails after navigation", async () => {
  const pending = deferred<void>();
  mocks.stream.mockImplementation((input, receive) => {
    receive({
      executionId: "previous",
      conversationId: "A",
      type: "user",
      data: message(input.conversationId, 2),
    });
    return pending.promise;
  });
  const view = setup("A");
  await screen.findByText("A message 1");
  const field = screen.getByLabelText("Message", { exact: true });
  fireEvent.input(field, { target: { value: "previous" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(mocks.stream).toHaveBeenCalled());
  fireEvent.input(field, { target: { value: "newer" } });
  fireEvent.change(document.querySelector('input[type="file"]')!, {
    target: { files: [new File(["new data"], "new.txt")] },
  });
  await screen.findByLabelText("Remove document new.txt");
  view.change("B");
  await screen.findByText("B message 1");
  pending.reject(Error("lost connection"));
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Stop generation" }),
    ).toBeNull(),
  );
  view.change("A");
  await screen.findByText("A message 1");
  expect(screen.getByLabelText("Message", { exact: true })).toHaveValue(
    "newer",
  );
  expect(screen.getByLabelText("Remove document new.txt")).toBeVisible();
});
it("keeps image drafts inside their Code session and sends actual image data", async () => {
  const app = setup("A", [], { workspace: "code" });
  await screen.findByText("A message 1");
  const file = new File([Uint8Array.from([137, 80, 78, 71])], "reference.png", {
    type: "image/png",
  });
  const input = document.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByAltText("reference.png");
  app.change("B");
  await screen.findByText("B message 1");
  expect(screen.queryByAltText("reference.png")).toBeNull();
  app.change("A");
  await screen.findByText("A message 1");
  await screen.findByAltText("reference.png");
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(mocks.stream).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "A",
        content: "Inspect the attached images.",
        images: [
          { name: "reference.png", mime: "image/png", data: "iVBORw==" },
        ],
      }),
      expect.any(Function),
      expect.any(AbortSignal),
      expect.any(AbortSignal),
    ),
  );
});

it("recalls Code messages without native context and returns to the current draft", async () => {
  setup("A", [], { workspace: "code" });
  await screen.findByText("A message 1");
  const input = screen.getByRole("textbox", { name: "Message" });
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(input).toHaveValue("A message 1");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(input).toHaveValue("");
});
it("inserts a skill into an existing draft without silently starting generation", async () => {
  const [request, setRequest] = createSignal<ChatProps["promptRequest"]>();
  setup("A", [], {
    workspace: "code",
    get promptRequest() {
      return request();
    },
  });
  await screen.findByText("A message 1");
  const input = screen.getByRole("textbox", { name: "Message" });
  fireEvent.input(input, { target: { value: "Check this project" } });
  setRequest({
    id: 1,
    content: 'Use the "Reviewer" coding skill.',
    send: false,
    append: true,
  });
  await waitFor(() =>
    expect(input).toHaveValue(
      'Check this project\n\nUse the "Reviewer" coding skill.',
    ),
  );
  expect(mocks.stream).not.toHaveBeenCalled();
});

it.each(["home", "code", "design"] as const)(
  "picks a skill without sending in %s and submits it on the next Enter",
  async (workspace) => {
    setup("A", [], { workspace });
    await screen.findByText("A message 1");
    const input = screen.getByRole("textbox", { name: "Message" });
    fireEvent.input(input, { target: { value: "Summarize @" } });
    const picker = within(
      screen.getByRole("listbox", { name: "Skills and tools" }),
    );
    for (const name of [
      "Documents",
      "PDF",
      "Presentations",
      "Spreadsheets",
      "Web search",
    ]) {
      expect(picker.getByRole("option", { name })).toBeVisible();
    }
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("Summarize @pdf ");
    expect(
      screen.queryByRole("listbox", { name: "Skills and tools" }),
    ).toBeNull();
    expect(mocks.stream).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mocks.stream).toHaveBeenCalledOnce());
    expect(mocks.stream.mock.calls[0][0]).toMatchObject({
      content: "Summarize @pdf",
      workspace,
    });
    expect(
      mocks.call.mock.calls.some(([cmd]) => cmd === "save_skill_settings"),
    ).toBe(false);
  },
);

it("filters at the caret, keeps surrounding text and dismisses on Escape and chat changes", async () => {
  const view = setup("A");
  await screen.findByText("A message 1");
  const input = screen.getByRole("textbox", {
    name: "Message",
  }) as HTMLTextAreaElement;
  fireEvent.input(input, { target: { value: "name@pdf" } });
  expect(
    screen.queryByRole("listbox", { name: "Skills and tools" }),
  ).toBeNull();
  fireEvent.input(input, {
    target: { value: "Try @xls tomorrow", selectionStart: 8, selectionEnd: 8 },
  });
  fireEvent.click(screen.getByRole("option", { name: "Spreadsheets" }));
  expect(input).toHaveValue("Try @spreadsheets tomorrow");
  expect(input.selectionStart).toBe("Try @spreadsheets ".length);
  fireEvent.input(input, { target: { value: "Find @web" } });
  fireEvent.keyDown(input, { key: "Tab" });
  expect(input).toHaveValue("Find @web-search ");
  fireEvent.input(input, { target: { value: "Find @web-search @" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(
    screen.queryByRole("listbox", { name: "Skills and tools" }),
  ).toBeNull();
  fireEvent.input(input, { target: { value: "Find @web-search @p" } });
  expect(screen.getByRole("option", { name: "PDF" })).toBeVisible();
  view.change("B");
  await screen.findByText("B message 1");
  expect(
    screen.queryByRole("listbox", { name: "Skills and tools" }),
  ).toBeNull();
  expect(mocks.stream).not.toHaveBeenCalled();
});

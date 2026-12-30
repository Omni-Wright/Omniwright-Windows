import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { Blocks, NodeView } from "../src/ui/blocks";
import { createStore, reconcile } from "solid-js/store";
import { Chat } from "../src/ui/chat";
import type { ProviderAccount, Node } from "../src/bindings";
import { accountFixture } from "./account-fixtures";
const mocks = vi.hoisted(() => ({ call: vi.fn(), stream: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      ...mocks,
      errorMessage: (error: unknown) => String(error),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
const node = (kind: string, text = "", children: Node[] = []): Node => ({
  kind,
  text,
  children,
  href: null,
  level: 0,
  language: "",
  start: null,
  checked: null,
  lines: [],
});
describe("structured renderer", () => {
  it("keeps an open code block mounted across IPC block replacements", () => {
    const line = { id: 0, tokens: [{ text: "stable line", color: "#ffffff" }] };
    const first = {
      id: 0,
      node: { ...node("codeBlock", "stable line\n"), lines: [line] },
    };
    const [state, setState] = createStore({ blocks: [first] });
    const { container } = render(() => <Blocks blocks={state.blocks} />);
    const stable = container.querySelector(".code-line");
    setState(
      "blocks",
      reconcile(
        [
          {
            id: 0,
            node: {
              ...first.node,
              text: "stable line\ngrowing",
              lines: [
                line,
                { id: 1, tokens: [{ text: "growing", color: "#ffffff" }] },
              ],
            },
          },
        ],
        { key: "id" },
      ),
    );
    expect(container.querySelector(".code-line")).toBe(stable);
    expect(container.querySelectorAll(".code-line")).toHaveLength(2);
  });
  it("displays model HTML as text without creating active elements", () => {
    const { container } = render(() => (
      <NodeView
        node={node(
          "text",
          '<script>alert(1)</script><img src="https://example.invalid/secret">',
        )}
      />
    ));
    expect(container.querySelectorAll("script,img")).toHaveLength(0);
    expect(container.textContent).toContain("<script>");
  });
  it("renders semantic table headings and omits images", () => {
    const table = node("table", "", [
      node("tableHead", "", [node("cell", "", [node("text", "Header")])]),
      node("row", "", [node("cell", "", [node("text", "Value")])]),
    ]);
    const { container } = render(() => (
      <>
        <NodeView node={table} />
        <NodeView node={node("image", "", [node("text", "remote chart")])} />
      </>
    ));
    expect(screen.getByRole("columnheader")).toHaveAttribute("scope", "col");
    expect(screen.getByRole("cell")).toHaveTextContent("Value");
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText(/Image omitted/)).toBeVisible();
  });
  it("keeps completed code lines mounted as the tail grows", () => {
    const first = {
      ...node("codeBlock", "let x = 1;\n"),
      language: "rust",
      lines: [{ id: 0, tokens: [{ text: "let x = 1;", color: "#ffffff" }] }],
    };
    const [value, setValue] = createSignal(first);
    const { container } = render(() => <NodeView node={value()} />);
    const stable = container.querySelector(".code-line");
    setValue({
      ...first,
      text: first.text + "let y = 2;",
      lines: [
        ...first.lines,
        { id: 1, tokens: [{ text: "let y = 2;", color: "#ffffff" }] },
      ],
    });
    expect(container.querySelectorAll(".code-line")).toHaveLength(2);
    expect(container.querySelector(".code-line")).toBe(stable);
  });
});
describe("composer", () => {
  it("groups every model by provider and sends the chosen provider/model pair", async () => {
    const accounts: ProviderAccount[] = ["openai", "google", "claude"].map(
      (provider) => accountFixture(provider),
    );
    accounts.push(accountFixture("openai", "work", "Work"));
    const signedOut = accountFixture("openai", "signed-out", "Hidden", false);
    signedOut.connection.models = [
      {
        id: "must-not-leak",
        name: "Signed-out model",
        reasoningEfforts: [],
        recommendedEffort: null,
      },
    ];
    accounts.push(signedOut);
    mocks.call.mockImplementation(async (command) =>
      command === "get_conversation"
        ? {
            id: "chat-fixture",
            title: "Chat",
            favorite: false,
            messages: [],
            hasMore: false,
          }
        : [],
    );
    mocks.call.mockClear();
    mocks.stream.mockReset();
    mocks.stream.mockResolvedValue(undefined);
    const Harness = () => {
      const [mode, setMode] = createSignal<
        "auto" | "openai" | "google" | "claude" | "acp"
      >("auto");
      const [accountId, setAccountId] = createSignal<string | null>(null);
      return (
        <Chat
          selected="chat-fixture"
          select={() => {}}
          mode={mode()}
          setMode={setMode}
          providers={[]}
          accounts={accounts}
          accountId={accountId()}
          setAccountId={setAccountId}
          refreshChats={async () => {}}
          refreshProviders={async () => {}}
        />
      );
    };
    render(Harness);
    const dropdown = screen.getByRole("combobox", {
      name: "Provider and model",
    });
    for (const [id, label] of [
      ["openai", "OpenAI Codex"],
      ["google", "Antigravity"],
      ["claude", "Claude Code"],
    ]) {
      fireEvent.click(dropdown);
      fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
      fireEvent.click(screen.getByRole("button", { name: label }));
      fireEvent.input(screen.getByRole("textbox", { name: "Search models" }), {
        target: { value: "shared" },
      });
      fireEvent.click(
        screen
          .getAllByRole("option")
          .find((option) => option.textContent?.includes("Account 1"))!,
      );
      fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
        target: { value: `Use ${id}` },
      });
      fireEvent.click(screen.getByRole("button", { name: "Send message" }));
      await waitFor(() =>
        expect(mocks.stream).toHaveBeenLastCalledWith(
          expect.objectContaining({
            mode: id,
            modelId: "shared",
            accountId: "default",
          }),
          expect.any(Function),
          expect.any(AbortSignal),
        ),
      );
      await waitFor(() => expect(dropdown).toBeEnabled());
    }
    expect(
      screen.queryByRole("option", { name: /Signed-out model/ }),
    ).toBeNull();
    fireEvent.click(dropdown);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("button", { name: "OpenAI Codex" }));
    fireEvent.input(screen.getByRole("textbox", { name: "Search models" }), {
      target: { value: "shared" },
    });
    fireEvent.click(
      screen
        .getAllByRole("option")
        .find((option) => option.textContent?.includes("Work"))!,
    );
    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Work account request" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(mocks.stream).toHaveBeenLastCalledWith(
        expect.objectContaining({
          mode: "openai",
          accountId: "work",
          modelId: "shared",
        }),
        expect.any(Function),
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() => expect(dropdown).toBeEnabled());
    expect(screen.queryByRole("option", { name: /Default model/ })).toBeNull();
    expect(
      mocks.call.mock.calls.some(
        ([command]) => command === "configure_agent_provider",
      ),
    ).toBe(false);
    mocks.stream.mockClear();
  });
  it("requires a model and sends only that model's supported reasoning effort", async () => {
    const accounts = [accountFixture("openai")];
    mocks.call.mockImplementation(async (command) =>
      command === "get_conversation"
        ? { id: "effort-chat", title: "Chat", messages: [], hasMore: false }
        : command === "context_status"
          ? {
              budgetChars: 1000000,
              windowTokens: 1000000,
              estimatedTokens: 1000,
              usedChars: 15000,
              triggerPercent: 80,
              automatic: true,
              summary: "",
              coveredMessages: 0,
              updatedAt: null,
            }
          : [],
    );
    mocks.stream.mockReset();
    mocks.stream.mockResolvedValue(undefined);
    const Harness = () => {
      const [mode, setMode] = createSignal<any>("openai");
      return (
        <Chat
          selected="effort-chat"
          select={() => {}}
          mode={mode()}
          setMode={setMode}
          providers={[]}
          accounts={accounts}
          refreshChats={async () => {}}
          refreshProviders={async () => {}}
        />
      );
    };
    render(Harness);
    const picker = screen.getByRole("combobox", { name: "Provider and model" });

    fireEvent.input(screen.getByLabelText("Message", { exact: true }), {
      target: { value: "Question" },
    });
    expect(screen.getByRole("button", { name: "Send message" })).toBeDisabled();

    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("option", { name: /First model/ }));
    expect(picker).toHaveTextContent("low");
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("radio", { name: "High" }));
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(mocks.stream).toHaveBeenCalledWith(
        expect.objectContaining({ modelId: "first", reasoningEffort: "high" }),
        expect.any(Function),
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() => expect(picker).toBeEnabled());
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("option", { name: /Second model/ }));
    expect(picker).toHaveTextContent("Second model");
    fireEvent.click(picker);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(
      screen.getByText("Uses the model's default thinking."),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("option", { name: /First model/ }));
    expect(picker).toHaveTextContent("high");
    expect(screen.queryByRole("button", { name: "Compact now" })).toBeNull();
    expect(screen.queryByText("Context settings")).toBeNull();
    await waitFor(() =>
      expect(mocks.call).toHaveBeenCalledWith(
        "context_status",
        expect.objectContaining({
          modelId: "first",
          provider: "openai",
          accountId: "default",
        }),
      ),
    );
    mocks.stream.mockClear();
  });
  it("does not submit Enter during IME composition or Shift+Enter", async () => {
    mocks.call.mockResolvedValue([]);
    mocks.call.mockClear();
    render(() => (
      <Chat
        selected={null}
        select={() => {}}
        mode="google"
        setMode={() => {}}
        providers={[]}
        refreshChats={async () => {}}
        refreshProviders={async () => {}}
      />
    ));
    const input = screen.getByLabelText("Message", { exact: true });
    fireEvent.input(input, { target: { value: "Composing" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    await Promise.resolve();
    expect(
      mocks.call.mock.calls.filter(([command]) => command !== "active_chats"),
    ).toHaveLength(0);
    expect(mocks.stream).not.toHaveBeenCalled();
  });
});

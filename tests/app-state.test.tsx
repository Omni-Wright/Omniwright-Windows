import { afterEach, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  within,
  waitFor,
} from "@solidjs/testing-library";
import { call } from "../src/ui/api";
import type { LanEvent } from "../src/ui/lan";
vi.mock("@tauri-apps/api/core", async () => ({
  ...(await vi.importActual<object>("@tauri-apps/api/core")),
  Channel: class {
    onmessage = (_event: unknown) => {};
  },
}));
import { App } from "../src/ui/app";
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("../src/ui/chat.tsx", () => ({ Chat: () => <div>Chat ready</div> }));
vi.mock("../src/ui/api.ts", () => ({
  call: vi.fn(async (command) =>
    command === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : command === "code_agent_state"
        ? { root: null, files: [], shared: {}, proposals: [], result: null }
        : [],
  ),
  errorMessage: (error: unknown) => String(error),
}));
afterEach(() => vi.restoreAllMocks());
it("keeps navigation usable when appearance storage cannot be written", async () => {
  await import("@omniwright/code/src/ui/task-workspace.tsx");
  location.hash = "#/";
  localStorage.clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Storage unavailable", "QuotaExceededError");
  });
  expect(() => render(App)).not.toThrow();
  expect(
    within(document.querySelector<HTMLElement>(".chat-surface")!).getByText(
      "Chat ready",
    ),
  ).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
  expect(screen.getByRole("button", { name: "Show sidebar" })).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Code" }));
  expect(location.hash).toBe("#/code");
  await screen.findByRole(
    "button",
    { name: "Open folder" },
    { timeout: 10000 },
  );
  const codeComponent = document.querySelector(".code-workspace");
  expect(codeComponent).not.toBeNull();
  expect(screen.getByRole("link", { name: "Code" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(
    screen.getByRole("complementary", { name: "Current Code task" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "Open folder" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Desktop" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Refresh apps" })).toBeNull();
  const navigation = within(
    screen.getByRole("navigation", { name: "Workspace" }),
  );
  expect(navigation.getByRole("link", { name: "Design" })).toBeVisible();
  expect(navigation.getByRole("link", { name: "Settings" })).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Design" }));
  expect(location.hash).toBe("#/design");
  expect(screen.getByRole("link", { name: "Design" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(
    screen.getByRole("region", { name: "Design workspace" }),
  ).toBeVisible();
  expect(
    screen.getByRole("heading", { name: "Design projects" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("complementary", { name: "Navigation" }),
  ).toBeNull();
  expect(screen.getAllByRole("link", { name: "Settings" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(
    screen.getByRole("complementary", { name: "Navigation" }),
  ).toBeVisible();
  fireEvent.click(navigation.getByRole("link", { name: "Settings" }));
  expect(navigation.getByRole("link", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  fireEvent.click(navigation.getByRole("link", { name: "Code" }));
  expect(document.querySelector(".code-workspace")).toBe(codeComponent);
  expect(screen.queryByRole("group", { name: "Code view" })).toBeNull();
}, 20000);

it("keeps one room across Chat, Design, Settings and Code and never relays private file offers", async () => {
  location.hash = "#/";
  localStorage.clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = true;
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value: function (this: HTMLDialogElement) {
      this.open = false;
    },
  });
  const channels: {
    id: string;
    onEvent: { onmessage: (event: LanEvent) => void };
  }[] = [];
  vi.mocked(call).mockImplementation(async (command, args) => {
    if (command === "get_settings")
      return {
        defaultMode: "auto",
        onboardingComplete: true,
        providers: [],
      } as never;
    if (command === "lan_interfaces") return ["127.0.0.1"] as never;
    if (command === "lan_open") {
      channels.push(args as (typeof channels)[number]);
      return null as never;
    }
    if (command === "code_agent_state")
      return {
        root: null,
        files: [],
        shared: {},
        proposals: [],
        result: null,
      } as never;
    return [] as never;
  });
  render(App);
  const launch = () =>
    fireEvent.click(
      screen.getByRole("button", { name: "App-wide local collaboration" }),
    );
  launch();
  fireEvent.input(screen.getByLabelText("Your display name"), {
    target: { value: "Host" },
  });
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Start room" }),
    ).not.toBeDisabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Start room" }));
  await waitFor(() => expect(channels).toHaveLength(1));
  channels[0]!.onEvent.onmessage({
    kind: "verify",
    name: "Ada",
    code: "123456",
  });
  fireEvent.click(screen.getByRole("button", { name: "Codes match" }));
  channels[0]!.onEvent.onmessage({ kind: "connected" });
  fireEvent.click(screen.getByRole("button", { name: "Invite another" }));
  await waitFor(() => expect(channels).toHaveLength(2));
  channels[1]!.onEvent.onmessage({
    kind: "verify",
    name: "Mo",
    code: "123456",
  });
  fireEvent.click(screen.getByRole("button", { name: "Codes match" }));
  channels[1]!.onEvent.onmessage({ kind: "connected" });
  const sends = () =>
    vi
      .mocked(call)
      .mock.calls.filter(
        (args) =>
          args[0] === "lan_action" &&
          (args[1] as { action: { op: string } }).action.op === "send",
      );
  const previous = sends().length;
  channels[0]!.onEvent.onmessage({
    kind: "received",
    message: {
      type: "offer",
      id: crypto.randomUUID(),
      name: "brief.pdf",
      kind: "file",
      bytes: 42,
      sha256: "a".repeat(64),
    },
  });
  expect(screen.getByText("Ada offers brief.pdf")).toBeVisible();
  expect(sends()).toHaveLength(previous);
  expect(screen.queryByRole("button", { name: "Save a copy" })).toBeNull();
  const room = document.querySelector(".lan-room");
  for (const destination of ["Design", "Settings", "Code"]) {
    fireEvent.click(screen.getByRole("button", { name: "Back to workspace" }));
    const nav = within(screen.getByRole("navigation", { name: "Workspace" }));
    fireEvent.click(nav.getByRole("link", { name: destination }));
    launch();
    expect(document.querySelector(".lan-room")).toBe(room);
    expect(screen.getAllByText("Connected")).toHaveLength(2);
    expect(screen.getByText("Ada offers brief.pdf")).toBeVisible();
  }
  expect(channels).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "End room" }));
  expect(screen.queryByText("Ada offers brief.pdf")).toBeNull();
});

import { expect, it, vi } from "vitest";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@solidjs/testing-library";
import { App } from "../src/ui/app";

const mock = vi.hoisted(() => ({
  call: vi.fn(),
  listeners: new Map<string, (event: { payload: number }) => Promise<void>>(),
  checkDesign: vi.fn(async () => true),
  codeDirty: undefined as undefined | ((dirty: boolean) => void),
  designDirty: undefined as undefined | ((dirty: boolean) => void),
  chatDirty: undefined as undefined | ((dirty: boolean) => void),
  beforeRestore: undefined as undefined | (() => Promise<void>),
  restoreState: undefined as undefined | ((active: boolean) => void),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, handler) => {
    mock.listeners.set(name, handler);
    return () => mock.listeners.delete(name);
  }),
}));
vi.mock("../src/ui/api.ts", () => ({ call: mock.call, errorMessage: String }));
vi.mock("../src/ui/chat.tsx", () => ({
  Chat: (props: any) => {
    mock.chatDirty = props.onDraftChange;
    return <div>Chat</div>;
  },
}));
vi.mock("@omniwright/code/src/ui/task-workspace.tsx", () => ({
  TaskWorkspace: (props: any) => {
    mock.codeDirty = props.onDirty;
    return <div data-testid="code-selection">{props.chat.selected}</div>;
  },
}));
vi.mock("../src/ui/design.tsx", () => ({
  Design: (props: any) => {
    props.onSelected?.("design-project-A");
    mock.designDirty = props.onDirty;
    props.onReleaseCheck(mock.checkDesign);
    return <div>Design</div>;
  },
}));
vi.mock("../src/ui/panels.tsx", () => ({
  default: (props: any) => {
    mock.beforeRestore = props.beforeRestore;
    mock.restoreState = props.onRestoreState;
    return <div data-testid="context-owner">{props.selected}</div>;
  },
}));

it("keeps Settings navigation available when the Chat sidebar is collapsed", async () => {
  location.hash = "#/";
  localStorage.setItem(
    "prompt-router-desktop-ui",
    JSON.stringify({ state: { sidebarCollapsed: true } }),
  );
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : [],
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  try {
    render(App);
    expect(document.querySelector(".app-shell")).toHaveClass(
      "sidebar-collapsed",
    );
    location.hash = "#/settings/memory";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    expect(document.querySelector(".app-shell")).not.toHaveClass(
      "sidebar-collapsed",
    );
    expect(
      screen.getByRole("navigation", { name: "Settings sections" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: "Return to Chat" }));
    expect(document.querySelector(".app-shell")).toHaveClass(
      "sidebar-collapsed",
    );
  } finally {
    cleanup();
    localStorage.clear();
  }
});
it.each(["#/", "#/code", "#/design"])(
  "keeps %s accessible without provider setup on first launch",
  async (route) => {
    cleanup();
    localStorage.clear();
    location.hash = route;
    mock.call.mockClear();
    mock.call.mockImplementation(async (name) =>
      name === "get_settings"
        ? { defaultMode: "auto", onboardingComplete: false, providers: [] }
        : name === "provider_accounts"
          ? [{ selected: true, signedIn: false, status: { installed: false } }]
          : [],
    );
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    render(App);
    await waitFor(() =>
      expect(mock.call).toHaveBeenCalledWith("provider_accounts"),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(location.hash).toBe(route);
    expect(
      mock.call.mock.calls.filter(([name]) => name === "provider_status"),
    ).toEqual([["provider_status", { localOnly: true }]]);
  },
);
it("keeps a destination chosen while the initial account snapshot is pending", async () => {
  cleanup();
  location.hash = "#/";
  let finish!: (accounts: never[]) => void;
  const pending = new Promise<never[]>((resolve) => {
    finish = resolve;
  });
  mock.call.mockClear();
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: false, providers: [] }
      : name === "provider_accounts"
        ? pending
        : [],
  );
  render(App);
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("provider_accounts"),
  );
  fireEvent.click(screen.getByRole("link", { name: "Design" }));
  finish([]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(location.hash).toBe("#/design");
});
it("acknowledges window release only when every workspace is clean", async () => {
  location.hash = "#/code";
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : [],
  );
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  render(App);
  await waitFor(() =>
    expect(mock.listeners.has("window_release_requested")).toBe(true),
  );
  const request = () =>
    mock.listeners.get("window_release_requested")!({ payload: 7 });
  mock.codeDirty!(true);
  await request();
  expect(
    mock.call.mock.calls.filter(([name]) => name === "release_window").at(-1),
  ).toEqual([
    "release_window",
    {
      generation: 7,
      dirty: true,
    },
  ]);
  mock.designDirty!(true);
  mock.codeDirty!(false);
  await request();
  expect(
    mock.call.mock.calls.filter(([name]) => name === "release_window").at(-1),
  ).toEqual([
    "release_window",
    {
      generation: 7,
      dirty: true,
    },
  ]);
  mock.designDirty!(false);
  mock.chatDirty!(true);
  await request();
  expect(
    mock.call.mock.calls.filter(([name]) => name === "release_window").at(-1),
  ).toEqual(["release_window", { generation: 7, dirty: true }]);
  mock.chatDirty!(false);
  await request();
  expect(
    mock.call.mock.calls.filter(([name]) => name === "release_window").at(-1),
  ).toEqual([
    "release_window",
    {
      generation: 7,
      dirty: false,
    },
  ]);
  let finish!: (clean: boolean) => void;
  mock.checkDesign.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  mock.call.mockClear();
  const checking = request();
  expect(mock.call).not.toHaveBeenCalledWith(
    "release_window",
    expect.anything(),
  );
  mock.codeDirty!(true);
  finish(true);
  await checking;
  expect(
    mock.call.mock.calls.filter(([name]) => name === "release_window").at(-1),
  ).toEqual([
    "release_window",
    {
      generation: 7,
      dirty: true,
    },
  ]);
  mock.checkDesign.mockRejectedValueOnce(Error("The design save failed"));
  mock.call.mockClear();
  await request();
  expect(mock.call).not.toHaveBeenCalledWith(
    "release_window",
    expect.anything(),
  );
  expect(screen.getByRole("alert")).toHaveTextContent("The design save failed");
});

it("opens memory settings for the active Design project instead of the Home conversation", async () => {
  cleanup();
  location.hash = "#/design";
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : [],
  );
  render(App);
  await waitFor(() =>
    expect(screen.getAllByText("Design").length).toBeGreaterThan(0),
  );
  location.hash = "#/settings/memory";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(await screen.findByTestId("context-owner")).toHaveTextContent(
    "design-project-A",
  );
});

it("blocks backup restoration while any chat has an unsent draft or the design cannot be saved", async () => {
  cleanup();
  location.hash = "#/settings/data";
  mock.checkDesign.mockReset().mockResolvedValue(true);
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : [],
  );
  render(App);
  await screen.findByTestId("context-owner");
  mock.chatDirty!(true);
  await expect(mock.beforeRestore!()).rejects.toThrow(/clear chat drafts/);
  mock.chatDirty!(false);
  mock.checkDesign.mockResolvedValue(false);
  await expect(mock.beforeRestore!()).rejects.toThrow(
    /Save your Code and Design edits/,
  );
  mock.checkDesign.mockResolvedValue(true);
  await expect(mock.beforeRestore!()).resolves.toBeUndefined();
  mock.call.mockClear();
  mock.restoreState!(true);
  expect(screen.getByRole("status")).toHaveTextContent("Restoring backup");
  expect(screen.getByRole("status").closest("[inert]")).toBeNull();
  fireEvent.keyDown(window, { key: "n", ctrlKey: true });
  expect(mock.call).not.toHaveBeenCalledWith(
    "create_conversation",
    expect.anything(),
  );
  mock.restoreState!(false);
});

it("routes persisted Code conversations without browser domain storage and targets their context", async () => {
  cleanup();
  localStorage.clear();
  location.hash = "#/";
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : name === "list_conversations"
        ? [
            {
              id: "code-A",
              workspace: "code",
              title: "Persisted code project",
              favorite: false,
            },
          ]
        : [],
  );
  render(App);
  fireEvent.click(
    await screen.findByRole("button", { name: "Persisted code project" }),
  );
  expect(await screen.findByTestId("code-selection")).toHaveTextContent(
    "code-A",
  );
  location.hash = "#/settings/memory";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(await screen.findByTestId("context-owner")).toHaveTextContent(
    "code-A",
  );
});

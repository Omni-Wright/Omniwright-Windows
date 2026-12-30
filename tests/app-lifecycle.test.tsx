import { expect, it, vi } from "vitest";
import {
  render,
  screen,
  waitFor,
  cleanup,
  fireEvent,
} from "@solidjs/testing-library";
import { App } from "../src/ui/app";
import type { Identity } from "../src/ui/api";
vi.mock("../src/ui/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui/account")>()),
  readAccount: () => mock.account(),
}));

const mock = vi.hoisted(() => ({
  account: vi.fn<() => Promise<Identity | null>>(async () => ({
    id: "member",
    email: "member@example.org",
    expiresAt: 4102444800,
  })),
  call: vi.fn(),
  listeners: new Map<
    string,
    (event: { payload: number | string }) => Promise<void>
  >(),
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
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = { call: mock.call, errorMessage: String };
    return { ...api, ownerCall: () => api.call };
  })(),
);
vi.mock("../src/ui/chat.tsx", () => ({
  Chat: (props: any) => {
    mock.chatDirty = props.onDraftChange;
    const scope = props.ownerGeneration;
    return (
      <div>
        Chat
        <input aria-label="Fixture draft" data-scope={scope} />
        <span data-testid="chat-selection">{props.selected}</span>
      </div>
    );
  },
}));
vi.mock("@omniwright/code/src/ui/task-workspace.tsx", () => ({
  TaskWorkspace: (props: any) => {
    mock.codeDirty = props.onDirty;
    const scope = props.chat.ownerGeneration;
    return (
      <div data-testid="code-selection" data-scope={scope}>
        {props.chat.selected}
      </div>
    );
  },
}));
vi.mock("../src/ui/design.tsx", () => ({
  Design: (props: any) => {
    props.onSelected?.(props.kind + "-project-A");
    mock.designDirty = props.onDirty;
    props.onReleaseCheck(mock.checkDesign);
    const generation = props.ownerGeneration;
    return <div data-testid={"design-session-" + props.kind} data-scope={generation}>Design</div>;
  },
}));
vi.mock("../src/ui/panels.tsx", () => ({
  default: (props: any) => {
    const guest = props.guest;
    mock.beforeRestore = props.beforeRestore;
    mock.restoreState = props.onRestoreState;
    return (
      <div data-testid="context-owner" data-guest={String(guest)}>
        {props.selected}
      </div>
    );
  },
}));

it("keeps a new guest draft when the previous sign-out acknowledgement arrives late", async () => {
  cleanup();
  localStorage.clear();
  location.hash = "#/settings/account";
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  let member = true;
  let finish!: (revoked: boolean) => void;
  mock.account.mockImplementation(async () =>
    member
      ? {
          id: "A",
          email: "a@example.org",
          generation: "A-1",
          storageKey: "store-A",
          expiresAt: 4102444800,
        }
      : null,
  );
  mock.call.mockImplementation(async (name) => {
    if (name === "get_settings")
      return { defaultMode: "auto", onboardingComplete: true, providers: [] };
    if (name === "data_info")
      return { member, ownerGeneration: member ? "A-1" : "guest-2" };
    if (name === "active_chats" && member) return [{ conversationId: "A-job" }];
    if (name === "auth_logout")
      return new Promise<boolean>((resolve) => {
        finish = resolve;
      });
    if (name === "list_conversations" && !member)
      return [
        {
          id: "guest-history",
          title: "Guest history",
          workspace: "home",
          favorite: false,
        },
      ];
    return [];
  });
  try {
    render(App);
    const signOut = await screen.findByRole("button", {
      name: "Sign out of Omniwright",
    });
    const dialog =
      document.querySelector<HTMLDialogElement>(".sign-out-dialog")!;
    dialog.showModal = () => {
      dialog.open = true;
    };
    dialog.close = () => {
      dialog.open = false;
    };
    fireEvent.click(signOut);
    await screen.findByText(/Stop all active chat requests/);
    fireEvent.click(
      await screen.findByRole("button", { name: "Stay signed in" }),
    );
    expect(finish).toBeUndefined();
    await waitFor(() => expect(signOut).toBeEnabled());
    fireEvent.click(signOut);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign out now" }),
    );
    await waitFor(() => expect(typeof finish).toBe("function"));
    member = false;
    await mock.listeners.get("omniwright_owner_changed")!({ payload: 0 });
    const draft = await screen.findByLabelText("Fixture draft");
    fireEvent.input(draft, {
      target: { value: "New guest draft after local sign-out" },
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Guest history" }),
    );
    expect(screen.getByTestId("chat-selection")).toHaveTextContent(
      "guest-history",
    );
    finish(false);
    await screen.findByText(
      "Signed out on this device. The server could not confirm session revocation.",
    );
    expect(screen.getByLabelText("Fixture draft")).toBe(draft);
    expect(draft).toHaveValue("New guest draft after local sign-out");
    expect(screen.getByTestId("chat-selection")).toHaveTextContent(
      "guest-history",
    );
  } finally {
    cleanup();
    localStorage.clear();
    mock.account.mockResolvedValue({
      id: "member",
      email: "member@example.org",
      expiresAt: 4102444800,
    });
  }
});

it("disposes private Chat, Code and Design scopes during expiry and remounts the same UID with its new generation", async () => {
  cleanup();
  localStorage.clear();
  location.hash = "#/code";
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  const identity = (generation: string) => ({
    id: "A",
    email: "a@example.org",
    storageKey: "store-A",
    generation,
    expiresAt: 4102444800,
  });
  mock.account.mockResolvedValue(identity("A-1"));
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : [],
  );
  try {
    render(App);
    const original = await screen.findByTestId("code-selection");
    const originalDesign = await screen.findByTestId("design-session-ui-ux");
    expect(original).toHaveAttribute("data-scope", "A-1");
    expect(originalDesign).toHaveAttribute("data-scope", "A-1");
    expect(screen.getByLabelText("Fixture draft")).toHaveAttribute(
      "data-scope",
      "A-1",
    );
    let recover!: (value: Identity) => void;
    mock.account.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          recover = resolve;
        }),
    );
    mock.listeners.get("omniwright_session_expired")!({ payload: 0 });
    expect(screen.queryByTestId("code-selection")).toBeNull();
    expect(screen.queryByTestId("design-session-ui-ux")).toBeNull();
    expect(screen.queryByLabelText("Fixture draft")).toBeNull();
    recover(identity("A-2"));
    await waitFor(() =>
      expect(screen.getByTestId("code-selection")).toHaveAttribute(
        "data-scope",
        "A-2",
      ),
    );
    expect(screen.getByTestId("code-selection")).not.toBe(original);
    const reopenedDesign = await screen.findByTestId("design-session-ui-ux");
    expect(reopenedDesign).not.toBe(originalDesign);
    expect(reopenedDesign).toHaveAttribute("data-scope", "A-2");
    expect(screen.getByLabelText("Fixture draft")).toHaveAttribute(
      "data-scope",
      "A-2",
    );
  } finally {
    cleanup();
    mock.account.mockResolvedValue({
      id: "member",
      email: "member@example.org",
      expiresAt: 4102444800,
    });
  }
});

it("waits for native guest metadata before mounting an editable Chat scope", async () => {
  cleanup();
  localStorage.clear();
  location.hash = "#/";
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  let finish!: (value: unknown) => void;
  mock.account.mockResolvedValue(null);
  mock.call.mockImplementation(async (name) => {
    if (name === "data_info")
      return new Promise((resolve) => {
        finish = resolve;
      });
    if (name === "get_settings")
      return { defaultMode: "auto", onboardingComplete: true, providers: [] };
    return [];
  });
  try {
    render(App);
    await waitFor(() => expect(typeof finish).toBe("function"));
    expect(screen.queryByLabelText("Fixture draft")).toBeNull();
    finish({ member: false, ownerGeneration: "guest-ready" });
    await waitFor(() =>
      expect(screen.getByLabelText("Fixture draft")).toHaveAttribute(
        "data-scope",
        "guest-ready",
      ),
    );
  } finally {
    cleanup();
    mock.account.mockResolvedValue({
      id: "member",
      email: "member@example.org",
      expiresAt: 4102444800,
    });
  }
});

it.each(["omniwright_session_expired", "omniwright_owner_changed"])(
  "disposes private Settings on %s and restores a fresh scope",
  async (event) => {
    cleanup();
    localStorage.clear();
    location.hash = "#/settings/memory";
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const identity = (generation: string) => ({
      id: "A",
      email: "a@example.org",
      storageKey: "store-A",
      generation,
      expiresAt: 4102444800,
    });
    mock.account.mockResolvedValue(identity("A-1"));
    mock.call.mockImplementation(async (name) =>
      name === "get_settings"
        ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
        : [],
    );
    try {
      render(App);
      await waitFor(() =>
        expect(document.querySelector(".rail-account")).toHaveAttribute(
          "title",
          "a@example.org",
        ),
      );
      const original = await screen.findByTestId("context-owner");
      expect(original).toHaveAttribute("data-guest", "false");
      await mock.listeners.get(event)!({ payload: "former-session" });
      expect(screen.getByTestId("context-owner")).toBe(original);
      let finish!: (value: Identity) => void;
      mock.account.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const pending = mock.listeners.get(event)!({ payload: "A-1" });
      expect(screen.queryByTestId("context-owner")).toBeNull();
      finish(identity("A-2"));
      await pending;
      const recovered = await screen.findByTestId("context-owner");
      expect(recovered).not.toBe(original);
      expect(recovered).toHaveAttribute("data-guest", "false");
    } finally {
      cleanup();
      mock.account.mockResolvedValue({
        id: "member",
        email: "member@example.org",
        expiresAt: 4102444800,
      });
    }
  },
);

it.each(["omniwright_session_expired", "omniwright_owner_changed"])(
  "closes local extensions immediately on %s",
  async (event) => {
    cleanup();
    history.replaceState(null, "", "#/settings/plugins");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener() {},
        removeEventListener() {},
      }),
    });
    const identity = {
      id: "A",
      email: "a@example.org",
      storageKey: "store-A",
      generation: "A-1",
      expiresAt: 4102444800,
    };
    mock.account.mockResolvedValue(identity);
    mock.call.mockResolvedValue([]);
    try {
      render(App);
      expect(await screen.findByText("Local extensions")).toBeVisible();
      expect(screen.getByRole("link", { name: "Plugins" })).toBeVisible();
      mock.account.mockResolvedValueOnce(null);
      const transition = mock.listeners.get(event)!({
        payload: identity.generation,
      });
      expect(screen.queryByText("Local extensions")).toBeNull();
      expect(screen.queryByRole("link", { name: "Plugins" })).toBeNull();
      expect(
        screen.getByRole("dialog", {
          name: "Session expired. Sign in to continue.",
        }),
      ).toBeVisible();
      await transition;
      if (event === "omniwright_owner_changed") {
        expect(location.hash).toBe("#/");
        expect(screen.queryByText("Local extensions")).toBeNull();
      }
    } finally {
      cleanup();
      mock.account.mockResolvedValue({
        id: "member",
        email: "member@example.org",
        expiresAt: 4102444800,
      });
    }
  },
);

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

it("locks other windows on owner changes and ignores an older identity response", async () => {
  cleanup();
  localStorage.clear();
  location.hash = "#/";
  let owner = "A";
  const identity = (id: string): Identity => ({
    id,
    email: id + "@example.org",
    storageKey: "store-" + id,
    expiresAt: 4102444800,
  });
  mock.account.mockResolvedValue(identity("A"));
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : name === "list_conversations" && owner !== "guest"
        ? [
            {
              id: owner,
              workspace: "chat",
              title: "Private history " + owner,
              favorite: false,
            },
          ]
        : [],
  );
  render(App);
  try {
    await screen.findByRole("button", { name: "Private history A" });
    await waitFor(() =>
      expect(mock.listeners.has("omniwright_owner_changed")).toBe(true),
    );
    let resolveB!: (value: Identity) => void,
      resolveC!: (value: Identity) => void;
    mock.account.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveB = resolve;
        }),
    );
    mock.account.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveC = resolve;
        }),
    );
    const changed = mock.listeners.get("omniwright_owner_changed")!;
    const first = changed({ payload: 0 });
    expect(
      screen.queryByRole("button", { name: "Private history A" }),
    ).toBeNull();
    const second = changed({ payload: 0 });
    owner = "C";
    resolveC(identity("C"));
    await second;
    await screen.findByRole("button", { name: "Private history C" });
    resolveB(identity("B"));
    await first;
    expect(document.querySelector(".rail-account")).toHaveAttribute(
      "title",
      "C@example.org",
    );
    expect(
      screen.queryByRole("button", { name: "Private history A" }),
    ).toBeNull();
    owner = "guest";
    mock.account.mockResolvedValue(null);
    await changed({ payload: 0 });
    expect(
      screen.queryByRole("button", { name: "Private history C" }),
    ).toBeNull();
    expect(document.querySelector(".rail-account")).toHaveAttribute(
      "title",
      "Sign in to Omniwright",
    );
  } finally {
    cleanup();
    mock.account.mockReset().mockResolvedValue({
      id: "member",
      email: "member@example.org",
      expiresAt: 4102444800,
    });
  }
});
it.each(["#/", "#/code", "#/uiux", "#/images", "#/video"])(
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
it("ignores queued permission and provider events from a different account session", async () => {
  cleanup();
  location.hash = "#/";
  mock.account.mockResolvedValue({
    id: "B",
    email: "b@example.org",
    generation: "B-1",
    storageKey: "B",
    expiresAt: 4102444800,
  });
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : [],
  );
  render(App);
  await waitFor(() =>
    expect(mock.listeners.has("agent_permission")).toBe(true),
  );
  await waitFor(() =>
    expect(document.querySelector(".rail-account")).toHaveAttribute(
      "title",
      "b@example.org",
    ),
  );
  mock.call.mockClear();
  mock.listeners.get("provider_account_updated")!({
    payload: { ownerGeneration: "A-1" },
  } as any);
  expect(mock.call).not.toHaveBeenCalled();
  mock.listeners.get("provider_account_updated")!({
    payload: { ownerGeneration: "B-1" },
  } as any);
  expect(mock.call).toHaveBeenCalledWith("provider_accounts");
  const request = {
    ticket: "ticket-a",
    title: "A private approval",
    options: [{ id: "once", label: "Allow once", kind: "allow_once" }],
  };
  mock.listeners.get("agent_permission")!({
    payload: { ownerGeneration: "A-1", request },
  } as any);
  mock.listeners.get("agent_permissions_updated")!({
    payload: { ownerGeneration: "A-1", requests: [request] },
  } as any);
  expect(screen.queryByText("A private approval")).toBeNull();
  mock.listeners.get("agent_permission")!({
    payload: {
      ownerGeneration: "B-1",
      request: { ...request, title: "B current approval" },
    },
  } as any);
  await waitFor(() =>
    expect(screen.getByText("B current approval")).toBeVisible(),
  );
  mock.account.mockResolvedValue({
    id: "member",
    email: "member@example.org",
    expiresAt: 4102444800,
  });
});
it("locks on local lease expiry before refreshing recovery authority", async () => {
  cleanup();
  location.hash = "#/";
  mock.account.mockResolvedValue({
    id: "A",
    email: "a@example.org",
    storageKey: "A",
    generation: "A-1",
    expiresAt: 4102444800,
  });
  mock.call.mockImplementation(async (name) =>
    name === "get_settings"
      ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
      : name === "list_conversations"
        ? [
            {
              id: "private",
              workspace: "chat",
              title: "Private lease history",
              favorite: false,
            },
          ]
        : [],
  );
  render(App);
  await screen.findByRole("button", { name: "Private lease history" });
  await waitFor(() =>
    expect(mock.listeners.has("omniwright_session_expired")).toBe(true),
  );
  let finish!: (user: null) => void;
  mock.account.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mock.listeners.get("omniwright_session_expired")!({ payload: 0 });
  expect(
    screen.queryByRole("button", { name: "Private lease history" }),
  ).toBeNull();
  expect(
    screen.getByText("Session expired. Sign in to resume your work."),
  ).toBeVisible();
  expect(finish).toBeDefined();
  finish(null);
  await Promise.resolve();
  expect(
    screen.getByText("Session expired. Sign in to resume your work."),
  ).toBeVisible();
  mock.account.mockResolvedValue({
    id: "member",
    email: "member@example.org",
    expiresAt: 4102444800,
  });
});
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
  fireEvent.click(screen.getByRole("link", { name: "Video" }));
  finish([]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(location.hash).toBe("#/video");
});
it("acknowledges window release only when every workspace is clean", async () => {
  cleanup();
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
  await screen.findByTestId("code-selection");
  await screen.findByLabelText("Fixture draft");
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
  location.hash = "#/images";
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
    "images-project-A",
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
  await screen.findByLabelText("Fixture draft");
  mock.chatDirty!(true);
  await expect(mock.beforeRestore!()).rejects.toThrow(/clear chat drafts/);
  mock.chatDirty!(false);
  mock.checkDesign.mockResolvedValue(false);
  await expect(mock.beforeRestore!()).rejects.toThrow(/Save your edits/);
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

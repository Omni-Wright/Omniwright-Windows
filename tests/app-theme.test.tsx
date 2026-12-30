import { beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { App } from "../src/ui/app";
vi.mock("../src/ui/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui/account")>()),
  readAccount: async () => ({
    id: "member",
    email: "member@example.org",
    expiresAt: 4102444800,
  }),
}));

const mock = vi.hoisted(() => ({
  theme: vi.fn(),
  window: vi.fn(),
  listeners: new Map<string, (event: { payload: string }) => void>(),
  mediaChange: undefined as undefined | ((event: { matches: boolean }) => void),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: mock.window,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, handler) => {
    mock.listeners.set(name, handler);
    return () => mock.listeners.delete(name);
  }),
}));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      call: vi.fn(async (name) =>
        name === "get_settings"
          ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
          : [],
      ),
      installProviders: vi.fn(),
      errorMessage: String,
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
vi.mock("../src/ui/chat.tsx", () => ({ Chat: () => <div>Chat</div> }));
vi.mock("../src/ui/design.tsx", () => ({ Design: () => <div>Design</div> }));

beforeEach(() => {
  cleanup();
  mock.listeners.clear();
  mock.theme.mockReset().mockResolvedValue("dark");
  mock.window.mockReset().mockReturnValue({ theme: mock.theme });
  localStorage.clear();
  location.hash = "#/settings/theme";
  document.documentElement.classList.remove("dark");
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener: (_name: string, handler: typeof mock.mediaChange) => {
        mock.mediaChange = handler;
      },
      removeEventListener: vi.fn(),
    }),
  });
});
const nativeChange = (theme: string) =>
  mock.listeners.get("tauri://theme-changed")!({ payload: theme });

it("uses native dark when WebView reports light, while explicit themes override device changes", async () => {
  const key = "prompt-router-desktop-ui";
  localStorage.setItem(key, JSON.stringify({ state: { mode: "api", theme: "system" } }));
  render(App);
  await screen.findByRole("radio", { name: "Same as device" }, { timeout: 5000 });
  await waitFor(() => expect(document.documentElement).toHaveClass("dark"));
  mock.mediaChange!({ matches: false });
  expect(document.documentElement).toHaveClass("dark");
  fireEvent.click(screen.getByRole("radio", { name: "Light" }));
  nativeChange("dark");
  expect(document.documentElement).not.toHaveClass("dark");
  fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
  nativeChange("light");
  expect(document.documentElement).toHaveClass("dark");
  fireEvent.click(screen.getByRole("radio", { name: "Same as device" }));
  expect(document.documentElement).not.toHaveClass("dark");
  nativeChange("dark");
  expect(document.documentElement).toHaveClass("dark");
  const preferences = JSON.parse(localStorage.getItem(key)!).state;
  expect(preferences.theme).toBe("system");
  expect(preferences).not.toHaveProperty("mode");
  cleanup();
  render(App);
  await waitFor(() => expect(mock.theme).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(document.documentElement).toHaveClass("dark"));
  expect(
    await screen.findByRole("radio", { name: "Same as device" }),
  ).toBeChecked();
});

it("does not let an old startup read overwrite a newer native theme event", async () => {
  let finish!: (value: string) => void;
  mock.theme.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const view = render(App);
  await waitFor(() => expect(mock.theme).toHaveBeenCalled());
  nativeChange("dark");
  finish("light");
  await Promise.resolve();
  expect(document.documentElement).toHaveClass("dark");
  view.unmount();
  expect(mock.listeners.has("tauri://theme-changed")).toBe(false);
});

it.each(["query", "window"])(
  "falls back to browser changes if native %s detection fails",
  async (failure) => {
    if (failure === "query")
      mock.theme.mockRejectedValue(Error("Theme unavailable"));
    else
      mock.window.mockImplementation(() => {
        throw Error("Window unavailable");
      });
    render(App);
    await screen.findByRole("radio", { name: "Same as device" });
    mock.mediaChange!({ matches: true });
    expect(document.documentElement).toHaveClass("dark");
    mock.mediaChange!({ matches: false });
    expect(document.documentElement).not.toHaveClass("dark");
  },
);

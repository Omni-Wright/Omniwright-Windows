import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { App } from "../src/ui/app";
vi.mock("../src/ui/account", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/ui/account")>()),
  readAccount: async () => ({
    id: "member",
    email: "member@example.org",
    expiresAt: 4102444800,
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => () => {}),
}));
vi.mock("../src/ui/chat.tsx", () => ({ Chat: () => <div>Chat ready</div> }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      call: vi.fn(async (command) =>
        command === "desktop_modules"
          ? ["code", "uiux", "image", "video"].map((id) => ({
              id,
              available: true,
              installed: true,
              version: "0.3.2",
              bytes: 1000,
              listing: {
                name: id === "code" ? "Code" : id,
                description: "Test workspace",
                logo: { color: "#4473D9", path: "M1 2L3 4" },
              },
            }))
          : command === "get_settings"
            ? { defaultMode: "auto", onboardingComplete: true, providers: [] }
            : command === "code_agent_state"
              ? {
                  root: null,
                  files: [],
                  shared: {},
                  proposals: [],
                  result: null,
                }
              : [],
      ),
      errorMessage: (error: unknown) => String(error),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
// Load both lazy routes before starting the navigation test timer.
await Promise.all([
  import("@omniwright/code/src/ui/task-workspace.tsx"),
  import("../src/ui/panels"),
]);
afterEach(() => vi.restoreAllMocks());
it("keeps navigation usable when appearance storage cannot be written", async () => {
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
    await within(
      document.querySelector<HTMLElement>(".chat-surface")!,
    ).findByText("Chat ready"),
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
  expect(navigation.queryByRole("link", { name: "Design" })).toBeNull();
  for (const [name, hash, heading] of [
    ["UI/UX", "#/uiux", "UI/UX projects"],
    ["Images", "#/images", "Image gallery"],
    ["Video", "#/video", "Video timelines"],
  ]) {
    const link = navigation.getByRole("link", { name });
    fireEvent.click(link);
    expect(location.hash).toBe(hash);
    expect(link).toHaveAttribute("aria-current", "page");
    expect(
      screen.getByRole("region", { name: name + " workspace" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: heading })).toBeVisible();
    expect(screen.getAllByRole("region", { name: / workspace$/ })).toHaveLength(
      1,
    );
  }
  expect(
    screen.queryByRole("complementary", { name: "Navigation" }),
  ).toBeNull();
  expect(screen.getAllByRole("link", { name: "Settings" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(
    screen.getByRole("complementary", { name: "Navigation" }),
  ).toBeVisible();
  fireEvent.click(navigation.getByRole("link", { name: "Settings" }));
  await screen.findByRole("heading", { name: "Providers" });
  expect(screen.queryByRole("link", { name: /Skills & tools/ })).toBeNull();
  expect(navigation.getByRole("link", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  const sections = within(
    screen.getByRole("navigation", { name: "Settings sections" }),
  );
  const workflows = sections.getByRole("link", { name: "Orchestrators" });
  expect(screen.getAllByRole("link", { name: /Orchestrators/ })).toEqual([
    workflows,
  ]);
  fireEvent.click(workflows);
  expect(location.hash).toBe("#/settings/orchestrators");
  expect(workflows).toHaveAttribute("aria-current", "page");
  expect(sections.getByRole("link", { name: "Providers" })).not.toHaveAttribute(
    "aria-current",
  );
  expect(screen.getByRole("heading", { name: "Orchestrators" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Create orchestrator" }),
  ).toBeVisible();
  fireEvent.click(sections.getByRole("link", { name: "Providers" }));
  expect(screen.getByRole("heading", { name: "Providers" })).toBeVisible();
  const plugins = navigation.getByRole("link", { name: "Plugins" });
  expect(screen.getAllByRole("link", { name: /plugins/i })).toEqual([plugins]);
  fireEvent.click(plugins);
  expect(location.hash).toBe("#/plugins");
  expect(plugins).toHaveAttribute("aria-current", "page");
  expect(
    screen.getByRole("heading", { name: "Desktop plugins" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("navigation", { name: "Settings sections" }),
  ).toBeNull();
  expect(screen.queryByRole("heading", { name: "Providers" })).toBeNull();
  fireEvent.click(navigation.getByRole("link", { name: "Settings" }));
  expect(screen.getAllByRole("link", { name: /plugins/i })).toEqual([plugins]);
  fireEvent.click(screen.getByRole("link", { name: "Return to Chat" }));
  expect(location.hash).toBe("#/");
  fireEvent.click(navigation.getByRole("link", { name: "Code" }));
  expect(document.querySelector(".code-workspace")).toBe(codeComponent);
  expect(screen.queryByRole("group", { name: "Code view" })).toBeNull();
}, 20000);

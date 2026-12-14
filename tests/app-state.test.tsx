import { afterEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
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
it("keeps navigation usable when appearance storage cannot be written", () => {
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
});

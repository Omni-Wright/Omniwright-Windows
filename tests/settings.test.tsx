import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import Panels, { ThemeSettings } from "../src/ui/panels";
import type { Settings } from "../src/bindings";
import { accountFixture } from "./account-fixtures";
const mocks = vi.hoisted(() => ({ call: vi.fn(), installProviders: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      ...mocks,
      errorMessage: (e: unknown) => String(e),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
const settings = (): Settings => ({
  defaultProvider: "openai",
  defaultMode: "auto",
  fallbackEnabled: true,
  confirmFallback: true,
  contextChars: 24000,
  compactionEnabled: true,
  compactionTriggerPercent: 80,
  compactionTargetChars: 4000,
  compactionKeepMessages: 8,
  timeoutSeconds: 180,
  onboardingComplete: false,
  rules: {},
  providers: ["openai", "google", "claude"].map((providerId) => ({
    providerId,
    enabled: true,
  })),
  memoryEnabled: false,
  memoryLimit: 5,
  projectContext: "Keep answers concise.",
  retryLimit: 1,
  windowWarmMinutes: 2,
});
function setup(
  page: string,
  update?: {
    signed: boolean;
    store?: boolean;
    beforeInstall: () => Promise<void>;
  },
) {
  mocks.call.mockReset();
  mocks.call.mockImplementation(async (command, args) =>
    command === "update_configuration"
      ? {
          configured: update?.signed ?? false,
          storeManaged: !!update?.store,
          currentVersion: "0.1.0",
        }
      : command === "check_update"
        ? { version: "0.2.0" }
        : command === "save_settings"
          ? args.settings
          : command === "api_models_json"
            ? JSON.stringify({ schemaVersion: 1, connections: [] })
            : [],
  );
  return render(() => {
    const [value, setValue] = createSignal(settings());
    return (
      <Panels
        page={page}
        beforeUpdate={update?.beforeInstall}
        theme="system"
        onTheme={() => {}}
        settings={value()}
        providers={[]}
        accounts={[]}
        selected={null}
        onSettings={setValue}
        refreshProviders={async () => {}}
        onImported={() => {}}
        onHistoryDeleted={() => {}}
        onUseProvider={() => {}}
      />
    );
  });
}
it("keeps Store installations on the Store update channel", async () => {
  setup("/settings/updates", {
    signed: true,
    store: true,
    beforeInstall: vi.fn(),
  });
  await screen.findByText(/Microsoft Store manages this installation/);
  expect(
    screen.queryByRole("button", { name: "Check for updates" }),
  ).toBeNull();
  expect(mocks.call).not.toHaveBeenCalledWith("check_update");
});
it.each([false, true])(
  "checks desktop releases and uses the appropriate update action (signed: %s)",
  async (signed) => {
    const beforeInstall = vi.fn(async () => {});
    setup("/settings/updates", { signed, beforeInstall });
    await screen.findByText("Installed version 0.1.0");
    expect(mocks.call).not.toHaveBeenCalledWith("check_update");
    fireEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await screen.findByText("Version 0.2.0 is available.");
    fireEvent.click(
      screen.getByRole("button", {
        name: signed ? "Install 0.2.0 & restart" : "Open downloads",
      }),
    );
    if (signed) {
      await waitFor(() =>
        expect(mocks.call).toHaveBeenCalledWith("install_update", {
          version: "0.2.0",
        }),
      );
      expect(beforeInstall).toHaveBeenCalledOnce();
    } else {
      expect(mocks.call).toHaveBeenCalledWith("open_external", {
        url: "https://omniwright.in/desktop/downloads",
      });
      expect(beforeInstall).not.toHaveBeenCalled();
    }
  },
);
describe("automatic settings", () => {
  it("exposes the API models page from the provider hub", async () => {
    setup("/settings/providers");
    expect(screen.getByRole("link", { name: /API models/ })).toHaveAttribute(
      "href",
      "#/settings/providers/api",
    );
  });
  it("loads the API connection editor on its dedicated provider route", async () => {
    setup("/settings/providers/api");
    expect(
      screen.getByRole("heading", { name: "Connect API models" }),
    ).toBeVisible();
    const add = await screen.findByRole("button", {
      name: "Add API connection",
    });
    await waitFor(() => expect(add).not.toBeDisabled());
    fireEvent.click(add);
    expect(screen.getByLabelText("Endpoint URL")).toBeVisible();
  });
  it("starts a fresh provider page when navigating between all three providers", async () => {
    const accounts = ["openai", "google", "claude"].map((id) =>
      accountFixture(id),
    );
    mocks.call.mockReset();
    mocks.call.mockImplementation(async (command) => {
      if (command === "provider_accounts") return structuredClone(accounts);
      if (command === "provider_install_status")
        return { active: false, items: [] };
      if (command === "rename_provider_account")
        throw new Error("Previous provider error");
      return [];
    });
    let navigate!: (path: string) => void;
    render(() => {
      const [page, setPage] = createSignal("/settings/providers/openai");
      navigate = setPage;
      return (
        <Panels
          page={page()}
          theme="system"
          onTheme={() => {}}
          settings={settings()}
          providers={accounts.map((a) => a.status)}
          accounts={accounts}
          selected={null}
          onSettings={() => {}}
          refreshProviders={async () => {}}
          onImported={() => {}}
          onHistoryDeleted={() => {}}
          onUseProvider={() => {}}
        />
      );
    });
    for (const [id, title] of [
      ["openai", "OpenAI Codex"],
      ["google", "Antigravity"],
      ["claude", "Claude Code"],
      ["openai", "OpenAI Codex"],
    ]) {
      navigate(`/settings/providers/${id}`);
      const input = await screen.findByRole("textbox", {
        name: `${title} Account 1 label`,
      });
      await waitFor(() => expect(input).toBeEnabled());
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.input(input, { target: { value: "New label" } });
      fireEvent.blur(input);
      await screen.findByRole("alert");
    }
  });
  it("shows providers without exposing context tuning", () => {
    setup("/settings");
    expect(screen.getByRole("heading", { name: "Providers" })).toBeVisible();
    expect(screen.getByRole("link", { name: /OpenAI/ })).toHaveAttribute(
      "href",
      "#/settings/providers/openai",
    );
    expect(screen.queryByText("Context & compaction")).toBeNull();
    expect(
      screen.queryByRole("spinbutton", { name: /Context|Compact|Summary/ }),
    ).toBeNull();
  });
  it("keeps internal compaction and budget controls out of preferences", () => {
    setup("/settings/preferences");
    expect(screen.getByRole("heading", { name: "Preferences" })).toBeVisible();
    expect(
      screen.queryByRole("switch", { name: "Restore last conversation" }),
    ).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Show routing details" }),
    ).toBeNull();
    expect(
      screen.queryByRole("spinbutton", { name: "Daily request limit" }),
    ).toBeNull();
    expect(screen.queryByText("Local request limits")).toBeNull();
    expect(screen.queryByText("Project instructions")).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Custom instructions" }),
    ).toHaveValue("Keep answers concise.");
    expect(
      screen.queryByRole("switch", { name: "Automatic compaction" }),
    ).toBeNull();
    expect(
      screen.queryByRole("spinbutton", {
        name: /Context|Compact|Summary|Recent messages/,
      }),
    ).toBeNull();
  });
  it("saves custom instructions while preserving other settings", async () => {
    setup("/settings/preferences");
    fireEvent.change(
      screen.getByRole("textbox", { name: "Custom instructions" }),
      { target: { value: "Use plain language." } },
    );
    await waitFor(() =>
      expect(mocks.call).toHaveBeenCalledWith("save_settings", {
        settings: expect.objectContaining({
          projectContext: "Use plain language.",
          memoryLimit: 5,
        }),
      }),
    );
    expect(
      screen.getByRole("textbox", { name: "Custom instructions" }),
    ).toHaveValue("Use plain language.");
  });
  it("switches between system, light and dark immediately", async () => {
    render(() => {
      const [theme, setTheme] = createSignal<"system" | "light" | "dark">(
        "system",
      );
      return <ThemeSettings theme={theme()} onTheme={setTheme} />;
    });
    expect(screen.getByRole("radio", { name: "Same as device" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(screen.getByRole("radio", { name: "Dark" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(screen.getByRole("radio", { name: "Light" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Same as device" }));
    expect(screen.getByRole("radio", { name: "Same as device" })).toBeChecked();
  });
});

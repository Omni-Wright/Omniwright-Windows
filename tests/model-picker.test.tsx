import { beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { ModelPicker } from "../src/ui/model-picker";
import { accountFixture, antigravityFixture } from "./account-fixtures";
beforeEach(() => localStorage.clear());
describe("chat model picker", () => {
  it("selects the named orchestrator profile without changing its pinned executor model", () => {
    const pick = vi.fn();
    const row = accountFixture("orchestrator", "profile-id", "My team");
    row.connection.models = [
      {
        id: "executor-model",
        name: "My team",
        reasoningEfforts: [],
        recommendedEffort: null,
      },
    ];
    render(() => (
      <ModelPicker
        accounts={[row]}
        value={null}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("button", { name: "Orchestrators" }));
    expect(
      screen.getByRole("link", { name: "Manage orchestrators" }),
    ).toHaveAttribute("href", "#/settings/orchestrators");
    fireEvent.click(screen.getByRole("option", { name: /My team/ }));
    expect(pick).toHaveBeenCalledWith(
      {
        provider: "orchestrator",
        accountId: "profile-id",
        modelId: "executor-model",
      },
      undefined,
    );
  });
  it("selects a custom API model from the correct connection", () => {
    const pick = vi.fn();
    const account = accountFixture("api", "api-account", "Private API");
    account.connection.models = [
      {
        id: "vendor/model",
        name: "Custom model",
        reasoningEfforts: [],
        recommendedEffort: null,
        contextWindowTokens: 32768,
      },
    ];
    render(() => (
      <ModelPicker
        accounts={[account]}
        value={null}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("button", { name: "API models" }));
    fireEvent.click(screen.getByRole("option", { name: /Custom model/ }));
    expect(pick).toHaveBeenCalledWith(
      { provider: "api", accountId: "api-account", modelId: "vendor/model" },
      undefined,
    );
  });
  it("shows only Auto and Advanced first and changes mode without opening model details", () => {
    const auto = vi.fn(),
      pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[accountFixture()]}
        value={null}
        effort={null}
        disabled={false}
        automatic
        onAuto={auto}
        onPick={pick}
      />
    ));
    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveTextContent("Auto");
    fireEvent.click(trigger);
    expect(
      screen.getByRole("dialog", { name: "Choose routing mode" }),
    ).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Search models" })).toBeNull();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(
      screen.getByRole("textbox", { name: "Search models" }),
    ).toBeVisible();
    expect(auto).not.toHaveBeenCalled();
    expect(pick).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Back to routing modes" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Auto/ }));
    expect(auto).toHaveBeenCalledOnce();
    expect(pick).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("groups Antigravity variants while keeping the selected thinking level and real request ID", () => {
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[antigravityFixture()]}
        value={{
          provider: "google",
          accountId: "default",
          modelId: "gemini-4-argon-high",
        }}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    const trigger = screen.getByRole("combobox");
    expect(trigger).toHaveTextContent("Gemini 4 Argonhigh");
    expect(trigger).not.toHaveTextContent("(High)");
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(
      screen.getByRole("option", { name: /Gemini 4 Argon/ }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      screen.getByRole("option", { name: /Orchestrator \(Argon\)/ }),
    ).toBeVisible();
    expect(
      screen.getAllByRole("radio").map((radio) => radio.textContent),
    ).toEqual(["Low", "Medium", "High"]);
    expect(screen.getByRole("radio", { name: "High" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Low" }));
    expect(pick).toHaveBeenCalledWith(
      {
        provider: "google",
        accountId: "default",
        modelId: "gemini-4-argon-low",
      },
      null,
    );
  });
  it("finds grouped variants by their real IDs and maps XHigh to the correct account and variant", () => {
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[antigravityFixture("work")]}
        value={null}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.input(screen.getByRole("textbox", { name: "Search models" }), {
      target: { value: "gemini-4-hydrogen-xhigh" },
    });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("Gemini 4 Hydrogen");
    expect(screen.queryByRole("radio", { name: "Ultra" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "XHigh" }));
    expect(pick).toHaveBeenCalledWith(
      {
        provider: "google",
        accountId: "work",
        modelId: "gemini-4-hydrogen-xhigh",
      },
      null,
    );
  });
  it("keeps legacy Antigravity variant favorites grouped and preserves the selected variant on row click", () => {
    localStorage.setItem(
      "prompt-router-model-favorites:guest",
      JSON.stringify(["google:gemini-4-argon-high"]),
    );
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[antigravityFixture()]}
        value={{
          provider: "google",
          accountId: "default",
          modelId: "gemini-4-argon-high",
        }}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(
      screen.getByRole("button", {
        name: "Remove Gemini 4 Argon from favorites",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("option"));
    expect(pick).toHaveBeenCalledWith(
      {
        provider: "google",
        accountId: "default",
        modelId: "gemini-4-argon-high",
      },
      null,
    );
  });
  it("closes the menu when an unconnected user goes to provider settings", () => {
    render(() => (
      <ModelPicker
        accounts={[]}
        value={null}
        effort={null}
        disabled={false}
        onPick={() => {}}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    const link = screen.getByRole("link", { name: "Connect a provider" });
    expect(link).toHaveAttribute("href", "#/settings");
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("searches real models by name, provider and account and excludes signed-out accounts", () => {
    const google = accountFixture("google");
    google.email = "personal@example.test";
    const hidden = accountFixture("claude", "hidden", "Hidden", false);
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[accountFixture(), google, hidden]}
        value={null}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(
      screen.getByRole("combobox", { name: "Provider and model" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(
      screen.getByRole("button", { name: "OpenAI Codex" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(
      screen.queryByRole("option", { name: /personal@example.test/ }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Antigravity" }));
    fireEvent.input(screen.getByRole("textbox", { name: "Search models" }), {
      target: { value: "personal@example.test" },
    });
    expect(screen.getAllByRole("option")).toHaveLength(2);
    expect(screen.queryByText("Provider default")).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: /First model/ }));
    expect(pick).toHaveBeenCalledWith(
      { provider: "google", accountId: "default", modelId: "first" },
      undefined,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("persists model favorites and filters them without selecting or sending a request", () => {
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[accountFixture()]}
        value={null}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Add First model to favorites" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(
      JSON.parse(localStorage.getItem("prompt-router-model-favorites:guest")!),
    ).toEqual(["openai:first"]);
    expect(pick).not.toHaveBeenCalled();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox")).toHaveFocus();
  });
  it("limits the guest picker to eligible default accounts even with stale member data", () => {
    render(() => (
      <ModelPicker
        guest
        accounts={[
          accountFixture(),
          accountFixture("openai", "second", "Private slot"),
          accountFixture("api", "api-account", "Private API"),
          accountFixture("orchestrator", "team", "Private team"),
        ]}
        value={null}
        effort={null}
        disabled={false}
        onPick={vi.fn()}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(screen.queryByRole("button", { name: "API models" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Orchestrators" })).toBeNull();
    expect(screen.queryByText(/Private slot/)).toBeNull();
    expect(screen.getByRole("option", { name: /First model/ })).toBeVisible();
  });
  it("keeps favorites private through guest, A, B and a return to A", () => {
    const pick = vi.fn();
    const open = (storageKey: string) => {
      const view = render(() => (
        <ModelPicker
          storageKey={storageKey}
          accounts={[accountFixture()]}
          value={null}
          effort={null}
          disabled={false}
          onPick={pick}
        />
      ));
      fireEvent.click(screen.getByRole("combobox"));
      fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
      return view;
    };
    const guest = open("guest");
    fireEvent.click(screen.getByRole("button", { name: "Add First model to favorites" }));
    guest.unmount();
    const a = open("A");
    fireEvent.click(screen.getByRole("button", { name: "Add First model to favorites" }));
    a.unmount();
    const b = open("B");
    fireEvent.click(screen.getByRole("button", { name: "Favorites" }));
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    b.unmount();
    open("A");
    expect(screen.getByRole("button", { name: "Remove First model from favorites" })).toBeVisible();
    expect(localStorage.getItem("prompt-router-model-favorites:B")).toBeNull();
    expect(pick).not.toHaveBeenCalled();
  });
  it("previews and selects only the supported thinking levels of the highlighted model", () => {
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[accountFixture()]}
        value={{ provider: "openai", accountId: "default", modelId: "first" }}
        effort="low"
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    expect(screen.getByRole("radio", { name: "Low" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.queryByRole("radio", { name: "Medium" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "High" }));
    expect(pick).toHaveBeenCalledWith(
      { provider: "openai", accountId: "default", modelId: "first" },
      "high",
    );
  });
  it("supports searching and choosing a model with the keyboard", () => {
    const pick = vi.fn();
    render(() => (
      <ModelPicker
        accounts={[accountFixture()]}
        value={null}
        effort={null}
        disabled={false}
        onPick={pick}
      />
    ));
    fireEvent.click(screen.getByRole("combobox"));
    fireEvent.click(screen.getByRole("button", { name: /^Advanced/ }));
    const search = screen.getByRole("textbox", { name: "Search models" });
    fireEvent.input(search, { target: { value: "second" } });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(pick).toHaveBeenCalledWith(
      { provider: "openai", accountId: "default", modelId: "shared" },
      undefined,
    );
  });
});

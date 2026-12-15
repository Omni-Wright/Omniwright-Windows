import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { Orchestrators } from "../src/ui/orchestrators";
import type { OrchestratorProfile } from "../src/ui/api";
import { accountFixture } from "./account-fixtures";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/ui/api.ts", () => ({
  ...mocks,
  errorMessage: (error: unknown) =>
    error instanceof Error ? error.message : String(error),
}));
let saved: OrchestratorProfile[];
beforeEach(() => {
  saved = [];
  mocks.call.mockReset();
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "orchestrators") return structuredClone(saved);
    if (command === "save_orchestrators") {
      saved = structuredClone(args.profiles);
      return structuredClone(saved);
    }
    throw Error(`Unexpected command: ${command}`);
  });
});
const accounts = () => [
  accountFixture("openai", "default", "Planning account"),
  accountFixture("api", "api-account", "Execution account"),
];
async function add(name: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: "Add orchestrator" }),
  );
  fireEvent.input(screen.getByLabelText("Orchestrator name"), {
    target: { value: name },
  });
  fireEvent.change(screen.getByLabelText("Orchestrator account"), {
    target: { value: JSON.stringify(["openai", "default"]) },
  });
  fireEvent.change(screen.getByLabelText("Orchestrator model"), {
    target: { value: "first" },
  });
  fireEvent.change(screen.getByLabelText("Orchestrator reasoning"), {
    target: { value: "high" },
  });
  fireEvent.change(screen.getByLabelText("Executor account"), {
    target: { value: JSON.stringify(["api", "api-account"]) },
  });
  fireEvent.change(screen.getByLabelText("Executor model"), {
    target: { value: "shared" },
  });
  const form = screen.getByRole("form", { name: "Edit orchestrator" });
  expect(
    Array.from(
      form.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        "input,select",
      ),
    )
      .filter((field) => !field.checkValidity())
      .map((field) => ({
        label: field.getAttribute("aria-label"),
        value: field.value,
        message: field.validationMessage,
      })),
  ).toEqual([]);
  fireEvent.click(screen.getByRole("button", { name: "Save orchestrator" }));
  await waitFor(() =>
    expect(
      mocks.call.mock.calls.some(
        ([command]) => command === "save_orchestrators",
      ),
    ).toBe(true),
  );
  await screen.findByRole("article", { name });
}
it("creates multiple named workflows with exact accounts, models and reasoning without inference", async () => {
  const use = vi.fn(),
    changed = vi.fn(async () => {});
  render(() => (
    <Orchestrators accounts={accounts()} onChanged={changed} onUse={use} />
  ));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Add orchestrator" }),
    ).toBeEnabled(),
  );
  await add("Code team");
  await add("Design team");
  expect(saved).toHaveLength(2);
  expect(saved[0].orchestrator).toEqual({
    provider: "openai",
    accountId: "default",
    modelId: "first",
    reasoningEffort: "high",
  });
  expect(saved[0].executor).toEqual({
    provider: "api",
    accountId: "api-account",
    modelId: "shared",
    reasoningEffort: null,
  });
  expect(saved[0].review).toBe(true);
  expect(saved[0].maxRevisions).toBe(2);
  fireEvent.click(
    screen.getAllByRole("button", { name: "Use orchestrator" })[1],
  );
  expect(use).toHaveBeenCalledWith("orchestrator", saved[1].id, "shared");
  expect(
    mocks.call.mock.calls.every(([command]) =>
      ["orchestrators", "save_orchestrators"].includes(command),
    ),
  ).toBe(true);
  const id = saved[0].id;
  fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
  fireEvent.input(screen.getByLabelText("Orchestrator name"), {
    target: { value: "Renamed team" },
  });
  fireEvent.change(screen.getByLabelText("Workflow"), {
    target: { value: "plan" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save orchestrator" }));
  await screen.findByRole("article", { name: "Renamed team" });
  expect(saved[0].id).toBe(id);
  expect(saved[0].review).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Remove Design team" }));
  await waitFor(() =>
    expect(screen.queryByRole("article", { name: "Design team" })).toBeNull(),
  );
  expect(saved).toHaveLength(1);
});
it("preserves the form after a save error and never enables unavailable pinned models", async () => {
  render(() => (
    <Orchestrators
      accounts={accounts()}
      onChanged={async () => {}}
      onUse={() => {}}
    />
  ));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Add orchestrator" }),
    ).toBeEnabled(),
  );
  mocks.call.mockImplementation(async (command) => {
    if (command === "save_orchestrators")
      throw Error("Duplicate orchestrator name");
    return [];
  });
  fireEvent.click(screen.getByRole("button", { name: "Add orchestrator" }));
  expect(
    screen.getByRole("button", { name: "Save orchestrator" }),
  ).toBeDisabled();
  fireEvent.input(screen.getByLabelText("Orchestrator name"), {
    target: { value: "Keep this draft" },
  });
  fireEvent.submit(screen.getByRole("form", { name: "Edit orchestrator" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Orchestrator name")).toHaveValue(
    "Keep this draft",
  );
});

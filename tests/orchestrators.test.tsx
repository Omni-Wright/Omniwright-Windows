import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { Orchestrators } from "../src/ui/orchestrators";
import type { OrchestratorProfile } from "../src/ui/api";
import { accountFixture } from "./account-fixtures";
const mocks = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      ...mocks,
      errorMessage: (error: unknown) =>
        error instanceof Error ? error.message : String(error),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);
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
const accounts = () => {
  const executor = accountFixture("api", "api-account", "Execution account");
  executor.connection.models[0].id = "execution-model";
  return [accountFixture("openai", "default", "Planning account"), executor];
};
async function create(name: string, executorEffort: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: "Create orchestrator" }),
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
  fireEvent.change(screen.getByLabelText("Orchestrator reasoning effort"), {
    target: { value: "high" },
  });
  fireEvent.change(screen.getByLabelText("Executor account"), {
    target: { value: JSON.stringify(["api", "api-account"]) },
  });
  fireEvent.change(screen.getByLabelText("Executor model"), {
    target: { value: "shared" },
  });
  const effort = screen.getByLabelText("Executor reasoning effort");
  expect(effort).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Executor model"), {
    target: { value: "execution-model" },
  });
  expect(effort).toBeEnabled();
  fireEvent.change(effort, { target: { value: executorEffort } });
  expect(screen.getByLabelText("Orchestrator reasoning effort")).toHaveValue(
    "high",
  );
  const form = screen.getByRole("form", { name: "Create orchestrator" });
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
  fireEvent.click(screen.getByRole("button", { name: "Create orchestrator" }));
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
      screen.getByRole("button", { name: "Create orchestrator" }),
    ).toBeEnabled(),
  );
  await create("Code team", "low");
  await create("Design team", "high");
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
    modelId: "execution-model",
    reasoningEffort: "low",
  });
  expect(saved[1].executor.reasoningEffort).toBe("high");
  expect(saved[0]).not.toHaveProperty("review");
  expect(saved[0]).not.toHaveProperty("maxRevisions");
  expect(screen.queryByText(/Plan, execute and review/)).toBeNull();
  fireEvent.click(
    screen.getAllByRole("button", { name: "Use orchestrator" })[1],
  );
  expect(use).toHaveBeenCalledWith(
    "orchestrator",
    saved[1].id,
    "execution-model",
  );
  expect(
    mocks.call.mock.calls.every(([command]) =>
      ["orchestrators", "save_orchestrators"].includes(command),
    ),
  ).toBe(true);
  const id = saved[0].id;
  fireEvent.click(screen.getAllByRole("button", { name: "Edit" })[0]);
  expect(screen.getByLabelText("Orchestrator reasoning effort")).toHaveValue(
    "high",
  );
  expect(screen.getByLabelText("Executor reasoning effort")).toHaveValue("low");
  fireEvent.change(screen.getByLabelText("Executor model"), {
    target: { value: "shared" },
  });
  expect(screen.getByLabelText("Executor reasoning effort")).toHaveValue("");
  expect(screen.getByLabelText("Orchestrator reasoning effort")).toHaveValue(
    "high",
  );
  fireEvent.input(screen.getByLabelText("Orchestrator name"), {
    target: { value: "Renamed team" },
  });
  expect(screen.queryByLabelText("Workflow")).toBeNull();
  expect(screen.queryByLabelText("Maximum revision rounds")).toBeNull();
  expect(screen.queryByText(/Planning and review cannot/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await screen.findByRole("article", { name: "Renamed team" });
  expect(saved[0].executor.reasoningEffort).toBeNull();
  expect(saved[1].executor.reasoningEffort).toBe("high");
  expect(saved[0].id).toBe(id);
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
      screen.getByRole("button", { name: "Create orchestrator" }),
    ).toBeEnabled(),
  );
  mocks.call.mockImplementation(async (command) => {
    if (command === "save_orchestrators")
      throw Error("Duplicate orchestrator name");
    return [];
  });
  fireEvent.click(screen.getByRole("button", { name: "Create orchestrator" }));
  expect(
    screen.getByRole("button", { name: "Create orchestrator" }),
  ).toBeDisabled();
  fireEvent.input(screen.getByLabelText("Orchestrator name"), {
    target: { value: "Keep this draft" },
  });
  fireEvent.submit(screen.getByRole("form", { name: "Create orchestrator" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("Orchestrator name")).toHaveValue(
    "Keep this draft",
  );
});

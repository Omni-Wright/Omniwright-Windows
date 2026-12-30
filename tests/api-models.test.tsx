import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { ApiModels, type ApiModelsConfig } from "../src/ui/api-models";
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
let saved: ApiModelsConfig;
const initial = () => ({
  id: crypto.randomUUID(),
  name: "Existing endpoint",
  format: "openai-chat" as const,
  url: "https://example.test/v1/chat/completions",
  apiKey: "${stored}",
  enabled: true,
  models: [
    {
      id: "existing-model",
      name: "Existing model",
      contextWindow: 32768,
      maxOutputTokens: 2048,
    },
  ],
});
beforeEach(() => {
  saved = { schemaVersion: 1, connections: [] };
  mocks.call.mockReset();
  mocks.call.mockImplementation(async (command, args) => {
    if (command === "api_models_json") return JSON.stringify(saved);
    if (command === "save_api_models_json") {
      let next: ApiModelsConfig;
      try {
        next = JSON.parse(args.json);
      } catch {
        throw Error("Invalid API model JSON at line 1, column 2.");
      }
      next.connections.forEach((row) => {
        if (row.apiKey && !row.apiKey.startsWith("${"))
          row.apiKey = "${stored}";
      });
      saved = next;
      return JSON.stringify(saved, null, 2);
    }
    if (command === "test_api_model") return;
    throw Error(`Unexpected command ${command}`);
  });
});
it("adds multiple models without replacing existing connections and selects the exact endpoint/model", async () => {
  saved.connections.push(initial());
  const changed = vi.fn(async () => {}),
    use = vi.fn();
  render(() => <ApiModels onChanged={changed} onUse={use} />);
  const add = await screen.findByRole("button", { name: "Add API connection" });
  await waitFor(() => expect(add).not.toBeDisabled());
  fireEvent.click(add);
  fireEvent.input(screen.getByLabelText("Connection name"), {
    target: { value: "Second endpoint" },
  });
  fireEvent.input(screen.getByLabelText("Endpoint URL"), {
    target: { value: "http://localhost:1234/v1/chat/completions" },
  });
  fireEvent.input(screen.getByLabelText("API key or environment reference"), {
    target: { value: "fixture-key" },
  });
  fireEvent.input(screen.getByLabelText("Models (one ID per line)"), {
    target: { value: "model-one\nmodel-two" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
  const choose = await screen.findByRole("button", {
    name: "Use Second endpoint model-two",
  });
  expect(saved.connections).toHaveLength(2);
  expect(saved.connections[0].name).toBe("Existing endpoint");
  expect(saved.connections[1].apiKey).toBe("${stored}");
  expect(saved.connections[1].models.map((model) => model.id)).toEqual([
    "model-one",
    "model-two",
  ]);
  fireEvent.click(choose);
  expect(use).toHaveBeenCalledWith("api", saved.connections[1].id, "model-two");
  expect(changed).toHaveBeenCalledOnce();
  expect(
    mocks.call.mock.calls.some(([command]) => command === "test_api_model"),
  ).toBe(false);
});
it("retains saved models and the JSON draft when malformed JSON is rejected", async () => {
  saved.connections.push(initial());
  render(() => <ApiModels onChanged={async () => {}} onUse={() => {}} />);
  const edit = await screen.findByRole("button", { name: "Edit JSON" });
  await waitFor(() => expect(edit).not.toBeDisabled());
  fireEvent.click(edit);
  const editor = screen.getByRole("textbox", { name: "API models JSON" });
  expect((editor as HTMLTextAreaElement).value).toContain("${stored}");
  fireEvent.input(editor, { target: { value: "{ broken" } });
  fireEvent.click(screen.getByRole("button", { name: "Save JSON" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Invalid API model JSON",
  );
  expect(editor).toHaveValue("{ broken");
  expect(saved.connections).toHaveLength(1);
  expect(screen.getByText("Existing model")).toBeVisible();
});
it("supports JSON model configuration and only tests a connection after an explicit click", async () => {
  saved.connections.push(initial());
  const changed = vi.fn(async () => {});
  render(() => <ApiModels onChanged={changed} onUse={() => {}} />);
  const edit = await screen.findByRole("button", { name: "Edit JSON" });
  await waitFor(() => expect(edit).not.toBeDisabled());
  fireEvent.click(edit);
  const draft = structuredClone(saved);
  draft.connections[0].models.push({
    id: "vision-model",
    name: "Vision model",
    contextWindow: 64000,
    vision: true,
  });
  fireEvent.input(screen.getByRole("textbox", { name: "API models JSON" }), {
    target: { value: JSON.stringify(draft) },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save JSON" }));
  const test = await screen.findByRole("button", {
    name: "Test Existing endpoint vision-model",
  });
  expect(
    mocks.call.mock.calls.filter(([command]) => command === "test_api_model"),
  ).toHaveLength(0);
  fireEvent.click(test);
  await screen.findByText(
    "Existing endpoint · Vision model responded successfully.",
  );
  expect(mocks.call).toHaveBeenCalledWith("test_api_model", {
    accountId: saved.connections[0].id,
    modelId: "vision-model",
  });
});

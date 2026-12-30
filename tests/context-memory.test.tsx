import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { Memories } from "../src/ui/memory-data";
import type { ConversationContext, Settings } from "../src/bindings";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = { call: mock.call, errorMessage: String };
    return { ...api, ownerCall: () => api.call };
  })(),
);
afterEach(cleanup);
const scope = (id: string): ConversationContext => ({
  conversationId: id,
  workspace: "code",
  projectId: `project-${id}`,
  projectName: `Project ${id}`,
  projectRoot: `C:/project-${id}`,
  instructions: "",
  projectInstructions: "",
  useGlobalContext: true,
  useGlobalMemory: false,
});
const props = {
  settings: {
    memoryEnabled: true,
    memoryLimit: 5,
    projectContext: "Global preference",
  } as Settings,
  onSettings: () => {},
  onImported: () => {},
};

it("defaults new memories to the current project, hides other projects and shares globally only when selected", async () => {
  mock.call.mockReset();
  mock.call.mockImplementation(async (name, args) => {
    if (name === "get_conversation_context") return scope(args.conversationId);
    if (name === "list_memories")
      return [
        {
          id: "global",
          title: "Global preference",
          content: "shared",
          enabled: true,
          conversationId: null,
          projectId: null,
          project: "",
        },
        {
          id: "a",
          title: "Private A",
          content: "alpha",
          enabled: true,
          conversationId: null,
          projectId: "project-A",
          project: "",
        },
        {
          id: "b",
          title: "Private B",
          content: "beta",
          enabled: true,
          conversationId: null,
          projectId: "project-B",
          project: "",
        },
      ];
    if (name === "save_memory") return { ...args.input, id: "saved" };
    if (name === "save_conversation_context") return args.input;
    throw Error(name);
  });
  render(() => <Memories {...props} selected="A" />);
  await screen.findByRole("textbox", { name: "Project instructions" });
  expect(await screen.findByText("Private A")).toBeInTheDocument();
  expect(screen.queryByText("Private B")).toBeNull();
  expect(
    screen.getByRole("checkbox", { name: "Include global memory" }),
  ).not.toBeChecked();
  fireEvent.input(
    screen.getByRole("textbox", { name: "Project instructions" }),
    { target: { value: "Only this project" } },
  );
  fireEvent.input(
    screen.getByRole("textbox", { name: "Conversation instructions" }),
    { target: { value: "Only this chat" } },
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Save context preferences" }),
  );
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_conversation_context", {
      input: {
        ...scope("A"),
        instructions: "Only this chat",
        projectInstructions: "Only this project",
      },
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save context preferences" }),
    ).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
  expect(screen.getByRole("combobox", { name: "Memory scope" })).toHaveValue(
    "project:project-A",
  );
  fireEvent.input(screen.getByRole("textbox", { name: "Memory title" }), {
    target: { value: "Shared preference" },
  });
  fireEvent.input(screen.getByRole("textbox", { name: "Memory content" }), {
    target: { value: "Please be concise" },
  });
  fireEvent.change(screen.getByRole("combobox", { name: "Memory scope" }), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_memory", {
      input: expect.objectContaining({ conversationId: null, projectId: null }),
    }),
  );
});

it("ignores a delayed context response after changing the owning conversation", async () => {
  let finish!: (value: ConversationContext) => void;
  const delayed = new Promise<ConversationContext>((resolve) => {
    finish = resolve;
  });
  mock.call.mockReset();
  mock.call.mockImplementation(async (name, args) =>
    name === "list_memories"
      ? []
      : args.conversationId === "A"
        ? delayed
        : scope("B"),
  );
  const [selected, select] = createSignal("A");
  render(() => <Memories {...props} selected={selected()} />);
  select("B");
  await screen.findByText("Project: Project B");
  finish(scope("A"));
  await Promise.resolve();
  expect(screen.queryByText("Project: Project A")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
  expect(screen.getByRole("combobox", { name: "Memory scope" })).toHaveValue(
    "project:project-B",
  );
});

it("a delayed memory save cannot discard a draft opened in another project", async () => {
  let finish!: (value: unknown) => void;
  const saved = new Promise((resolve) => (finish = resolve));
  mock.call
    .mockReset()
    .mockImplementation(async (name, args) =>
      name === "list_memories"
        ? []
        : name === "get_conversation_context"
          ? scope(args.conversationId)
          : name === "save_memory"
            ? saved
            : args.input,
    );
  const [selected, select] = createSignal("A");
  render(() => <Memories {...props} selected={selected()} />);
  await screen.findByText("Project: Project A");
  fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Memory title" }), {
    target: { value: "Save A" },
  });
  fireEvent.input(screen.getByRole("textbox", { name: "Memory content" }), {
    target: { value: "Project A data" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save memory" }));
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("save_memory", {
      input: expect.objectContaining({ title: "Save A" }),
    }),
  );
  select("B");
  await screen.findByText("Project: Project B");
  fireEvent.click(screen.getByRole("button", { name: "Add memory" }));
  fireEvent.input(screen.getByRole("textbox", { name: "Memory title" }), {
    target: { value: "Unsaved B" },
  });
  finish({ id: "saved-a" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByRole("textbox", { name: "Memory title" })).toHaveValue(
    "Unsaved B",
  );
  expect(screen.getByRole("combobox", { name: "Memory scope" })).toHaveValue(
    "project:project-B",
  );
});
it("context saves from an earlier visit cannot overwrite a new draft after A-B-A navigation", async () => {
  let finish!: (value: ConversationContext) => void;
  const delayed = new Promise<ConversationContext>(
    (resolve) => (finish = resolve),
  );
  mock.call
    .mockReset()
    .mockImplementation(async (name, args) =>
      name === "list_memories"
        ? []
        : name === "get_conversation_context"
          ? scope(args.conversationId)
          : name === "save_conversation_context"
            ? delayed
            : args.input,
    );
  const [selected, select] = createSignal("A");
  render(() => <Memories {...props} selected={selected()} />);
  await screen.findByText("Project: Project A");
  fireEvent.input(screen.getByLabelText("Project instructions"), {
    target: { value: "Old A submitted" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Save context preferences" }),
  );
  select("B");
  await screen.findByText("Project: Project B");
  select("A");
  await screen.findByText("Project: Project A");
  fireEvent.input(screen.getByLabelText("Project instructions"), {
    target: { value: "New A draft" },
  });
  finish({ ...scope("A"), projectInstructions: "Old A submitted" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByLabelText("Project instructions")).toHaveValue(
    "New A draft",
  );
});

import { beforeEach, expect, it, vi } from "vitest";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";

import { Design } from "../src/ui/design";

import { call } from "../src/ui/api";
import { loadGraphicsCore } from "@omniwright/image/src/ui/graphics-runtime.ts";

vi.mock("@omniwright/image/src/ui/graphics-runtime.ts", () => ({
  loadGraphicsCore: vi.fn(async () => ({})),
}));

const studio = vi.hoisted(() => ({ props: undefined as any }));

vi.mock("../src/ui/api.ts", () => ({
  call: vi.fn(),

  errorMessage: (error: unknown) => String(error),
}));

vi.mock("@omniwright/uiux/src/ui/design-studio.tsx", () => ({
  DesignStudio: (props: any) => {
    studio.props = props;

    return <div>Editor</div>;
  },
}));

beforeEach(() => {
  studio.props = undefined;

  cleanup();

  localStorage.clear();

  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,

    value: function (this: HTMLDialogElement) {
      this.open = true;

      this.querySelector<HTMLElement>("[autofocus]")?.focus();
    },
  });

  vi.mocked(call)

    .mockReset()

    .mockImplementation(async (command, args: any) => {
      if (command === "list_design_projects") return [] as any;

      if (command === "create_design_project")
        return {
          ...args,

          id: "design",

          revision: 0,

          document: { version: 1, screens: [] },
        } as any;

      throw Error(command);
    });
});

it("flushes the current design before release and retains cold, busy or failed saves", async () => {
  let check!: () => Promise<boolean>;

  const dirty = vi.fn();

  render(() => (
    <Design
      active

      createRequest={0}

      mode="auto"

      setMode={() => {}}

      providers={[]}

      refreshChats={async () => {}}

      refreshProviders={async () => {}}

      onDirty={dirty}

      onReleaseCheck={(value) => {
        check = value;
      }}
    />
  ));

  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("list_design_projects"),
  );

  await waitFor(() => expect(dirty).toHaveBeenLastCalledWith(false));

  expect(await check()).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: "Create project" }));

  fireEvent.input(screen.getByLabelText("Project name"), {
    target: { value: "Release fixture" },
  });

  fireEvent.submit(screen.getByRole("dialog"));

  await screen.findByRole("heading", { name: "Release fixture" });

  expect(await check()).toBe(false);

  const flush = vi.fn(async () => studio.props.onDirty(false));

  await waitFor(() => expect(studio.props).toBeDefined());
  studio.props.onReady(flush);

  studio.props.onDirty(true);

  expect(dirty).toHaveBeenLastCalledWith(true);

  expect(await check()).toBe(true);

  expect(flush).toHaveBeenCalledTimes(1);

  studio.props.onBusy(true);

  expect(await check()).toBe(false);

  expect(flush).toHaveBeenCalledTimes(1);

  studio.props.onBusy(false);

  flush.mockRejectedValueOnce(Error("The current revision could not save"));

  await expect(check()).rejects.toThrow("current revision");

  await expect(studio.props.save({ version: 1, screens: [] })).rejects.toThrow(
    "save_design_project",
  );

  expect(await check()).toBe(false);

  expect(dirty).toHaveBeenLastCalledWith(true);
});

it("returns focus on Escape and preserves the draft project name", async () => {
  gallery();
  const trigger = await screen.findByRole("button", { name: "Create project" });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  const name = await screen.findByLabelText("Project name");
  await waitFor(() => expect(name).toHaveFocus());
  fireEvent.input(name, { target: { value: "Draft" } });
  fireEvent.keyDown(name, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  expect(screen.getByLabelText("Project name")).toHaveValue("Draft");
});

function gallery(fail = false, kind = "website") {
  const projects = ["First design", "Keep this design"].map((name, i) => ({
    id: `project-${i}`,

    name,

    description: "",

    kind,

    updatedAt: new Date().toISOString(),
  }));

  let reject = fail;

  vi.mocked(call).mockImplementation(async (command, _args: any) => {
    if (command === "list_design_projects") return projects as any;

    if (command === "delete_conversation") {
      if (reject) throw Error("Disk unavailable");

      return { ok: true } as any;
    }

    throw Error(command);
  });

  render(() => (
    <Design
      active

      createRequest={0}

      mode="auto"

      setMode={() => {}}

      providers={[]}

      refreshChats={async () => {}}

      refreshProviders={async () => {}}
    />
  ));

  return { allow: () => (reject = false) };
}

it("warms Images without mounting the UI editor when Images was used last", async () => {
  vi.mocked(loadGraphicsCore).mockClear();
  gallery(false, "images");
  await screen.findByRole("button", { name: "Open First design" });
  expect(loadGraphicsCore).toHaveBeenCalledWith("images");
  expect(studio.props).toBeUndefined();
});

it("confirms the named project, cancels safely, and deletes only the chosen card without opening it", async () => {
  localStorage.setItem(
    "prompt-router.design-recovery:project-0:1",

    "backup-one",
  );

  localStorage.setItem(
    "prompt-router.design-recovery:project-0:2",

    "backup-two",
  );

  localStorage.setItem(
    "prompt-router.design-recovery:project-1:1",

    "keep-backup",
  );

  gallery();

  const remove = await screen.findByRole("button", {
    name: "Delete project First design",
  });

  fireEvent.click(remove);

  const dialog = await screen.findByRole("dialog", {
    name: "Delete “First design”?",
  });

  expect(screen.getByRole("button", { name: "Keep project" })).toHaveFocus();

  expect(call).not.toHaveBeenCalledWith(
    "delete_conversation",

    expect.anything(),
  );

  expect(call).not.toHaveBeenCalledWith(
    "get_design_project",

    expect.anything(),
  );

  fireEvent.click(screen.getByRole("button", { name: "Keep project" }));

  expect(dialog).not.toBeInTheDocument();

  expect(remove).toBeInTheDocument();

  expect(
    localStorage.getItem("prompt-router.design-recovery:project-0:1"),
  ).toBe("backup-one");

  fireEvent.click(remove);

  await screen.findByRole("dialog");

  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));

  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Open First design" }),
    ).not.toBeInTheDocument(),
  );

  expect(call).toHaveBeenCalledWith("delete_conversation", { id: "project-0" });

  expect(
    screen.getByRole("button", { name: "Open Keep this design" }),
  ).toBeInTheDocument();

  expect(
    localStorage.getItem("prompt-router.design-recovery:project-0:1"),
  ).toBeNull();

  expect(
    localStorage.getItem("prompt-router.design-recovery:project-0:2"),
  ).toBeNull();

  expect(
    localStorage.getItem("prompt-router.design-recovery:project-1:1"),
  ).toBe("keep-backup");
});

it("preserves the project and confirmation after a failed delete so it can be retried", async () => {
  const fixture = gallery(true);

  fireEvent.click(
    await screen.findByRole("button", { name: "Delete project First design" }),
  );

  await screen.findByRole("dialog");

  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Disk unavailable",
  );

  expect(
    screen.getByRole("button", { name: "Open First design" }),
  ).toBeInTheDocument();

  fixture.allow();

  fireEvent.click(screen.getByRole("button", { name: "Delete project" }));

  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );

  expect(
    screen.queryByRole("button", { name: "Open First design" }),
  ).not.toBeInTheDocument();
});

it.each([
  ["ui-ux", "UI/UX"],

  ["images", "Images"],
  ["video", "Video"],
])("creates a project with type %s", async (kind, label) => {
  render(() => (
    <Design
      active

      createRequest={0}

      mode="auto"

      setMode={() => {}}

      providers={[]}

      refreshChats={async () => {}}

      refreshProviders={async () => {}}
    />
  ));

  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("list_design_projects"),
  );

  fireEvent.click(screen.getByRole("button", { name: "Create project" }));

  expect(screen.queryByText("Design for")).not.toBeInTheDocument();

  expect(screen.queryByRole("radio")).not.toBeInTheDocument();

  const type = screen.getByRole("combobox", { name: "Project type" });

  expect(type).toHaveValue("ui-ux");

  expect(
    screen.getAllByRole("option").map((option) => option.textContent),
  ).toEqual(["UI/UX", "Images", "Video"]);

  fireEvent.change(type, { target: { value: kind } });

  expect(screen.getByRole("option", { name: label })).toHaveProperty(
    "selected",

    true,
  );

  fireEvent.input(screen.getByLabelText("Project name"), {
    target: { value: "Reading app" },
  });

  fireEvent.submit(screen.getByRole("dialog"));

  await waitFor(() =>
    expect(call).toHaveBeenCalledWith("create_design_project", {
      name: "Reading app",

      description: "",

      kind,
    }),
  );

  expect(
    await screen.findByRole("heading", { name: "Reading app" }),
  ).toBeVisible();

  expect(studio.props.project.kind).toBe(kind);
});

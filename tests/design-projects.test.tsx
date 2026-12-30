import { beforeEach, expect, it, vi } from "vitest";

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";

import { Design } from "../src/ui/design";
import { saveThumbnail } from "../src/ui/design-recovery";

import { call } from "../src/ui/api";
import { loadGraphicsCore } from "@omniwright/image/src/ui/graphics-runtime.ts";

vi.mock("@omniwright/image/src/ui/graphics-runtime.ts", () => ({
  loadGraphicsCore: vi.fn(async () => ({})),
}));

const studio = vi.hoisted(() => ({ props: undefined as any }));

vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = {
      call: vi.fn(),

      errorMessage: (error: unknown) => String(error),
    };
    return { ...api, ownerCall: () => api.call };
  })(),
);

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
      if (command === "chat_draft_read") return null as any;
      if (command === "chat_draft_save") return undefined as any;

      if (command === "create_design_project")
        return {
          ...args,

          id: "design",

          revision: 0,

          document: { version: 1, screens: [] },
        } as any;

      if (command === "save_design_project" && args?.document?.videoDelivery)
        return { ...args, kind: "video", name: "video prepared marker", revision: 1 } as any;

      throw Error(command);
    });
});

it("drops a delayed thumbnail after its owner view closes", async () => {
  const put = vi.fn();
  const transaction = vi.fn(() => ({ objectStore: () => ({ put }) }));
  vi.stubGlobal("indexedDB", {
    open() {
      const request = { result: { transaction }, onsuccess: () => {} };
      queueMicrotask(() => request.onsuccess());
      return request;
    },
  });
  let current = true;
  const editor = {
    engine: "ui-ux",
    api: {
      request: async (command: string) => {
        if (command === "document.inspect")
          return { pages: [{ children: [{ id: 1, width: 10, height: 10 }] }] };
        current = false;
        return { data: "iVBOR" };
      },
    },
  } as Parameters<typeof saveThumbnail>[1];
  try {
    await saveThumbnail("preview", editor, "former-owner", () => current);
    expect(transaction).not.toHaveBeenCalled();
    current = true;
    editor.api.request = vi
      .fn()
      .mockResolvedValueOnce({
        pages: [{ children: [{ id: 1, width: 10, height: 10 }] }],
      })
      .mockResolvedValueOnce({ data: "iVBOR" });
    await saveThumbnail("preview", editor, "former-owner", () => current);
    expect(put).toHaveBeenCalledWith(
      "data:image/png;base64,iVBOR",
      "thumbnail:preview",
    );
  } finally {
    vi.unstubAllGlobals();
  }
});
it.each(["ui-ux", "images", "video"] as const)(
  "prepares a %s brief as an owned saved draft before opening its editor",
  async (kind) => {
    render(() => (
      <Design
        kind={kind}
        active
        createRequest={0}
        mode="auto"
        setMode={() => {}}
        providers={[]}
        storageKey="owner-A"
        refreshChats={async () => {}}
        refreshProviders={async () => {}}
      />
    ));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("list_design_projects"),
    );
    const input = screen.getByLabelText(
      kind === "ui-ux"
        ? "What should people be able to do?"
        : kind === "images"
          ? "What should the image communicate?"
          : "What story should this video tell?",
    );
    await waitFor(() => expect(input).toBeEnabled());
    fireEvent.input(input, { target: { value: `${kind} prepared marker` } });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Prepare / })).toBeEnabled(),
    );
    fireEvent.submit(input.closest("form")!);
    await screen.findByRole("heading", { name: `${kind} prepared marker` });
    const calls = vi.mocked(call).mock.calls;
    expect(
      calls.filter(([name]) => name === "create_design_project"),
    ).toHaveLength(1);
    expect(calls).toContainEqual([
      "chat_draft_save",
      {
        key: "conversation/design",
        text: expect.stringContaining(`${kind} prepared marker`),
      },
    ]);
    expect(calls).toContainEqual([
      "chat_draft_save",
      { key: `new/design/${kind}`, text: "" },
    ]);
    const commands = [
      "list_design_projects", "chat_draft_read", "chat_draft_save", "create_design_project",
    ];
    if (kind === "video") {
      commands.push("save_design_project");
      expect(calls).toContainEqual([
        "save_design_project",
        {
          id: "design",
          revision: 0,
          document: expect.objectContaining({
            videoDelivery: {
              durationSeconds: 15, aspectRatio: "16:9", frameRate: 30,
              audio: "source", captions: "none",
            },
          }),
        },
      ]);
    }
    expect(calls.every(([name]) => commands.includes(name))).toBe(true);
    await waitFor(() => expect(studio.props).toBeDefined());
    expect(studio.props.project.kind).toBe(kind);
    if (kind === "images")
      expect(studio.props.initialImage.settings).toMatchObject({
        width: 1080,
        height: 1080,
      });
  },
);

it("flushes the current design before release and retains cold, busy or failed saves", async () => {
  let check!: () => Promise<boolean>;

  const dirty = vi.fn();

  render(() => (
    <Design
      kind="ui-ux"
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
      kind={kind === "images" ? "images" : "ui-ux"}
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
    "guest:prompt-router.design-recovery:project-0:1",

    "backup-one",
  );

  localStorage.setItem(
    "guest:prompt-router.design-recovery:project-0:2",

    "backup-two",
  );

  localStorage.setItem(
    "guest:prompt-router.design-recovery:project-1:1",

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
    localStorage.getItem("guest:prompt-router.design-recovery:project-0:1"),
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
    localStorage.getItem("guest:prompt-router.design-recovery:project-0:1"),
  ).toBeNull();

  expect(
    localStorage.getItem("guest:prompt-router.design-recovery:project-0:2"),
  ).toBeNull();

  expect(
    localStorage.getItem("guest:prompt-router.design-recovery:project-1:1"),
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
  ["ui-ux", "Create project"],

  ["images", "New canvas"],
  ["video", "New timeline"],
] as const)("creates a project with type %s", async (kind, label) => {
  render(() => (
    <Design
      kind={kind}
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

  const create = screen.getByRole("button", { name: label });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  expect(screen.queryByLabelText("Project type")).toBeNull();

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

it.each([
  ["ui-ux", ["ui-ux", "website", "app"]],
  ["images", ["images", "pixel-graphics", "vector-graphics"]],
  ["video", ["video"]],
] as const)(
  "shows only compatible saved projects on %s",
  async (kind, expected) => {
    const all = [
      "ui-ux",
      "website",
      "app",
      "images",
      "pixel-graphics",
      "vector-graphics",
      "video",
    ];
    vi.mocked(call).mockResolvedValueOnce(
      all.map((name) => ({
        id: name,
        name,
        kind: name,
        description: "",
        updatedAt: new Date().toISOString(),
      })) as any,
    );
    render(() => (
      <Design
        kind={kind}
        active
        createRequest={0}
        mode="auto"
        setMode={() => {}}
        providers={[]}
        refreshChats={async () => {}}
        refreshProviders={async () => {}}
      />
    ));
    const buttons = await screen.findAllByRole("button", { name: /^Open / });
    expect(buttons.map((btn) => btn.getAttribute("aria-label"))).toEqual(
      expected.map((name) => "Open " + name),
    );
    if (kind === "images") {
      fireEvent.click(screen.getByRole("button", { name: /Portrait/ }));
      const dialog = within(screen.getByRole("dialog"));
      expect(dialog.getByLabelText("Width (px)")).toHaveValue(1080);
      expect(dialog.getByLabelText("Height (px)")).toHaveValue(1350);
    }
  },
);

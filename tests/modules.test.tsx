import { beforeEach, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@solidjs/testing-library";
import {
  DesktopPlugins,
  ModuleGate,
  refreshModules,
  type ModuleStatus,
} from "../src/ui/modules";
import { call } from "../src/ui/api";
vi.mock("../src/ui/api", () => ({ call: vi.fn(), errorMessage: String }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  Channel: class {
    onmessage = (_event: unknown) => {};
  },
}));
const rows = (available = false): ModuleStatus[] =>
  ["code", "uiux", "image", "video"].map((id) => ({
    id: id as ModuleStatus["id"],
    version: "0.1.0",
    available,
    installed: available,
    bundled: false,
    bytes: 1000,
    pendingRestart: false,
  }));
beforeEach(() => {
  vi.mocked(call).mockReset();
});
it("keeps missing modules gated until restart and checks unsaved work before restarting", async () => {
  const current = rows(),
    pending = current.map((row) =>
      row.id === "code"
        ? { ...row, installed: true, pendingRestart: true }
        : row,
    );
  vi.mocked(call).mockImplementation(async (command) =>
    command === "desktop_modules" ? (current as never) : (pending as never),
  );
  const beforeRestart = vi.fn(async () => {
      throw Error("Save your project draft first");
    }),
    mount = vi.fn();
  function Code() {
    mount();
    return <div>Native Code workspace</div>;
  }
  render(() => (
    <>
      <DesktopPlugins beforeRestart={beforeRestart} />
      <ModuleGate id="code">
        <Code />
      </ModuleGate>
    </>
  ));
  await screen.findByRole("heading", { name: "Code" });
  expect(mount).not.toHaveBeenCalled();
  const card = screen
    .getByRole("heading", { name: "Code" })
    .closest("article")!;
  fireEvent.click(
    within(card).getByRole("button", { name: "Download and install" }),
  );
  await screen.findByRole("button", { name: "Restart desktop" });
  expect(mount).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Manage plugins" })).toBeVisible();
  expect(call).toHaveBeenCalledWith("module_install", {
    id: "code",
    onProgress: expect.anything(),
  });
  fireEvent.click(screen.getByRole("button", { name: "Restart desktop" }));
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Save your project draft first",
    ),
  );
  expect(call).not.toHaveBeenCalledWith("module_restart");
});
it("retains the active native workspace until a removal is activated by restarting", async () => {
  const current = rows(true),
    pending = current.map((row) =>
      row.id === "image"
        ? { ...row, installed: false, pendingRestart: true }
        : row,
    );
  vi.mocked(call).mockImplementation(async (command) =>
    command === "desktop_modules" ? (current as never) : (pending as never),
  );
  render(() => (
    <>
      <DesktopPlugins />
      <ModuleGate id="image">
        <div>Images canvas</div>
      </ModuleGate>
    </>
  ));
  await screen.findByText("Images canvas");
  const card = screen
    .getByRole("heading", { name: "Images" })
    .closest("article")!;
  fireEvent.click(within(card).getByRole("button", { name: "Remove" }));
  await screen.findByRole("button", { name: "Restart desktop" });
  expect(screen.getByText("Images canvas")).toBeVisible();
  expect(call).toHaveBeenCalledWith("module_remove", { id: "image" });
  expect(call).not.toHaveBeenCalledWith(
    "delete_conversation",
    expect.anything(),
  );
});
it("leaves modules unavailable when a download fails integrity verification", async () => {
  vi.mocked(call).mockImplementation(async (command) => {
    if (command === "desktop_modules") return rows() as never;
    throw Error(
      command +
        ": Module archive fingerprint does not match this desktop release.",
    );
  });
  await refreshModules();
  render(() => <DesktopPlugins />);
  await screen.findByRole("heading", { name: "Code" });
  fireEvent.click(
    screen.getAllByRole("button", { name: "Download and install" })[0]!,
  );
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("fingerprint"),
  );
  expect(screen.queryByRole("button", { name: "Restart desktop" })).toBeNull();
  expect(
    screen.getAllByRole("button", { name: "Download and install" }),
  ).toHaveLength(4);
});

it("filters editor cards independently of local extensions", async () => {
  vi.mocked(call).mockResolvedValue(rows() as never);
  render(() => <DesktopPlugins />);
  await screen.findByRole("heading", { name: "Code" });
  fireEvent.input(screen.getByRole("searchbox"), { target: { value: "uiux" } });
  expect(screen.queryByRole("heading", { name: "Code" })).toBeNull();
  expect(screen.getByRole("heading", { name: "UI/UX" })).toBeTruthy();
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: "installed" },
  });
  expect(screen.getByText("No matching editors.")).toBeTruthy();
  expect(screen.getByText("Local extensions")).toBeTruthy();
});
it("updates only the approved release digest and permits return to the base plugin", async () => {
  const current = rows(true);
  current[0].baseline = "0.0.9";
  const next = {
    id: "code",
    version: "0.1.1",
    bytes: 128,
    sha256: "f".repeat(64),
  };
  vi.mocked(call).mockImplementation(
    async (command) => (command === "module_check" ? next : current) as never,
  );
  render(() => <DesktopPlugins />);
  const card = (await screen.findByRole("heading", { name: "Code" })).closest(
    "article",
  )!;
  fireEvent.click(within(card).getByText("Check for updates"));
  const approve = await within(card).findByText("Install 0.1.1");
  expect(call).not.toHaveBeenCalledWith("module_install", expect.anything());
  fireEvent.click(approve);
  await waitFor(() =>
    expect(call).toHaveBeenCalledWith(
      "module_install",
      expect.objectContaining({ id: "code", updateHash: next.sha256 }),
    ),
  );
  await waitFor(() =>
    expect(within(card).getByText("Restore 0.0.9")).not.toBeDisabled(),
  );
  fireEvent.click(within(card).getByText("Restore 0.0.9"));
  expect(call).toHaveBeenCalledWith("module_rollback", { id: "code" });
});

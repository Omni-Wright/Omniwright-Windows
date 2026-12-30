import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@solidjs/testing-library";
import { Data } from "../src/ui/memory-data";
const mock = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../src/ui/api.ts", () =>
  (() => {
    const api = { call: mock.call, errorMessage: String };
    return { ...api, ownerCall: () => api.call };
  })(),
);
const inventory = vi.hoisted(() => vi.fn());
vi.mock("../src/ui/editor-inventory", () => ({ recordEditorInventory: inventory }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each(["match", "changed"])(
  "binds import and export controls to the displayed destination (%s)",
  async (session) => {
    mock.call.mockReset().mockImplementation(async (name) => {
      if (name === "data_info")
        return {
          path: "profile.db",
          bytes: 500,
          member: true,
          ownerGeneration: "A",
        };
      if (name === "auth_status")
        return {
          email: "member@example.org",
          generation: session === "match" ? "A" : "B",
        };
      if (name === "choose_legacy")
        return {
          ticket: "review",
          source: "previous.db",
          fingerprint: "digest",
          warnings: [],
          conversations: 2,
          messages: 4,
          executionLogs: 0,
        };
      if (name !== "cancel_import") throw Error(name);
    });
    render(() => (
      <Data
        settings={null}
        selected={null}
        onSettings={() => {}}
        onImported={vi.fn()}
      />
    ));
    const choose = screen.getByRole("button", {
      name: "Choose backup or legacy database",
    });
    if (session === "changed") {
      await screen.findByText(/destination account could not be confirmed/);
      expect(choose).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Export database backup" }),
      ).toBeDisabled();
      expect(screen.queryByText("member@example.org")).toBeNull();
    } else {
      await waitFor(() => expect(choose).toBeEnabled());
      fireEvent.click(choose);
      fireEvent.click(
        await screen.findByRole("button", { name: "Cancel import" }),
      );
      await screen.findByText(/Import cancelled/);
      expect(mock.call).toHaveBeenCalledWith("cancel_import", {
        ticket: "review",
      });
      expect(screen.queryByText("previous.db")).toBeNull();
      expect(choose).toBeEnabled();
    }
    expect(
      mock.call.mock.calls.some(([command]) => command === "import_legacy"),
    ).toBe(false);
  },
);

it("previews replacement, protects unsaved work and reloads only after a confirmed restore succeeds", async () => {
  mock.call.mockReset();
  const beforeRestore = vi
    .fn()
    .mockRejectedValueOnce(Error("Save your edits first"));
  const onRestored = vi.fn(),
    onImported = vi.fn(),
    onRestoreState = vi.fn();
  let complete!: (value: any) => void;
  const pending = new Promise((resolve) => {
    complete = resolve;
  });
  mock.call.mockImplementation(async (name) => {
    if (name === "data_info")
      return {
        path: "current.db",
        bytes: 1024,
        member: true,
        ownerGeneration: "A",
      };
    if (name === "auth_status")
      return { email: "member@example.org", generation: "A" };
    if (name === "choose_legacy")
      return {
        restore: true,
        ticket: "backup-ticket",
        fingerprint: "fingerprint",
        source: "backup.db",
        conversations: 2,
        messages: 4,
        executionLogs: 1,
        alreadyImported: false,
        warnings: [
          "Restoring replaces all chats, designs, memories and settings. A backup of the current database is saved first.",
        ],
      };
    if (name === "import_legacy") return pending;
    throw Error(name);
  });
  render(() => (
    <Data
      settings={null}
      selected={null}
      onSettings={() => {}}
      onImported={onImported}
      beforeRestore={beforeRestore}
      onRestored={onRestored}
      onRestoreState={onRestoreState}
    />
  ));
  await screen.findByText("member@example.org");
  fireEvent.click(
    screen.getByRole("button", { name: "Choose backup or legacy database" }),
  );
  await screen.findByText("Review backup restoration");
  expect(screen.getByText(/Destination account/)).toHaveTextContent(
    "member@example.org",
  );
  expect(screen.getByText(/Restoring replaces all/)).toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(mock.call).not.toHaveBeenCalledWith(
    "import_legacy",
    expect.anything(),
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Replace data & restore backup" }),
  );
  await screen.findByText(/Save your edits first/);
  expect(mock.call).not.toHaveBeenCalledWith(
    "import_legacy",
    expect.anything(),
  );
  beforeRestore.mockResolvedValue(undefined);
  const editorInventorySha256 = "a".repeat(64);
  vi.stubGlobal("indexedDB", {});
  inventory.mockResolvedValue({ inventorySha256: editorInventorySha256 });
  fireEvent.click(
    screen.getByRole("button", { name: "Replace data & restore backup" }),
  );
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("import_legacy", {
      ticket: "backup-ticket",
      fingerprint: "fingerprint",
      preferences: true,
      approved: true,
      editorInventorySha256,
    }),
  );
  expect(inventory).toHaveBeenCalledWith(mock.call, "backup-ticket", "fingerprint");
  expect(onRestoreState).toHaveBeenCalledWith(true);
  expect(onRestored).not.toHaveBeenCalled();
  complete({
    importedConversations: 2,
    importedMessages: 4,
    importedLogs: 1,
    skipped: 0,
    sourceBackup: "source-copy.db",
    destinationBackup: "before-restore.db",
    warnings: [],
  });
  await waitFor(() => expect(onRestored).toHaveBeenCalledOnce());
  expect(onImported).not.toHaveBeenCalled();
  expect(onRestoreState).toHaveBeenLastCalledWith(false);
});

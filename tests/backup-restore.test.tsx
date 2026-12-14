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
vi.mock("../src/ui/api.ts", () => ({ call: mock.call, errorMessage: String }));
afterEach(cleanup);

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
    if (name === "data_info") return { path: "current.db", bytes: 1024 };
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
  fireEvent.click(
    screen.getByRole("button", { name: "Choose backup or legacy database" }),
  );
  await screen.findByText("Review backup restoration");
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
  fireEvent.click(
    screen.getByRole("button", { name: "Replace data & restore backup" }),
  );
  await waitFor(() =>
    expect(mock.call).toHaveBeenCalledWith("import_legacy", {
      ticket: "backup-ticket",
      fingerprint: "fingerprint",
      preferences: true,
      approved: true,
    }),
  );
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

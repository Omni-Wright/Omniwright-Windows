import { expect, it, vi } from "vitest";
import { draftWriter, flushTextDrafts } from "../src/ui/draft-queue";
it("serializes writes and keeps the latest unsent text for each conversation", async () => {
  let finish!: () => void;
  const sink = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<void>((done) => {
          finish = done;
        }),
    )
    .mockResolvedValue(undefined);
  const writer = draftWriter(sink, vi.fn());
  try {
    writer.write("new/home", "one");
    writer.write("new/home", "two");
    writer.write("new/home", "three");
    writer.write("conversation/A", "follow-up");
    expect(sink).toHaveBeenCalledTimes(1);
    finish();
    await flushTextDrafts();
    expect(sink.mock.calls).toEqual([
      ["new/home", "one"],
      ["new/home", "three"],
      ["conversation/A", "follow-up"],
    ]);
  } finally {
    writer.dispose();
  }
});
it("blocks an account transition on failed draft saving and retries the preserved text", async () => {
  const sink = vi
    .fn()
    .mockRejectedValueOnce(Error("Storage unavailable"))
    .mockResolvedValue(undefined);
  const report = vi.fn();
  const writer = draftWriter(sink, report);
  try {
    writer.write("new/home", "Keep me");
    await expect(writer.flush()).rejects.toThrow("Storage unavailable");
    await expect(flushTextDrafts()).resolves.toBeUndefined();
    expect(sink).toHaveBeenCalledTimes(2);
    expect(sink).toHaveBeenLastCalledWith("new/home", "Keep me");
    expect(report).toHaveBeenLastCalledWith(null);
  } finally {
    writer.dispose();
  }
});
it("discards queued writes from a disposed owner view", async () => {
  let finish!: () => void;
  const sink = vi.fn(
    () =>
      new Promise<void>((done) => {
        finish = done;
      }),
  );
  const writer = draftWriter(sink, vi.fn());
  writer.write("new/home", "A current write");
  writer.write("new/home", "A late write");
  writer.dispose();
  finish();
  await flushTextDrafts();
  expect(sink).toHaveBeenCalledTimes(1);
});

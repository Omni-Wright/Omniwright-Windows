import { expect, it, vi } from "vitest";
import {
  sharePng,
  videoPng,
  videoChoices,
  verifyPng,
} from "../src/ui/shared-png";
import type { call } from "../src/ui/api";
import type { StudioBridge } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";
import type { DesignProject } from "@omniwright/uiux/src/ui/design-document.ts";
const bytes = (width: number, height: number) => {
  const data = new Uint8Array(33);
  data.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const header = new DataView(data.buffer);
  header.setUint32(16, width);
  header.setUint32(20, height);
  return data;
};
it("rejects invalid or oversized images before decoding", async () => {
  await expect(verifyPng(new Uint8Array(100))).rejects.toThrow("PNG");
  await expect(verifyPng(new Uint8Array(16 * 1024 * 1024 + 1))).rejects.toThrow(
    "16 MB",
  );
  for (const row of [bytes(0, 2), bytes(1, 8193), bytes(8192, 8192)]) {
    await expect(verifyPng(row)).rejects.toThrow("megapixels");
  }
});
it("denies a guest and a changed owner before reading any source or stored PNG", async () => {
  const auth = vi.fn(async () => ({ storageKey: "B" }));
  const invoke = auth as unknown as typeof call;
  await expect(videoChoices(invoke, "guest")).rejects.toThrow("account");
  expect(auth).not.toHaveBeenCalled();
  await expect(videoPng(invoke, "A", {} as never)).rejects.toThrow("account");
  expect(auth.mock.calls).toEqual([["auth_status"]]);
});
it("invalidates a grant after restoring even the identical project revision", async () => {
  const auth = vi.fn(async (name: string) =>
    name === "auth_status" ? { storageKey: "A" } : { member: true, restoreId: "new" },
  );
  for (const restoreId of [undefined, null, "previous"]) {
    const ref = {
      id: crypto.randomUUID(), project: "fixture", revision: 1, source: "images",
      type: "image/png", use: "video.import", digest: "a".repeat(64),
      sourceDigest: "b".repeat(64), width: 1, height: 1, bytes: 100, restoreId,
    };
    await expect(videoPng(auth as unknown as typeof call, "A", ref as never)).rejects.toThrow("Share the saved PNG");
    expect(auth.mock.calls.at(-1)).toEqual(["data_info"]);
  }
});
it("requires a saved Images revision and checks the returned format before sharing", async () => {
  const invoke = (async () => ({ storageKey: "A" })) as unknown as typeof call;
  const request = vi.fn(async () => ({ mime: "image/jpeg", data: "not-png" }));
  const status = vi.fn(async () => ({ dirty: true, pending: false }));
  const studio = {
    engine: "images",
    status,
    api: { request },
  } as unknown as StudioBridge;
  const share = () => sharePng(invoke, "A", {} as DesignProject, studio);
  await expect(share()).rejects.toThrow("Save the image");
  status.mockResolvedValue({ dirty: false, pending: true });
  await expect(share()).rejects.toThrow("Save the image");
  expect(request).not.toHaveBeenCalled();
  status.mockResolvedValue({ dirty: false, pending: false });
  await expect(share()).rejects.toThrow("PNG");
  expect(request).toHaveBeenCalledWith("studio.export", { format: "png" });
  await expect(sharePng(invoke, "A", {} as DesignProject, studio, new File(["bad"], "bad.jpg", {type:"image/jpeg"}))).rejects.toThrow("original PNG");
  expect(request).toHaveBeenCalledTimes(1);
});

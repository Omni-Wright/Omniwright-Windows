import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { createSignal } from "solid-js";
import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library";
import {
  TransferInbox,
  LanSharing,
  encodeShare,
  shareHash,
  validShareName,
  type ShareOffer,
  type TransferMessage,
  type ShareContext,
} from "../src/ui/lan-sharing";
import { call } from "../src/ui/api";
vi.mock("../src/ui/api", () => ({ call: vi.fn(), errorMessage: String }));
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.mocked(call).mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
async function item(
  text = "A shared brief",
  kind: ShareOffer["kind"] = "file",
) {
  const bytes = new TextEncoder().encode(text);
  return {
    data: encodeShare(bytes),
    offer: {
      type: "offer",
      id: crypto.randomUUID(),
      name: "brief.txt",
      kind,
      bytes: bytes.length,
      sha256: await shareHash(bytes),
    } as ShareOffer,
  };
}
it("requires acceptance and exact peer, order, size and SHA-256 before returning bytes", async () => {
  const { data, offer } = await item();
  const inbox = new TransferInbox();
  const chunk = { type: "data", id: offer.id, index: 0, data } as const;
  expect(() => inbox.add("ada", chunk)).toThrow("No accepted");
  inbox.accept("ada", offer);
  expect(() => inbox.add("mo", chunk)).toThrow("No accepted");
  expect(() => inbox.add("ada", { ...chunk, index: 1 })).toThrow("order");
  inbox.add("ada", chunk);
  expect(await inbox.finish("ada", offer.id)).toEqual({ data, offer });
  inbox.accept("ada", { ...offer, sha256: "0".repeat(64) });
  inbox.add("ada", chunk);
  await expect(inbox.finish("ada", offer.id)).rejects.toThrow("fingerprint");
  inbox.cancel();
  inbox.accept("ada", { ...offer, bytes: offer.bytes + 1 });
  inbox.add("ada", chunk);
  await expect(inbox.finish("ada", offer.id)).rejects.toThrow("size");
  inbox.cancel();
  inbox.accept("ada", offer);
  inbox.cancel();
  expect(() => inbox.add("ada", chunk)).toThrow("No accepted");
  for (const name of [
    "../a.pdf",
    "a\\b.pdf",
    "C:a.pdf",
    ".env",
    "bad\u202ea.pdf",
  ])
    expect(validShareName(name)).toBe(false);
  expect(() => inbox.accept("ada", { ...offer, bytes: 16_000_001 })).toThrow(
    "metadata",
  );
  const mismatch = await item('{"kind":"design","version":1}', "chat");
  inbox.accept("ada", mismatch.offer);
  inbox.add("ada", {
    type: "data",
    id: mismatch.offer.id,
    index: 0,
    data: mismatch.data,
  });
  await expect(inbox.finish("ada", mismatch.offer.id)).rejects.toThrow(
    "type does not match",
  );
});
it("offers metadata first and sends only to the chosen private peer after acceptance", async () => {
  const { data } = await item("Saved conversation", "chat");
  vi.mocked(call).mockResolvedValue({
    name: "Omniwright-chat.json",
    kind: "chat",
    data,
    summary: "One completed message",
  } as never);
  const send = vi.fn(async (_peer: string, _message: TransferMessage) => {});
  let receive!: (peer: string, message: TransferMessage) => void;
  const [context, setContext] = createSignal<ShareContext>({
    owner: "one",
    workspace: "chat",
    label: "conversation",
  });
  render(() => (
    <LanSharing
      peer={{ id: "ada", name: "Ada" }}
      peers={[
        { id: "ada", name: "Ada" },
        { id: "mo", name: "Mo" },
      ]}
      context={context()}
      epoch={0}
      busy={false}
      send={send}
      register={(handler) => {
        receive = handler;
      }}
      imported={() => {}}
    />
  ));
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare saved conversation" }),
  );
  await screen.findByText("One completed message");
  fireEvent.click(screen.getByRole("button", { name: "Offer to Ada" }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const offer = send.mock.calls[0]![1] as unknown as ShareOffer;
  expect(offer.type).toBe("offer");
  expect(offer).not.toHaveProperty("data");
  setContext({ owner: "two", workspace: "design", label: "design snapshot" });
  receive("mo", { type: "accept", id: offer.id });
  expect(send).toHaveBeenCalledTimes(1);
  receive("ada", { type: "accept", id: offer.id });
  await waitFor(() =>
    expect(
      send.mock.calls.some(
        (args) => (args[1] as TransferMessage).type === "complete",
      ),
    ).toBe(true),
  );
  expect(send.mock.calls.every((args) => args[0] === "ada")).toBe(true);
  expect(
    send.mock.calls.some(
      (args) => (args[1] as TransferMessage).type === "data",
    ),
  ).toBe(true);
});
it("keeps received items out of storage until verification and an explicit save or import", async () => {
  const { data, offer } = await item('{"kind":"design","version":1}', "design");
  const send = vi.fn(async (_peer: string, _message: TransferMessage) => {}),
    imported = vi.fn();
  let receive!: (peer: string, message: TransferMessage) => void;
  render(() => (
    <LanSharing
      peers={[{ id: "ada", name: "Ada" }]}
      epoch={0}
      busy={false}
      send={send}
      register={(handler) => {
        receive = handler;
      }}
      imported={imported}
    />
  ));
  receive("ada", offer);
  receive("ada", { type: "data", id: offer.id, index: 0, data });
  expect(call).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Accept item" }));
  await waitFor(() =>
    expect(send).toHaveBeenCalledWith("ada", { type: "accept", id: offer.id }),
  );
  receive("ada", { type: "data", id: offer.id, index: 0, data });
  receive("ada", { type: "complete", id: offer.id });
  await screen.findByText("Verified: brief.txt");
  expect(call).not.toHaveBeenCalled();
  vi.mocked(call).mockResolvedValue({
    id: "new-workspace",
    workspace: "design",
  } as never);
  fireEvent.click(
    screen.getByRole("button", { name: "Import as new workspace" }),
  );
  await waitFor(() =>
    expect(imported).toHaveBeenCalledWith("new-workspace", "design"),
  );
  expect(call).toHaveBeenCalledWith("lan_import_snapshot", { data });
  expect(
    vi.mocked(call).mock.calls.some((args) => args[0] === "lan_save_file"),
  ).toBe(false);
});
it("discards partial transfers on disconnect and never turns a mismatched item into a save action", async () => {
  const { data, offer } = await item();
  let receive!: (peer: string, message: TransferMessage) => void;
  const [peers, setPeers] = createSignal([{ id: "ada", name: "Ada" }]);
  render(() => (
    <LanSharing
      peers={peers()}
      epoch={0}
      busy={false}
      send={async () => {}}
      register={(handler) => {
        receive = handler;
      }}
      imported={() => {}}
    />
  ));
  receive("ada", offer);
  fireEvent.click(screen.getByRole("button", { name: "Accept item" }));
  receive("ada", { type: "data", id: offer.id, index: 0, data });
  setPeers([]);
  expect(screen.getByRole("alert")).toHaveTextContent("disconnected");
  receive("ada", { type: "complete", id: offer.id });
  expect(screen.queryByRole("button", { name: "Save a copy" })).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

it("verifies an item at the 16 MB limit across all ordered chunks", async () => {
  const bytes = new Uint8Array(16_000_000);
  for (let index = 0; index < bytes.length; index++) bytes[index] = index % 251;
  const data = encodeShare(bytes),
    inbox = new TransferInbox();
  const offer: ShareOffer = {
    type: "offer",
    id: crypto.randomUUID(),
    name: "large.pdf",
    kind: "file",
    bytes: bytes.length,
    sha256: await shareHash(bytes),
  };
  inbox.accept("ada", offer);
  for (let offset = 0, index = 0; offset < data.length; offset += 8192, index++)
    inbox.add("ada", {
      type: "data",
      id: offer.id,
      index,
      data: data.slice(offset, offset + 8192),
    });
  expect((await inbox.finish("ada", offer.id)).data).toBe(data);
}, 15_000);

it("does not complete a send cancelled during its final chunk delay", async () => {
  const { data } = await item();
  vi.mocked(call).mockResolvedValue({
    name: "brief.txt",
    kind: "file",
    data,
    summary: "Selected brief",
  } as never);
  const send = vi.fn(async (_peer: string, _message: TransferMessage) => {});
  let receive!: (peer: string, message: TransferMessage) => void;
  render(() => (
    <LanSharing
      peer={{ id: "ada", name: "Ada" }}
      peers={[{ id: "ada", name: "Ada" }]}
      context={{ owner: "one", workspace: "chat", label: "conversation" }}
      epoch={0}
      busy={false}
      send={send}
      register={(handler) => {
        receive = handler;
      }}
      imported={() => {}}
    />
  ));
  fireEvent.click(
    screen.getByRole("button", { name: "Prepare saved conversation" }),
  );
  await screen.findByText("Selected brief");
  fireEvent.click(screen.getByRole("button", { name: "Offer to Ada" }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const offer = send.mock.calls[0]![1];
  vi.useFakeTimers();
  receive("ada", { type: "accept", id: offer.id });
  await Promise.resolve();
  expect(send.mock.calls.some(([, message]) => message.type === "data")).toBe(
    true,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel transfer" }));
  await vi.advanceTimersByTimeAsync(100);
  expect(
    send.mock.calls.some(([, message]) => message.type === "complete"),
  ).toBe(false);
  expect(
    screen.queryByText(
      "Shared item sent. The recipient verifies it before saving or importing.",
    ),
  ).toBeNull();
});

it("does not let a cancelled send failure clear a newer outgoing offer", async () => {
  const { data } = await item();
  vi.mocked(call).mockResolvedValue({
    name: "brief.txt",
    kind: "file",
    data,
    summary: "Selected brief",
  } as never);
  let rejectChunk!: (reason: Error) => void;
  const chunk = new Promise<void>((_resolve, reject) => {
    rejectChunk = reject;
  });
  const send = vi.fn(async (_peer: string, message: TransferMessage) => {
    if (message.type === "data") await chunk;
  });
  let receive!: (peer: string, message: TransferMessage) => void;
  render(() => (
    <LanSharing
      peer={{ id: "ada", name: "Ada" }}
      peers={[{ id: "ada", name: "Ada" }]}
      context={{ owner: "one", workspace: "chat", label: "conversation" }}
      epoch={0}
      busy={false}
      send={send}
      register={(handler) => {
        receive = handler;
      }}
      imported={() => {}}
    />
  ));
  async function offer() {
    fireEvent.click(
      screen.getByRole("button", { name: "Prepare saved conversation" }),
    );
    await screen.findByText("Selected brief");
    fireEvent.click(screen.getByRole("button", { name: "Offer to Ada" }));
    await waitFor(() =>
      expect(screen.queryByText("Selected brief")).toBeNull(),
    );
  }
  await offer();
  const first = send.mock.calls[0]![1];
  receive("ada", { type: "accept", id: first.id });
  fireEvent.click(screen.getByRole("button", { name: "Cancel transfer" }));
  await offer();
  rejectChunk(Error("Old send failed"));
  await Promise.resolve();
  await Promise.resolve();
  expect(screen.getByRole("button", { name: "Cancel transfer" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    send.mock.calls.filter(([, message]) => message.type === "offer"),
  ).toHaveLength(2);
});

it("keeps a newer receipt when an older cancelled acceptance fails", async () => {
  const first = await item("First"),
    second = await item("Second");
  let rejectAccept!: (reason: Error) => void;
  const accepted = new Promise<void>((_resolve, reject) => {
    rejectAccept = reject;
  });
  const send = vi.fn(async (_peer: string, message: TransferMessage) => {
    if (message.type === "accept" && message.id === first.offer.id)
      await accepted;
  });
  let receive!: (peer: string, message: TransferMessage) => void;
  render(() => (
    <LanSharing
      peers={[{ id: "ada", name: "Ada" }]}
      epoch={0}
      busy={false}
      send={send}
      register={(handler) => {
        receive = handler;
      }}
      imported={() => {}}
    />
  ));
  receive("ada", first.offer);
  fireEvent.click(screen.getByRole("button", { name: "Accept item" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel receipt" }));
  receive("ada", second.offer);
  fireEvent.click(screen.getByRole("button", { name: "Accept item" }));
  rejectAccept(Error("Old acceptance failed"));
  await Promise.resolve();
  await Promise.resolve();
  expect(screen.getByRole("button", { name: "Cancel receipt" })).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
  receive("ada", {
    type: "data",
    id: second.offer.id,
    index: 0,
    data: second.data,
  });
  receive("ada", { type: "complete", id: second.offer.id });
  await screen.findByText("Verified: brief.txt");
});

it("discards a stalled receipt after 90 seconds without saving partial data", async () => {
  const { offer } = await item();
  let receive!: (peer: string, message: TransferMessage) => void;
  const send = vi.fn(async (_peer: string, _message: TransferMessage) => {});
  vi.useFakeTimers();
  render(() => (
    <LanSharing
      peers={[{ id: "ada", name: "Ada" }]}
      epoch={0}
      busy={false}
      send={send}
      register={(handler) => {
        receive = handler;
      }}
      imported={() => {}}
    />
  ));
  receive("ada", offer);
  fireEvent.click(screen.getByRole("button", { name: "Accept item" }));
  await Promise.resolve();
  await vi.advanceTimersByTimeAsync(95_000);
  expect(screen.getByRole("alert")).toHaveTextContent("timed out");
  expect(send).toHaveBeenCalledWith("ada", { type: "cancel", id: offer.id });
  expect(screen.queryByRole("button", { name: "Cancel receipt" })).toBeNull();
  expect(call).not.toHaveBeenCalled();
});

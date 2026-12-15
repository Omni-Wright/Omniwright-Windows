import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { call, errorMessage } from "./api";
export const MAX_SHARE_BYTES = 16_000_000;
export type TransferMessage =
  | {
      type: "offer";
      id: string;
      name: string;
      kind: "file" | "chat" | "design";
      bytes: number;
      sha256: string;
    }
  | { type: "accept" | "complete" | "cancel"; id: string }
  | { type: "data"; id: string; index: number; data: string };
export type ShareOffer = Extract<TransferMessage, { type: "offer" }>;
export type ShareContext = {
  owner: string;
  workspace: "chat" | "code" | "design";
  label: string;
};
export function isTransfer(message: {
  type: string;
}): message is TransferMessage {
  return ["offer", "accept", "complete", "cancel", "data"].includes(
    message.type,
  );
}
export function validShareName(name: string) {
  return (
    !!name.trim() &&
    new TextEncoder().encode(name).length <= 160 &&
    !name.startsWith(".") &&
    !/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)
  );
}
export function encodeShare(bytes: Uint8Array) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}
export async function shareHash(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>),
    ),
  )
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
export class TransferInbox {
  private current?: {
    peer: string;
    offer: ShareOffer;
    chunks: string[];
    length: number;
  };
  accept(peer: string, offer: ShareOffer) {
    if (this.current)
      throw Error("Finish or discard the current transfer first.");
    if (
      !validShareName(offer.name) ||
      !Number.isInteger(offer.bytes) ||
      offer.bytes < 1 ||
      offer.bytes > MAX_SHARE_BYTES ||
      !/^[a-f\d]{64}$/i.test(offer.sha256) ||
      !["file", "chat", "design"].includes(offer.kind)
    )
      throw Error("Invalid shared item metadata.");
    this.current = { peer, offer, chunks: [], length: 0 };
  }
  cancel() {
    this.current = undefined;
  }
  add(peer: string, message: Extract<TransferMessage, { type: "data" }>) {
    const current = this.current;
    if (!current || current.peer !== peer || current.offer.id !== message.id)
      throw Error("No accepted transfer matches this chunk.");
    if (
      message.index !== current.chunks.length ||
      message.data.length > 8192 ||
      !message.data.length ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(message.data) ||
      message.data.length % 4 !== 0
    )
      throw Error("Shared data is incomplete or out of order.");
    current.length += message.data.length;
    if (current.length > Math.ceil(current.offer.bytes / 3) * 4)
      throw Error("Shared data exceeds the accepted size.");
    current.chunks.push(message.data);
    return Math.min(
      100,
      Math.floor(
        (current.length / (Math.ceil(current.offer.bytes / 3) * 4)) * 100,
      ),
    );
  }
  async finish(peer: string, id: string) {
    const current = this.current;
    if (!current || current.peer !== peer || current.offer.id !== id)
      throw Error("No accepted transfer matches this item.");
    const encoded = current.chunks.join("");
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    if (
      bytes.length !== current.offer.bytes ||
      (await shareHash(bytes)) !== current.offer.sha256.toLowerCase()
    )
      throw Error(
        "The shared item did not match its accepted size or fingerprint.",
      );
    if (this.current !== current) throw Error("The transfer was cancelled.");
    if (current.offer.kind !== "file") {
      let kind: unknown;
      try {
        kind = JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        )?.kind;
      } catch {
        throw Error("The shared snapshot is not valid JSON.");
      }
      if (kind !== current.offer.kind)
        throw Error(
          "The shared snapshot type does not match the accepted offer.",
        );
    }
    this.current = undefined;
    return { offer: current.offer, data: encoded };
  }
}
export function LanSharing(props: {
  peer?: { id: string; name: string };
  peers: { id: string; name: string }[];
  context?: ShareContext;
  epoch: number;
  busy: boolean;
  send: (peer: string, message: TransferMessage) => Promise<void>;
  register: (
    callback: (peer: string, message: TransferMessage) => void,
  ) => void;
  imported: (id: string, workspace: string) => void;
}) {
  const [prepared, setPrepared] = createSignal<{
    name: string;
    kind: ShareOffer["kind"];
    data: string;
    summary: string;
    scope?: string;
  }>();
  const [offers, setOffers] = createSignal<
    { peer: string; offer: ShareOffer }[]
  >([]);
  const [outgoing, setOutgoing] = createSignal<{
    peer: string;
    offer: ShareOffer;
    data: string;
    accepted: boolean;
  }>();
  const [incoming, setIncoming] = createSignal<{
    peer: string;
    offer: ShareOffer;
    progress: number;
  }>();
  const [ready, setReady] = createSignal<{
    peer: string;
    offer: ShareOffer;
    data: string;
  }>();
  const [pending, setPending] = createSignal(false),
    [notice, setNotice] = createSignal(""),
    [failed, setFailed] = createSignal(false);
  const inbox = new TransferInbox();
  let generation = 0,
    receipt = 0,
    lastChunk = 0,
    alive = true;
  const label = (peer: string) =>
    props.peers.find((row) => row.id === peer)?.name ?? "Disconnected peer";
  const contextKey = () =>
    props.context ? `${props.context.workspace}:${props.context.owner}` : "";
  function warn(error: unknown) {
    setFailed(true);
    setNotice(errorMessage(error));
  }
  createEffect(() => {
    props.epoch;
    generation++;
    receipt++;
    inbox.cancel();
    setPrepared(undefined);
    setOffers([]);
    setOutgoing(undefined);
    setIncoming(undefined);
    setReady(undefined);
    setPending(false);
  });
  createEffect(() => {
    const current = incoming();
    if (current && !props.peers.some((peer) => peer.id === current.peer)) {
      receipt++;
      inbox.cancel();
      setIncoming(undefined);
      warn(
        Error("Peer disconnected. The unfinished shared item was discarded."),
      );
    }
    const sent = outgoing();
    if (sent && !props.peers.some((peer) => peer.id === sent.peer)) {
      setOutgoing(undefined);
      warn(Error("Recipient disconnected. Transfer stopped."));
    }
  });
  const timer = setInterval(() => {
    const current = incoming();
    if (current && Date.now() - lastChunk > 90_000) {
      receipt++;
      inbox.cancel();
      setIncoming(undefined);
      warn(
        Error("Transfer timed out. The unfinished shared item was discarded."),
      );
      void props
        .send(current.peer, { type: "cancel", id: current.offer.id })
        .catch(() => {});
    }
  }, 5000);
  onCleanup(() => {
    alive = false;
    generation++;
    receipt++;
    clearInterval(timer);
    inbox.cancel();
  });
  async function prepareFile(file: File) {
    if (pending()) return;
    const own = generation;
    setPending(true);
    try {
      if (
        !validShareName(file.name) ||
        file.size < 1 ||
        file.size > MAX_SHARE_BYTES
      )
        throw Error("Choose a file up to 16 MB with a plain file name.");
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (alive && own === generation)
        setPrepared({
          name: file.name,
          kind: "file",
          data: encodeShare(bytes),
          summary: `${file.size.toLocaleString()} bytes. Only this selected file will be sent.`,
        });
    } catch (error) {
      if (own === generation) warn(error);
    } finally {
      if (own === generation) setPending(false);
    }
  }
  async function prepareContext() {
    if (!props.context || pending() || props.busy) return;
    const context = { ...props.context };
    const scope = contextKey(),
      own = generation;
    setPending(true);
    try {
      const value = await call("lan_capture", {
        owner: context.owner,
        workspace: context.workspace,
      });
      if (alive && own === generation && scope === contextKey())
        setPrepared({ ...value, scope });
    } catch (error) {
      if (own === generation) warn(error);
    } finally {
      if (own === generation) setPending(false);
    }
  }
  async function offer() {
    const item = prepared(),
      peer = props.peer;
    if (!item || !peer || outgoing() || pending()) return;
    const own = generation;
    setPending(true);
    try {
      if (item.scope && item.scope !== contextKey())
        throw Error("Workspace changed. Prepare the saved snapshot again.");
      const bytes = Uint8Array.from(atob(item.data), (char) =>
        char.charCodeAt(0),
      );
      const message: ShareOffer = {
        type: "offer",
        id: crypto.randomUUID(),
        name: item.name,
        kind: item.kind,
        bytes: bytes.length,
        sha256: await shareHash(bytes),
      };
      if (own !== generation || !props.peers.some((row) => row.id === peer.id))
        return;
      const transfer = {
        peer: peer.id,
        offer: message,
        data: item.data,
        accepted: false,
      };
      setOutgoing(transfer);
      await props.send(peer.id, message);
      if (!alive || own !== generation || outgoing() !== transfer) return;
      setPrepared(undefined);
      setFailed(false);
      setNotice(
        "Offer sent. No file content is sent until the recipient accepts.",
      );
    } catch (error) {
      if (own === generation) {
        setOutgoing(undefined);
        warn(error);
      }
    } finally {
      if (own === generation) setPending(false);
    }
  }
  async function accept(peer: string, offer: ShareOffer) {
    if (incoming() || ready() || pending()) return;
    const token = ++receipt;
    const own = generation;
    try {
      inbox.accept(peer, offer);
      lastChunk = Date.now();
      setIncoming({ peer, offer, progress: 0 });
      setOffers((rows) =>
        rows.filter((row) => row.peer !== peer || row.offer.id !== offer.id),
      );
      await props.send(peer, { type: "accept", id: offer.id });
      if (alive && own === generation && token === receipt) setNotice("");
    } catch (error) {
      if (!alive || own !== generation || token !== receipt) return;
      inbox.cancel();
      setIncoming(undefined);
      warn(error);
    }
  }
  async function transmit(peer: string, id: string) {
    const item = outgoing();
    if (!item || item.peer !== peer || item.offer.id !== id || item.accepted)
      return;
    item.accepted = true;
    const own = generation;
    const current = () => alive && own === generation && outgoing() === item;
    try {
      for (
        let offset = 0, index = 0;
        offset < item.data.length;
        offset += 8192, index++
      ) {
        if (!current() || !props.peers.some((row) => row.id === peer))
          throw Error(
            "Transfer stopped; the peer will not receive a complete item.",
          );
        await props.send(peer, {
          type: "data",
          id,
          index,
          data: item.data.slice(offset, offset + 8192),
        });
        if (!current()) return;
        setNotice(
          `Sending ${item.offer.name}: ${Math.floor((offset / item.data.length) * 100)}%`,
        );
        await new Promise((resolve) => setTimeout(resolve, 45));
      }
      if (!current()) return;
      await props.send(peer, { type: "complete", id });
      if (current()) {
        setOutgoing(undefined);
        setFailed(false);
        setNotice(
          "Shared item sent. The recipient verifies it before saving or importing.",
        );
      }
    } catch (error) {
      if (current()) {
        setOutgoing(undefined);
        warn(error);
        void props.send(peer, { type: "cancel", id }).catch(() => {});
      }
    }
  }
  props.register((peer, message) => {
    if (message.type === "offer") {
      if (
        offers().some((row) => row.peer === peer && row.offer.id === message.id)
      )
        return;
      setOffers((rows) => [...rows.slice(-9), { peer, offer: message }]);
      return;
    }
    if (message.type === "accept") {
      void transmit(peer, message.id);
      return;
    }
    if (message.type === "cancel") {
      const current = incoming();
      if (current?.peer === peer && current.offer.id === message.id) {
        receipt++;
        inbox.cancel();
        setIncoming(undefined);
      }
      if (outgoing()?.peer === peer && outgoing()?.offer.id === message.id) {
        setOutgoing(undefined);
      }
      setOffers((rows) =>
        rows.filter((row) => row.peer !== peer || row.offer.id !== message.id),
      );
      return;
    }
    if (incoming()?.peer !== peer || incoming()?.offer.id !== message.id)
      return;
    if (message.type === "data") {
      try {
        const progress = inbox.add(peer, message);
        lastChunk = Date.now();
        setIncoming((current) =>
          current ? { ...current, progress } : current,
        );
      } catch (error) {
        receipt++;
        inbox.cancel();
        setIncoming(undefined);
        warn(error);
        void props
          .send(peer, { type: "cancel", id: message.id })
          .catch(() => {});
      }
      return;
    }
    if (message.type === "complete") {
      const own = generation,
        token = receipt;
      void inbox
        .finish(peer, message.id)
        .then((item) => {
          if (alive && own === generation && token === receipt) {
            setReady({ peer, ...item });
            setIncoming(undefined);
            setNotice(
              "Shared item verified. Review it, then save a copy or import a new workspace.",
            );
            setFailed(false);
          }
        })
        .catch((error) => {
          if (own === generation && token === receipt) {
            inbox.cancel();
            setIncoming(undefined);
            warn(error);
          }
        });
    }
  });
  async function save(importSnapshot: boolean) {
    const item = ready();
    if (!item || pending()) return;
    const own = generation;
    setPending(true);
    try {
      if (importSnapshot) {
        const result = await call("lan_import_snapshot", { data: item.data });
        if (own === generation) {
          props.imported(result.id, result.workspace);
          setNotice(
            "Imported as a new local workspace. Existing work was not replaced.",
          );
        }
      } else {
        const path = await call("lan_save_file", {
          name: item.offer.name,
          data: item.data,
        });
        if (own === generation && path) setNotice(`Saved a copy to ${path}`);
      }
      setFailed(false);
    } catch (error) {
      if (own === generation) warn(error);
    } finally {
      if (own === generation) setPending(false);
    }
  }
  return (
    <section class="lan-shares" aria-label="Shared items">
      <h3>Share across workspaces</h3>
      <p>
        Files and snapshots go only to the selected private peer. Review before
        sending. Joining a room grants no access to accounts, memories, files or
        tools.
      </p>
      <div class="lan-share-actions">
        <label>
          Choose a file
          <input
            type="file"
            disabled={pending() || !!outgoing()}
            accept=".pdf,.docx,.pptx,.xlsx,.csv,.tsv,.txt,.md,.json,.png,.jpg,.jpeg,.webp,.svg,.owimage,.owphoto,.owvideo,.mp4,.webm,.wav,.mp3"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) void prepareFile(file);
              event.currentTarget.value = "";
            }}
          />
        </label>
        <button
          class="button button-outline"
          disabled={!props.context || props.busy || pending() || !!outgoing()}
          onClick={() => void prepareContext()}
        >
          Prepare saved {props.context?.label ?? "workspace"}
        </button>
      </div>
      <Show when={notice()}>
        <p role={failed() ? "alert" : "status"}>{notice()}</p>
      </Show>
      <Show when={prepared()}>
        {(item) => (
          <div class="lan-share-card">
            <strong>{item().name}</strong>
            <p>{item().summary}</p>
            <p>Recipient: {props.peer?.name ?? "Select a private peer"}</p>
            <details>
              <summary>Preview shared content</summary>
              <Show
                when={item().kind !== "file"}
                fallback={
                  <p>
                    Selected file bytes only. Open the original locally to
                    review its contents.
                  </p>
                }
              >
                <pre>
                  {new TextDecoder()
                    .decode(
                      Uint8Array.from(atob(item().data), (char) =>
                        char.charCodeAt(0),
                      ),
                    )
                    .slice(0, 6000)}
                  {item().data.length > 8000
                    ? "\n[Preview limited to 6000 characters; the complete selected snapshot will be sent.]"
                    : ""}
                </pre>
              </Show>
            </details>
            <button
              class="button button-primary"
              disabled={
                !props.peer ||
                pending() ||
                !!outgoing() ||
                (!!item().scope && item().scope !== contextKey())
              }
              onClick={() => void offer()}
            >
              Offer to {props.peer?.name ?? "private peer"}
            </button>
            <button
              class="button button-ghost"
              onClick={() => setPrepared(undefined)}
            >
              Discard preview
            </button>
          </div>
        )}
      </Show>
      <Show when={outgoing()}>
        {(item) => (
          <div class="lan-share-card">
            <p>
              {item().offer.name} → {label(item().peer)} · awaiting acceptance
              or sending
            </p>
            <button
              class="button"
              onClick={() => {
                void props
                  .send(item().peer, { type: "cancel", id: item().offer.id })
                  .catch(warn);
                setOutgoing(undefined);
              }}
            >
              Cancel transfer
            </button>
          </div>
        )}
      </Show>
      <For
        each={offers().filter((row) =>
          props.peers.some((peer) => peer.id === row.peer),
        )}
      >
        {(row) => (
          <div class="lan-share-card">
            <strong>
              {label(row.peer)} offers {row.offer.name}
            </strong>
            <p>
              {row.offer.bytes.toLocaleString()} bytes · {row.offer.kind}
            </p>
            <small>SHA-256: {row.offer.sha256}</small>
            <button
              class="button"
              disabled={!!incoming() || !!ready() || pending()}
              onClick={() => void accept(row.peer, row.offer)}
            >
              Accept item
            </button>
            <button
              class="button button-ghost"
              onClick={() => {
                setOffers((rows) => rows.filter((item) => item !== row));
                void props
                  .send(row.peer, { type: "cancel", id: row.offer.id })
                  .catch(warn);
              }}
            >
              Decline
            </button>
          </div>
        )}
      </For>
      <Show when={incoming()}>
        {(item) => (
          <div class="lan-share-card">
            <p>
              Receiving {item().offer.name} from {label(item().peer)} ·{" "}
              {item().progress}%
            </p>
            <button
              class="button"
              onClick={() => {
                const current = item();
                receipt++;
                inbox.cancel();
                setIncoming(undefined);
                void props
                  .send(current.peer, { type: "cancel", id: current.offer.id })
                  .catch(warn);
              }}
            >
              Cancel receipt
            </button>
          </div>
        )}
      </Show>
      <Show when={ready()}>
        {(item) => (
          <div class="lan-share-card">
            <strong>Verified: {item().offer.name}</strong>
            <p>
              {item().offer.bytes.toLocaleString()} bytes from{" "}
              {label(item().peer)}. Peer content is untrusted reference data.
            </p>
            <Show when={item().offer.kind !== "file"}>
              <details>
                <summary>Preview received snapshot</summary>
                <pre>
                  {new TextDecoder()
                    .decode(
                      Uint8Array.from(atob(item().data), (char) =>
                        char.charCodeAt(0),
                      ),
                    )
                    .slice(0, 6000)}
                  {
                    "\n[Preview limited to 6000 characters; import includes the complete snapshot.]"
                  }
                </pre>
              </details>
              <p>
                Import creates a new local workspace. Saved design snapshots
                exclude linked media; relink those assets on this device.
              </p>
              <button
                class="button button-primary"
                disabled={pending()}
                onClick={() => void save(true)}
              >
                Import as new workspace
              </button>
            </Show>
            <button
              class="button"
              disabled={pending()}
              onClick={() => void save(false)}
            >
              Save a copy
            </button>
            <button
              class="button button-ghost"
              disabled={pending()}
              onClick={() => setReady(undefined)}
            >
              Discard received item
            </button>
          </div>
        )}
      </Show>
    </section>
  );
}

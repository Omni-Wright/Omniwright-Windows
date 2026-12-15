import { createSignal, createEffect, For, Show, onCleanup } from "solid-js";
import { Channel } from "@tauri-apps/api/core";
import { call, errorMessage } from "./api";
import "@omniwright/code/src/ui/code-lan.css";
import "../lan.css";
import {
  LanSharing,
  isTransfer,
  type TransferMessage,
  type ShareContext,
} from "./lan-sharing";
import {
  LanReview,
  checkExcerpt,
  type Review,
  type ShareProject,
} from "@omniwright/code/src/ui/code-lan-review.tsx";

export type LanMessage =
  | Review
  | TransferMessage
  | {
      type: "chat";
      id: string;
      text: string;
      direct: boolean;
      via: string | null;
    }
  | { type: "receipt"; id: string }
  | { type: "roster"; names: string[] };
export type LanEvent =
  | { kind: "invite"; invitation: string }
  | { kind: "verify"; name: string; code: string }
  | { kind: "connected" }
  | { kind: "received"; message: LanMessage }
  | { kind: "closed"; reason: string };
type Peer = {
  id: string;
  name: string;
  state: "waiting" | "verify" | "approved" | "connected";
  code?: string;
};
type Entry = {
  author: string;
  text: string;
  direct: boolean;
  id?: string;
  pending?: string[];
  interrupted?: boolean;
};

export function LanRoom(props: {
  active: boolean;
  project?: ShareProject;
  busy: boolean;
  changed: () => void;
  back: () => void;
  status: (online: number, unread: number) => void;
  context?: ShareContext;
  imported?: (id: string, workspace: string) => void;
}) {
  const [epoch, setEpoch] = createSignal(0);
  let transfer: ((peer: string, message: TransferMessage) => void) | undefined;
  const [name, rename] = createSignal(""),
    [role, setRole] = createSignal<"host" | "guest">();
  const [ip, setIp] = createSignal(""),
    [addresses, setAddresses] = createSignal<string[]>([]);
  const [invitation, setInvitation] = createSignal(""),
    [ticket, setTicket] = createSignal("");
  const [peers, setPeers] = createSignal<Peer[]>([]),
    [recipient, select] = createSignal("");
  const [history, log] = createSignal<Entry[]>([]),
    [text, edit] = createSignal("");
  const [error, fail] = createSignal(""),
    [unread, count] = createSignal(0);
  const [copied, mark] = createSignal(false);
  const [roster, setRoster] = createSignal<string[]>([]);
  const seen = new Set<string>();
  const [reviews, setReviews] = createSignal<
    { peer: string; message: Review }[]
  >([]);
  const selectedPeer = () => online().find((p) => p.id === recipient());
  function announce() {
    const others = online();
    if (role() !== "host" || !others.length) return;
    const names = [name(), ...others.map((p) => p.name)];
    for (const to of others)
      void transmit(to, { type: "roster", names }).catch(warn);
  }
  const online = () => peers().filter((p) => p.state === "connected");
  const pending = () => peers().some((p) => p.state !== "connected");
  const warn = (e: unknown) => fail(errorMessage(e));
  let alive = true,
    list: HTMLDivElement | undefined;
  async function refresh() {
    try {
      const ips = await call("lan_interfaces");
      if (!alive) return;
      setAddresses(ips);
      if (!ips.includes(ip())) setIp(ips[0] ?? "");
    } catch (e) {
      warn(e);
    }
  }
  createEffect(() => {
    if (props.active) {
      count(0);
      void refresh();
    }
  });
  createEffect(() => props.status(online().length, unread()));
  function entry(
    author: string,
    text: string,
    direct = false,
    id?: string,
    pending?: string[],
  ) {
    log((rows) => [...rows.slice(-199), { author, text, direct, id, pending }]);
    if (!props.active) count((n) => n + 1);
    queueMicrotask(() => {
      if (list) list.scrollTop = list.scrollHeight;
    });
  }
  function remove(id: string) {
    const peer = peers().find((p) => p.id === id);
    if (!peer) return;
    if (peer.state === "waiting") setInvitation("");
    setPeers((all) => all.filter((p) => p.id !== id));
    setReviews((rows) => rows.filter((row) => row.peer !== id));
    if (recipient() === id) {
      select("gone");
      fail("Recipient left. Choose a recipient before sending.");
    }
    if (peer.state === "connected") {
      setRoster([]);
      log((rows) =>
        rows.map((row) =>
          row.pending?.includes(id) ? { ...row, interrupted: true } : row,
        ),
      );
      entry("Room", peer.name + " left.");
      announce();
    }
  }
  function close(id: string) {
    remove(id);
    void call("lan_action", { id, action: { op: "close" } }).catch(warn);
  }
  function end() {
    setEpoch((n) => n + 1);
    setRole(undefined);
    for (const p of peers()) close(p.id);
    seen.clear();
    setRoster([]);
    setTicket("");
    setInvitation("");
    log([]);
    edit("");
    select("");
    fail("");
    count(0);
  }
  onCleanup(() => {
    alive = false;
    end();
  });
  function transmit(peer: Peer, message: LanMessage) {
    return call("lan_action", { id: peer.id, action: { op: "send", message } });
  }
  function handle(id: string, e: LanEvent) {
    if (!alive) return;
    const peer = peers().find((p) => p.id === id);
    if (!peer) return;
    const update = (patch: Partial<Peer>) =>
      setPeers((rows) =>
        rows.map((p) => (p.id === id ? { ...p, ...patch } : p)),
      );
    switch (e.kind) {
      case "invite":
        setInvitation(e.invitation);
        mark(false);
        break;
      case "verify":
        setInvitation("");
        if (
          [name(), ...peers().map((p) => p.name)].some(
            (n) => n.toLowerCase() === e.name.toLowerCase(),
          )
        ) {
          close(id);
          fail("Choose a different display name for each participant.");
          return;
        }
        update({ state: "verify", name: e.name, code: e.code });
        break;
      case "connected":
        update({ state: "connected", code: undefined });
        entry("Room", peer.name + " joined.");
        announce();
        break;
      case "received": {
        if (peer.state !== "connected") return;
        const m = e.message;
        if (m.type === "roster") {
          if (role() === "guest") setRoster(m.names);
          return;
        }
        if (m.type === "receipt") {
          log((rows) =>
            rows.map((row) =>
              row.id === m.id && row.pending?.includes(id)
                ? { ...row, pending: row.pending.filter((key) => key !== id) }
                : row,
            ),
          );
          return;
        }
        if (isTransfer(m)) {
          transfer?.(id, m);
          if (m.type === "offer" && !props.active) count((n) => n + 1);
          return;
        }
        if (m.type === "review") {
          try {
            checkExcerpt(m.label);
            checkExcerpt(m.text);
          } catch {
            fail(
              "Blocked a source review containing sensitive text or hidden controls.",
            );
            return;
          }
        }
        void transmit(peer, { type: "receipt", id: m.id }).catch(warn);
        const token = id + ":" + m.id;
        if (seen.has(token)) return;
        seen.add(token);
        if (seen.size > 400) seen.delete(seen.values().next().value!);
        if (m.type === "review") {
          setReviews((rows) => [...rows.slice(-19), { peer: id, message: m }]);
          entry(
            peer.name,
            (m.reply ? "Suggested replacement · " : "Shared source · ") +
              m.label +
              ". Select this private recipient to review.",
            true,
          );
          return;
        }
        entry(
          m.via ? m.via + " via " + peer.name : peer.name,
          m.text,
          m.direct,
        );
        if (role() === "host" && !m.direct) {
          for (const to of online())
            if (to.id !== id)
              void transmit(to, {
                ...m,
                id: crypto.randomUUID(),
                via: peer.name,
              }).catch(warn);
        }
        break;
      }
      case "closed":
        remove(id);
        if (peers().length === 0 && !history().length) setRole(undefined);
        fail(e.reason);
        break;
    }
  }
  async function start(host: boolean) {
    if (pending()) return;
    fail("");
    const id = crypto.randomUUID();
    const channel = new Channel<LanEvent>();
    channel.onmessage = (e) => handle(id, e);
    rename(name().trim());
    setRole(host ? "host" : "guest");
    setPeers((all) => [...all, { id, name: "", state: "waiting" }]);
    try {
      await call("lan_open", {
        id,
        name: name(),
        start: host
          ? { op: "invite", ip: ip() }
          : { op: "join", invitation: ticket().trim() },
        onEvent: channel,
      });
      setTicket("");
      if (!alive || !peers().some((p) => p.id === id))
        await call("lan_action", { id, action: { op: "close" } });
    } catch (e) {
      remove(id);
      if (!peers().length) setRole(undefined);
      warn(e);
    }
  }
  async function approve(peer: Peer) {
    setPeers((all) =>
      all.map((p) => (p.id === peer.id ? { ...p, state: "approved" } : p)),
    );
    try {
      await call("lan_action", { id: peer.id, action: { op: "approve" } });
    } catch (e) {
      close(peer.id);
      warn(e);
    }
  }
  const receivers = () =>
    online().filter((p) => !recipient() || p.id === recipient());
  const [sending, lock] = createSignal(false);
  async function send() {
    const body = text().trim(),
      targets = receivers(),
      direct = !!recipient();
    if (sending() || !body || !targets.length) return;
    if (new TextEncoder().encode(body).length > 4096) {
      fail("Message exceeds 4096 bytes.");
      return;
    }
    lock(true);
    fail("");
    try {
      const id = crypto.randomUUID();
      entry(
        direct ? "You → " + targets[0].name : "You",
        body,
        direct,
        id,
        targets.map((t) => t.id),
      );
      const results = await Promise.allSettled(
        targets.map((p) =>
          transmit(p, { type: "chat", id, text: body, direct, via: null }),
        ),
      );
      if (!alive || !targets.some((t) => peers().some((p) => p.id === t.id)))
        return;
      const sent = results.filter((r) => r.status === "fulfilled").length;
      if (sent) {
        if (text().trim() === body) edit("");
      }
      if (sent !== targets.length) {
        log((rows) =>
          rows.map((row) =>
            row.id === id ? { ...row, interrupted: true } : row,
          ),
        );
        fail(
          "Only " +
            sent +
            " of " +
            targets.length +
            " messages were queued. Check your connections.",
        );
      }
    } finally {
      lock(false);
    }
  }
  return (
    <section
      class="task-stage lan-room"
      hidden={!props.active}
      aria-label="Local collaboration"
    >
      <header class="code-review-heading">
        <button class="button button-ghost" onClick={props.back}>
          Back to workspace
        </button>
        <strong>Local collaboration</strong>
        <Show when={role()}>
          <button class="button" onClick={end}>
            {role() === "host" ? "End room" : "Leave room"}
          </button>
        </Show>
      </header>
      <div class="code-tools-panel lan-panel">
        <p>
          Collaborate across Chat, Code and every Design editor on your local
          network. Share selected messages, files or saved snapshots. This room
          stays connected when you switch workspaces.
        </p>
        <Show when={error()}>
          <p role="alert">{error()}</p>
        </Show>
        <div class="code-tools-toolbar">
          <label>
            Your display name{" "}
            <input
              value={name()}
              maxLength={32}
              disabled={!!role()}
              onInput={(e) => rename(e.currentTarget.value)}
            />
          </label>
          <Show when={role() !== "guest"}>
            <label>
              Network{" "}
              <select
                value={ip()}
                disabled={pending()}
                onChange={(e) => setIp(e.currentTarget.value)}
              >
                <For each={addresses()}>
                  {(addr) => (
                    <option value={addr} selected={addr === ip()}>
                      {addr === "127.0.0.1" ? "This PC (test)" : addr}
                    </option>
                  )}
                </For>
              </select>
            </label>
            <button
              class="button"
              disabled={pending()}
              onClick={() => void refresh()}
            >
              Refresh networks
            </button>
            <button
              class="button button-primary"
              disabled={
                !ip() || !name().trim() || pending() || peers().length >= 9
              }
              onClick={() => void start(true)}
            >
              {role() ? "Invite another" : "Start room"}
            </button>
            <Show when={!addresses().length}>
              <small>Connect to a private IPv4 network to host.</small>
            </Show>
          </Show>
        </div>
        <Show when={!role()}>
          <div class="code-tools-toolbar">
            <label>
              Invitation{" "}
              <input
                placeholder="Paste a private invitation"
                value={ticket()}
                maxLength={128}
                onInput={(e) => setTicket(e.currentTarget.value)}
              />
            </label>
            <button
              class="button"
              disabled={!name().trim() || !ticket().trim()}
              onClick={() => void start(false)}
            >
              Join room
            </button>
          </div>
        </Show>
        <Show when={invitation()}>
          <div class="code-tools-toolbar">
            <label>
              Single-use invitation{" "}
              <input
                readonly
                value={invitation()}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <button
              class="button"
              onClick={() =>
                void call("copy_text", { text: invitation() })
                  .then(() => mark(true))
                  .catch(warn)
              }
            >
              {copied() ? "Copied" : "Copy invitation"}
            </button>
            <small>
              Share privately with one person. Expires in two minutes. Clear
              your clipboard after use.
            </small>
          </div>
        </Show>
        <For each={peers()}>
          {(p) => (
            <div class="code-tools-toolbar">
              <strong>{p.name || "Waiting for a peer…"}</strong>
              <Show when={p.code}>
                <span>
                  Compare on both screens <b>{p.code}</b>
                </span>
              </Show>
              <Show when={p.state === "verify"}>
                <button
                  class="button button-primary"
                  onClick={() => void approve(p)}
                >
                  Codes match
                </button>
              </Show>
              <Show when={p.state === "approved"}>
                Waiting for confirmation…
              </Show>
              <Show when={p.state === "connected"}>
                <span role="status">Connected</span>
              </Show>
              <button
                class="button"
                onClick={() => {
                  if (role() === "guest") end();
                  else close(p.id);
                }}
              >
                {p.state === "connected"
                  ? role() === "guest"
                    ? "Disconnect"
                    : "Remove peer"
                  : "Cancel pairing"}
              </button>
            </div>
          )}
        </For>
        <Show when={role()}>
          <Show when={roster().length}>
            <p aria-label="Room participants">
              In this room · {roster().join(", ")}
            </p>
          </Show>
          <div
            class="lan-messages"
            role="log"
            aria-label="Room history"
            ref={list}
          >
            <For each={history()}>
              {(m) => (
                <div>
                  <strong>
                    {m.author}
                    {m.direct ? " · Private" : ""}
                  </strong>
                  <p>{m.text}</p>
                  <Show when={m.pending}>
                    <small>
                      {m.interrupted
                        ? "Delivery unconfirmed"
                        : m.pending?.length
                          ? "Sending…"
                          : role() === "guest" && !m.direct
                            ? "Received by host"
                            : "Delivered"}
                    </small>
                  </Show>
                </div>
              )}
            </For>
          </div>
          <small>
            Room messages pass through the host to connected participants.
            Select a private recipient for files, snapshots and source review.
            Private messages go only to the selected direct peer. History stays
            in this window until you leave. The latest 200 entries are retained.
          </small>
          <LanSharing
            peer={selectedPeer()}
            peers={online()}
            context={props.context}
            epoch={epoch()}
            busy={props.busy}
            register={(callback) => {
              transfer = callback;
            }}
            imported={(id, workspace) => props.imported?.(id, workspace)}
            send={async (id, message) => {
              const peer = online().find((row) => row.id === id);
              if (!peer) throw Error("Recipient left.");
              await transmit(peer, message);
            }}
          />
          <Show when={selectedPeer()} keyed>
            {(peer) => (
              <LanReview
                peer={peer.id}
                name={peer.name}
                busy={props.busy}
                project={props.project}
                changed={props.changed}
                incoming={reviews()
                  .filter((r) => r.peer === peer.id)
                  .map((r) => r.message)}
                send={async (message) => {
                  if (selectedPeer()?.id !== peer.id)
                    throw Error("Recipient left.");
                  await transmit(peer, message);
                  if (selectedPeer()?.id === peer.id)
                    entry(
                      "You → " + peer.name,
                      (message.reply
                        ? "Suggested replacement · "
                        : "Shared source · ") + message.label,
                      true,
                    );
                }}
              />
            )}
          </Show>
          <div class="code-tools-toolbar">
            <select
              aria-label="Recipient"
              onChange={(e) => select(e.currentTarget.value)}
              value={recipient()}
            >
              <option value="">Everyone</option>
              <Show when={recipient() === "gone"}>
                <option value="gone" selected disabled>
                  Recipient left
                </option>
              </Show>
              <For each={online()}>
                {(p) => <option value={p.id}>Private · {p.name}</option>}
              </For>
            </select>
            <textarea
              aria-label="Local message"
              placeholder="Write a message or paste a snippet"
              maxLength={4096}
              rows={2}
              value={text()}
              onInput={(e) => edit(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <button
              class="button button-primary"
              disabled={sending() || !text().trim() || !receivers().length}
              onClick={() => void send()}
            >
              Send locally
            </button>
          </div>
        </Show>
      </div>
    </section>
  );
}

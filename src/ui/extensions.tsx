import { createSignal, For, onCleanup, Show } from "solid-js";
import {
  commandPermissions,
  describeActions,
  digest,
  type Hardware,
  inspect,
  type Extension,
} from "../../sdk/runtime.mjs";
import { ownerCall, call, errorMessage } from "./api";
import { Channel } from "@tauri-apps/api/core";
import type { ActionDescriptor, ActionRequest } from "./agent-types";

import { verifyRelease } from "../../sdk/trust.mjs";

type Proof = { source: string; receipt: unknown };
async function verifyPublisher(
  pack: Extension,
  proof: Proof | undefined,
  request = call,
) {
  if (!proof) return;
  if (JSON.stringify(JSON.parse(proof.source)) !== JSON.stringify(pack))
    throw Error("Saved package differs from its publisher receipt.");
  const policy = await request("publisher_policy");
  await verifyRelease(
    new TextEncoder().encode(proof.source),
    proof.receipt,
    policy,
  );
}

type Grants = Extension["manifest"]["permissions"];
type Release = {
  pack: Extension;
  proof?: Proof;
  state: string;
  revoked?: Grants;
};
type Installed = Release & { enabled: boolean; previous?: Release };
type ExtensionMessage = { ticket: string; request: ActionRequest | null };

function startWorker(
  row: Installed,
  command: string,
  text: string,
  hardware: Hardware | undefined,
  approved: Grants,
  complete: (result: { text: string; state?: string }) => void,
  fail: (error: Error) => void,
) {
  const permissions = commandPermissions(row.pack.manifest, command, approved);
  const worker = new Worker(new URL("./extension-worker.ts", import.meta.url), {
    type: "module",
  });
  let pending = true;
  const cancel = () => {
    if (!pending) return;
    pending = false;
    clearTimeout(timeout);
    worker.terminate();
  };
  const timeout = setTimeout(() => {
    cancel();
    fail(Error("Extension timed out."));
  }, 5000);
  worker.onerror = () => {
    if (!pending) return;
    cancel();
    fail(Error("Extension failed to load."));
  };
  worker.onmessage = ({ data }) => {
    if (!pending) return;
    cancel();
    if (data.error) fail(Error(data.error));
    else complete(data.result);
  };
  try {
    worker.postMessage({
      pack: row.pack,
      command,
      text,
      hardware,
      state: permissions.includes("storage.local") ? row.state : "",
      approved,
    });
  } catch (error) {
    cancel();
    throw error;
  }
  return cancel;
}

function grants(row: Installed) {
  return row.pack.manifest.permissions.filter((p) => !row.revoked?.includes(p));
}

export function connectExtensions(owner: string) {
  const call = ownerCall();
  const key = "omniwright.extensions.v1:" + owner;
  const channel = new Channel<ExtensionMessage>();
  // Discovery must not expose a stable hash of short, private extension values.
  const sessionNonce = crypto.randomUUID();
  const running = new Set<() => void>();
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    for (const cancel of running) cancel();
  });

  async function handle(request: ActionRequest | null) {
    const snapshot = localStorage.getItem(key);
    const current = () => !disposed && localStorage.getItem(key) === snapshot;
    const rows: Installed[] = JSON.parse(snapshot ?? "[]");
    const available: ActionDescriptor[] = [];
    for (const row of rows) {
      if (!row.enabled || !row.proof) continue;
      const manifest = row.pack.manifest;
      if (
        request &&
        !request.actionId.startsWith("extension." + manifest.id + ".")
      )
        continue;
      const actions = describeActions(manifest).filter(
        (action) =>
          action.sideEffects === "none" &&
          action.requiredGrants.every(
            (grant) => !row.revoked?.includes(grant as Grants[number]),
          ),
      );
      if (!actions.length) continue;
      try {
        await verifyPublisher(row.pack, row.proof, call);
      } catch {
        if (request) throw Error("denied");
        continue;
      }
      if (!current()) throw Error("denied");
      const approved = grants(row);
      for (const action of actions) {
        const command = action.id.split(".").at(-1)!;
        const permissions = commandPermissions(manifest, command, approved);
        const revision = await digest(
          new TextEncoder().encode(
            JSON.stringify({
              sessionNonce,
              source: row.proof.source,
              permissions,
              state: permissions.includes("storage.local")
                ? row.state
                : undefined,
            }),
          ),
        );
        if (!request) {
          const schema = action.inputSchema as {
            required: string[];
            properties: Record<string, unknown>;
          };
          schema.required.push("revision");
          schema.properties.revision = { const: revision };
          schema.properties.text = { type: "string", maxLength: 4096 };
          action.requiredGrants.push("task_review");
          available.push(action);
          continue;
        }
        if (
          request.actionId !== action.id ||
          request.pluginVersion !== action.pluginVersion ||
          request.input.revision !== revision ||
          typeof request.input.text !== "string"
        )
          continue;
        const hardware = permissions.includes("hardware.read")
          ? await call("plugin_hardware")
          : undefined;
        if (!current()) throw Error("denied");
        let cancel: (() => void) | undefined;
        const text = request.input.text;
        try {
          const output = await new Promise<{ text: string; state?: string }>(
            (resolve, reject) => {
              const stop = startWorker(
                row,
                command,
                text,
                hardware,
                approved,
                resolve,
                reject,
              );
              cancel = () => {
                stop();
                reject(Error("denied"));
              };
              running.add(cancel);
            },
          );
          if (!current() || output.state !== undefined) throw Error("denied");
          return { text: output.text };
        } finally {
          if (cancel) running.delete(cancel);
        }
      }
    }
    if (request || !current()) throw Error("denied");
    return available;
  }
  channel.onmessage = async ({ ticket, request }) => {
    if (disposed) return;
    const response = await handle(request).then(
      (result) => ({ result }),
      (error) => ({
        error: error.message === "Extension timed out." ? "timeout" : "denied",
      }),
    );
    if (!disposed)
      await call("agent_extension_reply", { ticket, ...response }).catch(
        () => {},
      );
  };
  void call("agent_extension_connect", { channel }).catch(() => {});
}

function newer(next: string, current: string) {
  const parts = current.split(".").map(Number);
  for (const [i, n] of next.split(".").map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i];
  }
  return false;
}
export function Extensions(props: { owner: string }) {
  return (
    <Show when={props.owner} keyed>
      {(owner) => <OwnerExtensions owner={owner} />}
    </Show>
  );
}
function OwnerExtensions(props: { owner: string }) {
  const call = ownerCall();
  const key = "omniwright.extensions.v1:" + props.owner;
  const [rows, setRows] = createSignal<Installed[]>([]);
  const [candidate, review] = createSignal<Extension>();
  const [proof, setProof] = createSignal<Proof>();
  const current = () =>
    rows().find((row) => row.pack.manifest.id === candidate()?.manifest.id);
  let scan = 0;
  const [text, setText] = createSignal("");
  const [output, report] = createSignal("");
  const [running, setRunning] = createSignal(false);
  let worker: ReturnType<typeof startWorker> | undefined;
  let damaged = false;
  let snapshot: string | null = null;
  function currentStorage() {
    try {
      if (localStorage.getItem(key) === snapshot) return true;
    } catch {
      // Preserve the existing records if access to storage changed.
    }
    damaged = true;
    report("Extension access changed. Reopen this page before continuing.");
    return false;
  }
  try {
    snapshot = localStorage.getItem(key);
    const restored = JSON.parse(snapshot ?? "[]");
    if (
      !Array.isArray(restored) ||
      restored.some((r) => !Array.isArray(r?.pack?.manifest?.commands))
    )
      throw Error();
    setRows(restored);
  } catch {
    damaged = true;
    report(
      "Extension storage is unreadable. Installation is paused to preserve the existing data.",
    );
  }
  function save(next: Installed[]) {
    if (damaged || !currentStorage()) return false;
    try {
      const serialized = JSON.stringify(next);
      localStorage.setItem(key, serialized);
      snapshot = serialized;
      setRows(next);
      return true;
    } catch {
      report("Unable to save extension data. Check the available storage.");
      return false;
    }
  }
  async function preview(files: File[]) {
    const ticket = ++scan;
    review(undefined);
    setProof(undefined);
    if (!files.length) return;
    try {
      const file = files.find((f) => !f.name || f.name.endsWith(".owplugin"));
      const sidecar = files.find(
        (f) => f.name === file?.name + ".release.json",
      );
      if (!file || files.length !== (sidecar ? 2 : 1))
        throw Error(
          "Choose one .owplugin with its matching .release.json receipt.",
        );
      if (sidecar && sidecar.size > 8192)
        throw Error("Publisher receipt exceeds 8 KiB.");
      if (file.size > 1500000) throw Error("Package exceeds 1.5 MB");
      const source = await file.text();
      const pack: Extension = JSON.parse(source);
      await inspect(pack);
      const evidence = sidecar
        ? { source, receipt: JSON.parse(await sidecar.text()) }
        : undefined;
      await verifyPublisher(pack, evidence);
      if (ticket !== scan) return;
      const installed = rows().find(
        (row) => row.pack.manifest.id === pack.manifest.id,
      );
      if (
        installed &&
        !newer(pack.manifest.version, installed.pack.manifest.version)
      )
        throw Error(
          "Choose a newer version or roll back to the saved package.",
        );
      if (installed?.proof && !evidence)
        throw Error("A verified extension requires a verified update.");
      setProof(evidence);
      review(pack);
      report("");
    } catch (error) {
      if (ticket === scan) report(errorMessage(error));
    }
  }
  function replace(row: Installed, next: Release) {
    const previous = {
      pack: row.pack,
      proof: row.proof,
      state: row.state,
      revoked: row.revoked,
    };
    if (
      save(
        rows().map((r) =>
          r === row ? { ...next, enabled: r.enabled, previous } : r,
        ),
      )
    ) {
      review(undefined);
      report("Saved version " + next.pack.manifest.version + ".");
    }
  }
  async function rollback(row: Installed) {
    if (!row.previous || running()) return;
    const old = row.previous;
    const ticket = ++generation;
    setRunning(true);
    try {
      await inspect(old.pack);
      if (ticket !== generation) return;
      await verifyPublisher(old.pack, old.proof);
      if (ticket !== generation) return;
      if (old.pack.manifest.id !== row.pack.manifest.id)
        throw Error("Saved extension identity mismatch.");
      replace(row, old);
    } catch (error) {
      if (ticket === generation) report(errorMessage(error));
    } finally {
      if (ticket === generation) setRunning(false);
    }
  }
  let generation = 0;
  function stop() {
    generation++;
    worker?.();
    worker = undefined;
    setRunning(false);
  }
  onCleanup(() => {
    scan++;
    stop();
  });
  async function run(row: Installed, command: string) {
    if (!row.enabled || running() || damaged || !currentStorage()) return;
    const ticket = ++generation;
    const input = text();
    report("");
    setRunning(true);
    try {
      if (row.proof) await verifyPublisher(row.pack, row.proof);
      if (ticket !== generation || !currentStorage()) {
        if (ticket === generation) stop();
        return;
      }
      const approved = grants(row);
      const permissions = commandPermissions(
        row.pack.manifest,
        command,
        approved,
      );
      const hardware = permissions.includes("hardware.read")
        ? await call("plugin_hardware")
        : undefined;
      if (ticket !== generation || !currentStorage()) {
        if (ticket === generation) stop();
        return;
      }
      worker = startWorker(
        row,
        command,
        input,
        hardware,
        approved,
        (result) => {
          if (ticket !== generation) return;
          stop();
          if (!currentStorage()) return;
          if (
            result.state !== undefined &&
            !save(
              rows().map((r) =>
                r === row ? { ...r, state: result.state! } : r,
              ),
            )
          )
            return;
          report(result.text);
        },
        (error) => {
          if (ticket !== generation) return;
          stop();
          report(error.message);
        },
      );
    } catch (error) {
      if (ticket !== generation) return;
      stop();
      report(errorMessage(error));
    }
  }
  return (
    <article class="settings-block">
      <h2>Install from a file</h2>
      <p>
        Install a WebAssembly command package from a publisher you trust. Select
        its matching .release.json receipt too for online publisher checks.
        Unsigned packages have no verified identity. Commands receive only the
        text below and approved data.
      </p>
      <label>
        Choose a .owplugin file{" "}
        <input
          type="file"
          multiple
          accept=".owplugin,.json"
          disabled={running() || damaged}
          onChange={(e) => {
            void preview(Array.from(e.currentTarget.files ?? []));
            e.currentTarget.value = "";
          }}
        />
      </label>
      <Show when={candidate()}>
        {(pack) => (
          <div>
            <h3>
              {pack().manifest.name} · {pack().manifest.version}
            </h3>
            <p>
              {pack().manifest.id} ·{" "}
              {proof()
                ? "Verified publisher " + pack().manifest.id.split(".")[0]
                : "Unsigned package"}
            </p>
            <Show when={current()}>
              {(installed) => (
                <p>
                  Replacing {installed().pack.manifest.version}. A matching ID
                  does not prove publisher identity. Only approve updates from a
                  trusted source. The new version starts with empty storage.
                  Rolling back restores the previous version and its saved data.
                </p>
              )}
            </Show>
            <p>
              Requested access ·{" "}
              {pack()
                .manifest.permissions.map((p) =>
                  p === "hardware.read"
                    ? "CPU, RAM and display counts"
                    : "Private local storage",
                )
                .join(", ") || "No extra access"}
            </p>
            <button
              class="button button-primary"
              disabled={running()}
              onClick={() => {
                const installed = current();
                if (installed)
                  replace(installed, {
                    pack: pack(),
                    proof: proof(),
                    state: "",
                  });
                else if (
                  save([
                    ...rows(),
                    { pack: pack(), proof: proof(), enabled: true, state: "" },
                  ])
                )
                  review(undefined);
              }}
            >
              {current() ? "Approve update" : "Approve and install"}
            </button>
            <button class="button" onClick={() => review(undefined)}>
              Cancel
            </button>
          </div>
        )}
      </Show>
      <Show when={rows().length}>
        <label>
          Command input{" "}
          <textarea
            disabled={running()}
            maxLength={60000}
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
        </label>
        <For each={rows()}>
          {(row) => (
            <section>
              <h3>
                {row.pack.manifest.name} · {row.pack.manifest.version}
              </h3>
              <p>
                {row.pack.manifest.id} ·{" "}
                {row.proof ? "Publisher checked on each run" : "Unsigned"} ·{" "}
                {row.pack.manifest.permissions.join(", ") || "No extra access"}
              </p>
              <For each={row.pack.manifest.permissions}>
                {(permission) => (
                  <label>
                    <input
                      type="checkbox"
                      disabled={running()}
                      checked={!row.revoked?.includes(permission)}
                      onChange={(event) => {
                        const revoked = (row.revoked ?? []).filter(
                          (value) => value !== permission,
                        );
                        if (!event.currentTarget.checked)
                          revoked.push(permission);
                        if (
                          !save(
                            rows().map((r) =>
                              r === row ? { ...r, revoked } : r,
                            ),
                          )
                        )
                          event.currentTarget.checked =
                            !row.revoked?.includes(permission);
                      }}
                    />{" "}
                    Allow{" "}
                    {permission === "hardware.read"
                      ? "hardware information"
                      : "private storage"}
                  </label>
                )}
              </For>
              <Show when={row.state || row.previous?.state}>
                <button
                  class="button"
                  disabled={running()}
                  onClick={() =>
                    save(
                      rows().map((r) =>
                        r === row
                          ? {
                              ...r,
                              state: "",
                              previous: r.previous
                                ? { ...r.previous, state: "" }
                                : undefined,
                            }
                          : r,
                      ),
                    )
                  }
                >
                  Erase saved state for both versions
                </button>
              </Show>
              <Show when={row.previous}>
                {(old) => (
                  <div>
                    <p>
                      Saved version {old().pack.manifest.version} ·{" "}
                      {old().proof ? "Publisher check required" : "Unsigned"} ·{" "}
                      {old().pack.manifest.permissions.join(", ") ||
                        "No extra access"}
                    </p>
                    <button
                      class="button"
                      disabled={running() || !!candidate()}
                      onClick={() => void rollback(row)}
                    >
                      Approve rollback to {old().pack.manifest.version}
                    </button>
                  </div>
                )}
              </Show>
              <For each={row.pack.manifest.commands}>
                {(c) => (
                  <button
                    class="button button-primary"
                    disabled={running() || !row.enabled}
                    onClick={() => void run(row, c.id)}
                  >
                    {c.title}
                  </button>
                )}
              </For>
              <button
                class="button"
                disabled={running()}
                onClick={() =>
                  save(
                    rows().map((r) =>
                      r === row ? { ...r, enabled: !r.enabled } : r,
                    ),
                  )
                }
              >
                {row.enabled ? "Disable" : "Enable"}
              </button>
              <button
                class="button"
                disabled={running()}
                onClick={() => {
                  if (save(rows().filter((r) => r !== row))) review(undefined);
                }}
              >
                Remove and erase extension data
              </button>
            </section>
          )}
        </For>
        <Show when={running()}>
          <button class="button" onClick={stop}>
            Stop command
          </button>
        </Show>
      </Show>
      <output
        style={{ "white-space": "pre-wrap", "overflow-wrap": "anywhere" }}
      >
        {output()}
      </output>
    </article>
  );
}

import { createSignal, For, onCleanup, Show } from "solid-js";
import { inspect, type Extension } from "../../sdk/runtime.mjs";
import { call, errorMessage } from "./api";

import { verifyRelease } from "../../sdk/trust.mjs";

type Proof = { source: string; receipt: unknown };
async function verifyPublisher(pack: Extension, proof?: Proof) {
  if (!proof) return;
  if (JSON.stringify(JSON.parse(proof.source)) !== JSON.stringify(pack))
    throw Error("Saved package differs from its publisher receipt.");
  const policy = await call("publisher_policy");
  await verifyRelease(
    new TextEncoder().encode(proof.source),
    proof.receipt,
    policy,
  );
}

const key = "omniwright.extensions.v1";
type Grants = Extension["manifest"]["permissions"];
type Release = {
  pack: Extension;
  proof?: Proof;
  state: string;
  revoked?: Grants;
};
type Installed = Release & { enabled: boolean; previous?: Release };
function newer(next: string, current: string) {
  const parts = current.split(".").map(Number);
  for (const [i, n] of next.split(".").map(Number).entries()) {
    if (n !== parts[i]) return n > parts[i];
  }
  return false;
}
export function Extensions() {
  const [rows, setRows] = createSignal<Installed[]>([]);
  const [candidate, review] = createSignal<Extension>();
  const [proof, setProof] = createSignal<Proof>();
  const current = () =>
    rows().find((row) => row.pack.manifest.id === candidate()?.manifest.id);
  let scan = 0;
  const [text, setText] = createSignal("");
  const [output, report] = createSignal("");
  const [running, setRunning] = createSignal(false);
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let damaged = false;
  try {
    const restored = JSON.parse(localStorage.getItem(key) ?? "[]");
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
    if (damaged) return false;
    try {
      localStorage.setItem(key, JSON.stringify(next));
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
    setRunning(true);
    try {
      await inspect(old.pack);
      await verifyPublisher(old.pack, old.proof);
      if (old.pack.manifest.id !== row.pack.manifest.id)
        throw Error("Saved extension identity mismatch.");
      replace(row, old);
    } catch (error) {
      report(errorMessage(error));
    } finally {
      setRunning(false);
    }
  }
  let generation = 0;
  function stop() {
    generation++;
    clearTimeout(timeout);
    worker?.terminate();
    worker = undefined;
    setRunning(false);
  }
  onCleanup(() => {
    scan++;
    stop();
  });
  async function run(row: Installed, command: string) {
    if (!row.enabled || running()) return;
    const ticket = ++generation;
    report("");
    setRunning(true);
    try {
      if (row.proof) await verifyPublisher(row.pack, row.proof);
      if (ticket !== generation) return;
      const permissions = row.pack.manifest.permissions.filter(
        (p) => !row.revoked?.includes(p),
      );
      const pack = {
        ...row.pack,
        manifest: { ...row.pack.manifest, permissions },
      };
      const state = permissions.includes("storage.local") ? row.state : "";
      const current = new Worker(
        new URL("./extension-worker.ts", import.meta.url),
        { type: "module" },
      );
      worker = current;
      timeout = setTimeout(() => {
        stop();
        report("Extension timed out.");
      }, 5000);
      current.onerror = () => {
        if (worker !== current) return;
        stop();
        report("Extension failed to load.");
      };
      current.onmessage = ({ data }) => {
        if (worker !== current) return;
        stop();
        if (data.error) return report(data.error);
        if (
          data.result.state !== undefined &&
          !save(
            rows().map((r) =>
              r === row ? { ...r, state: data.result.state } : r,
            ),
          )
        )
          return;
        report(data.result.text);
      };
      const hardware = pack.manifest.permissions.includes("hardware.read")
        ? await call("plugin_hardware")
        : undefined;
      if (worker === current)
        current.postMessage({ pack, state, command, text: text(), hardware });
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
              Requested access ?{" "}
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
            maxLength={60000}
            value={text()}
            onInput={(e) => setText(e.currentTarget.value)}
          />
        </label>
        <For each={rows()}>
          {(row) => (
            <section>
              <h3>
                {row.pack.manifest.name} ? {row.pack.manifest.version}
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

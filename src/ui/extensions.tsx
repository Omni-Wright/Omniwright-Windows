import { createSignal, For, onCleanup, Show } from "solid-js";
import { inspect, type Extension } from "../../sdk/runtime.mjs";
import { call, errorMessage } from "./api";

const key = "omniwright.extensions.v1";
type Installed = { pack: Extension; enabled: boolean; state: string };
export function Extensions() {
  const [rows, setRows] = createSignal<Installed[]>([]);
  const [candidate, review] = createSignal<Extension>();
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
  async function preview(file?: File) {
    review(undefined);
    if (!file) return;
    try {
      if (file.size > 1500000) throw Error("Package exceeds 1.5 MB");
      const pack: Extension = JSON.parse(await file.text());
      await inspect(pack);
      if (rows().some((r) => r.pack.manifest.id === pack.manifest.id))
        throw Error(
          "Remove the previous installation before replacing this extension.",
        );
      review(pack);
      report("");
    } catch (error) {
      report(errorMessage(error));
    }
  }
  function stop() {
    clearTimeout(timeout);
    worker?.terminate();
    worker = undefined;
    setRunning(false);
  }
  onCleanup(stop);
  async function run(row: Installed, command: string) {
    if (!row.enabled || running()) return;
    report("");
    setRunning(true);
    try {
      const { pack, state } = row;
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
      stop();
      report(errorMessage(error));
    }
  }
  return (
    <article class="settings-block">
      <h2>Local extensions</h2>
      <p>
        Install a WebAssembly command package from a publisher you trust.
        Publisher names are unverified. Commands receive only the text below and
        approved data.
      </p>
      <label>
        Choose a .owplugin file{" "}
        <input
          type="file"
          accept=".owplugin"
          disabled={running() || damaged}
          onChange={(e) => {
            void preview(e.currentTarget.files?.[0]);
            e.currentTarget.value = "";
          }}
        />
      </label>
      <Show when={candidate()}>
        {(pack) => (
          <div>
            <h3>
              {pack().manifest.name} ? {pack().manifest.version}
            </h3>
            <p>{pack().manifest.id}</p>
            <p>
              Access requested ?{" "}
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
                if (
                  !rows().some(
                    (r) => r.pack.manifest.id === pack().manifest.id,
                  ) &&
                  save([...rows(), { pack: pack(), enabled: true, state: "" }])
                )
                  review(undefined);
              }}
            >
              Approve and install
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
                {row.pack.manifest.id} ?{" "}
                {row.pack.manifest.permissions.join(", ") || "No extra access"}
              </p>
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
                onClick={() => save(rows().filter((r) => r !== row))}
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

import { Extensions } from "./extensions";
import {
  createSignal,
  ErrorBoundary,
  For,
  onMount,
  Show,
  type JSX,
} from "solid-js";
import { Channel, isTauri } from "@tauri-apps/api/core";
import { call, errorMessage } from "./api";
export type ModuleId = "code" | "uiux" | "image" | "video";
export type ModuleStatus = {
  id: ModuleId;
  version: string;
  available: boolean;
  installed: boolean;
  bundled: boolean;
  bytes: number;
  pendingRestart: boolean;
  baseline?: string | null;
};
export type PluginUpdate = {
  id: ModuleId;
  version: string;
  sha256: string;
  bytes: number;
};
export type ModuleProgress = { phase: string; received: number; total: number };
const names = { code: "Code", uiux: "UI/UX", image: "Images", video: "Video" };
const [statuses, setStatuses] = createSignal<ModuleStatus[]>();
export const moduleAvailable = (id: ModuleId) =>
  statuses()?.find((row) => row.id === id)?.available ??
  (!isTauri() && !import.meta.env.PROD);
export const moduleForKind = (kind: string): ModuleId =>
  kind === "video"
    ? "video"
    : ["images", "pixel-graphics", "vector-graphics"].includes(kind)
      ? "image"
      : "uiux";
export async function refreshModules() {
  if (!isTauri()) return;
  setStatuses(await call("desktop_modules"));
}
export function ModuleGate(props: { id: ModuleId; children: JSX.Element }) {
  return (
    <Show
      when={moduleAvailable(props.id)}
      fallback={
        <section class="panel-loading">
          <h2>{names[props.id]} plugin</h2>
          <p>
            Install or enable this module to open your workspace. Saved projects
            remain on this device.
          </p>
          <a class="button button-primary" href="#/settings/plugins">
            Manage plugins
          </a>
        </section>
      }
    >
      <ErrorBoundary
        fallback={
          <section class="panel-loading" role="alert">
            <h2>{names[props.id]} could not load</h2>
            <p>
              Restart Omniwright or reinstall this plugin in Settings. Your
              saved work remains on this device.
            </p>
            <a href="#/settings/plugins">Manage plugins</a>
          </section>
        }
      >
        {props.children}
      </ErrorBoundary>
    </Show>
  );
}
export function DesktopPlugins(props: { beforeRestart?: () => Promise<void> }) {
  const [query, search] = createSignal("");
  const [filter, choose] = createSignal("all");
  const [rows, setRows] = createSignal<ModuleStatus[]>([]),
    [busy, setBusy] = createSignal<ModuleId>(),
    [progress, setProgress] = createSignal<ModuleProgress>(),
    [notice, setNotice] = createSignal(""),
    [failed, setFailed] = createSignal(false);
  const update = (value: ModuleStatus[]) => {
    setRows(value);
    setStatuses(value);
  };
  onMount(() => {
    void call("desktop_modules")
      .then(update)
      .catch((error) => {
        setFailed(true);
        setNotice(errorMessage(error));
      });
  });
  const [offer, setOffer] = createSignal<PluginUpdate>();
  async function inspectRelease(id: ModuleId, rollback = false) {
    if (busy()) return;
    setBusy(id);
    setProgress(undefined);
    setOffer(undefined);
    setNotice("");
    try {
      setFailed(false);
      if (rollback) {
        update(await call("module_rollback", { id }));
        setNotice("Restart to restore the version included with this desktop.");
      } else {
        const next = await call("module_check", { id });
        if (next) setOffer(next);
        else setNotice(names[id] + " is up to date.");
      }
    } catch (e) {
      setFailed(true);
      setNotice(errorMessage(e));
    } finally {
      setBusy(undefined);
    }
  }
  async function change(id: ModuleId, install: boolean, updateHash?: string) {
    if (busy()) return;
    setBusy(id);
    setNotice("");
    setProgress(undefined);
    try {
      if (install) {
        const channel = new Channel<ModuleProgress>();
        channel.onmessage = setProgress;
        update(
          await call("module_install", {
            id,
            onProgress: channel,
            ...(updateHash ? { updateHash } : {}),
          }),
        );
        setOffer(undefined);
      } else update(await call("module_remove", { id }));
      setFailed(false);
      setNotice(
        "Change saved. Fully restart Omniwright when your work is saved to activate it.",
      );
    } catch (error) {
      setFailed(true);
      setNotice(errorMessage(error));
    } finally {
      setBusy(undefined);
    }
  }
  async function restart() {
    if (busy()) return;
    try {
      await props.beforeRestart?.();
      await call("module_restart");
    } catch (error) {
      setFailed(true);
      setNotice(errorMessage(error));
    }
  }
  return (
    <div class="page-scroll">
      <section class="settings-page">
        <div class="page-heading">
          <div>
            <a class="back-link" href="#/settings">
              Settings
            </a>
            <h1>Desktop plugins</h1>
            <p>
              Choose the workspaces you need. Modules use the same native
              harness, accounts, projects and AI tools.
            </p>
          </div>
        </div>
        <p>
          Compatible releases download from omniwright.in. Downloads are
          verified before installation and activate after a full restart.
          Removing a plugin keeps your projects and files.
        </p>
        <Show when={notice()}>
          <p role={failed() ? "alert" : "status"}>{notice()}</p>
        </Show>
        <label>
          Search editor plugins{" "}
          <input
            type="search"
            value={query()}
            onInput={(e) => search(e.currentTarget.value)}
          />
        </label>
        <label>
          Show editors{" "}
          <select
            value={filter()}
            onChange={(e) => choose(e.currentTarget.value)}
          >
            <option value="all">All</option>
            <option value="installed">Installed</option>
            <option value="available">Available to install</option>
          </select>
        </label>
        <div class="settings-blocks">
          <For
            each={rows().filter(
              (row) =>
                (filter() === "all" ||
                  row.installed === (filter() === "installed")) &&
                (names[row.id] + " " + row.id)
                  .toLowerCase()
                  .includes(query().trim().toLowerCase()),
            )}
            fallback={<p>No matching editors.</p>}
          >
            {(row) => (
              <article class="settings-block">
                <h2>{names[row.id]}</h2>
                <p>
                  Version {row.version} ·{" "}
                  {row.available ? "Available now" : "Not active"}
                  {row.bundled ? " · Included in this desktop" : ""}
                </p>
                <p>
                  {row.pendingRestart
                    ? "Restart required"
                    : row.installed
                      ? "Installed"
                      : "Optional download"}
                  {row.bytes
                    ? ` · ${(row.bytes / 1_000_000).toFixed(1)} MB`
                    : ""}
                </p>
                <button
                  class="button button-outline"
                  disabled={!!busy()}
                  onClick={() => void change(row.id, !row.installed)}
                >
                  {row.installed
                    ? "Remove"
                    : row.bundled
                      ? "Enable"
                      : "Download and install"}
                </button>
                <Show
                  when={
                    !row.bundled &&
                    row.installed &&
                    row.available &&
                    !row.pendingRestart
                  }
                >
                  <button
                    class="button"
                    disabled={!!busy()}
                    onClick={() => void inspectRelease(row.id)}
                  >
                    Check for updates
                  </button>
                  <Show when={offer()?.id === row.id && offer()}>
                    {(next) => (
                      <div>
                        <p>
                          Version {next().version} (
                          {(next().bytes / 1_000_000).toFixed(1)} MB) from
                          omniwright.in
                        </p>
                        <button
                          class="button button-primary"
                          disabled={!!busy()}
                          onClick={() =>
                            void change(row.id, true, next().sha256)
                          }
                        >
                          Install {next().version}
                        </button>
                      </div>
                    )}
                  </Show>
                  <Show when={row.baseline}>
                    <p>
                      {row.baseline === row.version
                        ? "Using the original plugin. The saved update could not be verified."
                        : "Your original plugin is available for recovery."}
                    </p>
                    <button
                      class="button"
                      disabled={!!busy()}
                      onClick={() => void inspectRelease(row.id, true)}
                    >
                      Restore {row.baseline}
                    </button>
                  </Show>
                </Show>
              </article>
            )}
          </For>
          <Extensions />
        </div>
        <Show when={busy()}>
          <div role="status">
            <p>
              {names[busy()!]} · {progress()?.phase ?? "Preparing"} ·{" "}
              {progress()
                ? Math.floor(
                    (progress()!.received / Math.max(1, progress()!.total)) *
                      100,
                  )
                : 0}
              %
            </p>
            <progress
              max={progress()?.total ?? 1}
              value={progress()?.received ?? 0}
            />
            <button
              class="button"
              onClick={() =>
                void call("module_cancel", { id: busy()! }).catch((error) => {
                  setFailed(true);
                  setNotice(errorMessage(error));
                })
              }
            >
              Cancel download
            </button>
          </div>
        </Show>
        <Show when={rows().some((row) => row.pendingRestart)}>
          <button
            class="button button-primary"
            disabled={!!busy()}
            onClick={() => void restart()}
          >
            Restart desktop
          </button>
        </Show>
      </section>
    </div>
  );
}

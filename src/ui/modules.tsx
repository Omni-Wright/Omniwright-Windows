import {
  Search,
  Check,
  RotateCw,
  Download,
  PackageOpen,
  ChevronDown,
  Puzzle,
} from "lucide-solid";
import "../plugins.css";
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
import { ownerCall, call, errorMessage } from "./api";
export type ModuleId = "code" | "uiux" | "image" | "video";
type Listing = {
  name: string;
  description: string;
  logo: { color: string; path: string };
};
export function PluginLogo(props: { listing?: Listing; size: number }) {
  return (
    <Show when={props.listing} fallback={<Puzzle size={props.size} />}>
      {(listing) => (
        <svg
          width={props.size}
          height={props.size}
          viewBox="0 0 24 24"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          stroke-width="1.9"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d={listing().logo.path} />
        </svg>
      )}
    </Show>
  );
}
export type ModuleStatus = {
  listing: Listing;
  id: ModuleId;
  version: string;
  available: boolean;
  installed: boolean;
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
const [statuses, setStatuses] = createSignal<ModuleStatus[]>();
export const clearModules = () => setStatuses(undefined);
export const modulesLoaded = () => statuses() !== undefined;
export const moduleStatus = (id: ModuleId) =>
  statuses()?.find((row) => row.id === id);
export const inSidebar = (id: ModuleId) =>
  moduleAvailable(id) && (moduleStatus(id)?.installed ?? true);
export const editors = [
  { id: "uiux", kind: "ui-ux", path: "/uiux", name: "UI/UX" },
  { id: "image", kind: "images", path: "/images", name: "Images" },
  { id: "video", kind: "video", path: "/video", name: "Video" },
] as const;
export const hasDesign = () => editors.some(({ id }) => inSidebar(id));
export const moduleAvailable = (id: ModuleId) =>
  moduleStatus(id)?.available ??
  (!isTauri() && import.meta.env.MODE === "test");
export const moduleForKind = (kind: string): ModuleId =>
  kind === "video"
    ? "video"
    : ["images", "pixel-graphics", "vector-graphics"].includes(kind)
      ? "image"
      : "uiux";
export async function refreshModules(request = call) {
  if (!isTauri()) return;
  setStatuses(await request("desktop_modules"));
}
export function ModuleGate(props: { id: ModuleId; children: JSX.Element }) {
  return (
    <Show
      when={moduleAvailable(props.id)}
      fallback={
        <section class="panel-loading">
          <h2>{moduleStatus(props.id)?.listing.name ?? props.id} plugin</h2>
          <p>
            Download and install this plugin to open your workspace. Saved
            projects remain on this device.
          </p>
          <a class="button button-primary" href="#/plugins">
            Manage plugins
          </a>
        </section>
      }
    >
      <ErrorBoundary
        fallback={
          <section class="panel-loading" role="alert">
            <h2>
              {moduleStatus(props.id)?.listing.name ?? props.id} could not load
            </h2>
            <p>
              Restart Omniwright or reinstall this plugin. Your saved work
              remains on this device.
            </p>
            <a href="#/plugins">Manage plugins</a>
          </section>
        }
      >
        {props.children}
      </ErrorBoundary>
    </Show>
  );
}
export function DesktopPlugins(props: {
  owner: string;
  checkSavedWork?: (action: string) => Promise<void>;
}) {
  const call = ownerCall();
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
  const [loading, setLoading] = createSignal(true);
  async function load() {
    setLoading(true);
    setFailed(false);
    setNotice("");
    try {
      update(await call("desktop_modules"));
    } catch (error) {
      setFailed(true);
      setNotice(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }
  onMount(() => void load());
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
        else
          setNotice((moduleStatus(id)?.listing.name ?? id) + " is up to date.");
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
    setFailed(false);
    setNotice("");
    setProgress(undefined);
    try {
      if (!install && moduleStatus(id)?.available)
        await props.checkSavedWork?.(
          "removing " + (moduleStatus(id)?.listing.name ?? id),
        );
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
      setNotice("Restart to apply your plugin changes.");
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
      await props.checkSavedWork?.("restarting Omniwright");
      await call("module_restart");
    } catch (error) {
      setFailed(true);
      setNotice(errorMessage(error));
    }
  }
  const filtered = () =>
    rows().filter(
      (row) =>
        (filter() === "all" || row.installed === (filter() === "installed")) &&
        [row.listing.name, row.id, row.listing.description]
          .join(" ")
          .toLowerCase()
          .includes(query().trim().toLowerCase()),
    );
  const pending = () => rows().some((row) => row.pendingRestart);
  const size = (bytes: number) =>
    bytes < 1_000_000
      ? Math.ceil(bytes / 1000) + " KB"
      : (bytes / 1_000_000).toFixed(1) + " MB";
  return (
    <div class="page-scroll">
      <section class="plugin-library" aria-labelledby="plugin-title">
        <header class="plugin-header">
          <div>
            <h1 id="plugin-title">Desktop plugins</h1>
            <p>
              Choose the tools you need. Your projects stay on this device when
              you remove a plugin.
            </p>
          </div>
        </header>
        <Show when={pending() || notice()}>
          <div class="plugin-notice" classList={{ "plugin-error": failed() }}>
            <span role={failed() ? "alert" : "status"}>
              {notice() || "Restart to apply your plugin changes."}
            </span>
            <Show when={pending()}>
              <button
                class="button button-primary"
                disabled={!!busy()}
                onClick={() => void restart()}
              >
                Restart desktop
              </button>
            </Show>
            <Show when={failed() && !rows().length}>
              <button class="button button-outline" onClick={() => void load()}>
                Retry
              </button>
            </Show>
          </div>
        </Show>
        <div class="plugin-controls">
          <label class="plugin-search">
            <Search size={17} aria-hidden="true" />
            <input
              type="search"
              aria-label="Search plugins"
              placeholder="Search plugins"
              value={query()}
              onInput={(e) => search(e.currentTarget.value)}
            />
          </label>
          <select
            aria-label="Filter plugins"
            value={filter()}
            onChange={(e) => choose(e.currentTarget.value)}
          >
            <option value="all">All plugins</option>
            <option value="installed">
              Installed ({rows().filter((r) => r.installed).length})
            </option>
            <option value="available">Available to install</option>
          </select>
        </div>
        <Show
          when={!loading()}
          fallback={<p role="status">Loading plugins…</p>}
        >
          <div class="plugin-cards">
            <For
              each={filtered()}
              fallback={
                <Show when={!failed()}>
                  <div class="plugin-empty">
                    <h2>
                      {filter() === "installed" && !query().trim()
                        ? "No plugins installed"
                        : "No matching plugins"}
                    </h2>
                    <button
                      class="button button-outline"
                      onClick={() => {
                        search("");
                        choose("all");
                      }}
                    >
                      View all plugins
                    </button>
                  </div>
                </Show>
              }
            >
              {(row) => (
                <article class="plugin-card" aria-label={row.listing.name}>
                  <header>
                    <span
                      class="plugin-icon"
                      style={{ "background-color": row.listing.logo.color }}
                    >
                      <PluginLogo listing={row.listing} size={24} />
                    </span>
                    <div>
                      <h2>{row.listing.name}</h2>
                      <div class="plugin-meta">
                        v{row.version} · {size(row.bytes)}
                      </div>
                    </div>
                    <Show
                      when={
                        row.installed && row.available && !row.pendingRestart
                      }
                    >
                      <span class="plugin-active">
                        <Check size={14} /> Installed
                      </span>
                    </Show>
                  </header>
                  <p>{row.listing.description}</p>
                  <div class="plugin-actions">
                    <Show
                      when={busy() === row.id}
                      fallback={
                        <Show
                          when={!row.pendingRestart}
                          fallback={
                            <span class="plugin-pending">
                              <RotateCw size={14} />{" "}
                              {row.installed
                                ? "Ready after restart"
                                : "Removal pending"}
                            </span>
                          }
                        >
                          <Show when={row.installed && row.available}>
                            <a
                              class="button button-primary"
                              href={
                                "#" +
                                (editors.find((editor) => editor.id === row.id)
                                  ?.path ?? "/code")
                              }
                            >
                              Open {row.listing.name}
                            </a>
                            <button
                              class="button button-ghost"
                              disabled={!!busy()}
                              onClick={() => void inspectRelease(row.id)}
                            >
                              Check for updates
                            </button>
                          </Show>
                          <button
                            class={
                              row.installed
                                ? "button button-ghost plugin-remove"
                                : "button button-outline plugin-download"
                            }
                            disabled={!!busy()}
                            onClick={() => void change(row.id, !row.installed)}
                          >
                            <Show when={!row.installed}>
                              <Download size={15} aria-hidden="true" />
                            </Show>
                            {row.installed ? "Remove" : "Download and install"}
                          </button>
                        </Show>
                      }
                    >
                      <div class="plugin-transfer" role="status">
                        <span>
                          {progress()?.phase === "verifying"
                            ? "Verifying download"
                            : progress()
                              ? "Downloading " +
                                Math.floor(
                                  (progress()!.received /
                                    Math.max(1, progress()!.total)) *
                                    100,
                                ) +
                                "%"
                              : "Working…"}
                        </span>
                        <Show when={progress()}>
                          <progress
                            aria-label={"Installing " + row.listing.name}
                            max={progress()!.total || 1}
                            value={progress()!.received}
                          />
                          <button
                            class="button button-ghost"
                            onClick={() =>
                              void call("module_cancel", { id: row.id }).catch(
                                (error) => {
                                  setFailed(true);
                                  setNotice(errorMessage(error));
                                },
                              )
                            }
                          >
                            Cancel download
                          </button>
                        </Show>
                      </div>
                    </Show>
                  </div>
                  <Show
                    when={row.installed && row.available && !row.pendingRestart}
                  >
                    <Show when={offer()?.id === row.id && offer()}>
                      {(next) => (
                        <div class="plugin-update">
                          <span>
                            v{next().version} · {size(next().bytes)}
                          </span>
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
                      <div class="plugin-update">
                        <span>
                          {row.baseline === row.version
                            ? "The update could not be verified."
                            : "Original version"}
                        </span>
                        <button
                          class="button button-outline"
                          disabled={!!busy()}
                          onClick={() => void inspectRelease(row.id, true)}
                        >
                          Restore {row.baseline}
                        </button>
                      </div>
                    </Show>
                  </Show>
                </article>
              )}
            </For>
          </div>
        </Show>
        <details class="plugin-local">
          <summary>
            <PackageOpen size={18} />
            Local extensions
            <ChevronDown size={16} />
          </summary>
          <Extensions owner={props.owner} />
        </details>
      </section>
    </div>
  );
}

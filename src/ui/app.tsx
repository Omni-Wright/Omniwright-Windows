import {
  batch,
  createEffect,
  createSignal,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
  For,
} from "solid-js";
import { Portal } from "solid-js/web";
import {
  CodeXml,
  House,
  Paintbrush,
  MessageSquare,
  SquarePen,
  Search,
  Settings as SettingsIcon,
  Star,
  X,
  PanelLeftClose,
  FolderOpen,
  Brain,
  Plug,
  PanelLeft,
  ListFilter,
  Folder,
  Eye,
  Users,
} from "lucide-solid";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow, type Theme } from "@tauri-apps/api/window";
import { call, errorMessage, type ProviderId } from "./api";
import type {
  ProviderAccount,
  Conversation,
  ProviderStatus,
  Settings,
  PermissionRequest,
} from "../bindings";
import { Chat } from "./chat";
import { Design } from "./design";
import type {
  CodeLayout,
  CodeCollaboration,
} from "@omniwright/code/src/ui/task-workspace.tsx";
import { ModuleGate, refreshModules } from "./modules";
const TaskWorkspace = lazy(async () => {
  const module = import.meta.env.DEV
    ? await import("@omniwright/code/src/ui/task-workspace.tsx")
    : await (await import("./code-plugin")).loadCode();
  return { default: module.TaskWorkspace };
});
import { LanRoom } from "./lan";
import type { ShareContext } from "./lan-sharing";
const Panels = lazy(() => import("./panels"));
type ThemePreference = "system" | "light" | "dark";
type Persisted = {
  mode: ProviderId;
  theme: ThemePreference;
  sidebarCollapsed: boolean;
  codeLayout?: CodeLayout;
};
function stored(): Persisted {
  try {
    const state = JSON.parse(
      localStorage.getItem("prompt-router-desktop-ui") || "{}",
    ).state;
    return {
      sidebarCollapsed: state?.sidebarCollapsed === true,
      codeLayout: state?.codeLayout && {
        filesVisible: state.codeLayout.filesVisible !== false,
      },
      mode: state?.mode ?? "auto",
      theme: ["system", "light", "dark"].includes(state?.theme)
        ? state.theme
        : typeof state?.dark === "boolean"
          ? state.dark
            ? "dark"
            : "light"
          : "system",
    };
  } catch {
    return {
      mode: "auto",
      theme: "system",
      sidebarCollapsed: false,
    };
  }
}
export function App() {
  const initial = stored();
  onMount(() => {
    void refreshModules().catch((error) => setNotice(errorMessage(error)));
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<import("./api").NativeEvent>(
      "code_background_event",
      (event) => {
        window.dispatchEvent(
          new CustomEvent("code-background-started", {
            detail: { conversationId: event.payload.conversationId },
          }),
        );
        if (["done", "assistant"].includes(event.payload.type))
          void refreshChats();
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});
    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
  });
  const [codeLayout, setCodeLayout] = createSignal(initial.codeLayout);
  let codeSelection = 0;
  function selectTask(_kind: "code", id: string | null) {
    ++codeSelection;
    setCodeSelected(id);
  }
  async function canChangeCodeTask() {
    const own = ++codeSelection;
    try {
      const clean = !codeNavigationBlocked();
      if (own !== codeSelection) return false;
      if (clean && !codeNavigationBlocked()) return true;
      setNotice(
        "Save or discard your project-tool draft before switching sessions.",
      );
    } catch (error) {
      setNotice(errorMessage(error));
    }
    return false;
  }
  const [codeSelected, setCodeSelected] = createSignal<string | null>(null);
  const [designSelected, setDesignSelected] = createSignal<string | null>(null);
  const [contextOwner, setContextOwner] = createSignal<string | null>(null);
  const [codeDirty, setCodeDirty] = createSignal(false);
  const [codeNavigationBlocked, setCodeNavigationBlocked] = createSignal(false);
  const [codeSidebarCollapsed, setCodeSidebarCollapsed] = createSignal(false);
  const [codeProject, setCodeProject] = createSignal<string>();
  const [designDirty, setDesignDirty] = createSignal(false);
  const [homeDraft, setHomeDraft] = createSignal(false);
  const [codeDraft, setCodeDraft] = createSignal(false);
  const [designDraft, setDesignDraft] = createSignal(false);
  const hasDrafts = () => homeDraft() || codeDraft() || designDraft();
  const [restoring, setRestoring] = createSignal(false);
  async function beforeRestore() {
    if (
      codeDirty() ||
      hasDrafts() ||
      activeChats().length ||
      !((await checkDesignRelease?.()) ?? !designDirty()) ||
      codeDirty() ||
      designDirty() ||
      hasDrafts()
    )
      throw Error(
        "Save your Code and Design edits, send or clear chat drafts, and stop active requests before restoring a backup.",
      );
  }
  let checkDesignRelease: (() => Promise<boolean>) | undefined;
  const [codeVisited, setCodeVisited] = createSignal(
    location.hash.startsWith("#/code"),
  );
  const [selected, setSelected] = createSignal<string | null>(null),
    [designReset, setDesignReset] = createSignal(0),
    [mode, setMode] = createSignal<ProviderId>("auto"),
    [theme, setTheme] = createSignal<ThemePreference>(initial.theme),
    [sidebarCollapsed, setSidebarCollapsed] = createSignal(
      initial.sidebarCollapsed,
    ),
    [activeChats, setActiveChats] = createSignal<string[]>([]),
    [page, setPage] = createSignal(
      location.hash.slice(1) === "/desktop"
        ? "/"
        : location.hash.slice(1) || "/",
    ),
    [mobile, setMobile] = createSignal(false),
    [activityOnly, setActivityOnly] = createSignal(false),
    [query, setQuery] = createSignal(""),
    [conversations, setConversations] = createSignal<Conversation[]>([]),
    [chatAccount, setChatAccount] = createSignal<string | null>(null),
    [chatModel, setChatModel] = createSignal<string | null>(null),
    [accounts, setAccounts] = createSignal<ProviderAccount[]>([]),
    [providers, setProviders] = createSignal<ProviderStatus[]>([]),
    [settings, setSettings] = createSignal<Settings | null>(null),
    [notice, setNotice] = createSignal("");
  createEffect(() => {
    if (page() === "/") setContextOwner(selected());
    else if (page() === "/code") setContextOwner(codeSelected());
    else if (page() === "/design") setContextOwner(designSelected());
  });
  const appearance = window.matchMedia("(prefers-color-scheme: dark)");
  const [deviceDark, setDeviceDark] = createSignal(appearance.matches);
  const dark = () =>
    theme() === "dark" || (theme() === "system" && deviceDark());
  const [permissions, setPermissions] = createSignal<PermissionRequest[]>([]);
  async function permission(ticket: string, optionId: string | null) {
    try {
      await call("respond_permission", { ticket, optionId });
      setPermissions((rows) => rows.filter((row) => row.ticket !== ticket));
    } catch (error) {
      setNotice(errorMessage(error));
      setPermissions((rows) => rows.filter((row) => row.ticket !== ticket));
    }
  }
  let searchInput: HTMLInputElement | undefined;
  let searchVersion = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const normalize = (path: string) =>
    path === "/desktop"
      ? "/"
      : path === "/settings/context"
        ? "/settings/preferences"
        : path === "/connections"
          ? "/settings"
          : path === "/memories"
            ? "/settings/memory"
            : path === "/data"
              ? "/settings/data"
              : path;
  const navigate = (path: string) => {
    path = normalize(path);
    if (path.startsWith("/settings") && !page().startsWith("/settings"))
      setSettingsReturn(page());
    location.hash = path;
    setPage(path);
    setMobile(false);
  };
  const [settingsReturn, setSettingsReturn] = createSignal("/");
  const [lanVisible, setLanVisible] = createSignal(false);
  const [lanStatus, setLanStatus] = createSignal({ online: 0, unread: 0 });
  const [lanCode, setLanCode] = createSignal<CodeCollaboration>();
  const [lanImports, setLanImports] = createSignal(0);
  let lanDialog!: HTMLDialogElement;
  const lanPage = () =>
    page().startsWith("/settings") ? settingsReturn() : page();
  const lanContext = (): ShareContext | undefined => {
    const workspace =
      lanPage() === "/design"
        ? "design"
        : lanPage() === "/code"
          ? "code"
          : "chat";
    const owner =
      workspace === "design"
        ? designSelected()
        : workspace === "code"
          ? codeSelected()
          : selected();
    return owner
      ? {
          owner,
          workspace,
          label:
            workspace === "design"
              ? "design snapshot"
              : workspace === "code"
                ? "Code conversation"
                : "conversation",
        }
      : undefined;
  };
  createEffect(() => {
    if (lanVisible()) {
      if (!lanDialog.open) lanDialog.showModal();
    } else if (lanDialog.open) lanDialog.close();
  });
  const isChatPage = () => ["/", "/code", "/design"].includes(page());
  createEffect(() => {
    if (page() === "/code") setCodeVisited(true);
  });
  const hasSidebar = () =>
    ["/", "/code"].includes(page()) || page().startsWith("/settings");
  const [codeOptions, setCodeOptions] = createSignal<
    Record<string, import("../bindings").SessionOptions>
  >({});
  const visibleConversations = () =>
    page() === "/code"
      ? conversations().filter(
          (conversation) =>
            conversation.workspace === "code" &&
            !codeOptions()[conversation.id]?.archived,
        )
      : conversations();
  async function refreshChats() {
    const version = ++searchVersion;
    try {
      const [rows, jobs, metadata] = await Promise.all([
        call("list_conversations", { query: query() }),
        call("active_chats"),
        call("code_session_index"),
      ]);
      if (version === searchVersion)
        batch(() => {
          setConversations(rows);
          setCodeOptions(metadata ?? {});
          setActiveChats(jobs.map((job) => job.conversationId));
        });
    } catch (error) {
      if (version === searchVersion) setNotice(errorMessage(error));
    }
  }
  let providerRefresh: Promise<void> | undefined;
  let snapshotVersion = 0;
  async function publishProviderSnapshot(runtimeStatuses?: ProviderStatus[]) {
    const version = ++snapshotVersion;
    const rows = await call("provider_accounts");
    if (version !== snapshotVersion) return;
    const custom = ["api", "orchestrator"].flatMap((id) => {
      const matches = rows.filter((row) => row.provider === id);
      const first = matches.find((row) => row.status.eligible) ?? matches[0];
      return first
        ? [
            {
              ...first.status,
              enabled: true,
              eligible: matches.some((row) => row.status.eligible),
              models: matches.flatMap((row) => row.status.models),
            },
          ]
        : [];
    });
    const cached = rows
      .filter(
        (a) => a.selected && !["api", "orchestrator"].includes(a.provider),
      )
      .map((account) => {
        const enabled =
          settings()?.providers.find((p) => p.providerId === account.provider)
            ?.enabled ?? true;
        return {
          ...account.status,
          enabled,
          eligible: enabled && account.status.eligible,
          state: enabled ? account.status.state : "disabled",
          detail: enabled
            ? account.status.detail
            : "Disabled in your settings.",
        };
      });
    batch(() => {
      setAccounts(rows);
      setProviders([
        ...cached,
        ...custom,
        ...(runtimeStatuses ?? providers()).filter((p) => p.id === "acp"),
      ]);
    });
  }
  async function refreshProviders(force = false, reportError = true) {
    try {
      if (!providerRefresh) {
        providerRefresh = (async () => {
          // Local identities/models render before any runtime/network check.
          await publishProviderSnapshot();
          const fresh = await call(
            "provider_status",
            force ? { refresh: true } : undefined,
          );
          await publishProviderSnapshot(fresh);
        })().finally(() => {
          providerRefresh = undefined;
        });
      } else await publishProviderSnapshot();
      await providerRefresh;
    } catch (error) {
      if (reportError) setNotice(errorMessage(error));
      else throw error;
    }
  }
  async function applySettings(value: Settings) {
    setSettings(value);
    if (
      mode() !== "auto" &&
      mode() !== "acp" &&
      mode() !== "api" &&
      mode() !== "orchestrator" &&
      !value.providers.some((p) => p.providerId === mode() && p.enabled)
    )
      setNotice(
        "The selected provider is disabled. Choose another account or Auto before sending.",
      );
    void refreshProviders();
  }
  function newDesign() {
    batch(() => {
      setDesignReset((value) => value + 1);
      setQuery("");
    });
  }
  async function newChat() {
    if (page() === "/design") {
      newDesign();
      return;
    }
    if (page() === "/code") {
      if (!(await canChangeCodeTask())) return;
      const owner = codeSelected();
      if (owner && codeProject()) {
        try {
          const session = await call("code_session_new", {
            conversationId: owner,
          });
          selectTask("code", session.id);
          await refreshChats();
        } catch (error) {
          setNotice(errorMessage(error));
        }
      } else selectTask("code", null);
      return;
    }
    try {
      const conversation = await call("create_conversation", {});
      setSelected(conversation.id);
      setMode("auto");
      setChatAccount(null);
      setChatModel(null);
      setQuery("");
      setConversations((rows) => [
        conversation,
        ...rows.filter((c) => c.id !== conversation.id),
      ]);
      navigate(isChatPage() ? page() : "/");
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }
  createEffect(() => {
    document.documentElement.classList.toggle("dark", dark());
    document.documentElement.style.colorScheme = dark() ? "dark" : "light";
    try {
      localStorage.setItem(
        "prompt-router-desktop-ui",
        JSON.stringify({
          state: {
            mode: mode(),
            theme: theme(),
            sidebarCollapsed: sidebarCollapsed(),
            codeLayout: codeLayout(),
          },
          version: 0,
        }),
      );
    } catch {
      /* Keep appearance usable when browser storage is unavailable. */
    }
  });
  createEffect(() => {
    const value = query();
    ++searchVersion;
    clearTimeout(timer);
    if (value) timer = setTimeout(() => void refreshChats(), 150);
    else void refreshChats();
  });
  onMount(() => {
    let nativeTheme = false;
    const appearanceChanged = (event: MediaQueryListEvent) => {
      if (!nativeTheme) setDeviceDark(event.matches);
    };
    appearance.addEventListener("change", appearanceChanged);
    onCleanup(() =>
      appearance.removeEventListener("change", appearanceChanged),
    );
    if (
      ["/connections", "/memories", "/data", "/settings/context"].includes(
        page(),
      )
    )
      navigate(page());
    const activityPoll = setInterval(() => {
      if (isChatPage() && !document.hidden)
        void call("active_chats")
          .then((rows) => setActiveChats(rows.map((row) => row.conversationId)))
          .catch(() => {});
    }, 1500);
    onCleanup(() => clearInterval(activityPoll));
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let unlistenAccounts: (() => void) | undefined;
    let unlistenPermissions: (() => void) | undefined;
    let unlistenRelease: (() => void) | undefined;
    let unlistenQuit: (() => void) | undefined;
    onCleanup(() => unlistenQuit?.());
    let unlistenTheme: (() => void) | undefined;
    if (isTauri()) {
      void listen<Theme>("tauri://theme-changed", ({ payload }) => {
        if (disposed) return;
        nativeTheme = true;
        setDeviceDark(payload === "dark");
      })
        .then((stop) => {
          if (disposed) stop();
          else unlistenTheme = stop;
        })
        .catch(() => {});
      // WebView2 can report light even when Windows uses dark application colors.
      void Promise.resolve()
        .then(() => getCurrentWindow().theme())
        .then((value) => {
          if (!disposed && !nativeTheme && value) {
            nativeTheme = true;
            setDeviceDark(value === "dark");
          }
        })
        .catch(() => {});
    }
    let checkingRelease = false;
    void listen<number>("window_quit_requested", async ({ payload }) => {
      if (disposed) return;
      let dirty = true;
      try {
        const clean = (await checkDesignRelease?.()) ?? !designDirty();
        dirty = !clean || designDirty() || codeDirty() || hasDrafts();
        if (dirty)
          setNotice(
            "Quit cancelled. Save your edits and send or clear drafts before quitting.",
          );
      } catch (error) {
        setNotice(errorMessage(error));
      }
      if (!disposed)
        await call("release_window", { generation: payload, dirty }).catch(
          (error) => setNotice(errorMessage(error)),
        );
    })
      .then((stop) => {
        if (disposed) stop();
        else unlistenQuit = stop;
      })
      .catch(() => {});
    void listen<number>("window_release_requested", async (event) => {
      if (checkingRelease || disposed) return;
      checkingRelease = true;
      try {
        const designClean = (await checkDesignRelease?.()) ?? !designDirty();
        if (!disposed)
          await call("release_window", {
            generation: event.payload,
            dirty: codeDirty() || designDirty() || hasDrafts() || !designClean,
          });
      } catch (error) {
        setNotice(errorMessage(error));
      } finally {
        checkingRelease = false;
      }
    })
      .then((stop) => {
        if (disposed) stop();
        else unlistenRelease = stop;
      })
      .catch((error) => setNotice(errorMessage(error)));
    void listen("provider_account_updated", () => {
      void publishProviderSnapshot().catch((error) =>
        setNotice(errorMessage(error)),
      );
    })
      .then((stop) => {
        if (disposed) stop();
        else unlistenAccounts = stop;
      })
      .catch((error) => setNotice(errorMessage(error)));
    void listen<PermissionRequest[]>("agent_permissions_updated", (event) =>
      setPermissions(event.payload),
    )
      .then((stop) => {
        if (disposed) stop();
        else unlistenPermissions = stop;
      })
      .catch((error) => setNotice(errorMessage(error)));
    void listen<PermissionRequest>("agent_permission", (event) =>
      setPermissions((rows) => [
        ...rows.filter((row) => row.ticket !== event.payload.ticket),
        event.payload,
      ]),
    )
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
        return call("pending_permissions");
      })
      .then((rows) => {
        if (!disposed) setPermissions(rows);
      })
      .catch((error) => setNotice(errorMessage(error)));
    onCleanup(() => {
      disposed = true;
      unlisten?.();
      unlistenAccounts?.();
      unlistenPermissions?.();
      unlistenRelease?.();
      unlistenTheme?.();
    });
    void call("get_settings")
      .then(async (value) => {
        if (disposed) return;
        setSettings(value);
        setMode("auto");
        // A configured local ACP agent is independent of signed-in providers.
        const local = await call("provider_status", { localOnly: true });
        if (!disposed) await publishProviderSnapshot(local);
      })
      .catch((error) => setNotice(errorMessage(error)));
    const hash = () => {
      const next = normalize(location.hash.slice(1) || "/");
      if (next.startsWith("/settings") && !page().startsWith("/settings"))
        setSettingsReturn(page());
      if (location.hash !== `#${next}`) location.hash = next;
      setPage(next);
      setMobile(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (restoring()) {
        event.preventDefault();
        return;
      }
      if (!event.ctrlKey) return;
      if (event.key.toLowerCase() === "n") {
        event.preventDefault();
        void newChat();
      }
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (page() === "/code") {
          window.dispatchEvent(new Event("code-command-palette"));
          return;
        }
        navigate("/");
        setSidebarCollapsed(false);
        if (window.matchMedia("(max-width: 680px)").matches) setMobile(true);
        setActivityOnly(false);
        queueMicrotask(() => searchInput?.focus());
      }
      if (event.key === ",") {
        event.preventDefault();
        navigate("/settings");
      }
    };
    const links = (event: MouseEvent) => {
      const link = (event.target as Element).closest("a");
      if (link && /^https?:/i.test(link.getAttribute("href") || "")) {
        event.preventDefault();
        void call("open_external", { url: link.href }).catch((error) =>
          setNotice(errorMessage(error)),
        );
      }
    };
    hash();
    window.addEventListener("hashchange", hash);
    window.addEventListener("keydown", keyboard);
    document.addEventListener("click", links);
    onCleanup(() => {
      window.removeEventListener("hashchange", hash);
      window.removeEventListener("keydown", keyboard);
      document.removeEventListener("click", links);
    });
  });
  onCleanup(() => clearTimeout(timer));
  const inWork = (id: string) =>
    activeChats().includes(id) ||
    (page() === "/code" && !!codeOptions()[id]?.tracked);
  const working = () =>
    visibleConversations().filter(
      (c) => (activityOnly() || !c.favorite) && inWork(c.id),
    );
  const row = (conversation: Conversation) => (
    <button
      title={conversation.title}
      class={`conversation-link ${(page() === "/code" ? codeSelected() : selected()) === conversation.id ? "selected" : ""}`}
      onClick={async () => {
        const kind = conversation.workspace;
        if (kind === "code") {
          if (
            codeSelected() !== conversation.id &&
            !(await canChangeCodeTask())
          )
            return;
          selectTask(kind, conversation.id);
          navigate(`/${kind}`);
        } else {
          setSelected(conversation.id);
          navigate("/");
        }
      }}
    >
      <Show when={conversation.favorite}>
        <Star size={13} aria-label="Favorite" />
      </Show>
      <span class="conversation-name">{conversation.title}</span>
      <Show when={page() === "/code"}>
        <span class="conversation-age">
          {Math.max(
            0,
            Math.floor(
              (Date.now() - Date.parse(conversation.updatedAt)) / 60000,
            ),
          ) < 1
            ? "now"
            : `${Math.max(0, Math.floor((Date.now() - Date.parse(conversation.updatedAt)) / 60000))}m`}
        </span>
        <span class="conversation-project">
          <Folder size={12} />
          <span>
            {conversation.id === codeSelected() && codeProject()
              ? codeProject()!.split(/[\\/]/).pop()
              : conversation.projectId
                ? "Project session"
                : "Local session"}
          </span>
        </span>
      </Show>
      <Show when={activeChats().includes(conversation.id)}>
        <span class="activity-dot" role="img" aria-label="Working" />
      </Show>
    </button>
  );
  return (
    <div
      class="app-shell unified-workspace"
      classList={{
        "sidebar-collapsed": page() === "/" && sidebarCollapsed(),
        "agent-shell": page() === "/code",
        "code-sidebar-collapsed": page() === "/code" && codeSidebarCollapsed(),
      }}
      inert={restoring()}
    >
      <Show when={restoring()}>
        <Portal>
          <div class="modal-backdrop" role="status">
            Restoring backup. Keep the app open…
          </div>
        </Portal>
      </Show>
      <nav class="workspace-rail" aria-label="Workspace">
        <button
          type="button"
          class="rail-control rail-home"
          classList={{ active: page() === "/" }}
          aria-label={
            page() !== "/"
              ? "Home"
              : sidebarCollapsed()
                ? "Show sidebar"
                : "Hide sidebar"
          }
          aria-controls="workspace-sidebar"
          aria-expanded={hasSidebar() && !sidebarCollapsed()}
          aria-current={page() === "/" ? "page" : undefined}
          title="Home · Toggle sidebar"
          onClick={() => {
            setSidebarCollapsed(page() === "/" && !sidebarCollapsed());
            navigate("/");
          }}
        >
          <img
            class="brand-monogram"
            src="/brand/monogram.png"
            alt="Omniwright"
          />
          <span class="rail-label">Chat</span>
        </button>
        <button
          type="button"
          class="rail-control mobile-menu"
          hidden={!hasSidebar()}
          classList={{ active: page() === "/" }}
          aria-label="Open navigation"
          aria-controls="workspace-sidebar"
          aria-expanded={hasSidebar() && mobile()}
          onClick={() => {
            if (!hasSidebar()) {
              navigate("/");
              setSidebarCollapsed(false);
              setMobile(true);
            } else setMobile(!mobile());
          }}
        >
          <House size={20} />
        </button>
        <a
          class="rail-control"
          classList={{ active: page() === "/code" }}
          aria-current={page() === "/code" ? "page" : undefined}
          href="#/code"
          aria-label="Code"
          title="Code"
          onClick={() => {
            navigate("/code");
          }}
        >
          <CodeXml size={23} />
          <span class="rail-label">Code</span>
        </a>
        <a
          class="rail-control"
          classList={{ active: page() === "/design" }}
          aria-current={page() === "/design" ? "page" : undefined}
          href="#/design"
          aria-label="Design"
          title="Design"
          onClick={() => {
            navigate("/design");
          }}
        >
          <Paintbrush size={20} />
          <span class="rail-label">Design</span>
        </a>
        <button
          class="rail-control"
          aria-label="App-wide local collaboration"
          title={`Local collaboration · ${lanStatus().online} connected · ${lanStatus().unread} unread`}
          onClick={() => setLanVisible(true)}
        >
          <Users size={20} />
          <span class="rail-label">
            Collaborate{lanStatus().unread ? ` (${lanStatus().unread})` : ""}
          </span>
        </button>
        <a
          class="rail-control rail-settings"
          classList={{ active: page().startsWith("/settings") }}
          aria-current={page().startsWith("/settings") ? "page" : undefined}
          href="#/settings"
          aria-label="Settings"
          title="Settings"
          onClick={() => {
            setSidebarCollapsed(false);
            navigate("/settings");
          }}
        >
          <SettingsIcon size={20} />
          <span class="rail-label">Settings</span>
        </a>
      </nav>
      <Show when={mobile() && hasSidebar()}>
        <button
          class="sidebar-overlay"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      </Show>
      <Show when={hasSidebar()}>
        <aside
          id="workspace-sidebar"
          class={`sidebar ${mobile() ? "is-open" : ""}`}
          aria-label="Navigation"
        >
          <button
            class="button button-ghost icon-button mobile-menu sidebar-close"
            aria-label="Close navigation"
            onClick={() => setMobile(false)}
          >
            <X size={17} />
          </button>
          <Show
            when={page().startsWith("/settings")}
            fallback={
              <>
                <div class="agent-sidebar-header">
                  <button
                    aria-label={
                      page() === "/code" ? "Hide task list" : "Hide chats"
                    }
                    title="Hide sidebar"
                    onClick={() => {
                      if (window.innerWidth < 1000) setMobile(false);
                      else if (page() === "/code")
                        setCodeSidebarCollapsed(true);
                      else setSidebarCollapsed(true);
                    }}
                  >
                    <PanelLeft size={17} />
                  </button>
                  <button
                    class="agent-new-session"
                    aria-label={
                      page() === "/code" ? "New task" : "New conversation"
                    }
                    onClick={() => void newChat()}
                  >
                    <SquarePen size={17} />
                    <span>
                      {page() === "/code" ? "New session" : "New conversation"}
                    </span>
                  </button>
                </div>
                <Show when={page() === "/code"}>
                  <div class="agent-sidebar-tools">
                    <a
                      href="#/settings/providers"
                      aria-label="Provider accounts"
                      title="Provider accounts"
                    >
                      <Plug size={16} />
                    </a>
                    <a
                      href="#/settings/memory"
                      aria-label="Session memory"
                      title="Context and memory"
                    >
                      <Brain size={16} />
                    </a>
                    <button
                      aria-label="Filter active sessions"
                      title="Working sessions"
                      aria-pressed={activityOnly()}
                      onClick={() => setActivityOnly(!activityOnly())}
                    >
                      <ListFilter size={16} />
                    </button>
                  </div>
                </Show>
                <div class="sidebar-chat-tools">
                  <label class="search-box">
                    <Search size={15} />
                    <input
                      ref={searchInput}
                      aria-label="Search conversations"
                      placeholder={
                        page() === "/code" ? "Search sessions" : "Search chats"
                      }
                      value={query()}
                      onInput={(event) => {
                        setActivityOnly(false);
                        setQuery(event.currentTarget.value);
                      }}
                    />
                  </label>
                </div>
                <Show when={page() === "/code"}>
                  <nav class="agent-pages" aria-label="Pages">
                    <h2>Pages</h2>
                    <a href="#/">
                      <MessageSquare size={12} /> Chats
                    </a>
                    <a href="#/code" aria-current="page">
                      <CodeXml size={12} /> Coding tasks
                    </a>
                    <a href="#/design">
                      <Paintbrush size={12} /> Design studio
                    </a>
                    <a href="#/settings/memory">
                      <Brain size={12} /> Context &amp; memory
                    </a>
                    <a href="#/settings">
                      <Plug size={12} /> Integrations catalog
                    </a>
                  </nav>
                </Show>
                <div class="conversation-list" aria-label="Conversations">
                  <Show when={!activityOnly()}>
                    <Show when={visibleConversations().some((c) => c.favorite)}>
                      <div class="nav-label">Favorites</div>
                    </Show>
                    <For
                      each={visibleConversations().filter((c) => c.favorite)}
                    >
                      {row}
                    </For>
                  </Show>
                  <Show when={activityOnly() || working().length}>
                    <button
                      type="button"
                      class="nav-label working-label chat-activity"
                      aria-label="Show working chats"
                      aria-pressed={activityOnly()}
                      onClick={() => {
                        if (!activityOnly()) setQuery("");
                        setActivityOnly(!activityOnly());
                      }}
                    >
                      <span>Working</span>
                      <small>{working().length}</small>
                      <Show when={activeChats().length}>
                        <span class="activity-dot" aria-hidden="true" />
                      </Show>
                    </button>
                    <For each={working()}>{row}</For>
                    <Show when={activityOnly() && !working().length}>
                      <p class="sidebar-empty">No chats are working.</p>
                    </Show>
                  </Show>
                  <Show when={!activityOnly()}>
                    <Show
                      when={
                        page() === "/code" ||
                        visibleConversations().some(
                          (c) => !c.favorite && !inWork(c.id),
                        )
                      }
                    >
                      <div class="nav-label">
                        <Show when={page() === "/code"}>
                          <Eye size={14} />
                        </Show>
                        {page() === "/code" ? "In work" : "Recents"}
                      </div>
                    </Show>
                  </Show>
                  <For
                    each={visibleConversations().filter(
                      (c) => !c.favorite && !inWork(c.id),
                    )}
                  >
                    {row}
                  </For>
                  <Show when={!visibleConversations().length}>
                    <p class="sidebar-empty">
                      {query()
                        ? "No matching chats"
                        : page() === "/code"
                          ? "Your sessions will appear here."
                          : "Your chats will appear here."}
                    </p>
                  </Show>
                </div>
                <Show when={page() === "/code"}>
                  <section class="agent-projects" aria-label="Projects">
                    <h2>Projects</h2>
                    <Show
                      when={codeProject()}
                      fallback={<p>Open a folder to work on a project.</p>}
                    >
                      <div title={codeProject()}>
                        <FolderOpen size={12} />
                        <span>{codeProject()!.split(/[\\/]/).pop()}</span>
                      </div>
                    </Show>
                  </section>
                </Show>
                <footer class="agent-sidebar-footer">
                  <a href="#/settings" aria-label="Settings" title="Settings">
                    <SettingsIcon size={13} />
                  </a>
                  <img
                    class="brand-lockup"
                    src="/brand/lockup.png"
                    alt="Omniwright"
                  />
                </footer>
              </>
            }
          >
            <nav class="settings-sidebar-nav" aria-label="Settings sections">
              <img
                class="brand-lockup settings-brand"
                src="/brand/lockup.png"
                alt="Omniwright"
              />
              <a
                class="settings-return"
                href={`#${settingsReturn()}`}
                onClick={() => navigate(settingsReturn())}
              >
                Return to{" "}
                {settingsReturn() === "/code"
                  ? "Code"
                  : settingsReturn() === "/design"
                    ? "Design"
                    : "Chat"}
              </a>
              <h2>Settings</h2>
              <For
                each={[
                  ["/settings", "Providers"],
                  ["/settings/theme", "Theme"],
                  ["/settings/plugins", "Plugins"],
                  ["/settings/memory", "Memory"],
                  ["/settings/preferences", "Preferences"],
                  ["/settings/data", "Data & backups"],
                ]}
              >
                {([href, label]) => (
                  <a
                    href={`#${href}`}
                    class={`nav-item ${(href === "/settings" ? page() === "/settings" || page().startsWith("/settings/providers") : page() === href) ? "active" : ""}`}
                    aria-current={
                      (
                        href === "/settings"
                          ? page() === "/settings" ||
                            page().startsWith("/settings/providers")
                          : page() === href
                      )
                        ? "page"
                        : undefined
                    }
                    onClick={() => navigate(href)}
                  >
                    {label}
                  </a>
                )}
              </For>
            </nav>
          </Show>
        </aside>
      </Show>
      <main class="main-shell">
        <Show when={notice()}>
          <div class="notice" role="alert">
            {notice()}
            <button aria-label="Dismiss error" onClick={() => setNotice("")}>
              <X size={15} />
            </button>
          </div>
        </Show>
        <div class={`chat-surface ${page() !== "/" ? "is-hidden" : ""}`}>
          <Chat
            onDraftChange={setHomeDraft}
            workspace="home"
            selected={selected()}
            select={setSelected}
            mode={mode()}
            setMode={(mode) => {
              setMode(mode);
              setChatAccount(null);
              setChatModel(null);
            }}
            modelId={chatModel()}
            setModelId={setChatModel}
            settings={settings()}
            accountId={chatAccount()}
            setAccountId={setChatAccount}
            accounts={accounts()}
            providers={providers()}
            refreshChats={refreshChats}
            refreshProviders={refreshProviders}
          />
        </div>
        <Show when={codeVisited()}>
          <For each={["code"] as const}>
            {(kind) => (
              <div
                class={`task-surface ${page() !== `/${kind}` ? "is-hidden" : ""}`}
              >
                <ModuleGate id="code">
                  <Suspense
                    fallback={
                      <div class="panel-loading" role="status">
                        Loading Code…
                      </div>
                    }
                  >
                    <TaskWorkspace
                      initialLayout={initial.codeLayout}
                      onLayoutChange={setCodeLayout}
                      onProjectChange={setCodeProject}
                      onOpenCollaboration={() => setLanVisible(true)}
                      onCollaborationContext={(value) => setLanCode(value)}
                      collaborationStatus={lanStatus()}
                      onDirty={setCodeDirty}
                      onNavigationBlocked={setCodeNavigationBlocked}
                      onToggleNavigation={() => {
                        if (window.innerWidth < 1000) setMobile(!mobile());
                        else setCodeSidebarCollapsed(!codeSidebarCollapsed());
                      }}
                      chat={{
                        onDraftChange: setCodeDraft,
                        get selected() {
                          return codeSelected();
                        },
                        select: (id) => selectTask(kind, id),
                        get mode() {
                          return mode();
                        },
                        setMode: (value) => {
                          setMode(value);
                          setChatAccount(null);
                          setChatModel(null);
                        },
                        get modelId() {
                          return chatModel();
                        },
                        setModelId: setChatModel,
                        get settings() {
                          return settings();
                        },
                        get accountId() {
                          return chatAccount();
                        },
                        setAccountId: setChatAccount,
                        get accounts() {
                          return accounts();
                        },
                        get providers() {
                          return providers();
                        },
                        refreshChats,
                        refreshProviders,
                      }}
                    />
                  </Suspense>
                </ModuleGate>
              </div>
            )}
          </For>
        </Show>
        <div
          class={`design-surface ${page() !== "/design" ? "is-hidden" : ""}`}
        >
          <Design
            onDraftChange={setDesignDraft}
            onSelected={setDesignSelected}
            onDirty={setDesignDirty}
            onReleaseCheck={(check) => {
              checkDesignRelease = check;
            }}
            createRequest={designReset()}
            importedRequest={lanImports()}
            active={page() === "/design"}
            mode={mode()}
            setMode={(value) => {
              setMode(value);
              setChatAccount(null);
              setChatModel(null);
            }}
            modelId={chatModel()}
            setModelId={setChatModel}
            settings={settings()}
            accountId={chatAccount()}
            setAccountId={setChatAccount}
            accounts={accounts()}
            providers={providers()}
            refreshChats={refreshChats}
            refreshProviders={refreshProviders}
          />
        </div>
        <Show when={!isChatPage()}>
          <Suspense
            fallback={
              <div class="panel-loading" role="status">
                Loading...
              </div>
            }
          >
            <Panels
              beforeRestore={beforeRestore}
              onRestoreState={setRestoring}
              onRestored={() => location.reload()}
              page={page()}
              theme={theme()}
              onTheme={setTheme}
              settings={settings()}
              providers={providers()}
              accounts={accounts()}
              selected={contextOwner()}
              onSettings={applySettings}
              refreshProviders={(force = true) =>
                refreshProviders(force, false)
              }
              onApiModelsChanged={() => publishProviderSnapshot()}
              onUseProvider={(id, accountId, modelId) => {
                setMode(id);
                setChatAccount(accountId ?? null);
                setChatModel(modelId ?? null);
                const value = settings();
                if (value && !value.onboardingComplete) {
                  void call("save_settings", {
                    settings: {
                      ...value,
                      onboardingComplete: true,
                      ...(!["acp", "api", "orchestrator"].includes(id)
                        ? { defaultMode: id, defaultProvider: id }
                        : {}),
                    },
                  })
                    .then(applySettings)
                    .catch((error) => setNotice(errorMessage(error)));
                }
                navigate("/");
              }}
              onImported={() => {
                void refreshChats();
                void call("get_settings").then(applySettings);
              }}
              onHistoryDeleted={() => {
                setSelected(null);
                void refreshChats();
              }}
            />
          </Suspense>
        </Show>
        <Show when={permissions()[0]}>
          {(request) => (
            <div class="modal-backdrop">
              <section
                class="confirm-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="permission-title"
              >
                <h2 id="permission-title">Agent permission</h2>
                <pre class="permission-command">{request().title}</pre>
                <p class="muted">Choose for this operation only.</p>
                <div class="button-row">
                  <button
                    autofocus
                    class="button button-outline"
                    onClick={() => void permission(request().ticket, null)}
                  >
                    Deny
                  </button>
                  <For
                    each={request().options.filter(
                      (o) => o.kind === "allow_once",
                    )}
                  >
                    {(option) => (
                      <button
                        class="button button-primary"
                        onClick={() =>
                          void permission(request().ticket, option.id)
                        }
                      >
                        {option.label}
                      </button>
                    )}
                  </For>
                </div>
              </section>
            </div>
          )}
        </Show>
      </main>
      <dialog
        class="lan-dialog"
        ref={lanDialog}
        aria-label="Local collaboration room"
        onCancel={(event) => {
          event.preventDefault();
          setLanVisible(false);
        }}
      >
        <LanRoom
          active={lanVisible()}
          back={() => setLanVisible(false)}
          context={lanContext()}
          project={lanPage() === "/code" ? lanCode()?.project : undefined}
          busy={
            lanPage() === "/code"
              ? (lanCode()?.busy ?? false)
              : lanPage() === "/design"
                ? designDirty() ||
                  activeChats().includes(designSelected() ?? "")
                : activeChats().includes(selected() ?? "")
          }
          changed={() => lanCode()?.changed()}
          status={(online, unread) => setLanStatus({ online, unread })}
          imported={(_id, workspace) => {
            void refreshChats();
            if (workspace === "design") setLanImports((n) => n + 1);
          }}
        />
      </dialog>
    </div>
  );
}

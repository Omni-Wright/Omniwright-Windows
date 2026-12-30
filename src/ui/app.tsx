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
  House,
  CircleUserRound,
  Puzzle,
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
  ListChecks,
} from "lucide-solid";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow, type Theme } from "@tauri-apps/api/window";
import { call, errorMessage, ownerCall, type ProviderId } from "./api";
import { connectExtensions } from "./extensions";
import type {
  ProviderAccount,
  Conversation,
  ProviderStatus,
  Settings,
  PermissionRequest,
} from "../bindings";
import { Account, readAccount } from "./account";
import type { Identity } from "./api";
import { Chat } from "./chat";
import { Design } from "./design";
import { TaskConsole } from "./tasks";
import { CodeImagePicker } from "./code-image-picker";
import { flushTextDrafts } from "./draft-queue";
import type { CodeLayout } from "@omniwright/code/src/ui/task-workspace.tsx";
import {
  DesktopPlugins,
  ModuleGate,
  refreshModules,
  clearModules,
  PluginLogo,
  inSidebar,
  moduleStatus,
  editors,
  modulesLoaded,
} from "./modules";
const TaskWorkspace = lazy(async () => {
  const module = import.meta.env.DEV
    ? await import("@omniwright/code/src/ui/task-workspace.tsx")
    : await (await import("./code-plugin")).loadCode();
  return { default: module.TaskWorkspace };
});
const Panels = lazy(() => import("./panels"));
type ThemePreference = "system" | "light" | "dark";
type Persisted = {
  theme: ThemePreference;
  sidebarCollapsed: boolean;
  codeLayout?: CodeLayout;
};
const normalize = (path: string) => {
  switch (path) {
    case "/desktop":
      return "/";
    case "/settings/plugins":
    case "/settings/extensions":
    case "/extensions":
      return "/plugins";
    case "/settings/context":
      return "/settings/preferences";
    case "/connections":
      return "/settings";
    case "/memories":
      return "/settings/memory";
    case "/data":
      return "/settings/data";
    default:
      return path;
  }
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
      theme: "system",
      sidebarCollapsed: false,
    };
  }
}
export function App() {
  const initial = stored();
  const [identity, setIdentity] = createSignal<Identity | null>(null);
  const [legacyAvailable, setLegacyAvailable] = createSignal(false);
  const [needsRestart, setNeedsRestart] = createSignal(false);
  const [checking, setChecking] = createSignal(true);
  const [expired, setExpired] = createSignal(false);
  const member = () => !!identity() && !expired();
  const newSessionLabel = () =>
    page() === "/code" ? "New session" : "New conversation";
  const storageKey = () => identity()?.storageKey || identity()?.id || "guest";
  const [guestGeneration, setGuestGeneration] = createSignal<string>();
  const [outlineFor, setOutlineFor] = createSignal<string>();
  const [guestDraft, setGuestDraft] = createSignal("");
  const draftForSignIn = () =>
    !identity() && guestGeneration() ? guestDraft() : "";
  const [copyOffer, setCopyOffer] = createSignal<{
    generation: string;
    text: string;
  }>();
  const draftForMember = () =>
    member() && copyOffer()?.generation === identity()?.generation
      ? copyOffer()?.text
      : undefined;
  createEffect(() => {
    if (!copyOffer()) return;
    const timeout = window.setTimeout(() => setCopyOffer(undefined), 120000);
    onCleanup(() => window.clearTimeout(timeout));
  });
  const ownerGeneration = () => identity()?.generation || guestGeneration();
  createEffect(() => {
    if (isTauri() && member() && ownerGeneration()) connectExtensions(storageKey());
  });
  createEffect(() => {
    clearModules();
    if (!member() || !ownerGeneration()) return;
    const request = ownerCall();
    let active = true;
    onCleanup(() => (active = false));
    void refreshModules(request).catch((error) => {
      if (active) setNotice(errorMessage(error));
    });
  });
  let accountEpoch = 0;
  const tasksPage = () => page().split("?")[0] === "/tasks";
  const protectedPage = () =>
    tasksPage() ||
    page() === "/code" ||
    !!workspaceFor(page()) ||
    page().startsWith("/settings/providers/api/") ||
    [
      "/design",
      "/plugins",
      "/settings/providers/api",
      "/settings/orchestrators",
      "/settings/data",
    ].includes(page());
  const accountPage = () =>
    page() === "/settings/account" || (!member() && protectedPage());
  const reason = () =>
    tasksPage()
      ? "Agent tasks"
      : page() === "/settings/providers/api"
        ? "API connections"
        : page() === "/settings/orchestrators"
          ? "Orchestrators"
          : page() === "/settings/data"
            ? "Data and backups"
            : page() === "/plugins"
              ? "Desktop plugins"
              : page() === "/code"
                ? "Code"
                : workspaceFor(page())?.name;
  function resetAccountView() {
    finishSignOutPrompt(false);
    setGuestDraft("");
    setCopyOffer(undefined);
    setOutlineFor(undefined);
    ++accountEpoch;
    ++searchVersion;
    ++snapshotVersion;
    ++codeSelection;
    setSelected(null);
    setQuery("");
    setConversations([]);
    setActiveChats([]);
    setPermissions([]);
    setAccounts([]);
    setProviders([]);
    setSettings(null);
    setCodeOptions({});
    setCodeSelected(null);
    setCodeProject(undefined);
    setContextOwner(null);
    setChatAccount(null);
    setChatModel(null);
    setMode("auto");
    for (const workspace of workspaces) workspace.setSelected(null);
  }
  function signedIn(user: Identity, requestedDraft?: string) {
    const offer = copyOffer();
    batch(() => {
      resetAccountView();
      setIdentity(user);
      if (user.generation && requestedDraft?.trim())
        setCopyOffer({ generation: user.generation, text: requestedDraft });
      else if (offer && offer.generation === user.generation)
        setCopyOffer(offer);
      setExpired(false);
      setNotice("");
    });
    void publishProviderSnapshot().catch((e) => setNotice(errorMessage(e)));
    void refreshChats();
    if (page() === "/settings/account") navigate("/");
  }
  async function finishLogin(user: Identity, requestedDraft?: string) {
    if (!user.generation) return signedIn(user);
    // The owner-change notification may arrive before the initiating form resolves.
    // Only a fresh, matching native session can receive the optional offer.
    const revision = accountEpoch;
    const current = await readAccount().catch(() => null);
    if (accountEpoch !== revision && identity()?.generation !== user.generation)
      return;
    if (current?.id !== user.id || current.generation !== user.generation)
      return;
    if (identity()?.generation === user.generation && member()) {
      if (requestedDraft?.trim())
        setCopyOffer({ generation: user.generation, text: requestedDraft });
      return;
    }
    signedIn(current, requestedDraft);
  }
  const [signOutRisks, setSignOutRisks] = createSignal<string[]>([]);
  let signOutDialog: HTMLDialogElement | undefined;
  let confirmSignOut: ((accept: boolean) => void) | undefined;
  function finishSignOutPrompt(accept: boolean) {
    const resolve = confirmSignOut;
    confirmSignOut = undefined;
    if (signOutDialog?.open) signOutDialog.close();
    resolve?.(accept);
  }
  onCleanup(() => finishSignOutPrompt(false));
  async function signOut() {
    if (confirmSignOut) return;
    const scoped = ownerCall();
    const epoch = accountEpoch;
    if (
      codeDirty() ||
      !(await checkDesignRelease()) ||
      designDirty() ||
      codeDirty()
    )
      throw Error("Save your editor changes before signing out.");
    const jobs = await scoped("active_chats");
    if (epoch !== accountEpoch || !member()) return;
    const risks = [
      jobs.length
        ? "Stop all active chat requests? Incomplete replies may be lost."
        : "",
      hasDrafts()
        ? "Saved text drafts stay with this account. Unsent attachments and unsaved drafts will be discarded."
        : "",
    ].filter(Boolean);
    if (risks.length) {
      setSignOutRisks(risks);
      const dialog = signOutDialog;
      if (!dialog) return;
      dialog.showModal();
      const accept = await new Promise<boolean>((resolve) => {
        confirmSignOut = resolve;
      });
      if (!accept || epoch !== accountEpoch || !member()) return;
    }
    const revoked = await scoped("auth_logout");
    await returnToGuest(revoked);
  }
  async function returnToGuest(revoked: boolean) {
    const own = accountEpoch;
    const info = await call("data_info");
    if (own !== accountEpoch || info?.member) return;
    const message = revoked
      ? ""
      : "Signed out on this device. The server could not confirm session revocation.";
    if (
      !identity() &&
      !expired() &&
      info?.ownerGeneration &&
      guestGeneration() === info.ownerGeneration
    ) {
      setNotice(message);
      return;
    }
    setGuestGeneration(info?.ownerGeneration);
    batch(() => {
      resetAccountView();
      setIdentity(null);
      setExpired(false);
      setCodeVisited(false);
      navigate("/");
      setNotice(message);
    });
    await Promise.all([refreshChats(), publishProviderSnapshot()]);
  }
  onMount(() => {
    let disposed = false;
    let stop: (() => void) | undefined;
    let stopOwner: (() => void) | undefined;
    let authRevision = 0;
    const metadata = call("data_info")
      .then((info) => {
        if (!disposed && authRevision === 0) {
          setLegacyAvailable(info?.legacyAvailable === true);
          setGuestGeneration(info?.ownerGeneration);
        }
      })
      .catch(() => {});
    void Promise.all([metadata, readAccount()])
      .then(([, user]) => {
        if (!disposed && authRevision === 0 && user?.id) setIdentity(user);
      })
      .catch((e) => {
        if (disposed || authRevision !== 0) return;
        if (
          import.meta.env.DEV &&
          /auth_status.*not found/i.test(errorMessage(e))
        )
          setNeedsRestart(true);
        else setNotice(errorMessage(e));
      })
      .finally(async () => {
        await metadata;
        if (!disposed) setChecking(false);
      });
    function staleEvent(previous: unknown) {
      return (
        typeof previous === "string" &&
        !!ownerGeneration() &&
        previous !== ownerGeneration()
      );
    }
    void listen("omniwright_session_expired", ({ payload }) => {
      if (disposed || staleEvent(payload)) return;
      const revision = ++authRevision;
      if (identity()) {
        setExpired(true);
        resetAccountView();
      }
      void readAccount()
        .then((user) => {
          if (!disposed && revision === authRevision && user) signedIn(user);
        })
        .catch((error) => {
          if (!disposed && revision === authRevision)
            setNotice(errorMessage(error));
        });
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    void listen("omniwright_owner_changed", async ({ payload }) => {
      if (disposed || staleEvent(payload)) return;
      const version = ++authRevision;
      batch(() => {
        setExpired(true);
        resetAccountView();
        setCodeVisited(false);
      });
      try {
        const user = await readAccount();
        if (disposed || version !== authRevision) return;
        if (user) signedIn(user);
        else await returnToGuest(true);
      } catch (error) {
        if (!disposed && version === authRevision)
          setNotice(errorMessage(error));
      }
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stopOwner = unlisten;
      })
      .catch(() => {});
    onCleanup(() => {
      disposed = true;
      stop?.();
      stopOwner?.();
    });
  });
  onMount(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen<import("./api").NativeEvent>(
      "code_background_event",
      (event) => {
        if (
          disposed ||
          (event.payload.ownerGeneration &&
            event.payload.ownerGeneration !== ownerGeneration())
        )
          return;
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
  const workspaces = editors.map((editor) => {
    const [selected, setSelected] = createSignal<string | null>(null);
    const [dirty, setDirty] = createSignal(false);
    const [draft, setDraft] = createSignal(false);
    const [request, setRequest] = createSignal(0);
    return {
      ...editor,
      selected,
      setSelected,
      dirty,
      setDirty,
      draft,
      setDraft,
      request,
      setRequest,
      release: undefined as (() => Promise<boolean>) | undefined,
    };
  });
  const workspaceFor = (path: string) =>
    workspaces.find((editor) => editor.path === path);
  const designDirty = () => workspaces.some((editor) => editor.dirty());
  async function checkDesignRelease() {
    await flushTextDrafts();
    const clean = await Promise.all(
      workspaces.map((editor) => editor.release?.() ?? !editor.dirty()),
    );
    return clean.every(Boolean);
  }
  const [contextOwner, setContextOwner] = createSignal<string | null>(null);
  const [codeDirty, setCodeDirty] = createSignal(false);
  const [codeNavigationBlocked, setCodeNavigationBlocked] = createSignal(false);
  const [codeSidebarCollapsed, setCodeSidebarCollapsed] = createSignal(false);
  const [codeProject, setCodeProject] = createSignal<string>();

  const [homeDraft, setHomeDraft] = createSignal(false);
  const [codeDraft, setCodeDraft] = createSignal(false);

  const hasDrafts = () =>
    homeDraft() || codeDraft() || workspaces.some((editor) => editor.draft());
  const [restoring, setRestoring] = createSignal(false);
  async function checkSavedWork(action: string) {
    if (
      codeDirty() ||
      hasDrafts() ||
      activeChats().length ||
      !(await checkDesignRelease()) ||
      activeChats().length ||
      codeDirty() ||
      designDirty() ||
      hasDrafts()
    )
      throw Error(
        `Save your edits, send or clear chat drafts, and stop active requests before ${action}.`,
      );
  }

  const [codeVisited, setCodeVisited] = createSignal(
    location.hash.startsWith("#/code"),
  );
  const [selected, setSelected] = createSignal<string | null>(null),
    [mode, setMode] = createSignal<ProviderId>("auto"),
    [theme, setTheme] = createSignal<ThemePreference>(initial.theme),
    [sidebarCollapsed, setSidebarCollapsed] = createSignal(
      initial.sidebarCollapsed,
    ),
    [activeChats, setActiveChats] = createSignal<string[]>([]),
    [page, setPage] = createSignal(normalize(location.hash.slice(1) || "/")),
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
    else {
      const editor = workspaceFor(page());
      if (editor) setContextOwner(editor.selected());
    }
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
  const navigate = (path: string) => {
    path = normalize(path);
    location.hash = path;
    setPage(path);
    setMobile(false);
  };
  const followLink = (
    event: MouseEvent & { currentTarget: HTMLAnchorElement },
  ) => {
    event.preventDefault();
    navigate(event.currentTarget.hash.slice(1));
  };
  const [settingsReturn, setSettingsReturn] = createSignal("/");
  const codeName = () => moduleStatus("code")?.listing.name ?? "Code";
  const unavailable = (path: string) => {
    const id = path === "/code" ? "code" : workspaceFor(path)?.id;
    return id ? !inSidebar(id) : false;
  };
  const isChatPage = () =>
    ["/", "/code", "/design"].includes(page()) || !!workspaceFor(page());
  createEffect(() => {
    if (!member()) return;
    if (page() === "/design") {
      const first = editors.find((editor) => inSidebar(editor.id));
      if (!first && !modulesLoaded()) return;
      const path = first?.path ?? "/plugins";
      history.replaceState(null, "", "#" + path);
      setPage(path);
      return;
    }
    if (modulesLoaded() && unavailable(page())) {
      history.replaceState(null, "", "#/plugins");
      setPage("/plugins");
      setMobile(false);
      return;
    }
    if (isChatPage() && !unavailable(page())) setSettingsReturn(page());
    if (modulesLoaded() && unavailable(settingsReturn()))
      setSettingsReturn("/");
    if (page() === "/code") setCodeVisited(true);
  });
  const hasSidebar = () =>
    page() === "/" ||
    (page() === "/code" && member()) ||
    page().startsWith("/settings");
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
      : conversations().filter((c) => !unavailable("/" + c.workspace));
  async function refreshChats() {
    const version = ++searchVersion;
    try {
      const [rows, jobs, metadata] = await Promise.all([
        call("list_conversations", { query: query() }),
        call("active_chats"),
        member() && inSidebar("code") ? call("code_session_index") : {},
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
    const result = await call("provider_accounts");
    const rows = needsRestart()
      ? result.filter(
          (a) =>
            a.id === "default" && !["api", "orchestrator"].includes(a.provider),
        )
      : result;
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
  async function newChat() {
    if (accountPage()) {
      navigate("/");
      return;
    }
    const editor = workspaceFor(page());
    if (editor) {
      editor.setRequest((value) => value + 1);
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
      const epoch = accountEpoch;
      if (isChatPage() && !document.hidden)
        void call("active_chats")
          .then((rows) => {
            if (!disposed && epoch === accountEpoch)
              setActiveChats(rows.map((row) => row.conversationId));
          })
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
        const clean = await checkDesignRelease();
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
        const designClean = await checkDesignRelease();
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
    void listen<{ ownerGeneration: string }>(
      "provider_account_updated",
      ({ payload }) => {
        if (disposed || payload.ownerGeneration !== ownerGeneration()) return;
        void publishProviderSnapshot().catch((error) =>
          setNotice(errorMessage(error)),
        );
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlistenAccounts = stop;
      })
      .catch((error) => setNotice(errorMessage(error)));
    void listen<{ ownerGeneration: string; requests: PermissionRequest[] }>(
      "agent_permissions_updated",
      (event) => {
        if (!disposed && event.payload.ownerGeneration === ownerGeneration())
          setPermissions(event.payload.requests);
      },
    )
      .then((stop) => {
        if (disposed) stop();
        else unlistenPermissions = stop;
      })
      .catch((error) => setNotice(errorMessage(error)));
    void listen<{ ownerGeneration: string; request: PermissionRequest }>(
      "agent_permission",
      (event) => {
        if (!disposed && event.payload.ownerGeneration === ownerGeneration())
          setPermissions((rows) => [
            ...rows.filter(
              (row) => row.ticket !== event.payload.request.ticket,
            ),
            event.payload.request,
          ]);
      },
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
          if (member()) window.dispatchEvent(new Event("code-command-palette"));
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
      inert={restoring() || expired()}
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
        <Show when={member() && inSidebar("code")}>
          <a
            class="rail-control"
            classList={{ active: page() === "/code" }}
            aria-current={page() === "/code" ? "page" : undefined}
            href="#/code"
            aria-label={codeName()}
            title={codeName()}
            onClick={followLink}
          >
            <PluginLogo listing={moduleStatus("code")?.listing} size={22} />
            <span class="rail-label">{codeName()}</span>
          </a>
        </Show>
        <For each={editors}>
          {(editor) => (
            <Show when={member() && inSidebar(editor.id)}>
              <a
                class="rail-control"
                classList={{ active: page() === editor.path }}
                aria-current={page() === editor.path ? "page" : undefined}
                href={"#" + editor.path}
                aria-label={editor.name}
                title={editor.name}
                onClick={followLink}
              >
                <PluginLogo
                  listing={moduleStatus(editor.id)?.listing}
                  size={21}
                />
                <span class="rail-label">{editor.name}</span>
              </a>
            </Show>
          )}
        </For>
        <Show when={member()}>
          <a
            class="rail-control"
            classList={{ active: page() === "/plugins" }}
            aria-current={page() === "/plugins" ? "page" : undefined}
            href="#/plugins"
            aria-label="Plugins"
            title="Plugins"
            onClick={followLink}
          >
            <Puzzle size={20} />
            <span class="rail-label">Plugins</span>
          </a>
        </Show>
        <a
          class="rail-control"
          classList={{ active: tasksPage() }}
          aria-current={tasksPage() ? "page" : undefined}
          href="#/tasks"
          aria-label="Tasks"
          title="Tasks"
          onClick={followLink}
        >
          <ListChecks size={20} />
          <span class="rail-label">Tasks</span>
        </a>
        <a
          class="rail-control rail-account"
          href="#/settings/account"
          title={identity()?.email ?? "Sign in to Omniwright"}
          aria-label={
            identity() ? "Omniwright account" : "Sign in to Omniwright"
          }
          aria-current={page() === "/settings/account" ? "page" : undefined}
          classList={{ active: page() === "/settings/account" }}
          onClick={followLink}
        >
          <CircleUserRound size={20} />
        </a>
        <a
          class="rail-control rail-settings"
          classList={{
            active: page().startsWith("/settings") && !accountPage(),
          }}
          aria-current={
            page().startsWith("/settings") && !accountPage()
              ? "page"
              : undefined
          }
          href="#/settings"
          aria-label="Settings"
          title="Settings"
          onClick={(event) => {
            setSidebarCollapsed(false);
            followLink(event);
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
                    aria-label={newSessionLabel()}
                    onClick={() => void newChat()}
                  >
                    <SquarePen size={17} />
                    <span>{newSessionLabel()}</span>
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
                      <PluginLogo
                        listing={moduleStatus("code")?.listing}
                        size={14}
                      />{" "}
                      Coding tasks
                    </a>
                    <For each={editors}>
                      {(editor) => (
                        <Show when={inSidebar(editor.id)}>
                          <a href={"#" + editor.path}>
                            <PluginLogo
                              listing={moduleStatus(editor.id)?.listing}
                              size={14}
                            />{" "}
                            {editor.name}
                          </a>
                        </Show>
                      )}
                    </For>
                    <a href="#/settings/memory">
                      <Brain size={12} /> Context &amp; memory
                    </a>
                    <a href="#/settings">
                      <Plug size={12} /> Providers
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
                  <Show when={!member()}>
                    <button
                      class="button button-ghost ow-signin"
                      onClick={() => navigate("/settings/account")}
                    >
                      Sign in
                    </button>
                  </Show>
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
                onClick={followLink}
              >
                Return to{" "}
                {settingsReturn() === "/code"
                  ? "Code"
                  : (workspaceFor(settingsReturn())?.name ?? "Chat")}
              </a>
              <h2>Settings</h2>
              <For
                each={[
                  ["/settings/account", "Account"],
                  ["/settings", "Providers"],
                  ["/settings/orchestrators", "Orchestrators"],
                  ["/settings/theme", "Theme"],
                  ["/settings/memory", "Memory"],
                  ["/settings/preferences", "Preferences"],
                  ["/settings/updates", "Updates"],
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
                    onClick={followLink}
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
        <Show when={needsRestart()}>
          <div class="notice" role="status">
            Restart the desktop to enable Omniwright accounts.
            <button
              class="button button-outline"
              onClick={async () => {
                try {
                  await checkSavedWork("restarting Omniwright");
                  await call("module_restart");
                } catch (error) {
                  setNotice(errorMessage(error));
                }
              }}
            >
              Restart desktop
            </button>
          </div>
        </Show>
        <Show when={notice()}>
          <div class="notice" role="alert">
            {notice()}
            <button aria-label="Dismiss error" onClick={() => setNotice("")}>
              <X size={15} />
            </button>
          </div>
        </Show>
        <Show when={member() && copyOffer() && page() !== "/"}>
          <div class="notice" role="status">
            Review your guest draft in Chat within two minutes of signing in.
            <button onClick={() => navigate("/")}>Review in Chat</button>
            <button onClick={() => setCopyOffer(undefined)}>
              Keep separate
            </button>
          </div>
        </Show>
        <Show when={legacyAvailable() && page() === "/"}>
          <div class="notice" role="status">
            Earlier local data is preserved separately. Sign in and review it in
            Data and backups before importing it into an account.
            <button onClick={() => navigate("/settings/data")}>
              Review data
            </button>
            <button onClick={() => setLegacyAvailable(false)}>Later</button>
          </div>
        </Show>
        <div class={`chat-surface ${page() !== "/" ? "is-hidden" : ""}`}>
          <Show
            when={
              !checking() &&
              !expired() &&
              (ownerGeneration() || identity()?.id || "guest")
            }
            keyed
          >
            {(_owner) => (
              <Chat
                storageKey={storageKey()}
                ownerGeneration={ownerGeneration()}
                guest={!member()}
                onGuestDraft={setGuestDraft}
                guestCopy={draftForMember()}
                copyRecipient={identity()?.email}
                dismissGuestCopy={() => setCopyOffer(undefined)}
                outlineFor={outlineFor()}
                dismissOutline={() => setOutlineFor(undefined)}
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
            )}
          </Show>
        </div>
        <Show
          when={
            member() &&
            codeVisited() &&
            inSidebar("code") &&
            (ownerGeneration() || identity()?.id)
          }
          keyed
        >
          {(_owner) => (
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
                        imagePicker={(conversationId, root) => (
                          <Show when={conversationId + "\0" + root} keyed>
                            <CodeImagePicker owner={storageKey()} conversationId={conversationId} root={root} />
                          </Show>
                        )}
                        onDirty={setCodeDirty}
                        onNavigationBlocked={setCodeNavigationBlocked}
                        onToggleNavigation={() => {
                          if (window.innerWidth < 1000) setMobile(!mobile());
                          else setCodeSidebarCollapsed(!codeSidebarCollapsed());
                        }}
                        chat={{
                          storageKey: storageKey(),
                          ownerGeneration: ownerGeneration(),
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
          )}
        </Show>
        <Show when={member() ? ownerGeneration() || storageKey() : null} keyed>
          {(_owner) => (
            <For each={workspaces}>
              {(editor) => (
                <Show when={inSidebar(editor.id)}>
                  <div
                    class="design-surface"
                    classList={{ "is-hidden": page() !== editor.path }}
                    aria-hidden={page() !== editor.path}
                    inert={page() !== editor.path}
                  >
                    <Design
                      storageKey={storageKey()}
                      ownerGeneration={ownerGeneration()}
                      kind={editor.kind}
                      onDraftChange={editor.setDraft}
                      onSelected={editor.setSelected}
                      onDirty={editor.setDirty}
                      onReleaseCheck={(check) => {
                        editor.release = check;
                      }}
                      createRequest={editor.request()}
                      active={page() === editor.path}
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
                </Show>
              )}
            </For>
          )}
        </Show>
        <Show when={accountPage() && !expired() && !needsRestart()}>
          <Show
            when={!checking()}
            fallback={<div role="status">Checking account…</div>}
          >
            <Account
              user={identity()}
              guestDraft={draftForSignIn()}
              reason={reason()}
              onLogin={finishLogin}
              onLogout={signOut}
              onOutline={
                protectedPage() && reason()
                  ? () => {
                      setOutlineFor(reason());
                      navigate("/");
                    }
                  : undefined
              }
              onChat={() => navigate("/")}
            />
          </Show>
        </Show>
        <Show when={expired()}>
          <Portal>
            <div
              class="modal-backdrop account-expired"
              role="dialog"
              aria-modal="true"
              aria-label="Session expired. Sign in to continue."
            >
              <Account
                user={null}
                reason="Session expired. Sign in to resume your work."
                onLogin={finishLogin}
                onLogout={signOut}
                onChat={() => {
                  if (
                    (designDirty() ||
                      codeDirty() ||
                      codeDraft() ||
                      workspaces.some((e) => e.draft())) &&
                    !window.confirm(
                      "Returning to guest chat will discard unsaved plugin edits and drafts. Continue?",
                    )
                  )
                    return;
                  void returnToGuest(true).catch((error) =>
                    setNotice(errorMessage(error)),
                  );
                }}
              />
            </div>
          </Portal>
        </Show>
        <Show when={member() && page() === "/plugins" ? ownerGeneration() || storageKey() : null} keyed>
          {(_session) => (
            <DesktopPlugins
              checkSavedWork={checkSavedWork}
              owner={storageKey()}
            />
          )}
        </Show>
        <Show when={member() && tasksPage() ? ownerGeneration() || storageKey() : null} keyed>
          {(_session) => (
            <TaskConsole
              owner={storageKey()}
              onOpen={async (conversation, action, revision) => {
                const own = accountEpoch;
                await checkSavedWork("opening a task result");
                if (own !== accountEpoch || !member()) return;
                let plugin = action.split(".")[0];
                if (revision !== undefined) {
                  const saved = await call("get_design_project", {
                    id: conversation,
                  });
                  if (own !== accountEpoch || !member()) return;
                  if (saved.revision !== revision)
                    throw Error(
                      "The project changed since this check. Refresh the task and review its current saved revision.",
                    );
                }
                if (plugin === "host") {
                  const context = await call("get_conversation_context", {
                    conversationId: conversation,
                  });
                  if (own !== accountEpoch || !member()) return;
                  if (context.workspace === "code") plugin = "code";
                  else if (context.workspace === "design") {
                    const project = await call("get_design_project", {
                      id: conversation,
                    });
                    if (own !== accountEpoch || !member()) return;
                    plugin = ["images", "image", "photo", "vector"].includes(
                      project.kind,
                    )
                      ? "image"
                      : project.kind === "video"
                        ? "video"
                        : "uiux";
                  }
                }
                if (plugin === "code") {
                  setCodeSelected(conversation);
                  setCodeVisited(true);
                  navigate("/code");
                } else {
                  const editor = workspaces.find((w) => w.id === plugin);
                  if (editor) {
                    editor.setSelected(conversation);
                    navigate(editor.path);
                  } else {
                    setSelected(conversation);
                    navigate("/");
                  }
                }
              }}
            />
          )}
        </Show>
        <Show
          when={
            !checking() &&
            !expired() &&
            !accountPage() &&
            !isChatPage() &&
            page() !== "/plugins" &&
            !tasksPage() &&
            (ownerGeneration() || identity()?.id || "guest")
          }
          keyed
        >
          {(_owner) => (
            <Suspense
              fallback={
                <div class="panel-loading" role="status">
                  Loading...
                </div>
              }
            >
              <Panels
                guest={!member()}
                beforeRestore={() => checkSavedWork("importing local data")}
                onRestoreState={setRestoring}
                onRestored={() => location.reload()}
                page={page()}
                theme={theme()}
                beforeUpdate={() => checkSavedWork("installing an update")}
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
          )}
        </Show>
        <dialog
          ref={signOutDialog}
          class="confirm-dialog sign-out-dialog"
          aria-labelledby="sign-out-title"
          aria-describedby="sign-out-risks"
          onCancel={(event) => {
            event.preventDefault();
            finishSignOutPrompt(false);
          }}
        >
          <h2 id="sign-out-title">Sign out now?</h2>
          <div id="sign-out-risks">
            <For each={signOutRisks()}>{(risk) => <p>{risk}</p>}</For>
          </div>
          <div class="button-row">
            <button
              autofocus
              class="button button-outline"
              onClick={() => finishSignOutPrompt(false)}
            >
              Stay signed in
            </button>
            <button
              class="button button-primary"
              onClick={() => finishSignOutPrompt(true)}
            >
              Sign out now
            </button>
          </div>
        </dialog>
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
    </div>
  );
}

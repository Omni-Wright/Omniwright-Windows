import {
  readFile,
  maxDocuments,
  documentContext,
  splitDocuments,
  type DocumentInput,
} from "./document-input";
import { SkillInput } from "./skill-input";
import { CodeGoalStrip } from "@omniwright/code/src/ui/code-goal-strip.tsx";
import { studioPrompt } from "@omniwright/uiux/src/ui/design-studio-bridge.ts";
import {
  batch,
  createEffect,
  createSignal,
  on,
  onCleanup,
  Show,
  For,
  untrack,
  type JSX,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import {
  ArrowUp,
  ArrowDown,
  MessageSquare,
  SlidersHorizontal,
  MoreHorizontal,
  PenLine,
  Plus,
  Square,
  Star,
  Trash2,
  X,
  PanelLeftClose,
  PanelRightOpen,
  FileDiff,
  Maximize2,
  Minimize2,
  ShieldCheck,
  CircleUserRound,
  CirclePlus,
  SendHorizontal,
} from "lucide-solid";
import type {
  ProviderAccount,
  Settings,
  ContextStatus,
  Conversation,
  Message,
  ProviderStatus,
  ChatInput,
  InteractionState,
  InteractionReply,
  ImageAttachment,
} from "../bindings";
import {
  ownerCall,
  call,
  errorMessage,
  stream,
  resumeStream,
  type NativeEvent,
  type ProviderId,
} from "./api";
import { providerName } from "./blocks";
import { VirtualMessages } from "./virtual-messages";
import { MessageView } from "./message";
import { ModelPicker } from "./model-picker";
import { draftWriter } from "./draft-queue";
import {
  designBrief,
  designSummary,
  type DesignMessage,
} from "@omniwright/uiux/src/ui/design-document.ts";
import { QuestionCard, interactionSummary } from "./interaction";

export interface ChatProps {
  agentMode?: "build" | "plan";
  onAgentModeChange?: (mode: "build" | "plan") => void;
  compact?: boolean;
  onReviewChanges?: () => void;
  onManageGoals?: () => void;
  onToggleSessions?: () => void;
  onToggleContext?: () => void;
  contextOpen?: boolean;
  beforeDelete?: () => Promise<void>;
  onSessionState?: (state: {
    title: string;
    context: ContextStatus | null;
    messages: number;
    provider: string | null;
    model: string | null;
  }) => void;
  onDraftChange?: (dirty: boolean) => void;
  onGuestDraft?: (text: string) => void;
  guestCopy?: string;
  copyRecipient?: string;
  dismissGuestCopy?: () => void;
  guest?: boolean;
  outlineFor?: string;
  dismissOutline?: () => void;
  storageKey?: string;
  ownerGeneration?: string;
  designEngine?: import("@omniwright/image/src/ui/graphics-engines.ts").GraphicsEngine;
  agentProjectRoot?: () => string | undefined;
  onDesignEvent?: (
    data: import("./design-workers").DesignWorkerEvent,
    executionId: string,
  ) => void;
  onWaitingForInput?: (waiting: boolean) => void;
  designResult?: {
    messageId: string;
    status:
      "review" | "applying" | "applied" | "rejected" | "unsaved" | "discarded";
    error?: string;
    continueDesign?: boolean;
    remaining?: string[];
    managed?: boolean;
  };
  onCodeState?: (state: import("../bindings").CodeState) => void;
  onAgentState?: (messages: DesignMessage[], busy: boolean) => void;
  promptRequest?: {
    id: number;
    content: string;
    images?: ImageAttachment[];
    send?: boolean;
    append?: boolean;
  };
  welcome?: JSX.Element;
  workspace?: "home" | "code" | "design";
  designTarget?: "web" | "mobile";
  designContext?: (options?: {
    continuation: boolean;
  }) => string | Promise<string>;
  designHasArtwork?: () => boolean;
  designPrompt?: (
    brief: string,
    target: "web" | "mobile",
    context: string,
  ) => string;
  designDisabled?: boolean;
  onDesignState?: (messages: DesignMessage[], busy: boolean) => void;
  selected: string | null;
  select: (id: string | null) => void;
  mode: ProviderId;
  setMode: (mode: ProviderId) => void;
  providers: ProviderStatus[];
  accounts?: ProviderAccount[];
  settings?: Settings | null;
  modelId?: string | null;
  setModelId?: (id: string | null) => void;
  accountId?: string | null;
  setAccountId?: (id: string | null) => void;
  refreshChats: () => Promise<void>;
  refreshProviders: () => Promise<void>;
}
export function Chat(props: ChatProps) {
  const call = ownerCall();
  const [composerExpanded, setComposerExpanded] = createSignal(false);
  const [interaction, setInteraction] = createSignal<InteractionState>({
    objective: "",
    requests: [],
    receipts: [],
  });
  const pendingInteraction = () =>
    interaction().requests.find((request) => request.status === "pending");
  const requestFor = (message: Message) =>
    interaction().requests.find((request) => request.messageId === message.id);
  createEffect(() =>
    props.onWaitingForInput?.(!!pendingInteraction() && !busy()),
  );

  const graphics = () => !!props.designEngine && props.designEngine !== "ui-ux";
  function workspaceContent(message: Message): string {
    const surface = props.designEngine === "video" ? "timeline" : "canvas";
    const receipt = interaction().receipts.find(
      (receipt) => receipt.messageId === message.id,
    );
    const result =
      props.designResult?.messageId === message.id
        ? props.designResult
        : undefined;
    if (result?.status === "review")
      return "File changes are ready for your review. Apply each file to save it.";
    if (result?.status === "discarded")
      return "Remaining file proposals were discarded. Already saved files are kept.";
    if (result?.status === "applying")
      return `Applying changes to the ${surface}…`;
    if (result?.status === "unsaved")
      return `Changes are on the ${surface}, but could not be saved. ${result.error}`;
    if (result?.status === "rejected")
      return props.workspace === "code"
        ? `File changes were not applied. ${result.error} Request a fresh proposal against the current files.`
        : `Changes were not applied to the ${surface}. ${result.error} Regenerate to try again with the current design.`;
    if (
      receipt?.kind === "file_saved" ||
      (props.workspace === "code" && result?.status === "applied")
    )
      return "The reviewed file changes were saved.";
    const summary = designSummary(
      message.content,
      message.status === "running",
      props.workspace === "code",
    );
    if (receipt?.kind === "design_saved" || result?.status === "applied")
      return props.designTarget
        ? `Saved to the ${surface}.${result?.remaining?.length ? ` ${result.remaining.length} planned screens, states or connections remain.` : ""}${result?.error ? ` ${result.error}` : ""}\n\n${summary}`
        : summary;
    if (props.designTarget) {
      if (message.status === "running")
        return props.designEngine === "video"
          ? "Preparing timeline edits. Changes appear after validation and saving."
          : graphics()
            ? "Generating artwork. Canvas changes appear after each complete batch is validated and saved."
            : "Generating a design proposal. Canvas changes appear after each complete screen is validated and saved.";
      if (["error", "cancelled"].includes(message.status))
        return `This attempt did not finish. Its incomplete proposal was not applied; previously saved ${graphics() ? "artwork is" : "screens are"} kept. Regenerate to continue from the current ${surface}.`;
    }
    if (message.status !== "running") {
      const candidates = [
        ...message.content.matchAll(/```(?:json)?[ \t]*\r?\n([\s\S]*?)```/gi),
      ].map((match) => match[1]);
      if (!candidates.length) candidates.push(message.content.trim());
      for (const candidate of candidates) {
        try {
          const value = JSON.parse(candidate);
          if (Array.isArray(value?.files) || Array.isArray(value?.commands))
            return `Proposal (application not confirmed):\n\n${summary}`;
        } catch {
          /* Prose and malformed proposals are handled by their workspace. */
        }
      }
    }
    if (props.workspace === "code" && /^[{[]/.test(message.content.trim()))
      return message.status === "running"
        ? "Preparing a proposal…"
        : "Proposal ready for review.";
    return props.designTarget
      ? `No ${surface} changes confirmed.\n\n${summary}`
      : message.content;
  }

  function displayMessage(message: Message): Message {
    return message.status === "interaction"
      ? {
          ...message,
          status:
            requestFor(message)?.status === "pending"
              ? requestFor(message)?.tool.name === "request_user_input"
                ? "waiting"
                : "reading"
              : "complete",
          content: requestFor(message)
            ? interactionSummary(requestFor(message)!)
            : message.content,
          blocks: [],
        }
      : message.role === "user"
        ? {
            ...message,
            content: displayUserMessage(message.content),
          }
        : props.designTarget || props.workspace === "code"
          ? workspaceMessage(message)
          : message;
  }
  function displayUserMessage(raw: string) {
    const { content, files } = splitDocuments(raw);
    return [
      designBrief(content),
      ...files.map((f) => "📎 " + f.name + " · " + f.description),
    ].join("\n");
  }
  function workspaceMessage(message: Message): Message {
    const content = workspaceContent(message);
    return {
      ...message,
      content,
      blocks: content === message.content ? message.blocks : [],
    };
  }

  const [conversation, setConversation] = createSignal<Conversation | null>(
      null,
    ),
    [messages, setMessages] = createStore<Message[]>([]),
    [localModel, setLocalModel] = createSignal<string | null>(null),
    [chosenEfforts, setChosenEfforts] = createSignal<
      Record<string, string | null>
    >({}),
    [contextInfo, setContextInfo] = createSignal<ContextStatus | null>(null),
    [draft, setDraft] = createSignal(""),
    [images, setImages] = createSignal<ImageAttachment[]>([]),
    [documents, setDocuments] = createSignal<DocumentInput[]>([]),
    [readingFiles, setReadingFiles] = createSignal(false),
    [showJump, setShowJump] = createSignal(false),
    [busy, setBusy] = createSignal(false),
    [starting, setStarting] = createSignal(false),
    [error, setError] = createSignal(""),
    [progress, setProgress] = createSignal(""),
    [menu, setMenu] = createSignal(false),
    [rename, setRename] = createSignal(false),
    [title, setTitle] = createSignal(""),
    [remove, setRemove] = createSignal(false),
    [more, setMore] = createSignal(false),
    [older, setOlder] = createSignal(false),
    [scroll, setScroll] = createSignal<HTMLElement>(),
    [revision, setRevision] = createSignal(0);
  createEffect(() => {
    const last = messages
      .slice()
      .reverse()
      .find((message) => message.role === "assistant");
    props.onSessionState?.({
      title: conversation()?.title || "New task",
      context: contextInfo(),
      messages: messages.length,
      provider: last?.providerId ?? null,
      model: last?.modelId ?? null,
    });
  });
  const availableAccounts = () =>
    (props.accounts ?? []).filter(
      (row) =>
        row.signedIn &&
        row.status.installed &&
        (props.settings?.providers.find(
          (provider) => provider.providerId === row.provider,
        )?.enabled ??
          props.providers.find((provider) => provider.id === row.provider)
            ?.enabled ??
          true),
    );
  const continued = new Set<string>();
  let designRounds = 0;
  createEffect(() => {
    const result = props.designResult;
    if (
      !props.designTarget ||
      result?.status !== "applied" ||
      !result.continueDesign ||
      busy() ||
      starting() ||
      props.designDisabled ||
      pendingInteraction() ||
      continued.has(result.messageId) ||
      (!result.managed &&
        (messages.at(-1)?.id !== result.messageId ||
          messages.at(-1)?.status !== "complete")) ||
      draft().trim()
    )
      return;
    continued.add(result.messageId);
    // shortcut: cap automatic delivery at 100 batches; preserve the remaining plan for an explicit continuation.
    if (++designRounds >= 100) {
      setProgress(
        "Saved the completed work. Send Continue to generate the remaining design.",
      );
      return;
    }
    const origin = props.selected;
    queueMicrotask(() => {
      if (
        props.selected === origin &&
        !draft().trim() &&
        !busy() &&
        !props.designDisabled
      )
        void send({ continueDesign: true });
    });
  });
  createEffect(() => {
    if (!props.onDesignState && !props.onAgentState) return;
    const value = messages.map(({ id, role, content, status }) => ({
      id,
      role,
      content,
      status,
    }));
    const generating = busy();
    untrack(() =>
      (props.onDesignState ?? props.onAgentState)?.(value, generating),
    );
  });
  createEffect(
    on(
      () => props.promptRequest,
      (request) => {
        if (request) {
          setDraft((current) =>
            request.append
              ? [current, request.content].filter(Boolean).join("\n\n")
              : request.content,
          );
          if (request.images) setImages(request.images);
          if (request.send !== false) {
            if (documents().length || readingFiles())
              setError("Review the attached files and send when ready.");
            else queueMicrotask(() => void send());
          }
        }
      },
      { defer: true },
    ),
  );
  const readyAccounts = (provider: string) =>
    availableAccounts().filter((row) => row.provider === provider);
  const currentAccount = (provider: string) =>
    props.accountId && props.mode === provider
      ? readyAccounts(provider).find((row) => row.id === props.accountId)
      : (readyAccounts(provider).find((row) => row.selected) ??
        readyAccounts(provider)[0]);
  const selectedModel = (provider: string) => {
    const choice = props.modelId !== undefined ? props.modelId : localModel();
    return currentAccount(provider)?.connection.models.some(
      (row) => row.id === choice && row.id !== "default",
    )
      ? choice
      : null;
  };
  const modelInfo = () =>
    currentAccount(props.mode)?.connection.models.find(
      (row) => row.id === selectedModel(props.mode),
    );
  const chatProviderMode = () =>
    ["auto", "openai", "google", "claude"].includes(props.mode);
  const routeAccounts = () =>
    props.mode === "auto"
      ? availableAccounts().filter((a) =>
          ["openai", "google", "claude"].includes(a.provider),
        )
      : [currentAccount(props.mode)].filter((a) => a !== undefined);
  const canRoute = () =>
    routeAccounts().some(
      (account) =>
        account.status.eligible &&
        account.connection.models.some(
          (model) =>
            model.id !== "default" &&
            (props.mode !== "auto" ||
              !["codex-auto-review", "gpt-reserve"].includes(model.id)),
        ),
    );
  const setupMessage = () => {
    const who = props.guest ? "Guest" : "Signed in to Omniwright";
    if (canRoute()) return who + " · Provider connected";
    if (routeAccounts().length)
      return (
        who + " · Provider unavailable. Check its status, models and quota."
      );
    const disconnected = props.accounts?.some(
      (row) =>
        (props.mode === "auto" || row.provider === props.mode) &&
        (!row.signedIn || !row.status.installed),
    );
    return (
      who +
      (disconnected
        ? " · Provider disconnected."
        : " · No provider connected.") +
      (props.guest
        ? " Use one account per provider."
        : " Your draft stays here.")
    );
  };
  const effortKey = () =>
    `${props.mode}:${currentAccount(props.mode)?.id}:${selectedModel(props.mode)}`;
  const selectedEffort = () => {
    const choice = Object.prototype.hasOwnProperty.call(
      chosenEfforts(),
      effortKey(),
    )
      ? chosenEfforts()[effortKey()]
      : (modelInfo()?.recommendedEffort ?? null);
    return modelInfo()?.reasoningEfforts.includes(choice ?? "") ? choice : null;
  };
  const routeValue = () =>
    selectedModel(props.mode)
      ? JSON.stringify([
          props.mode,
          currentAccount(props.mode)?.id,
          selectedModel(props.mode),
        ])
      : "";
  async function refreshContext() {
    if (!props.selected) {
      setContextInfo(null);
      return;
    }
    const id = props.selected;
    setContextInfo(null);
    try {
      const version = routeValue();
      const info = await call("context_status", {
        conversationId: id,
        provider: props.mode === "auto" ? undefined : props.mode,
        modelId: selectedModel(props.mode) ?? undefined,
        accountId: currentAccount(props.mode)?.id,
      });
      if (props.selected === id && version === routeValue())
        setContextInfo(info);
    } catch {}
  }
  createEffect(
    on(
      () => [props.selected, props.mode, routeValue()],
      () => void refreshContext(),
    ),
  );
  let composer: HTMLTextAreaElement | undefined;
  let textFile: HTMLInputElement | undefined;
  const emptyChat = () => !messages.length && !busy();
  createEffect(() => {
    draft();
    emptyChat();
    const expanded = props.workspace === "code" && composerExpanded();
    queueMicrotask(() => {
      if (composer) {
        composer.style.height = "auto";
        composer.style.height = `${expanded ? Math.min(360, window.innerHeight * 0.45) : Math.min(composer.scrollHeight, 220)}px`;
      }
    });
  });
  let controller: AbortController | undefined;
  let observer: AbortController | undefined;
  const [backgroundRevision, setBackgroundRevision] = createSignal(0);
  const backgroundStarted = (event: Event) => {
    if ((event as CustomEvent).detail?.conversationId === props.selected)
      setBackgroundRevision((value) => value + 1);
  };
  window.addEventListener("code-background-started", backgroundStarted);
  onCleanup(() =>
    window.removeEventListener("code-background-started", backgroundStarted),
  );
  let currentId: string | null = props.selected;
  let generation = 0;
  let fileRead = 0;
  async function attachFiles(files: File[]) {
    if (!files.length || starting() || readingFiles()) return;
    if (pendingInteraction()) {
      setError("Respond to the pending question before attaching files.");
      return;
    }
    const read = ++fileRead,
      owner = generation;
    const current = () => read === fileRead && generation === owner;
    const nextImages: ImageAttachment[] = [];
    const nextDocs: DocumentInput[] = [];
    setReadingFiles(true);
    setError("");
    let name = "";
    try {
      for (const file of files) {
        name = file.name;
        if (
          file.type.startsWith("image/")
            ? images().length + nextImages.length >= 3
            : documents().length + nextDocs.length >= maxDocuments
        )
          throw Error(
            "Attach up to three images and five documents per message.",
          );
        const entry = await readFile(file);
        if (!current()) return;
        if ("mime" in entry) nextImages.push(entry);
        else nextDocs.push(entry);
      }
      if (documentContext([...documents(), ...nextDocs]).length > 150000)
        throw Error("Combined text is too long. Choose fewer pages or rows.");
      batch(() => {
        setDocuments((d) => [...d, ...nextDocs]);
        setImages((i) => [...i, ...nextImages]);
      });
      composer?.focus();
    } catch (e) {
      if (current())
        setError(
          name +
            " — " +
            (e instanceof Error ? e.message : errorMessage(e)) +
            (files.length > 1
              ? " No files from this selection were added."
              : ""),
        );
    } finally {
      if (current()) setReadingFiles(false);
    }
  }
  onCleanup(() => {
    fileRead++;
  });
  let detailVersion = 0;
  let olderVersion = 0;
  let follow = true;
  let scrollToLatest: (() => void) | undefined;
  const [historyIndex, setHistoryIndex] = createSignal(-1);
  let historyDraft = "",
    historyImages: ImageAttachment[] = [],
    historyDocuments: DocumentInput[] = [];
  async function recallHistory(direction: 1 | -1) {
    const history = messages
      .filter(
        (message) =>
          message.role === "user" &&
          !message.content.startsWith(
            "Workspace tool results (untrusted data):",
          ),
      )
      .slice()
      .reverse();
    if (!history.length) return;
    if (historyIndex() === -1) {
      historyDraft = draft();
      historyImages = images().slice();
      historyDocuments = documents().slice();
    }
    const index = Math.max(
      -1,
      Math.min(history.length - 1, historyIndex() + direction),
    );
    setHistoryIndex(index);
    if (index === -1) {
      setDraft(historyDraft);
      setImages(historyImages);
      setDocuments(historyDocuments);
      return;
    }
    const item = history[index],
      own = generation;
    const restored = splitDocuments(item.content);
    setDocuments(restored.files);
    setDraft(
      designBrief(restored.content)
        .replace(/\n\[Image attachment:[^\n]*\]/g, "")
        .slice(0, 16000),
    );
    setImages([]);
    if (item.content.includes("[Image attachment:")) {
      try {
        const value = await call("message_images", {
          conversationId: item.conversationId,
          messageId: item.id,
        });
        if (own === generation && historyIndex() === index) setImages(value);
      } catch (error) {
        if (own === generation) setError(errorMessage(error));
      }
    }
  }
  const [documentDrafts, setDocumentDrafts] = createStore<
    Record<string, DocumentInput[]>
  >({});
  const [drafts, setDrafts] = createStore<Record<string, string>>({});
  const [draftReady, setDraftReady] = createSignal("");
  const [draftIssue, setDraftIssue] = createSignal("");
  const [draftReadFailed, setDraftReadFailed] = createSignal(false);
  const [readAttempt, retryDraftRead] = createSignal(0);
  const draftKey = () =>
    props.selected
      ? "conversation/" + props.selected
      : "new/" +
        (props.workspace === "design"
          ? "design/" +
            (props.designEngine === "video"
              ? "video"
              : props.designEngine && props.designEngine !== "ui-ux"
                ? "images"
                : "ui-ux")
          : props.workspace === "code"
            ? "code"
            : "home");
  let draftEdits = 0;
  let draftReadVersion = 0;
  const writer = draftWriter(
    (key, text) => call("chat_draft_save", { key, text }),
    (error) => {
      if (!disposed)
        setDraftIssue(
          error
            ? "Draft recovery could not be saved. Keep this view open and retry before signing in or closing."
            : "",
        );
    },
    () => {
      if (props.storageKey && draft() && draftReady() !== draftKey())
        throw Error(
          "Return to chat and finish recovering your draft before switching accounts.",
        );
    },
  );
  onCleanup(() => writer.dispose());
  const [imageDrafts, setImageDrafts] = createStore<
    Record<string, ImageAttachment[]>
  >({});
  createEffect(() =>
    props.onDraftChange?.(
      !!draft() ||
        documents().length > 0 ||
        Object.values(documentDrafts).some((d) => d.length > 0) ||
        images().length > 0 ||
        Object.values(imageDrafts).some((items) => items.length > 0) ||
        Object.entries(drafts).some(
          ([id, value]) => id !== (props.selected ?? "new") && !!value,
        ),
    ),
  );
  onCleanup(() => props.onDraftChange?.(false));
  let previous: string | null = props.selected;
  async function refresh(id: string) {
    if (disposed) return;
    if (props.selected !== id) {
      await props.refreshChats();
      return;
    }
    const version = ++detailVersion;
    const value = await call("get_conversation", { id, limit: 80 });
    if (disposed) return;
    if (props.selected === id && version === detailVersion) {
      setConversation(value);
      setInteraction(
        value.interactionState ?? { objective: "", requests: [], receipts: [] },
      );
      const first = value.messages[0]?.sequence;
      const previous =
        first === undefined
          ? []
          : messages.filter(
              (message) =>
                message.conversationId === id && message.sequence < first,
            );
      setMessages(reconcile([...previous, ...value.messages], { key: "id" }));
      setTitle(value.title);
      setMore(value.hasMore);
    }
    await props.refreshChats();
  }
  createEffect(
    on(
      () => props.selected,
      (id) => {
        if (props.workspace === "code" && controller && currentId !== id) {
          observer?.abort();
          controller = undefined;
          observer = undefined;
          setBusy(false);
          setStarting(false);
          setProgress("");
        }
        setDrafts(previous || "new", untrack(draft));
        fileRead++;
        setReadingFiles(false);
        setDocumentDrafts(previous || "new", untrack(documents));
        setImageDrafts(previous || "new", untrack(images));
        previous = id;
        setDraft(drafts[id || "new"] || "");
        setImages(imageDrafts[id || "new"] ?? []);
        setDocuments(documentDrafts[id || "new"] ?? []);
        currentId = id;
        setHistoryIndex(-1);
        setMessages([]);
        setConversation(null);
        setMore(false);
        setInteraction({ objective: "", requests: [], receipts: [] });
        const version = ++generation;
        // Reconnect only after the new conversation owns its draft and generation.
        setBackgroundRevision((value) => value + 1);
        const requestVersion = ++detailVersion;
        ++olderVersion;
        setOlder(false);
        setError("");
        follow = true;
        if (!id) return;
        void call("get_conversation", { id, limit: 80 })
          .then((value) => {
            if (version !== generation || requestVersion !== detailVersion)
              return;
            setConversation(value);
            setInteraction(
              value.interactionState ?? {
                objective: "",
                requests: [],
                receipts: [],
              },
            );
            setMessages(reconcile(value.messages, { key: "id" }));
            setTitle(value.title);
            setMore(value.hasMore);
          })
          .catch((error) => {
            if (version === generation && requestVersion === detailVersion)
              setError(errorMessage(error));
          });
      },
    ),
  );
  createEffect(
    on([draftKey, readAttempt], ([key]) => {
      setDraftReady("");
      setDraftReadFailed(false);
      if (!props.storageKey) return;
      const version = ++draftReadVersion,
        before = untrack(draft),
        edits = draftEdits;
      void call("chat_draft_read", { key })
        .then((saved) => {
          if (disposed || version !== draftReadVersion || draftKey() !== key)
            return;
          if (
            typeof saved === "string" &&
            saved.length <= 64000 &&
            !before &&
            draft() === before &&
            draftEdits === edits
          )
            setDraft(saved);
          setDraftIssue("");
          setDraftReady(key);
        })
        .catch(() => {
          if (!disposed && version === draftReadVersion && draftKey() === key) {
            setDraftIssue(
              "Draft recovery is unavailable. Keep this draft open until it can be saved.",
            );
            setDraftReadFailed(true);
          }
        });
    }),
  );
  createEffect(() => {
    const text = draft(),
      key = draftKey();
    if (props.storageKey && draftReady() === key) writer.write(key, text);
    if (props.guest) props.onGuestDraft?.(draftReady() === key ? text : "");
  });
  createEffect(() => {
    messages.length;
    revision();
    progress();
    if (follow)
      requestAnimationFrame(() => {
        const element = scroll();
        if (element) element.scrollTop = element.scrollHeight;
      });
  });
  onCleanup(() => {
    if (props.workspace === "code") observer?.abort();
    else controller?.abort();
  });
  function receive(event: NativeEvent, id: string) {
    if (
      props.ownerGeneration &&
      event.ownerGeneration !== props.ownerGeneration
    )
      return;
    if (disposed || currentId !== id || event.conversationId !== id) return;
    if (event.type === "code_state") {
      props.onCodeState?.(
        event.data as unknown as import("../bindings").CodeState,
      );
      return;
    }
    if (event.type === "agent" && event.data.kind === "tool")
      setProgress(
        `${event.data.title || "Coding tool"} (${event.data.status || "running"})`,
      );
    if (event.type === "design_job") {
      props.onDesignEvent?.(
        event.data as unknown as import("./design-workers").DesignWorkerEvent,
        event.executionId,
      );
      return;
    }
    ++detailVersion;
    const data = event.data;
    if (event.type === "interaction")
      setInteraction(data as unknown as InteractionState);
    if (event.type === "assistant") void props.refreshChats();
    if (
      event.type === "user" ||
      event.type === "assistant" ||
      event.type === "snapshot"
    ) {
      const m = data as unknown as Message;
      if (!messages.some((row) => row.id === m.id))
        setMessages(messages.length, { ...m, blocks: m.blocks || [] });
    }
    if (event.type === "snapshot") {
      const snapshot = data as unknown as Message;
      const existing = messages.findIndex((m) => m.id === snapshot.id);
      if (existing >= 0)
        setMessages(existing, reconcile(snapshot, { key: "id" }));
      setProgress("Generating...");
      setRevision((value) => value + 1);
    }
    const index = messages.findIndex(
      (m) => m.id === data.messageId || m.id === data.id,
    );
    if (event.type === "blocks" && data.diff && index >= 0) {
      const diff = data.diff;
      setMessages(
        index,
        "blocks",
        reconcile(
          [...messages[index].blocks.slice(0, diff.from), ...diff.blocks],
          { key: "id" },
        ),
      );
      if (typeof data.textDelta === "string")
        setMessages(index, "content", (content) => content + data.textDelta);
      setRevision((value) => value + 1);
    }
    if (event.type === "route" && index >= 0) {
      setMessages(index, {
        providerId: String(data.provider),
        modelId: typeof data.model === "string" ? data.model : null,
        category: String(data.category),
        routingReason: String(data.reason),
      });
      setProgress(`Waiting for ${providerName(String(data.provider))}...`);
    }
    if (event.type === "progress") setProgress(data.text || "");
    if (event.type === "error") {
      setError(data.error || "Execution failed.");
      if (index >= 0)
        setMessages(index, {
          status: data.code === "CANCELLED" ? "cancelled" : "error",
          errorCode: data.code || "EXECUTION_FAILED",
          routingReason: data.error || "Execution failed.",
        });
    }
    if (event.type === "complete" && index >= 0)
      setMessages(index, reconcile(data as unknown as Message, { key: "id" }));
  }
  let disposed = false;
  let attaching: number | null = null;
  onCleanup(() => {
    disposed = true;
    generation++;
    detailVersion++;
  });
  createEffect(
    on(backgroundRevision, () => {
      const selected = props.selected;
      if (!selected || controller || attaching === generation) return;
      const selection = generation;
      attaching = selection;
      void (async () => {
        try {
          const jobs = await call("active_chats");
          if (disposed || controller || selection !== generation) return;
          const job = jobs.find((job) => job.conversationId === selected);
          if (!job) return;
          await refresh(selected);
          if (disposed || controller || selection !== generation) return;
          setBusy(true);
          setProgress("Reconnecting to background generation...");
          const activeController = new AbortController();
          const activeObserver = new AbortController();
          controller = activeController;
          observer = activeObserver;
          try {
            const callback = (event: NativeEvent) =>
              receive(event, job.conversationId);
            if (props.workspace === "code")
              await resumeStream(
                job.executionId,
                callback,
                activeController.signal,
                activeObserver.signal,
              );
            else
              await resumeStream(
                job.executionId,
                callback,
                activeController.signal,
              );
          } finally {
            if (!disposed && controller === activeController) {
              setBusy(false);
              setProgress("");
              controller = undefined;
              observer = undefined;
              if (props.selected) await refresh(props.selected);
              void props.refreshProviders();
            }
          }
        } catch (error) {
          if (!disposed && selection === generation)
            setError(errorMessage(error));
        } finally {
          if (attaching === selection) attaching = null;
        }
      })();
    }),
  );
  async function send(
    options: {
      retry?: string;
      mode?: ProviderId;
      confirmed?: boolean;
      provider?: string;
      interactionReply?: InteractionReply;
      continueDesign?: boolean;
    } = {},
  ) {
    const cancelling = options.interactionReply?.kind === "cancel";
    if (
      busy() ||
      readingFiles() ||
      (!cancelling && props.designDisabled) ||
      (!options.retry &&
        !options.interactionReply &&
        !options.continueDesign &&
        !draft().trim() &&
        !images().length &&
        !documents().length)
    )
      return;
    if (pendingInteraction() && !options.interactionReply) {
      setError("Respond to the pending question or change the request first.");
      return;
    }
    if (!options.continueDesign) designRounds = 0;
    if (
      !cancelling &&
      props.workspace === "home" &&
      chatProviderMode() &&
      !canRoute()
    ) {
      setError(setupMessage());
      return;
    }
    if (
      !cancelling &&
      !options.confirmed &&
      ((props.mode !== "auto" && !selectedModel(props.mode)) ||
        (options.mode && options.mode !== props.mode))
    ) {
      setError("Choose a model in the chat selector first.");
      return;
    }
    // Capture the requested route before conversation creation or any other
    // await; parent navigation can change props while that request is pending.
    const route =
      props.mode === "auto"
        ? {
            mode: "auto",
            accountId: null,
            modelId: null,
            reasoningEffort: null,
          }
        : {
            mode: options.mode || props.mode,
            accountId: currentAccount(props.mode)?.id ?? null,
            modelId: selectedModel(props.mode),
            reasoningEffort: selectedEffort(),
          };
    const submittedImages =
      options.retry || options.interactionReply || options.continueDesign
        ? []
        : images().slice();
    const origin = props.selected;
    const viewGeneration = generation;
    const originDraftKey = draftKey();
    const projectRoot = props.agentProjectRoot?.();
    setBusy(true);
    setStarting(true);
    setError("");
    setProgress("Preparing...");
    follow = true;
    let id = props.selected;
    const designRetry =
      !!options.retry && !options.confirmed && !!(props.designPrompt || props.workspace === "code");
    const previousUser = designRetry
      ? [...messages]
          .slice(
            0,
            messages.findIndex((message) => message.id === options.retry),
          )
          .reverse()
          .find((message) => message.role === "user")
      : undefined;
    const restored = splitDocuments(previousUser?.content ?? "");
    const submittedDocs = designRetry
      ? restored.files
      : options.retry || options.interactionReply || options.continueDesign
        ? []
        : documents().slice();
    const content = options.continueDesign
      ? props.designEngine === "video"
        ? "Continue the agreed artwork on the saved video timeline. Preserve existing clips, tracks and markers. Return continueDesign:true only if requested work remains."
        : graphics()
          ? "Continue the agreed artwork with the next unfinished native edit or animation from the current saved document. Preserve existing artwork, layers, compositions, media and confirmed decisions. Return continueDesign:true only if requested work remains after this batch."
          : "Continue the agreed design with the next unfinished screen, interaction state or prototype connection from the saved designPlan. Preserve the complete agreed plan, saved screens, shared design tokens and confirmed decisions. A dropdown, sheet, validation or error state is still required when the main screens exist. Return continueDesign:true only if agreed work still remains after this batch."
      : options.interactionReply
        ? (options.interactionReply.content ?? "Continue the task")
        : designRetry
          ? designBrief(restored.content).replace(
              /\n\[Image attachment:[^\n]*\]/g,
              "",
            )
          : draft().trim() ||
            (submittedDocs.length
              ? "Review the attached files."
              : submittedImages.length
                ? "Inspect the attached images."
                : "");
    const designTarget = props.designTarget;
    const executionController = new AbortController();
    const executionObserver = new AbortController();
    controller = executionController;
    observer = executionObserver;
    let requestAccount: { provider: string; accountId: string } | null = null;
    try {
      if (designRetry && previousUser?.content.includes("[Image attachment:")) {
        const values = await call("message_images", {
          conversationId: previousUser.conversationId,
          messageId: previousUser.id,
        });
        if (generation !== viewGeneration || props.selected !== origin) return;
        if (!values.length)
          throw Error(
            "The original images are unavailable. Attach them again before retrying.",
          );
        submittedImages.push(...values);
      }
      if (designRetry && !content)
        throw Error(
          "Send the design request again to regenerate it against the current canvas.",
        );
      let designContext = "";
      if (!cancelling && !options.confirmed && props.designContext) {
        designContext = await props.designContext({
          continuation:
            !!options.continueDesign ||
            (designRetry &&
              (content.startsWith("Continue the agreed artwork") ||
                content.startsWith(
                  "Continue the agreed design with the next unfinished screen",
                ))),
        });
        if (generation !== viewGeneration || props.selected !== origin) return;
      }
      if (!id) {
        const c = await call("create_conversation", {
          workspace:
            props.workspace === "home" ? "chat" : (props.workspace ?? "chat"),
          ...(projectRoot ? { projectRoot } : {}),
        });
        if (disposed) return;
        id = c.id;
        if (props.selected === origin && generation === viewGeneration) {
          currentId = id;
          props.select(id);
          setConversation(c);
        }
      }
      if (
        !options.retry &&
        !options.interactionReply &&
        !options.continueDesign
      ) {
        if (currentId === id) {
          setDraft("");
          setImages([]);
          setDocuments([]);
        }
        setDrafts(id, "");
        setImageDrafts(id, []);
        setDocumentDrafts(id, []);
        if (!origin) setDocumentDrafts("new", []);
        if (!origin) setImageDrafts("new", []);
        if (!origin && drafts.new?.trim() === content) {
          setDrafts("new", "");
          if (props.storageKey) writer.write(originDraftKey, "");
        }
      }
      const prompt = cancelling
        ? content
        : options.retry && !designRetry
          ? null
          : designTarget
            ? (props.designPrompt ?? studioPrompt)(
                content,
                designTarget,
                designContext,
              )
            : content;
      if (prompt !== null && !prompt.startsWith(content))
        throw Error("The workspace prompt must start with your message.");
      const input: ChatInput = {
        images: submittedImages,
        conversationId: id,
        content: options.interactionReply || prompt === null ? null : content,
        ...(options.interactionReply
          ? { interactionReply: options.interactionReply }
          : {}),
        workspace: props.workspace ?? "chat",
        ...(projectRoot ? { workspaceRoot: projectRoot } : {}),
        ...(props.designHasArtwork
          ? { designHasArtwork: props.designHasArtwork() }
          : {}),
        ...(prompt !== null && prompt !== content
          ? { workspaceContext: prompt.slice(content.length) }
          : {}),
        ...(submittedDocs.length ? { documents: submittedDocs } : {}),
        // Studio retries are fresh edits so their prompt includes the current canvas.
        retryMessageId: designRetry ? null : (options.retry ?? null),
        ...route,
        ...(cancelling
          ? {
              mode: "auto",
              accountId: null,
              modelId: null,
              reasoningEffort: null,
            }
          : {}),
        confirmFallback: options.confirmed ?? false,
        confirmedProvider: options.provider ?? null,
      };
      if (input.accountId)
        requestAccount = { provider: input.mode, accountId: input.accountId };
      const callback: (event: NativeEvent) => void = (event) => {
        if (disposed) return;
        if (
          event.type === "user" ||
          event.type === "assistant" ||
          event.type === "snapshot"
        )
          setStarting(false);
        receive(event, id!);
      };
      if (props.workspace === "code")
        await stream(
          input,
          callback,
          executionController.signal,
          executionObserver.signal,
        );
      else await stream(input, callback, executionController.signal);
    } catch (error) {
      if (
        currentId === id ||
        (!id && props.selected === origin && generation === viewGeneration)
      ) {
        if ((error as Error).name !== "AbortError")
          setError(errorMessage(error));
        if (
          !options.retry &&
          !options.interactionReply &&
          !options.continueDesign &&
          !draft() &&
          !documents().length &&
          !images().length
        ) {
          setDraft(content);
          if (!images().length) setImages(submittedImages);
          if (!documents().length) setDocuments(submittedDocs);
        }
      }
      if (
        !options.retry &&
        !options.interactionReply &&
        !options.continueDesign &&
        id &&
        currentId !== id &&
        !drafts[id] &&
        !imageDrafts[id]?.length &&
        !documentDrafts[id]?.length
      ) {
        setDrafts(id, content);
        if (!imageDrafts[id]?.length) setImageDrafts(id, submittedImages);
        if (!documentDrafts[id]?.length) setDocumentDrafts(id, submittedDocs);
      }
    } finally {
      const ownsView = controller === executionController;
      if (ownsView) {
        setStarting(false);
        setProgress("");
        controller = undefined;
        observer = undefined;
      }
      if (!disposed && id)
        await refresh(id).catch((error) => {
          if (currentId === id) setError(errorMessage(error));
        });
      if (!disposed && ownsView) {
        setBusy(false);
        void refreshContext();
      }
      if (!disposed && requestAccount) {
        void call("refresh_provider_account", requestAccount)
          .catch(() => {})
          .then(() => {
            if (!disposed) return props.refreshProviders();
          });
      } else if (!disposed) void props.refreshProviders();
    }
  }
  async function update(data: { title?: string; favorite?: boolean }) {
    if (!props.selected) return;
    try {
      await call("update_conversation", { id: props.selected, data });
      setRename(false);
      setMenu(false);
      await refresh(props.selected);
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  async function deleteChat() {
    if (!props.selected) return;
    const owner = props.selected;
    try {
      await props.beforeDelete?.();
      if (props.selected !== owner)
        throw Error("The selected task changed. Open its actions again.");
      await call("delete_conversation", { id: owner });
      if (props.selected === owner) {
        props.select(null);
        setMessages([]);
      }
      setRemove(false);
      setMenu(false);
      await props.refreshChats();
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  async function loadOlder() {
    if (!props.selected || older() || !more() || !messages.length) return;
    const id = props.selected;
    const version = ++olderVersion;
    setOlder(true);
    follow = false;
    try {
      const page = await call("get_conversation", {
        id,
        before: messages[0]?.sequence,
        limit: 50,
      });
      if (version !== olderVersion || props.selected !== id) return;
      setMessages(
        reconcile(
          [
            ...new Map(
              [...page.messages, ...messages].map((message) => [
                message.id,
                message,
              ]),
            ).values(),
          ],
          { key: "id" },
        ),
      );
      setMore(page.hasMore);
    } catch (error) {
      if (version === olderVersion) setError(errorMessage(error));
    } finally {
      if (version === olderVersion) setOlder(false);
    }
  }
  return (
    <div
      class={`chat-panel ${emptyChat() ? "is-empty" : "has-messages"} ${!props.selected && emptyChat() ? "new-chat-home" : ""} ${props.compact ? "task-conversation" : ""}`}
    >
      <div class="chat-toolbar">
        <Show when={props.workspace === "code"}>
          <button
            class="button button-ghost icon-button code-sidebar-toggle"
            aria-label="Toggle sessions"
            title="Toggle sessions"
            onClick={() => props.onToggleSessions?.()}
          >
            <PanelLeftClose size={17} />
          </button>
        </Show>
        <div class="chat-title-wrap">
          <span class="chat-breadcrumb">
            <MessageSquare size={14} />
            <span>
              {props.workspace === "code"
                ? "Code"
                : props.workspace === "design"
                  ? "Design"
                  : "Chats"}
            </span>
            <span class="chat-breadcrumb-separator">/</span>
          </span>
          <Show
            when={rename()}
            fallback={
              <h1>
                {conversation()?.title ||
                  (props.workspace === "code"
                    ? "New session"
                    : "New conversation")}
              </h1>
            }
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void update({ title: title() });
              }}
            >
              <input
                aria-label="Conversation title"
                value={title()}
                maxLength={100}
                onInput={(event) => setTitle(event.currentTarget.value)}
              />
              <button class="button button-small" type="submit">
                Save
              </button>
              <button
                class="button button-ghost icon-button"
                type="button"
                aria-label="Cancel rename"
                onClick={() => setRename(false)}
              >
                <X size={15} />
              </button>
            </form>
          </Show>
        </div>
        <Show when={props.selected}>
          <div class="toolbar-actions">
            <a
              class="button button-ghost"
              href="#/settings/memory"
              aria-label="Context & memory"
              title="Context & memory"
            >
              <Show
                when={props.compact || props.workspace === "code"}
                fallback={<>Context &amp; memory</>}
              >
                <SlidersHorizontal size={15} />
              </Show>
            </a>
            <button
              class="button button-ghost icon-button"
              disabled={busy()}
              aria-label={
                conversation()?.favorite
                  ? "Remove favorite"
                  : "Favorite conversation"
              }
              onClick={() =>
                void update({ favorite: !conversation()?.favorite })
              }
            >
              <Star
                size={17}
                fill={conversation()?.favorite ? "currentColor" : "none"}
              />
            </button>
            <div class="menu-wrap">
              <button
                class="button button-ghost icon-button"
                aria-label={
                  props.compact ? "Task actions" : "Conversation actions"
                }
                onClick={() => setMenu(!menu())}
              >
                <MoreHorizontal size={19} />
              </button>
              <Show when={menu()}>
                <div class="dropdown">
                  <Show when={props.workspace === "code"}>
                    <button
                      disabled={busy()}
                      onClick={() => {
                        void update({ favorite: !conversation()?.favorite });
                        setMenu(false);
                      }}
                    >
                      <Star size={14} />
                      {conversation()?.favorite
                        ? "Remove favorite"
                        : "Favorite conversation"}
                    </button>
                  </Show>
                  <button
                    disabled={busy()}
                    onClick={() => {
                      setRename(true);
                      setMenu(false);
                    }}
                  >
                    <PenLine size={14} />
                    Rename
                  </button>
                  <button disabled={busy()} onClick={() => setRemove(true)}>
                    <Trash2 size={14} />
                    Delete conversation
                  </button>
                </div>
              </Show>
            </div>
          </div>
        </Show>
        <Show when={props.workspace === "code"}>
          <div class="code-header-actions">
            <button
              class="button button-ghost icon-button"
              aria-label="Review changes"
              title="Review changes"
              onClick={() => props.onReviewChanges?.()}
            >
              <FileDiff size={17} />
            </button>
            <button
              class="button button-ghost icon-button"
              aria-label="Toggle project navigation"
              title="Toggle session context"
              aria-pressed={props.contextOpen}
              onClick={() => props.onToggleContext?.()}
            >
              <PanelRightOpen size={17} />
            </button>
          </div>
        </Show>
      </div>
      <div
        class="chat-scroll"
        role="region"
        aria-label="Conversation messages"
        tabIndex={0}
        ref={setScroll}
        onScroll={(event) => {
          const e = event.currentTarget;
          follow = e.scrollHeight - e.scrollTop - e.clientHeight < 100;
          setShowJump(e.scrollHeight - e.scrollTop - e.clientHeight > 180);
          if (!follow && e.scrollTop < 160) void loadOlder();
        }}
        onWheel={(event) => {
          if (
            !event.defaultPrevented &&
            event.deltaY < 0 &&
            event.currentTarget.scrollTop < 160
          )
            void loadOlder();
        }}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            ["ArrowUp", "PageUp", "Home"].includes(event.key) &&
            event.currentTarget.scrollTop < 160
          )
            void loadOlder();
        }}
      >
        <Show
          when={messages.length || busy()}
          fallback={
            props.welcome ?? (
              <div class="welcome">
                <h2>
                  {props.workspace === "code"
                    ? "Start a task"
                    : props.workspace === "design"
                      ? "What would you like to design?"
                      : "What can I help with?"}
                </h2>
                <p>
                  {props.workspace === "code"
                    ? "Describe a change, investigate a bug, or ask about your code."
                    : props.workspace === "design"
                      ? "Create with the agent, refine with the tools."
                      : "Think it through, build something, or bring an idea to life."}
                </p>
              </div>
            )
          }
        >
          <Show when={older()}>
            <div class="history-loading" role="status">
              Loading messages…
            </div>
          </Show>
          <VirtualMessages
            messages={messages}
            scroll={scroll()}
            onReady={(scroll) => {
              scrollToLatest = scroll;
            }}
            render={(message) => (
              <MessageView
                message={displayMessage(message)}
                progress={message.status === "running" ? progress() : undefined}
                generatedCharacters={
                  props.designTarget ? message.content.length : undefined
                }
                completionLabel={
                  props.designTarget ? "Response received" : undefined
                }
                modelName={
                  (props.accounts ?? [])
                    .filter(
                      (account) => account.provider === message.providerId,
                    )
                    .flatMap((account) => account.connection.models)
                    .find((model) => model.id === message.modelId)?.name
                }
                busy={busy()}
                latest={messages[messages.length - 1]?.id === message.id}
                pickModel={() =>
                  composer
                    ?.closest("form")
                    ?.querySelector<HTMLButtonElement>(".model-picker-trigger")
                    ?.click()
                }
                retry={(mode) => void send({ retry: message.id, mode })}
                confirm={() =>
                  void send({
                    retry: message.id,
                    mode: message.providerId as ProviderId,
                    confirmed: true,
                    provider: message.providerId || undefined,
                  })
                }
                imported={async (content) => {
                  if (!props.selected) return;
                  await call("import_answer", {
                    conversationId: props.selected,
                    messageId: message.id,
                    content,
                  });
                  await refresh(props.selected);
                }}
              />
            )}
          />
        </Show>
      </div>
      <Show when={showJump()}>
        <button
          type="button"
          class="jump-to-latest"
          aria-label="Jump to latest message"
          onClick={() => {
            follow = true;
            scrollToLatest?.();
            setShowJump(false);
          }}
        >
          <ArrowDown size={16} />
        </button>
      </Show>
      <div class="composer-area">
        <Show when={props.workspace === "code"}>
          <CodeGoalStrip
            conversation={props.selected}
            manage={() => props.onManageGoals?.()}
          />
        </Show>
        <Show
          when={
            !busy() &&
            chatProviderMode() &&
            (!canRoute() || (props.workspace === "home" && !props.selected))
          }
        >
          <div class="setup-hint" role="status">
            <span>{setupMessage()}</span>
            <Show when={!canRoute()}>
              <a href="#/settings/providers">
                {routeAccounts().length
                  ? "Review provider connection"
                  : "Connect a chat provider"}
              </a>
            </Show>
          </div>
        </Show>
        <Show
          when={
            !props.guest &&
            !props.selected &&
            props.guestCopy &&
            props.copyRecipient
          }
        >
          <div class="setup-hint">
            <span>
              Add guest text to the new chat draft for {props.copyRecipient}?
              The original stays in guest chat. Nothing is sent.
            </span>
            <button
              type="button"
              class="button button-outline button-small"
              disabled={
                draftReady() !== "new/home" || starting() || !!draftIssue()
              }
              onClick={() => {
                if (!props.guestCopy || disposed || draftKey() !== "new/home")
                  return;
                const text = [draft(), props.guestCopy]
                  .filter(Boolean)
                  .join("\n\n");
                if (text.length > 16000) {
                  setError(
                    "Shorten the member draft before adding guest text.",
                  );
                  return;
                }
                ++draftEdits;
                setDraft(text);
                props.dismissGuestCopy?.();
              }}
            >
              Add guest text
            </button>
            <button
              type="button"
              class="button button-ghost button-small"
              onClick={() => props.dismissGuestCopy?.()}
            >
              Keep separate
            </button>
          </div>
        </Show>
        <Show when={props.guest && props.outlineFor}>
          <div class="setup-hint">
            <span>
              Plan in chat without opening {props.outlineFor}. Review the draft
              before sending.
            </span>
            <button
              type="button"
              class="button button-outline button-small"
              disabled={!!props.storageKey && draftReady() !== draftKey()}
              onClick={() => {
                const text = [
                  draft(),
                  "Outline the steps for my " +
                    props.outlineFor +
                    " task in chat only. Ask for any missing details. Do not use plugins or change files.",
                ]
                  .filter(Boolean)
                  .join("\n\n");
                if (text.length > 16000) {
                  setError(
                    "Shorten your draft before adding the outline request.",
                  );
                  return;
                }
                setDraft(text);
                props.dismissOutline?.();
              }}
            >
              Add to draft
            </button>
            <button
              type="button"
              class="button button-ghost button-small"
              onClick={() => props.dismissOutline?.()}
            >
              Dismiss
            </button>
          </div>
        </Show>
        <Show
          when={
            progress() &&
            (!messages.some((message) => message.status === "running") ||
              progress().startsWith("Auto is") ||
              progress().startsWith("The answer was interrupted"))
          }
        >
          <div class="progress-line" role="status">
            {progress()}
          </div>
        </Show>
        <Show when={error()}>
          <div class="chat-error" role="alert">
            {error()}
            <button aria-label="Dismiss error" onClick={() => setError("")}>
              <X size={14} />
            </button>
          </div>
        </Show>
        <Show when={!!selectedModel(props.mode) && contextInfo()}>
          {(info) => (
            <p class="context-indicator">
              {new Intl.NumberFormat("en", {
                notation: "compact",
                maximumFractionDigits: 1,
              }).format(info().windowTokens)}{" "}
              context /{" "}
              {Math.min(
                100,
                Math.round(
                  (info().estimatedTokens / info().windowTokens) * 100,
                ),
              )}
              % used / Automatically managed
            </p>
          )}
        </Show>
        <Show
          when={
            pendingInteraction()?.tool.name === "request_user_input"
              ? pendingInteraction()?.id
              : undefined
          }
          keyed
        >
          {(_id) => (
            <QuestionCard
              request={pendingInteraction()!}
              busy={busy()}
              reply={async (reply) => {
                await send({ interactionReply: reply });
              }}
            />
          )}
        </Show>
        <Show
          when={
            pendingInteraction() &&
            pendingInteraction()?.tool.name !== "request_user_input"
          }
        >
          <div class="interaction-read" role="status">
            <span>
              {busy() ? "Coding tools running?" : "Coding tools paused"}
            </span>
            <Show when={!busy()}>
              <button
                class="button button-outline"
                onClick={() =>
                  void send({
                    interactionReply: {
                      requestId: pendingInteraction()!.id,
                      kind: "tool_result",
                      content: "Continue the requested coding tool.",
                    },
                  })
                }
              >
                Continue tools
              </button>
            </Show>
            <button
              class="button button-ghost"
              disabled={busy()}
              onClick={() =>
                void send({
                  interactionReply: {
                    requestId: pendingInteraction()!.id,
                    kind: "cancel",
                    content: null,
                  },
                })
              }
            >
              Cancel task
            </button>
          </div>
        </Show>
        <form
          class={`composer ${busy() ? "generating" : ""} ${draft().trim() ? "has-draft" : ""} ${props.workspace === "code" && composerExpanded() ? "composer-expanded" : ""}`}
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
          onDragOver={(event) => {
            if (event.dataTransfer?.types.includes("Files"))
              event.preventDefault();
          }}
          onDrop={(event) => {
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (files.length) {
              event.preventDefault();
              void attachFiles(files);
            }
          }}
        >
          <Show when={draftIssue()}>
            <p class="document-inputs" role="status">
              {draftIssue()}
              <Show when={draftReadFailed()}>
                <button
                  type="button"
                  onClick={() => retryDraftRead((n) => n + 1)}
                >
                  Retry draft recovery
                </button>
              </Show>
            </p>
          </Show>
          <Show
            when={
              props.mode !== "auto" &&
              props.accountId &&
              !currentAccount(props.mode)
            }
          >
            <div class="document-inputs" role="alert">
              The selected account is unavailable. Reconnect it or choose
              another destination in Advanced.
            </div>
          </Show>
          <Show when={readingFiles()}>
            <span class="workspace-caption" role="status">
              Reading files locally…
            </span>
          </Show>
          <Show when={documents().length || images().length}>
            <div class="document-inputs">
              <small>
                {props.mode === "auto"
                  ? routeAccounts().length
                    ? "Auto may send to " +
                      routeAccounts()
                        .map((a) => providerName(a.provider) + " · " + a.label)
                        .join(", ") +
                      ". Choose Advanced to pin one account."
                    : "Files stay local until you connect a provider and send."
                  : currentAccount(props.mode)
                    ? [
                        providerName(props.mode),
                        currentAccount(props.mode)?.label,
                        selectedModel(props.mode),
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "Selected account unavailable."}{" "}
                Attachments are included in conversation history.
              </small>
              <For each={documents()}>
                {(file, index) => (
                  <div>
                    <details>
                      <summary>
                        {file.name} · {file.description} ·{" "}
                        {file.text.length.toLocaleString()} characters
                      </summary>
                      <pre>{file.text}</pre>
                    </details>
                    <button
                      type="button"
                      class="button button-ghost icon-button"
                      aria-label={"Remove document " + file.name}
                      disabled={starting()}
                      onClick={() =>
                        setDocuments((rows) =>
                          rows.filter((_, i) => i !== index()),
                        )
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <Show when={images().length}>
            <div class="message-image-drafts" aria-label="Attached images">
              <For each={images()}>
                {(image, index) => (
                  <div>
                    <img
                      src={`data:${image.mime};base64,${image.data}`}
                      alt={image.name}
                    />
                    <span>{image.name}</span>
                    <button
                      type="button"
                      class="button button-ghost"
                      aria-label={`Remove image ${image.name}`}
                      disabled={starting()}
                      onClick={() =>
                        setImages((rows) =>
                          rows.filter((_, i) => i !== index()),
                        )
                      }
                    >
                      <X size={14} />
                    </button>
                  </div>
                )}
              </For>
            </div>
          </Show>
          <Show when={!pendingInteraction()}>
            <input
              ref={textFile}
              type="file"
              accept="image/png,image/jpeg,image/webp,text/*,.pdf,.docx,.xlsx,.tsv,.md,.json,.csv,.log,.rs,.ts,.tsx,.js,.py,.toml,.yaml,.yml,.sql"
              multiple
              hidden
              onChange={(event) => {
                const input = event.currentTarget;
                const files = Array.from(input.files ?? []);
                input.value = "";
                void attachFiles(files);
              }}
            />
            <button
              class="button button-ghost icon-button composer-add-text"
              type="button"
              aria-label="Attach files"
              title="Attach images, PDF, Word, Excel, CSV or text"
              disabled={starting() || readingFiles()}
              onClick={() => textFile?.click()}
            >
              <Show
                when={props.workspace === "code"}
                fallback={<Plus size={20} />}
              >
                <CirclePlus size={18} />
              </Show>
            </button>
          </Show>
          <SkillInput
            owner={props.selected}
            ref={composer}
            hidden={!!pendingInteraction()}
            aria-label="Message"
            placeholder={
              props.workspace === "code"
                ? "Plan, build, or ask · @ for skills"
                : props.designTarget
                  ? props.designEngine === "video"
                    ? "Describe a timeline edit · @ for skills"
                    : graphics()
                      ? "Describe your artwork or edits · @ for skills"
                      : "Describe your screen or edits · @ for skills"
                  : "Ask anything · @ for skills"
            }
            value={draft()}
            disabled={starting()}
            maxLength={16000}
            rows={emptyChat() ? 1 : 2}
            onValue={(value) => {
              ++draftEdits;
              setDraft(value);
              setHistoryIndex(-1);
            }}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData?.files ?? []);
              if (files.length) {
                event.preventDefault();
                void attachFiles(files);
              }
            }}
            onKey={(event) => {
              if (
                props.workspace === "code" &&
                (event.key === "ArrowUp" || event.key === "ArrowDown") &&
                !event.ctrlKey &&
                !event.metaKey &&
                !event.altKey &&
                (historyIndex() >= 0 || !draft().trim())
              ) {
                event.preventDefault();
                void recallHistory(event.key === "ArrowUp" ? 1 : -1);
                return;
              }
              if (
                event.key === "Enter" &&
                (event.ctrlKey ||
                  event.metaKey ||
                  (!event.shiftKey &&
                    !(props.workspace === "code" && composerExpanded()))) &&
                !event.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div class="composer-controls">
            <Show when={props.workspace === "code"}>
              <button
                type="button"
                class="code-composer-expand"
                aria-label={
                  composerExpanded() ? "Collapse composer" : "Expand composer"
                }
                aria-pressed={composerExpanded()}
                title={
                  composerExpanded() ? "Collapse composer" : "Expand composer"
                }
                onClick={() => setComposerExpanded(!composerExpanded())}
              >
                <Show
                  when={composerExpanded()}
                  fallback={<Maximize2 size={18} />}
                >
                  <Minimize2 size={18} />
                </Show>
              </button>
              <button
                type="button"
                class="code-composer-permissions"
                onClick={() => props.onReviewChanges?.()}
                title="Review proposed file changes"
                aria-label="Review proposed changes"
              >
                <ShieldCheck size={18} />
              </button>
            </Show>
            <span class="composer-key-hint">Shift + Enter for a new line</span>
            <div class="route-control">
              <ModelPicker
                guest={props.guest}
                storageKey={props.storageKey}
                accounts={availableAccounts()}
                automatic={props.mode === "auto"}
                onAuto={() => props.setMode("auto")}
                disabled={busy()}
                value={
                  selectedModel(props.mode)
                    ? {
                        provider: props.mode,
                        accountId: currentAccount(props.mode)!.id,
                        modelId: selectedModel(props.mode)!,
                      }
                    : null
                }
                effort={selectedEffort()}
                onPick={(choice, effort) =>
                  batch(() => {
                    if (effort !== undefined)
                      setChosenEfforts((values) => ({
                        ...values,
                        [`${choice.provider}:${choice.accountId}:${choice.modelId}`]:
                          effort,
                      }));
                    props.setMode(choice.provider as ProviderId);
                    props.setAccountId?.(choice.accountId);
                    setLocalModel(choice.modelId);
                    props.setModelId?.(choice.modelId);
                  })
                }
              />
            </div>
            <Show when={props.workspace === "code"}>
              <button
                type="button"
                class="code-agent-mode"
                title="Switch between planning and building"
                aria-label={`Agent mode: ${props.agentMode ?? "build"}`}
                onClick={() =>
                  props.onAgentModeChange?.(
                    props.agentMode === "plan" ? "build" : "plan",
                  )
                }
              >
                <CircleUserRound size={16} />
                {props.agentMode === "plan" ? "Plan" : "Build"}
              </button>
            </Show>
            <div class="send-controls">
              <Show
                when={busy()}
                fallback={
                  <button
                    class="button button-primary icon-button"
                    type="submit"
                    aria-label="Send message"
                    disabled={
                      props.designDisabled ||
                      (props.workspace === "home" &&
                        chatProviderMode() &&
                        !canRoute()) ||
                      readingFiles() ||
                      !!pendingInteraction() ||
                      (!draft().trim() &&
                        !images().length &&
                        !documents().length) ||
                      (props.mode === "auto"
                        ? !availableAccounts().some((account) =>
                            account.connection.models.some(
                              (model) => model.id !== "default",
                            ),
                          )
                        : !selectedModel(props.mode))
                    }
                  >
                    <Show
                      when={props.workspace === "code"}
                      fallback={<ArrowUp size={19} />}
                    >
                      <SendHorizontal size={19} />
                    </Show>
                  </button>
                }
              >
                <button
                  class="button button-primary icon-button"
                  type="button"
                  aria-label="Stop generation"
                  onClick={() => controller?.abort()}
                >
                  <Square size={14} fill="currentColor" />
                </button>
              </Show>
            </div>
          </div>
        </form>
      </div>
      <Show when={remove()}>
        <div class="modal-backdrop">
          <section
            class="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-title"
          >
            <h2 id="delete-title">Delete this conversation?</h2>
            <p>This removes its local messages and scoped memories.</p>
            <div class="button-row">
              <button
                class="button button-outline"
                onClick={() => setRemove(false)}
              >
                Keep conversation
              </button>
              <button
                class="button button-danger"
                onClick={() => void deleteChat()}
              >
                Delete conversation
              </button>
            </div>
          </section>
        </div>
      </Show>
    </div>
  );
}

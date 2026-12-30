import { pauseEditorWrites } from "./design-recovery";
import { createEffect, createSignal, For, on, onCleanup, Show } from "solid-js";
import { Plus, Search } from "lucide-solid";
import type {
  ImportPreview,
  ImportReport,
  Memory,
  MemoryInput,
  Settings,
  ConversationContext,
} from "../bindings";
import { ownerCall, call, errorMessage } from "./api";
interface Common {
  beforeRestore?: () => Promise<void>;
  onRestoreState?: (active: boolean) => void;
  onRestored?: () => void;
  settings: Settings | null;
  selected: string | null;
  onSettings: (value: Settings) => void;
  onImported: () => void;
}
const emptyMemory: MemoryInput = {
  id: null,
  title: "",
  content: "",
  enabled: true,
  conversationId: null,
  projectId: null,
  project: "",
  expiresAt: null,
};
export function Memories(props: Common) {
  const call = ownerCall();
  const [items, setItems] = createSignal<Memory[]>([]),
    [context, setContext] = createSignal<ConversationContext>(),
    [memoryView, setMemoryView] = createSignal("current"),
    [query, setQuery] = createSignal(""),
    [draft, setDraft] = createSignal<MemoryInput | null>(null),
    [notice, setNotice] = createSignal(""),
    [pending, setPending] = createSignal(false),
    [remove, setRemove] = createSignal<string | null>(null);
  let version = 0;
  let contextVersion = 0,
    operationVersion = 0;
  onCleanup(() => {
    ++contextVersion;
    ++operationVersion;
    ++version;
  });
  createEffect(
    on(
      () => props.selected,
      (id) => {
        const current = ++contextVersion;
        ++operationVersion;
        setPending(false);
        setContext(undefined);
        setDraft(null);
        if (id)
          void call("get_conversation_context", { conversationId: id })
            .then((value) => {
              if (current === contextVersion) setContext(value);
            })
            .catch((error) => {
              if (current === contextVersion) setNotice(errorMessage(error));
            });
      },
    ),
  );
  const visibleMemories = () =>
    items().filter(
      (item) =>
        memoryView() === "all" ||
        (!item.conversationId && !item.projectId) ||
        item.conversationId === props.selected ||
        (!!item.projectId && item.projectId === context()?.projectId),
    );
  async function saveContext() {
    const input = context();
    if (!input || pending()) return;
    const own = contextVersion,
      operation = ++operationVersion;
    setPending(true);
    try {
      const saved = await call("save_conversation_context", { input });
      if (own === contextVersion && operation === operationVersion) {
        setContext(saved);
        setNotice("Context preferences saved. They apply to the next request.");
      }
    } catch (error) {
      if (own === contextVersion && operation === operationVersion)
        setNotice(errorMessage(error));
    } finally {
      if (own === contextVersion && operation === operationVersion)
        setPending(false);
    }
  }
  async function refresh() {
    const current = ++version;
    try {
      const value = await call("list_memories", { query: query() });
      if (current === version) setItems(value);
    } catch (error) {
      if (current === version) setNotice(errorMessage(error));
    }
  }
  createEffect(on(query, () => void refresh()));
  function edit<K extends keyof MemoryInput>(key: K, value: MemoryInput[K]) {
    setDraft((previous) =>
      previous ? { ...previous, [key]: value } : previous,
    );
  }
  async function save() {
    const input = draft();
    if (!input || pending()) return;
    const own = contextVersion,
      operation = ++operationVersion;
    setPending(true);
    try {
      await call("save_memory", { input });
      if (own !== contextVersion || operation !== operationVersion) return;
      if (draft() === input) setDraft(null);
      await refresh();
      if (own === contextVersion && operation === operationVersion)
        setNotice("Memory saved.");
    } catch (error) {
      if (own === contextVersion && operation === operationVersion)
        setNotice(errorMessage(error));
    } finally {
      if (own === contextVersion && operation === operationVersion)
        setPending(false);
    }
  }
  async function memorySetting(change: Partial<Settings>) {
    if (!props.settings || pending()) return;
    const own = contextVersion,
      operation = ++operationVersion;
    setPending(true);
    try {
      const settings = await call("save_settings", {
        settings: { ...props.settings, ...change },
      });
      props.onSettings(settings);
    } catch (error) {
      if (own === contextVersion && operation === operationVersion)
        setNotice(errorMessage(error));
    } finally {
      if (own === contextVersion && operation === operationVersion)
        setPending(false);
    }
  }
  return (
    <div class="page-scroll">
      <div class="settings-page">
        <div class="page-heading">
          <div>
            <h1>Context &amp; memory</h1>
            <p>
              Keep project details private to their project. Share only
              preferences you choose as global.
            </p>
          </div>
          <button
            class="button button-primary"
            disabled={!!props.selected && !context()}
            onClick={() =>
              setDraft({
                ...emptyMemory,
                projectId: context()?.projectId ?? null,
                conversationId: context()?.projectId ? null : props.selected,
              })
            }
          >
            <Plus size={15} />
            Add memory
          </button>
        </div>
        <Show
          when={context()}
          fallback={
            <p>
              Open a conversation or project to manage its individual context.
            </p>
          }
        >
          {(value) => (
            <section class="settings-section">
              <h2>
                {value().projectName
                  ? `Project: ${value().projectName}`
                  : "Current conversation"}
              </h2>
              <p>
                {value().workspace} workspace
                {value().projectRoot ? ` · ${value().projectRoot}` : ""}.
                Conversation history stays in this conversation.
              </p>
              <Show when={value().projectId}>
                <label>
                  Project instructions
                  <textarea
                    aria-label="Project instructions"
                    class="custom-instructions"
                    rows={4}
                    maxLength={4000}
                    value={value().projectInstructions}
                    disabled={pending()}
                    onInput={(e) =>
                      setContext({
                        ...value(),
                        projectInstructions: e.currentTarget.value,
                      })
                    }
                  />
                </label>
                <p>Used by conversations in this project only.</p>
              </Show>
              <label>
                Conversation instructions
                <textarea
                  aria-label="Conversation instructions"
                  class="custom-instructions"
                  rows={4}
                  maxLength={4000}
                  value={value().instructions}
                  disabled={pending()}
                  onInput={(e) =>
                    setContext({
                      ...value(),
                      instructions: e.currentTarget.value,
                    })
                  }
                />
              </label>
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  aria-label="Include global context"
                  checked={value().useGlobalContext}
                  disabled={pending()}
                  onChange={(e) =>
                    setContext({
                      ...value(),
                      useGlobalContext: e.currentTarget.checked,
                    })
                  }
                />
                Include global custom instructions
              </label>
              <label class="checkbox-label">
                <input
                  type="checkbox"
                  aria-label="Include global memory"
                  checked={value().useGlobalMemory}
                  disabled={pending()}
                  onChange={(e) =>
                    setContext({
                      ...value(),
                      useGlobalMemory: e.currentTarget.checked,
                    })
                  }
                />
                Include global memories
              </label>
              <p>
                Project memories are available only within this project.
                Individual memories stay in their conversation. Global switches
                apply to this {value().projectId ? "project" : "conversation"}.
              </p>
              <button
                class="button button-primary"
                disabled={pending()}
                onClick={() => void saveContext()}
              >
                Save context preferences
              </button>
            </section>
          )}
        </Show>
        <Show when={props.settings}>
          <section class="settings-section">
            <h2>Global custom instructions</h2>
            <textarea
              aria-label="Global custom instructions"
              class="custom-instructions"
              rows={4}
              maxLength={8000}
              value={props.settings?.projectContext ?? ""}
              disabled={pending()}
              onChange={(e) =>
                void memorySetting({ projectContext: e.currentTarget.value })
              }
            />
            <p>
              Shared only where global context is included. Keep
              project-specific details in project instructions.
            </p>
          </section>
        </Show>
        <Show when={props.settings}>
          <section class="settings-section">
            <div class="setting-row">
              <div>
                <strong>Use saved memories in new requests</strong>
                <small>
                  Relevant memories are sent to your selected provider. Off by
                  default.
                </small>
              </div>
              <button
                class={`toggle ${props.settings?.memoryEnabled ? "on" : ""}`}
                role="switch"
                aria-label="Enable memory"
                disabled={pending()}
                aria-checked={props.settings?.memoryEnabled ?? false}
                onClick={() =>
                  void memorySetting({
                    memoryEnabled: !props.settings?.memoryEnabled,
                  })
                }
              >
                <span />
              </button>
            </div>
            <details class="compact-details">
              <summary>Retrieval options</summary>
              <div class="setting-row">
                <label for="memory-limit">Maximum retrieved memories</label>
                <input
                  id="memory-limit"
                  disabled={pending()}
                  type="number"
                  min={0}
                  max={20}
                  value={props.settings?.memoryLimit ?? 5}
                  onChange={(event) => {
                    const value = Number(event.currentTarget.value);
                    if (value >= 0 && value <= 20)
                      void memorySetting({ memoryLimit: value });
                  }}
                />
              </div>
            </details>
          </section>
        </Show>
        <label class="memory-search">
          <Search size={15} />
          <input
            aria-label="Search memories"
            placeholder="Search saved memories"
            value={query()}
            onInput={(event) => setQuery(event.currentTarget.value)}
          />
        </label>
        <label>
          Show memories
          <select
            aria-label="Show memories"
            value={memoryView()}
            onChange={(e) => setMemoryView(e.currentTarget.value)}
          >
            <option value="current">Global and current workspace</option>
            <option value="all">All saved memories</option>
          </select>
        </label>
        <Show
          when={items().some(
            (item) =>
              !item.enabled &&
              !!item.project &&
              !item.projectId &&
              !item.conversationId,
          )}
        >
          <p>
            Some older memories have a project label without a project scope.
            They are disabled; edit them to choose a scope before enabling them.
          </p>
        </Show>
        <Show when={notice()}>
          <p class="notice" role="status">
            {notice()}
          </p>
        </Show>
        <Show when={!visibleMemories().length}>
          <section class="settings-section empty-memory">
            <h2>No saved memories yet</h2>
            <p>
              Add a preference or project detail. Nothing is saved
              automatically.
            </p>
          </section>
        </Show>
        <For each={visibleMemories()}>
          {(item) => (
            <article class="settings-section memory-card">
              <div>
                <h2>{item.title}</h2>
                <span class="subtle-pill">
                  {item.enabled ? "Enabled" : "Disabled"} -{" "}
                  {item.conversationId
                    ? "Conversation"
                    : item.projectId
                      ? "Project"
                      : "Global"}
                  {item.project ? ` - ${item.project}` : ""}
                </span>
              </div>
              <p>{item.content}</p>
              <Show when={item.expiresAt}>
                <small class="muted">
                  Expires {new Date(item.expiresAt!).toLocaleString()}
                </small>
              </Show>
              <div class="button-row">
                <button
                  class="button button-ghost button-small"
                  onClick={() =>
                    setDraft({
                      id: item.id,
                      title: item.title,
                      content: item.content,
                      enabled: item.enabled,
                      conversationId: item.conversationId,
                      projectId: item.projectId ?? null,
                      project: item.project,
                      expiresAt: item.expiresAt,
                    })
                  }
                >
                  Edit
                </button>
                <button
                  class="button button-ghost button-small"
                  onClick={() => setRemove(item.id)}
                >
                  Delete
                </button>
              </div>
            </article>
          )}
        </For>
        <Show when={draft()}>
          <div class="modal-backdrop">
            <section
              class="confirm-dialog memory-editor"
              role="dialog"
              aria-modal="true"
              aria-labelledby="memory-title"
            >
              <h2 id="memory-title">
                {draft()?.id ? "Edit memory" : "Add a memory"}
              </h2>
              <label>
                Title
                <input
                  aria-label="Memory title"
                  value={draft()!.title}
                  maxLength={200}
                  onInput={(event) => edit("title", event.currentTarget.value)}
                />
              </label>
              <label>
                Memory content
                <textarea
                  aria-label="Memory content"
                  value={draft()!.content}
                  rows={5}
                  maxLength={8000}
                  onInput={(event) =>
                    edit("content", event.currentTarget.value)
                  }
                />
              </label>
              <details class="compact-details">
                <summary>Options</summary>
                <div>
                  <label>
                    Project label
                    <input
                      aria-label="Memory project"
                      maxLength={200}
                      value={draft()!.project}
                      onInput={(event) =>
                        edit("project", event.currentTarget.value)
                      }
                    />
                  </label>
                  <label>
                    Scope
                    <select
                      aria-label="Memory scope"
                      value={
                        draft()!.projectId
                          ? `project:${draft()!.projectId}`
                          : draft()!.conversationId || ""
                      }
                      onChange={(event) => {
                        const scope = event.currentTarget.value;
                        setDraft({
                          ...draft()!,
                          projectId: scope.startsWith("project:")
                            ? scope.slice(8)
                            : null,
                          conversationId: scope.startsWith("project:")
                            ? null
                            : scope || null,
                        });
                      }}
                    >
                      <option value="">
                        Global — all opted-in conversations and projects
                      </option>
                      <Show when={context()?.projectId}>
                        <option value={`project:${context()!.projectId}`}>
                          Current project only
                        </option>
                      </Show>
                      <Show
                        when={
                          draft()!.projectId &&
                          draft()!.projectId !== context()?.projectId
                        }
                      >
                        <option value={`project:${draft()!.projectId}`}>
                          Linked project only
                        </option>
                      </Show>
                      <Show when={props.selected}>
                        <option value={props.selected!}>
                          Current conversation
                        </option>
                      </Show>
                      <Show
                        when={
                          draft()!.conversationId &&
                          draft()!.conversationId !== props.selected
                        }
                      >
                        <option value={draft()!.conversationId!}>
                          Linked conversation
                        </option>
                      </Show>
                    </select>
                  </label>
                  <label>
                    Expires (optional)
                    <input
                      aria-label="Memory expiry"
                      type="datetime-local"
                      value={
                        draft()!.expiresAt
                          ? new Date(
                              new Date(draft()!.expiresAt!).getTime() -
                                new Date(
                                  draft()!.expiresAt!,
                                ).getTimezoneOffset() *
                                  60000,
                            )
                              .toISOString()
                              .slice(0, 16)
                          : ""
                      }
                      onChange={(event) =>
                        edit(
                          "expiresAt",
                          event.currentTarget.value
                            ? new Date(event.currentTarget.value).toISOString()
                            : null,
                        )
                      }
                    />
                  </label>
                  <label class="checkbox-label">
                    <input
                      type="checkbox"
                      checked={draft()!.enabled}
                      onChange={(event) =>
                        edit("enabled", event.currentTarget.checked)
                      }
                    />
                    Enabled for retrieval
                  </label>
                </div>
              </details>
              <p class="muted">
                Save only information you want included in provider requests.
              </p>
              <div class="button-row">
                <button
                  class="button button-primary"
                  disabled={
                    pending() ||
                    !draft()!.title.trim() ||
                    !draft()!.content.trim()
                  }
                  onClick={() => void save()}
                >
                  Save memory
                </button>
                <button
                  class="button button-outline"
                  onClick={() => setDraft(null)}
                >
                  Cancel
                </button>
              </div>
            </section>
          </div>
        </Show>
        <Show when={remove()}>
          <div class="modal-backdrop">
            <section class="confirm-dialog" role="dialog" aria-modal="true">
              <h2>Delete this memory?</h2>
              <p>Previously sent provider context cannot be recalled.</p>
              <div class="button-row">
                <button
                  class="button button-danger"
                  onClick={async () => {
                    try {
                      await call("delete_memory", { id: remove()! });
                      setRemove(null);
                      await refresh();
                    } catch (error) {
                      setNotice(errorMessage(error));
                    }
                  }}
                >
                  Delete memory
                </button>
                <button
                  class="button button-outline"
                  onClick={() => setRemove(null)}
                >
                  Keep memory
                </button>
              </div>
            </section>
          </div>
        </Show>
      </div>
    </div>
  );
}
export function Data(props: Common) {
  const call = ownerCall();
  const [ownerEmail, setOwnerEmail] = createSignal("");
  const [info, setInfo] = createSignal<{
      path: string;
      bytes: number;
      legacyAvailable?: boolean;
    } | null>(null),
    [preview, setPreview] = createSignal<ImportPreview | null>(null),
    [report, setReport] = createSignal<ImportReport | null>(null),
    [preferences, setPreferences] = createSignal(true),
    [pending, setPending] = createSignal(false),
    [notice, setNotice] = createSignal(""),
    [reset, setReset] = createSignal(false);
  void Promise.all([call("data_info"), call("auth_status")])
    .then(([data, user]) => {
      if (
        !data?.member ||
        !data.path ||
        !user?.email ||
        !user.generation ||
        user.generation !== data.ownerGeneration
      )
        throw Error(
          "The destination account could not be confirmed. Reopen Data & backups.",
        );
      setInfo({ ...data, path: data.path });
      setOwnerEmail(user.email);
    })
    .catch((error) => setNotice(errorMessage(error)));
  async function cancelReview() {
    const current = preview();
    if (!current || pending()) return;
    setPending(true);
    try {
      await call("cancel_import", { ticket: current.ticket });
      setPreview(null);
      setNotice("Import cancelled. Your current data is unchanged.");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  async function choose(previousDevice = false) {
    if (!ownerEmail() || pending() || preview()) return;
    setPending(true);
    setNotice("");
    try {
      setPreview(await call("choose_legacy", { previousDevice }));
      setReport(null);
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <div class="page-scroll">
      <div class="settings-page">
        <div class="page-heading">
          <div>
            <h1>Data & backups</h1>
            <p>Back up chats or import your previous workspace.</p>
            <Show when={ownerEmail()}>
              <p>
                Current account <strong>{ownerEmail()}</strong>
              </p>
            </Show>
          </div>
        </div>
        <section class="settings-section">
          <h2>Backup chats</h2>
          <p>
            Save local chats, memories, projects, attachments and settings.
            Saved connection credentials are removed. External video files need
            a separate copy. Backups are unencrypted and may contain private
            messages, file paths and drafts.
          </p>
          <button
            class="button button-outline"
            disabled={pending() || !ownerEmail()}
            onClick={async () => {
              setPending(true);
              try {
                const path = await call("export_data");
                if (path) setNotice(`Backup saved to ${path}`);
              } catch (error) {
                setNotice(errorMessage(error));
              } finally {
                setPending(false);
              }
            }}
          >
            Export database backup
          </button>
          <details class="compact-details">
            <summary>Database location</summary>
            <div>
              <p class="data-path">{info()?.path || "Loading..."}</p>
              <p>
                {info()
                  ? `${(info()!.bytes / 1024).toFixed(1)} KB`
                  : "Loading..."}{" "}
                - not encrypted
              </p>
            </div>
          </details>
        </section>
        <section class="settings-section">
          <h2>Restore a backup or import previous chats</h2>
          <p>
            Preview the database first. Both databases are backed up and the
            original is retained.
          </p>
          <button
            class="button button-primary"
            disabled={pending() || !ownerEmail() || !!preview()}
            onClick={() => void choose()}
          >
            Choose backup or legacy database
          </button>
          <Show when={info()?.legacyAvailable}>
            <p>
              Earlier device data may contain work from several people. Review
              the source and restore only if you own all of its contents.
            </p>
            <button
              class="button button-outline"
              disabled={pending() || !ownerEmail() || !!preview()}
              onClick={() => void choose(true)}
            >
              Review earlier device data
            </button>
          </Show>
          <Show when={preview()}>
            <div class="import-preview">
              <h3>
                {preview()!.restore
                  ? "Review backup restoration"
                  : "Review this import"}
              </h3>
              <p class="data-path">{preview()!.source}</p>
              <p>
                Destination account <strong>{ownerEmail()}</strong>
              </p>
              <p>
                Approval applies to this file in the current session. The
                preview expires after 15 minutes.
              </p>
              <dl>
                <div>
                  <dt>Conversations</dt>
                  <dd>{preview()!.conversations}</dd>
                </div>
                <div>
                  <dt>Messages</dt>
                  <dd>{preview()!.messages}</dd>
                </div>
                <div>
                  <dt>Execution logs</dt>
                  <dd>{preview()!.executionLogs}</dd>
                </div>
              </dl>
              <For each={preview()!.warnings}>
                {(warning) => <p class="muted">{warning}</p>}
              </For>
              <Show when={!preview()!.restore}>
                <label class="checkbox-label">
                  <input
                    type="checkbox"
                    checked={preferences()}
                    onChange={(event) =>
                      setPreferences(event.currentTarget.checked)
                    }
                  />
                  Use previous routing/provider preferences. Existing memory
                  consent remains.
                </label>
              </Show>
              <Show
                when={!preview()!.alreadyImported}
                fallback={
                  <p class="muted">This snapshot has already been imported.</p>
                }
              >
                <button
                  class="button button-primary"
                  disabled={pending()}
                  onClick={async () => {
                    setPending(true);
                    let resumeWrites: (() => void) | undefined;
                    try {
                      const p = preview()!;
                      props.onRestoreState?.(true);
                      await props.beforeRestore?.();
                      resumeWrites = pauseEditorWrites();
                      let editorInventorySha256: string | undefined;
                      if (globalThis.indexedDB) {
                        const { recordEditorInventory } = await import("./editor-inventory");
                        const journal = await recordEditorInventory(call, p.ticket, p.fingerprint);
                        editorInventorySha256 = journal.inventorySha256;
                      }
                      setPreview(null);
                      setReport(
                        await call("import_legacy", {
                          ticket: p.ticket,
                          fingerprint: p.fingerprint,
                          preferences: preferences(),
                          approved: true,
                          editorInventorySha256,
                        }),
                      );
                      if (p.restore) props.onRestored?.();
                      else props.onImported();
                    } catch (error) {
                      setNotice(errorMessage(error));
                    } finally {
                      resumeWrites?.();
                      props.onRestoreState?.(false);
                      setPending(false);
                    }
                  }}
                >
                  {pending()
                    ? "Working..."
                    : preview()!.restore
                      ? "Replace data & restore backup"
                      : "Approve backup & import"}
                </button>
              </Show>
              <button
                class="button button-ghost"
                disabled={pending()}
                onClick={() => void cancelReview()}
              >
                Cancel import
              </button>
            </div>
          </Show>
          <Show when={report()}>
            <div class="import-preview" role="status">
              <h3>Import completed</h3>
              <p>
                {report()!.importedConversations} conversations,{" "}
                {report()!.importedMessages} messages, {report()!.importedLogs}{" "}
                logs imported. {report()!.skipped} skipped.
              </p>
              <p class="data-path">{report()!.sourceBackup}</p>
              <p class="data-path">{report()!.destinationBackup}</p>
              <Show when={report()!.journal}>
                <p class="data-path">Migration journal: {report()!.journal}</p>
              </Show>
              <For each={report()!.warnings}>
                {(warning) => <p>{warning}</p>}
              </For>
            </div>
          </Show>
        </section>
        <section class="settings-section">
          <h2>Reset application settings</h2>
          <p>
            Restore defaults. Chats and memories remain; memory retrieval
            returns to disabled.
          </p>
          <Show
            when={reset()}
            fallback={
              <button
                class="button button-outline"
                onClick={() => setReset(true)}
              >
                Reset settings
              </button>
            }
          >
            <div class="button-row">
              <button
                class="button button-danger"
                onClick={async () => {
                  try {
                    props.onSettings(await call("reset_settings"));
                    setReset(false);
                    setNotice("Settings reset. Chats and memories retained.");
                  } catch (error) {
                    setNotice(errorMessage(error));
                  }
                }}
              >
                Confirm settings reset
              </button>
              <button
                class="button button-outline"
                onClick={() => setReset(false)}
              >
                Cancel
              </button>
            </div>
          </Show>
        </section>
        <Show when={notice()}>
          <p class="notice" role="status">
            {notice()}
          </p>
        </Show>
      </div>
    </div>
  );
}

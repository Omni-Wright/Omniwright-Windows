import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from "solid-js";
import { Portal } from "solid-js/web";
import {
  Check,
  ChevronDown,
  Search,
  Star,
  X,
  Brain,
  Sparkles,
  SlidersHorizontal,
  ArrowLeft,
} from "lucide-solid";
import type { ProviderAccount } from "../bindings";
import { providerName } from "./blocks";
import { modelOptions, type ModelOption } from "./model-options";
export type ModelChoice = {
  provider: string;
  accountId: string;
  modelId: string;
};
type Entry = ModelChoice &
  ModelOption & { account: string; defaultModel: string | null };
function ProviderLogo(props: { provider: string }) {
  return (
    <span
      class={`provider-logo provider-logo-${props.provider}`}
      aria-hidden="true"
    />
  );
}
const providerFilters = [
  ["openai", "OpenAI Codex"],
  ["claude", "Claude Code"],
  ["google", "Antigravity"],
] as const;
const memberFilters = [
  ...providerFilters,
  ["api", "API models"],
  ["orchestrator", "Orchestrators"],
] as const;

export function ModelPicker(props: {
  guest?: boolean;
  storageKey?: string;
  accounts: ProviderAccount[];
  value: ModelChoice | null;
  effort: string | null;
  disabled: boolean;
  automatic?: boolean;
  onAuto?: () => void;
  onPick: (choice: ModelChoice, effort?: string | null) => void;
}) {
  const [open, setOpen] = createSignal(false),
    [detailed, setDetailed] = createSignal(false),
    [query, setQuery] = createSignal(""),
    [filter, setFilter] = createSignal<string | null>(null),
    [hovered, setHovered] = createSignal<string | null>(null);
  const [position, setPosition] = createSignal({
    left: 16,
    top: 16,
    width: 620,
    maxHeight: 420,
  });
  const favoritesKey =
    "prompt-router-model-favorites:" + (props.storageKey ?? "guest");
  const [favorites, setFavorites] = createSignal<string[]>(
    loadFavorites(favoritesKey),
  );
  let trigger: HTMLButtonElement | undefined,
    popup: HTMLDivElement | undefined,
    search: HTMLInputElement | undefined;
  const identity = (entry: ModelChoice) =>
    `${entry.provider}:${entry.accountId}:${entry.modelId}`;
  const favoriteKey = (entry: ModelChoice) =>
    `${entry.provider}:${entry.modelId}`;
  const favoriteKeys = (entry: Entry) =>
    entry.variants
      ? entry.variants.map((variant) =>
          favoriteKey({ ...entry, modelId: variant.model.id }),
        )
      : [favoriteKey(entry)];
  const isFavorite = (entry: Entry) =>
    favoriteKeys(entry).some((key) => favorites().includes(key));
  const isSelected = (entry: Entry) =>
    !!props.value &&
    entry.provider === props.value.provider &&
    entry.accountId === props.value.accountId &&
    (entry.variants?.some(
      (variant) => variant.model.id === props.value!.modelId,
    ) ??
      entry.modelId === props.value.modelId);
  const selectedThinking = (entry: Entry) =>
    isSelected(entry)
      ? (props.effort ??
        entry.variants?.find(
          (variant) => variant.model.id === props.value?.modelId,
        )?.effort)
      : null;
  const entries = createMemo(() =>
    props.accounts
      .filter(
        (account) =>
          account.signedIn &&
          (!props.guest ||
            (account.id === "default" &&
              account.status.eligible &&
              providerFilters.some(
                ([provider]) => provider === account.provider,
              ))),
      )
      .flatMap((account) =>
        modelOptions(account.provider, account.connection.models).map(
          (option) => ({
            ...option,
            provider: account.provider,
            accountId: account.id,
            modelId: option.model.id,
            defaultModel: account.connection.model,
            account: account.email || account.label,
          }),
        ),
      ),
  );
  const selected = () => entries().find(isSelected);
  const currentThinking = () =>
    selected() ? selectedThinking(selected()!) : null;
  const activeFilter = createMemo(
    () =>
      filter() ||
      memberFilters.map(([provider]) => provider).find((provider) =>
        entries().some((entry) => entry.provider === provider),
      ) ||
      "openai",
  );
  const results = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return entries()
      .filter(
        (entry) =>
          (activeFilter() === "favorites"
            ? isFavorite(entry)
            : entry.provider === activeFilter()) &&
          `${entry.model.name} ${entry.modelId} ${entry.variants?.map((variant) => variant.model.id).join(" ") || ""} ${entry.account} ${providerName(entry.provider)}`
            .toLowerCase()
            .includes(needle),
      )
      .sort((a, b) => Number(isFavorite(b)) - Number(isFavorite(a)));
  });
  const preview = () =>
    results().find((entry) => identity(entry) === hovered()) ||
    results().find(isSelected) ||
    results()[0];
  function place() {
    if (!trigger) return;
    const box = trigger.getBoundingClientRect(),
      width = Math.min(detailed() ? 620 : 330, innerWidth - 32),
      height = Math.min(detailed() ? 420 : 190, innerHeight - 32);
    setPosition({
      width,
      maxHeight: height,
      left: Math.max(16, Math.min(box.right - width, innerWidth - width - 16)),
      top: Math.max(
        16,
        Math.min(box.top - height - 12, innerHeight - height - 16),
      ),
    });
  }
  function close() {
    setOpen(false);
    trigger?.focus();
  }
  function pick(entry: Entry, effort?: string) {
    const variant =
      entry.variants?.find(
        (variant) => variant.effort === (effort ?? selectedThinking(entry)),
      ) ??
      entry.variants?.find(
        (variant) => variant.model.id === entry.defaultModel,
      ) ??
      entry.variants?.find((variant) => variant.effort === "medium") ??
      entry.variants?.[0];
    props.onPick(
      {
        provider: entry.provider,
        accountId: entry.accountId,
        modelId: variant?.model.id ?? entry.modelId,
      },
      variant ? null : effort,
    );
    close();
  }
  function toggleFavorite(entry: Entry) {
    const key = favoriteKey(entry),
      next = isFavorite(entry)
        ? favorites().filter((value) => !favoriteKeys(entry).includes(value))
        : [...favorites(), key].slice(-200);
    setFavorites(next);
    try {
      localStorage.setItem(favoritesKey, JSON.stringify(next));
    } catch {}
  }
  createEffect(() => {
    if (!open()) return;
    place();
    queueMicrotask(() => {
      if (detailed()) search?.focus();
      else popup?.querySelector<HTMLButtonElement>("button")?.focus();
    });
    const outside = (event: PointerEvent) => {
      if (
        !popup?.contains(event.target as Node) &&
        !trigger?.contains(event.target as Node)
      )
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    };
    const navigateAway = () => setOpen(false);
    window.addEventListener("hashchange", navigateAway);
    window.addEventListener("resize", place);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    onCleanup(() => {
      window.removeEventListener("hashchange", navigateAway);
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    });
  });
  createEffect(() => {
    if (props.disabled) setOpen(false);
  });
  return (
    <>
      <button
        ref={trigger}
        type="button"
        class="model-picker-trigger"
        role="combobox"
        aria-label="Provider and model"
        aria-expanded={open()}
        aria-haspopup="dialog"
        aria-controls="chat-model-picker"
        disabled={props.disabled}
        onClick={() => {
          setQuery("");
          setHovered(null);
          setDetailed(false);
          setOpen(!open());
        }}
      >
        <span
          class={`model-provider-dot provider-${props.automatic ? "none" : selected()?.provider || "none"}`}
          aria-hidden="true"
        >
          <Show
            when={!props.automatic && selected()}
            fallback={<Sparkles size={15} />}
          >
            <ProviderLogo provider={selected()!.provider} />
          </Show>
        </span>
        <span class="model-trigger-name">
          {props.automatic ? "Auto" : selected()?.model.name || "Advanced"}
        </span>
        <Show when={!props.automatic && currentThinking()}>
          <span class="model-trigger-effort">{currentThinking()}</span>
        </Show>
        <ChevronDown size={13} />
      </button>
      <Show when={open()}>
        <Portal>
          <div
            ref={popup}
            id="chat-model-picker"
            class={`model-picker-popover ${detailed() ? "" : "mode-picker-popover"}`}
            role="dialog"
            aria-label={detailed() ? "Choose a model" : "Choose routing mode"}
            style={{
              left: `${position().left}px`,
              top: `${position().top}px`,
              width: `${position().width}px`,
              "max-height": `${position().maxHeight}px`,
            }}
          >
            <Show
              when={detailed()}
              fallback={
                <div class="routing-mode-options">
                  <button
                    type="button"
                    class="routing-mode-option"
                    aria-pressed={props.automatic === true}
                    onClick={() => {
                      props.onAuto?.();
                      close();
                    }}
                  >
                    <Sparkles size={18} />
                    <span>
                      <strong>Auto</strong>
                      <small>
                        Automatically choose accounts, models, and thinking for
                        each message.
                      </small>
                    </span>
                    <Show when={props.automatic}>
                      <Check size={16} />
                    </Show>
                  </button>
                  <button
                    type="button"
                    class="routing-mode-option"
                    aria-pressed={props.automatic === false}
                    onClick={() => setDetailed(true)}
                  >
                    <SlidersHorizontal size={18} />
                    <span>
                      <strong>Advanced</strong>
                      <small>
                        Choose the exact account, model, and thinking level.
                      </small>
                    </span>
                    <Show when={props.automatic === false}>
                      <Check size={16} />
                    </Show>
                  </button>
                </div>
              }
            >
              <nav class="model-provider-filters" aria-label="Filter models">
                <button
                  type="button"
                  aria-label="Back to routing modes"
                  title="Back to routing modes"
                  onClick={() => setDetailed(false)}
                >
                  <ArrowLeft size={17} />
                </button>
                <For
                  each={[
                    ["favorites", "Favorites"],
                    ...(props.guest ? providerFilters : memberFilters),
                  ]}
                >
                  {([value, label]) => (
                    <button
                      type="button"
                      title={label}
                      aria-label={label}
                      aria-pressed={activeFilter() === value}
                      class={activeFilter() === value ? "active" : ""}
                      onClick={() => {
                        setFilter(value);
                        setHovered(null);
                        search?.focus();
                      }}
                    >
                      {value === "favorites" ? (
                        <Star size={18} />
                      ) : (
                        <ProviderLogo provider={value} />
                      )}
                    </button>
                  )}
                </For>
              </nav>
              <div class="model-picker-main">
                <div class="model-search">
                  <Search size={16} />
                  <input
                    ref={search}
                    aria-label="Search models"
                    placeholder="Search models..."
                    value={query()}
                    onInput={(event) => {
                      setQuery(event.currentTarget.value);
                      setHovered(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowDown") {
                        event.preventDefault();
                        popup
                          ?.querySelector<HTMLButtonElement>('[role="option"]')
                          ?.focus();
                      }
                      if (event.key === "Enter" && results()[0]) {
                        event.preventDefault();
                        pick(results()[0]);
                      }
                    }}
                  />
                  <Show when={query()}>
                    <button
                      type="button"
                      aria-label="Clear model search"
                      onClick={() => {
                        setQuery("");
                        search?.focus();
                      }}
                    >
                      <X size={13} />
                    </button>
                  </Show>
                </div>
                <Show when={activeFilter() === "api"}>
                  <a class="api-models-link" href="#/settings/providers/api">
                    Manage API models
                  </a>
                </Show>
                <Show when={activeFilter() === "orchestrator"}>
                  <a class="api-models-link" href="#/settings/orchestrators">
                    Manage orchestrators
                  </a>
                </Show>
                <div class="model-results" role="listbox" aria-label="Models">
                  <For each={results().slice(0, 100)}>
                    {(entry) => (
                      <div class="model-option-row">
                        <button
                          type="button"
                          role="option"
                          aria-selected={isSelected(entry)}
                          class="model-option"
                          onPointerEnter={() => setHovered(identity(entry))}
                          onFocus={() => setHovered(identity(entry))}
                          onClick={() => pick(entry)}
                          onKeyDown={(event) => {
                            if (
                              event.key === "ArrowDown" ||
                              event.key === "ArrowUp"
                            ) {
                              event.preventDefault();
                              const options = Array.from(
                                popup?.querySelectorAll<HTMLButtonElement>(
                                  '[role="option"]',
                                ) || [],
                              );
                              const index = options.indexOf(
                                event.currentTarget,
                              );
                              options[
                                (index +
                                  (event.key === "ArrowDown" ? 1 : -1) +
                                  options.length) %
                                  options.length
                              ]?.focus();
                            }
                          }}
                        >
                          <ProviderLogo provider={entry.provider} />
                          <span>
                            <strong>{entry.model.name}</strong>
                            <small>
                              {providerName(entry.provider)} / {entry.account}
                            </small>
                          </span>
                          <Show when={isSelected(entry)}>
                            <Check size={14} />
                          </Show>
                        </button>
                        <button
                          type="button"
                          class="model-favorite"
                          aria-label={`${isFavorite(entry) ? "Remove" : "Add"} ${entry.model.name} ${isFavorite(entry) ? "from" : "to"} favorites`}
                          aria-pressed={isFavorite(entry)}
                          onClick={() => toggleFavorite(entry)}
                        >
                          <Star
                            size={14}
                            fill={isFavorite(entry) ? "currentColor" : "none"}
                          />
                        </button>
                      </div>
                    )}
                  </For>
                  <Show when={!results().length}>
                    <div class="model-empty">
                      <strong>
                        {entries().length
                          ? "No models found"
                          : "No connected models"}
                      </strong>
                      <p>
                        {entries().length
                          ? "Try another search or provider."
                          : "Connect an account to see its models."}
                      </p>
                      <Show when={!entries().length}>
                        <a href="#/settings" onClick={() => setOpen(false)}>
                          Connect a provider
                        </a>
                      </Show>
                    </div>
                  </Show>
                  <Show when={results().length > 100}>
                    <p class="model-results-hint">
                      Search to narrow {results().length} models.
                    </p>
                  </Show>
                </div>
              </div>
              <aside class="model-thinking">
                <div class="model-thinking-title">
                  <Brain size={15} />
                  <h3>Thinking level</h3>
                </div>
                <Show when={preview()}>
                  {(entry) => (
                    <>
                      <p class="model-thinking-model">{entry().model.name}</p>
                      <Show
                        when={entry().model.reasoningEfforts.length}
                        fallback={
                          <p class="model-thinking-default">
                            Uses the model's default thinking.
                          </p>
                        }
                      >
                        <div role="radiogroup" aria-label="Thinking level">
                          <For each={entry().model.reasoningEfforts}>
                            {(effort) => (
                              <button
                                type="button"
                                role="radio"
                                aria-checked={
                                  selectedThinking(entry()) === effort
                                }
                                onClick={() => pick(entry(), effort)}
                              >
                                <span>
                                  {effort === "xhigh"
                                    ? "XHigh"
                                    : effort.charAt(0).toUpperCase() +
                                      effort.slice(1)}
                                </span>
                                <Show
                                  when={selectedThinking(entry()) === effort}
                                >
                                  <Check size={14} />
                                </Show>
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                    </>
                  )}
                </Show>
              </aside>
            </Show>
          </div>
        </Portal>
      </Show>
    </>
  );
}
function loadFavorites(key: string): string[] {
  try {
    const values = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(values)
      ? values
          .filter((value) => typeof value === "string" && value.length < 300)
          .slice(0, 200)
      : [];
  } catch {
    return [];
  }
}

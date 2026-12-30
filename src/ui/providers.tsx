import {
  batch,
  createEffect,
  createSignal,
  For,
  onMount,
  onCleanup,
  Show,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { RefreshCw } from "lucide-solid";
import type {
  ProviderAccount,
  ProviderOperation,
  ProviderStatus,
  Settings,
  RuntimeOffer,
  InstallSnapshot,
} from "../bindings";
import {
  ownerCall,
  call,
  errorMessage,
  installProviders,
  type ProviderId,
} from "./api";

export interface ProvidersProps {
  guest?: boolean;
  providers: ProviderStatus[];
  settings: Settings | null;
  onSettings: (settings: Settings) => void | Promise<void>;
  refreshProviders: (force?: boolean) => Promise<void>;
  onUseProvider: (id: ProviderId, accountId?: string, modelId?: string) => void;
  providerId?: string;
  accounts?: ProviderAccount[];
}
const names: Record<string, string> = {
  openai: "OpenAI Codex",
  google: "Antigravity",
  claude: "Claude Code",
  acp: "Local ACP agent",
};
const labels: Record<string, string> = {
  not_installed: "Not installed",
  setup_required: "Setup needed",
  unverified: "Ready",
  connected: "Verified",
  authentication_required: "Sign in required",
  unsupported: "Update required",
  rate_limited: "Rate limited",
  model_unavailable: "Choose another model",
  error: "Check connection",
  loading: "Loading account",
  disabled: "Disabled",
};
type Run = (key: string, action: () => Promise<string | void>) => Promise<void>;
export function Providers(props: ProvidersProps) {
  const call = ownerCall();
  const [accountRows, setAccountRows] = createStore<
    (ProviderAccount & { key: string })[]
  >(
    (props.accounts ?? []).map((a) => ({ ...a, key: `${a.provider}:${a.id}` })),
  );
  const [loaded, setLoaded] = createSignal(props.accounts !== undefined);
  const [operations, setOperations] = createSignal<ProviderOperation[]>([]);
  const [operationsLoaded, setOperationsLoaded] = createSignal(false);
  const [cancelling, setCancelling] = createSignal(false);
  let cancellationRequested = false;
  const accounts = () =>
    props.guest
      ? accountRows.filter((account) => account.id === "default")
      : accountRows;
  const [shownAccounts, setShownAccounts] = createSignal<
    Record<string, string>
  >({});
  const [offers, setOffers] = createSignal<RuntimeOffer[]>([]),
    [downloads, setDownloads] = createSignal<InstallSnapshot>({
      active: false,
      items: [],
    }),
    [pending, setPending] = createSignal<string | null>(null),
    [notice, setNotice] = createSignal<{ error: boolean; text: string } | null>(
      null,
    );
  function updateAccounts(accounts: ProviderAccount[]) {
    setLoaded(true);
    setAccountRows(
      reconcile(
        accounts.map((a) => ({ ...a, key: `${a.provider}:${a.id}` })),
        { key: "key" },
      ),
    );
    setShownAccounts((values) => {
      const next = { ...values };
      for (const provider of new Set(accounts.map((a) => a.provider))) {
        const rows = accounts.filter((a) => a.provider === provider);
        if (!rows.some((a) => a.id === next[provider])) {
          const first =
            rows.find((a) => a.selected && a.signedIn) ??
            rows.find((a) => a.signedIn) ??
            rows.find((a) => a.selected) ??
            rows[0];
          if (first) next[provider] = first.id;
        }
      }
      return next;
    });
  }
  createEffect(() => {
    const rows = props.accounts;
    if (rows) updateAccounts(rows);
  });
  let revision = 0;
  async function loadLocal(requestRevision = revision, releasePending = false) {
    const [accounts, offers, status, operations] = await Promise.all([
      call("provider_accounts"),
      call("provider_packages"),
      call("provider_install_status"),
      call("provider_operations"),
    ]);
    if (requestRevision !== revision) return;
    batch(() => {
      if (releasePending) setPending(null);
      updateAccounts(accounts);
      setOffers(offers);
      setDownloads(status);
      setOperations(operations);
      setOperationsLoaded(true);
    });
  }
  async function reload(releasePending = false) {
    const requestRevision = revision;
    await loadLocal(requestRevision, releasePending);
    // Update this provider independently of another provider's slower checks.
    const selected = accounts().find(
      (a) => a.provider === props.providerId && a.selected,
    );
    const refreshing = selected
      ? call("refresh_provider_account", {
          provider: selected.provider,
          accountId: selected.id,
          refresh: false,
          includeUsage: selected.provider === "google",
        })
      : props.refreshProviders(false);
    if (selected) void props.refreshProviders(false).catch(() => {});
    void refreshing
      .then(() => loadLocal(requestRevision))
      .catch((error) => {
        if (requestRevision === revision)
          setNotice({ error: true, text: errorMessage(error) });
      });
  }
  onMount(() => {
    void reload().catch((error) =>
      setNotice({ error: true, text: errorMessage(error) }),
    );
    const timer = setInterval(() => {
      void call("provider_operations")
        .then(async (value) => {
          const finished = operations().length > 0 && value.length === 0;
          setOperations(value);
          setOperationsLoaded(true);
          if (finished && !pending()) await reload();
        })
        .catch(() => {});
      if (downloads().active) {
        void call("provider_install_status")
          .then(async (value) => {
            setDownloads(value);
            if (!value.active) await reload();
          })
          .catch((error) =>
            setNotice({ error: true, text: errorMessage(error) }),
          );
      }
    }, 1000);
    onCleanup(() => {
      revision++;
      clearInterval(timer);
    });
  });
  const run: Run = async (key, action) => {
    if (busy()) return;
    revision++;
    setPending(key);
    setNotice(null);
    cancellationRequested = false;
    try {
      const message = await action();
      if (message && !cancellationRequested)
        setNotice({ error: false, text: message });
    } catch (error) {
      if (!cancellationRequested)
        setNotice({ error: true, text: errorMessage(error) });
    } finally {
      try {
        await reload(true);
      } catch (error) {
        setNotice({ error: true, text: errorMessage(error) });
      }
      setPending(null);
    }
  };
  const busy = () =>
    !operationsLoaded() ||
    pending() !== null ||
    downloads().active ||
    operations().length > 0;
  const signingIn = () =>
    operations()[0]?.provider ??
    (pending()?.endsWith(":sign-in") ? pending()!.split(":")[0] : null);
  async function cancelOperation() {
    setCancelling(true);
    cancellationRequested = true;
    try {
      await call("cancel_execution", {
        executionId:
          operations()[0]?.executionId ??
          (signingIn() ? "provider-sign-in" : "provider-test"),
      });
      setNotice({
        error: false,
        text: signingIn()
          ? "Sign-in cancelled. You can start again."
          : "Test cancelled.",
      });
      await loadLocal();
    } catch (error) {
      cancellationRequested = false;
      setNotice({ error: true, text: errorMessage(error) });
    } finally {
      setCancelling(false);
    }
  }
  async function install(id: string, version: string) {
    await run("install", async () => {
      const results = await installProviders(
        [id],
        (progress) =>
          setDownloads((value) => ({
            active: true,
            items: [
              ...value.items.filter((p) => p.provider !== progress.provider),
              progress,
            ],
          })),
        { [id]: version },
      );
      const failed = results.filter((r) => !r.installed);
      if (failed.length)
        throw new Error(
          failed.map((r) => `${names[r.provider]}: ${r.error}`).join(" "),
        );
      return `${names[id]} ${version} is ready.`;
    });
  }
  const [live, setLive] = createSignal<string[]>([]);
  const candidates = () =>
    accounts().filter(
      (a) =>
        a.signedIn &&
        a.selected &&
        props.settings?.providers.some(
          (p) => p.providerId === a.provider && p.enabled,
        ) &&
        ["openai", "claude", "google"].includes(a.provider) &&
        (!props.providerId || a.provider === props.providerId),
    );
  const verify = () =>
    run("connected:test", async () => {
      setLive([]);
      const current = revision;
      for (const account of candidates().map((a) => ({
        provider: a.provider,
        accountId: a.id,
        label: a.label,
      }))) {
        if (cancellationRequested || revision !== current) break;
        const start = performance.now();
        let result = "";
        try {
          const reply = await call("test_provider", {
            provider: account.provider,
            accountId: account.accountId,
          });
          result = reply.ok
            ? "Verified" + (reply.model ? " · " + reply.model : "")
            : "Verification failed";
        } catch (e) {
          result = errorMessage(e);
        }
        if (revision === current)
          setLive((rows) => [
            ...rows,
            names[account.provider] +
              " (" +
              account.label +
              ")" +
              " · " +
              result +
              " · " +
              ((performance.now() - start) / 1000).toFixed(1) +
              "s",
          ]);
      }
    });
  const size = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;
  return (
    <div class="page-scroll">
      <div class="settings-page providers-page">
        <div class="page-heading">
          <div>
            <a class="back-link" href="#/settings">
              Settings
            </a>
            <h1>{props.providerId ? names[props.providerId] : "Providers"}</h1>
            <p>Install a provider, sign in, and start chatting.</p>
          </div>
          <button
            class="button button-ghost"
            disabled={busy()}
            onClick={() =>
              void run("refresh", async () => {
                const selected = accounts().find(
                  (a) => a.provider === props.providerId && a.selected,
                );
                if (selected) {
                  const refreshed = await call("refresh_provider_account", {
                    provider: selected.provider,
                    accountId: selected.id,
                    includeUsage: selected.provider === "google",
                  });
                  if (
                    selected.provider === "google" &&
                    refreshed.signedIn &&
                    !refreshed.usage.windows.length
                  )
                    throw new Error(
                      refreshed.usage.note ||
                        "Antigravity quota could not be refreshed. Try again.",
                    );
                } else await props.refreshProviders(true);
                return "Connection status and models refreshed.";
              })
            }
          >
            <RefreshCw size={15} />
            Refresh status
          </button>
        </div>
        <Show when={candidates().length}>
          <details class="provider-setup">
            <summary>Live provider verification</summary>
            <p>
              Send one short test to each selected account using its configured
              model. These requests consume quota. No chat or project content is
              included.
            </p>
            <p>
              {candidates()
                .map((a) => names[a.provider] + " · " + a.label)
                .join(", ")}
            </p>
            <button
              class="button button-outline"
              disabled={busy()}
              onClick={() => void verify()}
            >
              Test connected providers
            </button>
            <div aria-live="polite">
              <For each={live()}>{(row) => <p>{row}</p>}</For>
            </div>
          </details>
        </Show>
        <Show when={downloads().active}>
          <section
            class="provider-setup"
            role="status"
            aria-label="Provider installation"
          >
            <div class="connection-heading">
              <strong>Installing provider</strong>
              <button
                class="button button-outline button-small"
                onClick={() =>
                  void call("cancel_execution", {
                    executionId: "provider-install",
                  }).catch((error) =>
                    setNotice({ error: true, text: errorMessage(error) }),
                  )
                }
              >
                Cancel installation
              </button>
            </div>
            <For each={downloads().items}>
              {(item) => (
                <div class="provider-download">
                  <span>
                    {names[item.provider]}: {item.message}
                  </span>
                  <Show
                    when={
                      item.phase === "downloading" ||
                      item.phase === "installing" ||
                      item.phase === "verifying"
                    }
                  >
                    <Show
                      when={item.total !== null && item.total > 0}
                      fallback={
                        <progress
                          aria-label={`${names[item.provider]} download progress`}
                        />
                      }
                    >
                      <progress
                        aria-label={`${names[item.provider]} download progress`}
                        max={item.total!}
                        value={item.downloaded}
                      />
                    </Show>
                  </Show>
                  <Show when={item.downloaded > 0}>
                    <small>
                      {size(item.downloaded)}
                      {item.total ? ` / ${size(item.total)}` : ""}
                    </small>
                  </Show>
                </div>
              )}
            </For>
          </section>
        </Show>
        <Show when={notice()}>
          {(value) => (
            <p
              class={`notice ${value().error ? "provider-error" : ""}`}
              role={value().error ? "alert" : "status"}
            >
              {value().text}
            </p>
          )}
        </Show>
        <Show when={signingIn() || pending()?.endsWith(":test")}>
          <div class="provider-operation" role="status">
            <p>
              {signingIn()
                ? `Complete ${names[signingIn()!]} sign-in in your browser.`
                : "Verifying selected accounts one at a time…"}
            </p>
            <button
              class="button button-outline button-small"
              disabled={cancelling()}
              onClick={() => void cancelOperation()}
            >
              {signingIn() ? "Cancel sign-in" : "Cancel test"}
            </button>
          </div>
        </Show>
        <Show when={!props.providers.length}>
          <p class="muted">Loading provider setup...</p>
        </Show>
        <div class="provider-cards">
          <For
            each={
              props.providerId
                ? [props.providerId]
                : [
                    "openai",
                    "google",
                    "claude",
                    ...(props.providers.some((p) => p.id === "acp")
                      ? ["acp"]
                      : []),
                  ]
            }
          >
            {(id) => {
              const provider = () => props.providers.find((p) => p.id === id);
              const providerAccounts = () =>
                accounts().filter((a) => a.provider === id);
              const activeAccount = () => {
                const rows = providerAccounts();
                return (
                  rows.find((a) => a.id === shownAccounts()[id]) ??
                  rows.find((a) => a.selected && a.signedIn) ??
                  rows.find((a) => a.signedIn) ??
                  rows.find((a) => a.selected) ??
                  rows[0]
                );
              };
              const versions = () => offers().filter((p) => p.id === id);
              const activeVersion = () => versions().find((p) => p.installed);
              const [chosenVersion, chooseVersion] = createSignal<string>();
              const offer = () =>
                versions().find((p) => p.version === chosenVersion()) ??
                activeVersion() ??
                versions()[0];
              const checkUpdates = () =>
                run(`${id}:updates`, async () => {
                  const rows = await call("check_provider_updates", {
                    provider: id,
                  });
                  setOffers((all) => [
                    ...all.filter((p) => p.id !== id),
                    ...rows,
                  ]);
                  const latest = rows[0];
                  if (!latest) return "No compatible versions were found.";
                  chooseVersion(latest.version);
                  if (latest.installed) return `${names[id]} is up to date.`;
                  return activeVersion()
                    ? `${names[id]} ${latest.version} is available.`
                    : `Choose a version of ${names[id]} to install.`;
                });
              return (
                <Show when={provider()}>
                  <section
                    class="connection-card"
                    aria-label={`${names[id]} connection`}
                  >
                    <div class="connection-heading">
                      <span class="provider-mark">
                        {id === "openai" ? "O" : id === "google" ? "A" : "C"}
                      </span>
                      <div class="provider-title">
                        <h2>{names[id]}</h2>
                        <span>
                          {id === "openai"
                            ? "ChatGPT account"
                            : id === "google"
                              ? "Google account · official Antigravity agent"
                              : id === "claude"
                                ? "Claude subscription · official Claude Code"
                                : "Native agent"}
                        </span>
                      </div>
                      <span class="status-pill">
                        {labels[provider()!.state] || provider()!.state}
                      </span>
                      <Show when={id !== "acp" && provider()!.installed}>
                        <button
                          class={`toggle ${provider()!.enabled ? "on" : ""}`}
                          role="switch"
                          aria-label={`Enable ${names[id]}`}
                          aria-checked={provider()!.enabled}
                          disabled={busy() || !props.settings}
                          onClick={() =>
                            void run(`${id}:enabled`, async () => {
                              await props.onSettings(
                                await call("set_provider_enabled", {
                                  provider: id,
                                  enabled: !provider()!.enabled,
                                }),
                              );
                            })
                          }
                        >
                          <span />
                        </button>
                      </Show>
                    </div>
                    <p class="connection-detail">{provider()!.detail}</p>
                    <Show when={id !== "acp" && offer()}>
                      <div class="provider-version-controls">
                        <label class="provider-version-field">
                          <span>{names[id]} version</span>
                          <select
                            value={offer()!.version}
                            disabled={busy()}
                            onChange={(event) =>
                              chooseVersion(event.currentTarget.value)
                            }
                          >
                            <For each={versions()}>
                              {(row) => (
                                <option
                                  value={row.version}
                                  selected={row.version === offer()?.version}
                                >
                                  {row.version}
                                  {row.installed ? " (installed)" : ""}
                                </option>
                              )}
                            </For>
                          </select>
                        </label>
                        <div class="button-row">
                          <button
                            class="button button-outline button-small"
                            disabled={busy()}
                            onClick={() => void checkUpdates()}
                          >
                            {pending() === `${id}:updates`
                              ? "Checking..."
                              : "Check for updates"}
                          </button>
                          <button
                            class="button button-outline button-small"
                            disabled={busy() || offer()!.installed}
                            onClick={() => void install(id, offer()!.version)}
                          >
                            {activeVersion()
                              ? "Use selected version"
                              : `Install ${names[id]}`}
                          </button>
                          <button
                            class="button button-ghost button-small"
                            disabled={busy()}
                            onClick={() =>
                              void call("open_external", {
                                url:
                                  id === "openai"
                                    ? "https://github.com/openai/codex"
                                    : id === "google"
                                      ? "https://antigravity.google/docs/install?tab=cli"
                                      : "https://code.claude.com/docs/en/setup",
                              }).catch((error) =>
                                setNotice({
                                  error: true,
                                  text: errorMessage(error),
                                }),
                              )
                            }
                          >
                            Official website
                          </button>
                        </div>
                        <p class="provider-help">
                          {activeVersion()
                            ? `In use ${activeVersion()!.version}`
                            : "No version installed"}
                          {offer()!.downloadBytes && !offer()!.installed
                            ? ` · ${size(offer()!.downloadBytes!)} download`
                            : ""}
                        </p>
                      </div>
                    </Show>
                    <Show when={provider()!.installed && id !== "acp"}>
                      <div class="account-heading">
                        <strong>
                          Accounts ({loaded() ? providerAccounts().length : "…"}
                          /{props.guest ? 1 : 5})
                        </strong>
                        <Show
                          when={!props.guest}
                          fallback={
                            <Show
                              when={providerAccounts().some(
                                (row) => row.signedIn,
                              )}
                            >
                              <a
                                class="button button-outline button-small"
                                href="#/settings/account"
                              >
                                Sign in to add another account
                              </a>
                            </Show>
                          }
                        >
                          <button
                            class="button button-outline button-small"
                            disabled={
                              busy() ||
                              !providerAccounts().length ||
                              providerAccounts().length >= 5
                            }
                            onClick={() =>
                              void run(`${id}:sign-in`, async () => {
                                const accountId = await call(
                                  "add_provider_account",
                                  { provider: id },
                                );
                                setShownAccounts((values) => ({
                                  ...values,
                                  [id]: accountId,
                                }));
                                await call("sign_in_provider", {
                                  provider: id,
                                  accountId,
                                });
                                await call("select_provider_account", {
                                  provider: id,
                                  accountId,
                                });
                                return "Account connected.";
                              })
                            }
                          >
                            Connect another account
                          </button>
                        </Show>
                      </div>
                      <Show when={activeAccount()}>
                        {(account) => (
                          <AccountCard
                            account={account()}
                            accounts={providerAccounts()}
                            enabled={provider()!.enabled}
                            busy={busy()}
                            run={run}
                            onSelect={(accountId) =>
                              void run(`${id}:account`, async () => {
                                await call("select_provider_account", {
                                  provider: id,
                                  accountId,
                                });
                                setShownAccounts((values) => ({
                                  ...values,
                                  [id]: accountId,
                                }));
                              })
                            }
                          />
                        )}
                      </Show>
                    </Show>
                    <Show when={id === "acp"}>
                      <button
                        class="button button-primary button-small"
                        disabled={busy() || !provider()!.eligible}
                        onClick={() => props.onUseProvider("acp")}
                      >
                        Open chat
                      </button>
                    </Show>
                  </section>
                </Show>
              );
            }}
          </For>
        </div>
      </div>
    </div>
  );
}
function usageOrder(window: ProviderAccount["usage"]["windows"][number]) {
  const value = `${window.id} ${window.label}`;
  if (/five.hour|5\s*(?:hour|hr)|session|primary/i.test(value)) return 0;
  if (/seven.day|7\s*day|week|secondary/i.test(value)) return 1;
  return 2;
}
function AccountCard(props: {
  account: ProviderAccount;
  accounts: ProviderAccount[];
  enabled: boolean;
  busy: boolean;
  run: Run;
  onSelect: (id: string) => void;
}) {
  const call = ownerCall();
  const account = () => props.account;
  const name = () => `${names[account().provider]} ${account().label}`;
  const args = () => ({
    provider: account().provider,
    accountId: account().id,
  });
  const usageGroups = () => {
    const groups = new Map<string, ProviderAccount["usage"]["windows"]>();
    for (const window of account().usage.windows) {
      const group = window.groupName ?? "";
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(window);
    }
    return [...groups].map(([label, windows]) => ({ label, windows }));
  };
  const percent = (value: number) => Number(value.toFixed(1));
  const progress = (window: ProviderAccount["usage"]["windows"][number]) => (
    <div class="quota-window">
      <div>
        <span>{window.label}</span>
        <span>
          {percent(window.usedPercent)}% used /{" "}
          {percent(window.remainingPercent)}% left
        </span>
      </div>
      <progress
        aria-label={`${name()} ${window.groupName ? `${window.groupName} ` : ""}${window.label} usage`}
        max={100}
        value={Math.min(100, window.usedPercent)}
      />
      <Show when={window.resetsAt}>
        <small>
          Resets {new Date(window.resetsAt! * 1000).toLocaleString()}
        </small>
      </Show>
    </div>
  );
  return (
    <section class="provider-account" aria-label={name()}>
      <div class="account-heading">
        <div>
          <Show
            when={props.accounts.length > 1}
            fallback={
              <strong class="account-email">
                {account().signedIn
                  ? (account().email ?? account().label)
                  : account().label}
              </strong>
            }
          >
            <select
              class="account-email account-email-select"
              aria-label={`${names[account().provider]} account`}
              value={account().id}
              disabled={props.busy}
              onChange={(event) => {
                const id = event.currentTarget.value;
                event.currentTarget.value = account().id;
                if (id !== account().id) props.onSelect(id);
              }}
            >
              <For each={props.accounts}>
                {(row) => (
                  <option value={row.id} selected={row.id === account().id}>
                    {row.signedIn
                      ? (row.email ?? row.label)
                      : `${row.label} (signed out)`}
                  </option>
                )}
              </For>
            </select>
          </Show>
          <input
            class="account-label-input"
            aria-label={`${name()} label`}
            title="Account label"
            placeholder="Account label"
            value={account().label}
            maxLength={60}
            disabled={props.busy}
            onBlur={(event) => {
              const label = event.currentTarget.value.trim();
              event.currentTarget.value = account().label;
              if (label === account().label) return;
              const target = args();
              void props.run(`${target.provider}:label`, async () => {
                await call("rename_provider_account", { ...target, label });
              });
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              }
              if (event.key === "Escape") {
                event.currentTarget.value = account().label;
                event.currentTarget.blur();
              }
            }}
          />
          <Show when={account().signedIn && !account().email}>
            <p class="account-meta">Account email unavailable</p>
          </Show>
          <Show when={account().emailSource === "user"}>
            <p class="account-meta">Email provided by you</p>
          </Show>
        </div>
        <div class="account-status">
          <span class="status-pill">
            {account().signedIn ? "Connected" : "Signed out"}
          </span>
          <Show when={account().signedIn}>
            <button
              class="button button-ghost button-small"
              disabled={props.busy}
              onClick={() =>
                void props.run(`${account().provider}:sign-out`, async () => {
                  await call("sign_out_provider_account", args());
                })
              }
            >
              Sign out
            </button>
          </Show>
        </div>
      </div>
      <Show
        when={account().signedIn}
        fallback={
          <button
            class="button button-primary button-small"
            disabled={props.busy || !props.enabled}
            onClick={() =>
              void props.run(`${account().provider}:sign-in`, async () => {
                await call("sign_in_provider", args());
                return "Account connected.";
              })
            }
          >
            {account().provider === "openai"
              ? "Sign in with ChatGPT"
              : account().provider === "google"
                ? "Sign in with Google"
                : "Sign in with Claude"}
          </button>
        }
      >
        <Show
          when={
            account().provider === "google" &&
            account().status.state === "loading"
          }
        >
          <p class="account-meta">Loading models...</p>
        </Show>
        <Show when={account().connection.planName}>
          <p class="account-meta">
            {account().connection.planName} ·{" "}
            {account().connection.models.length} available models
          </p>
        </Show>
        <div class="account-usage" aria-label={`${name()} usage`}>
          <For each={usageGroups()}>
            {(group) => (
              <div class="quota-group">
                <Show when={group.label}>
                  <h3 class="quota-group-title">{group.label}</h3>
                </Show>
                <For
                  each={[...group.windows].sort(
                    (a, b) => usageOrder(a) - usageOrder(b),
                  )}
                >
                  {progress}
                </For>
              </div>
            )}
          </For>
          <Show when={!account().usage.windows.length}>
            <p class="provider-help">
              {account().provider === "google"
                ? account().usage.note === "Checking quota..."
                  ? "Checking quota..."
                  : "Quota not loaded. Refresh status to check again."
                : "Remaining provider quota unavailable"}
            </p>
          </Show>
        </div>
      </Show>
    </section>
  );
}

import { Providers } from "./providers";
import { ApiModels } from "./api-models";
import { Orchestrators } from "./orchestrators";
import { Memories, Data } from "./memory-data";
import { createSignal, For, Match, onMount, Show, Switch } from "solid-js";
import { ArrowRight } from "lucide-solid";
import type { ProviderAccount, ProviderStatus, Settings } from "../bindings";
import { ownerCall, call, errorMessage, type Commands } from "./api";
export type ThemePreference = "system" | "light" | "dark";
interface Props {
  guest?: boolean;
  beforeRestore?: () => Promise<void>;
  beforeUpdate?: () => Promise<void>;
  onRestoreState?: (active: boolean) => void;
  onRestored?: () => void;
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
  page: string;
  settings: Settings | null;
  providers: ProviderStatus[];
  accounts?: ProviderAccount[];
  selected: string | null;
  onSettings: (value: Settings) => void;
  refreshProviders: (force?: boolean) => Promise<void>;
  onApiModelsChanged?: () => Promise<void>;
  onImported: () => void;
  onHistoryDeleted: () => void;
  onUseProvider: (
    id: import("./api").ProviderId,
    accountId?: string,
    modelId?: string,
  ) => void;
}
export default function Panels(props: Props) {
  const provider = () =>
    props.page.startsWith("/settings/providers/")
      ? props.page.split("/")[3]
      : null;
  return (
    <Switch fallback={<SettingsHome {...props} />}>
      <Match when={props.page === "/settings/orchestrators"}>
        <div class="page-scroll">
          <div class="settings-page">
            <div class="page-heading">
              <div>
                <a class="back-link" href="#/settings">
                  Settings
                </a>
                <h1>Orchestrators</h1>
              </div>
            </div>
            <Orchestrators
              accounts={(props.accounts ?? []).map((row) => ({
                ...row,
                status: {
                  ...row.status,
                  enabled:
                    row.status.enabled &&
                    (props.settings?.providers.find(
                      (provider) => provider.providerId === row.provider,
                    )?.enabled ??
                      true),
                },
              }))}
              onChanged={
                props.onApiModelsChanged ??
                (() => props.refreshProviders(false))
              }
              onUse={props.onUseProvider}
            />
          </div>
        </div>
      </Match>
      <Match when={provider() === "api"}>
        <div class="page-scroll">
          <div class="settings-page providers-page">
            <div class="page-heading">
              <div>
                <a class="back-link" href="#/settings/providers">
                  Providers
                </a>
                <h1>Connect API models</h1>
              </div>
            </div>
            <ApiModels
              onChanged={
                props.onApiModelsChanged ??
                (() => props.refreshProviders(false))
              }
              onUse={props.onUseProvider}
            />
          </div>
        </div>
      </Match>
      <Match
        when={
          provider() &&
          ["openai", "google", "claude", "acp"].includes(provider()!)
        }
      >
        <Show when={provider()} keyed>
          {(id) => <Providers {...props} providerId={id} />}
        </Show>
      </Match>
      <Match
        when={props.page === "/settings/memory" || props.page === "/memories"}
      >
        <div class="settings-subpage">
          <a class="settings-back" href="#/settings">
            Settings
          </a>
          <Memories {...props} />
        </div>
      </Match>
      <Match when={props.page === "/settings/data" || props.page === "/data"}>
        <div class="settings-subpage">
          <a class="settings-back" href="#/settings">
            Settings
          </a>
          <Data {...props} />
        </div>
      </Match>
      <Match when={props.page === "/settings/theme"}>
        <ThemeSettings theme={props.theme} onTheme={props.onTheme} />
      </Match>
      <Match when={props.page === "/settings/updates"}>
        <UpdateControls beforeUpdate={props.beforeUpdate} />
      </Match>
      <Match when={props.page === "/settings/preferences"}>
        <WorkspaceControls {...props} />
      </Match>
    </Switch>
  );
}
function SettingsHome(props: Props) {
  return (
    <div class="page-scroll">
      <div class="settings-page settings-home">
        <img
          class="brand-lockup settings-brand"
          src="/brand/lockup.png"
          alt="Omniwright"
        />
        <div class="page-heading">
          <div>
            <h1>Providers</h1>
            <p>Connect your accounts and choose your models in chat.</p>
          </div>
        </div>
        <div class="settings-blocks provider-blocks">
          <For
            each={[
              ["openai", "OpenAI", "ChatGPT accounts"],
              ["google", "Antigravity", "Google accounts"],
              ["claude", "Claude Code", "Claude accounts"],
              ["api", "API models", "Your API keys and custom endpoints"],
            ]}
          >
            {([id, title, detail]) => (
              <a class="settings-block" href={`#/settings/providers/${id}`}>
                <span class="provider-mark">{title[0]}</span>
                <strong>{title}</strong>
                <span>{detail}</span>
                <small>
                  {id === "api" && props.guest
                    ? "Sign in to connect"
                    : id === "api"
                      ? `${(props.accounts ?? []).filter((a) => a.provider === "api").length} connections`
                      : props.providers.find((p) => p.id === id)?.installed
                        ? `${(props.accounts ?? []).filter((a) => a.provider === id && a.signedIn).length} connected`
                        : "Install to connect"}
                </small>
                <ArrowRight size={15} />
              </a>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}
export function ThemeSettings(props: {
  theme: ThemePreference;
  onTheme: (theme: ThemePreference) => void;
}) {
  return (
    <div class="page-scroll">
      <div class="settings-page">
        <div class="page-heading">
          <div>
            <h1>Theme</h1>
            <p>Choose how Omniwright looks on this device.</p>
          </div>
        </div>
        <fieldset class="theme-options">
          <legend>Appearance</legend>
          <For
            each={
              [
                [
                  "system",
                  "Same as device",
                  "Automatically follow your device theme.",
                ],
                ["light", "Light", "A clear, bright workspace."],
                ["dark", "Dark", "A softer workspace in low light."],
              ] as const
            }
          >
            {([value, title, description]) => (
              <label
                class={`theme-choice theme-${value} ${props.theme === value ? "selected" : ""}`}
              >
                <div class="theme-preview" aria-hidden="true">
                  <span />
                  <div>
                    <i />
                    <i />
                    <i />
                  </div>
                </div>
                <div class="theme-choice-label">
                  <input
                    aria-label={title}
                    type="radio"
                    name="theme"
                    value={value}
                    checked={props.theme === value}
                    onChange={() => props.onTheme(value)}
                  />
                  <strong>{title}</strong>
                </div>
                <small>{description}</small>
              </label>
            )}
          </For>
        </fieldset>
      </div>
    </div>
  );
}

function WorkspaceControls(props: Props) {
  const call = ownerCall();
  const [busy, setBusy] = createSignal(false),
    [notice, setNotice] = createSignal("");
  async function save(patch: Partial<Settings>) {
    if (!props.settings || busy()) return;
    setBusy(true);
    setNotice("");
    try {
      const value = await call("save_settings", {
        settings: { ...props.settings, ...patch },
      });
      props.onSettings(value);
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div class="page-scroll">
      <div class="settings-page">
        <div class="page-heading">
          <div>
            <a class="back-link" href="#/settings">
              Settings
            </a>
            <h1>Preferences</h1>
          </div>
        </div>
        <Show when={notice()}>
          <p class="notice" role="alert">
            {notice()}
          </p>
        </Show>
        <Show when={props.settings}>
          <section class="settings-section">
            <h2>Global custom instructions</h2>
            <p>
              Shared with conversations and projects that include global
              context. Project and conversation instructions are managed in
              Context &amp; memory.
            </p>
            <textarea
              aria-label="Custom instructions"
              class="custom-instructions"
              rows={5}
              maxLength={8000}
              value={props.settings?.projectContext ?? ""}
              disabled={busy()}
              onChange={(event) =>
                void save({ projectContext: event.currentTarget.value })
              }
            />
          </section>
        </Show>
      </div>
    </div>
  );
}

function UpdateControls(props: { beforeUpdate?: () => Promise<void> }) {
  const call = ownerCall();
  const [configuration, setConfiguration] =
    createSignal<Commands["update_configuration"]["result"]>();
  const [version, setVersion] = createSignal<string>();
  const [notice, setNotice] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  onMount(() => {
    void call("update_configuration")
      .then(setConfiguration)
      .catch((error) => setNotice(errorMessage(error)));
  });

  async function check() {
    setVersion(undefined);
    setBusy(true);
    setNotice("Checking for updates...");
    try {
      const update = await call("check_update");
      setVersion(update.version ?? undefined);
      setNotice(
        update.version
          ? "Version " + update.version + " is available."
          : "Omniwright is up to date.",
      );
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function install(available: string) {
    setBusy(true);
    try {
      await props.beforeUpdate?.();
      await call("install_update", { version: available });
    } catch (error) {
      setNotice(errorMessage(error));
      setVersion(undefined);
      setBusy(false);
    }
  }

  return (
    <div class="page-scroll">
      <div class="settings-page">
        <div class="page-heading">
          <div>
            <a class="back-link" href="#/settings">
              Settings
            </a>
            <h1>Updates</h1>
            <Show when={configuration()?.currentVersion}>
              {(current) => <p>Installed version {current()}</p>}
            </Show>
          </div>
        </div>
        <section class="settings-section">
          <h2>Omniwright desktop</h2>
          <Show
            when={configuration() && !configuration()?.storeManaged}
            fallback={
              <Show when={configuration()?.storeManaged}>
                <p>
                  Microsoft Store manages this installation. Check for updates
                  in the Store.
                </p>
              </Show>
            }
          >
            <div class="button-row">
              <button
                class="button button-outline"
                disabled={busy()}
                onClick={() => void check()}
              >
                Check for updates
              </button>
              <Show when={version()}>
                {(available) => (
                  <Show
                    when={configuration()?.configured}
                    fallback={
                      <button
                        class="button button-primary"
                        onClick={() =>
                          void call("open_external", {
                            url: "https://omniwright.in/desktop/downloads",
                          }).catch((error) => setNotice(errorMessage(error)))
                        }
                      >
                        Open downloads
                      </button>
                    }
                  >
                    <button
                      class="button button-primary"
                      disabled={busy()}
                      onClick={() => void install(available())}
                    >
                      Install {available()} &amp; restart
                    </button>
                  </Show>
                )}
              </Show>
            </div>
          </Show>
          <Show when={notice()}>
            <p role="status">{notice()}</p>
          </Show>
        </section>
        <section class="settings-section">
          <h2>Provider updates</h2>
          <ul>
            <li>
              <a href="#/settings/providers/openai">OpenAI Codex</a>
            </li>
            <li>
              <a href="#/settings/providers/google">Antigravity</a>
            </li>
            <li>
              <a href="#/settings/providers/claude">Claude Code</a>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
}

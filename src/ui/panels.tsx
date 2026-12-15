import { Providers } from "./providers";
import { ApiModels } from "./api-models";
import { Orchestrators } from "./orchestrators";
import { Skills } from "./skills";
import { DesktopPlugins } from "./modules";
import { Memories, Data } from "./memory-data";
import { createSignal, For, Match, onMount, Show, Switch } from "solid-js";
import { ArrowRight } from "lucide-solid";
import type { ProviderAccount, ProviderStatus, Settings } from "../bindings";
import { call, errorMessage } from "./api";
export type ThemePreference = "system" | "light" | "dark";
interface Props {
  beforeRestore?: () => Promise<void>;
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
      <Match when={props.page === "/settings/plugins"}>
        <DesktopPlugins beforeRestart={props.beforeRestore} />
      </Match>
      <Match when={props.page === "/settings/skills"}>
        <div class="page-scroll">
          <div class="settings-page providers-page">
            <div class="page-heading">
              <div>
                <a class="back-link" href="#/settings">
                  Settings
                </a>
                <h1>Skills &amp; tools</h1>
              </div>
            </div>
            <Skills />
          </div>
        </div>
      </Match>
      <Match when={props.page === "/settings/orchestrators"}>
        <div class="page-scroll">
          <div class="settings-page providers-page">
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
          <a class="settings-block" href="#/settings/plugins">
            <span class="provider-mark">P</span>
            <strong>Desktop plugins</strong>
            <span>Download Code, UI/UX, Images and Video</span>
            <small>Customize your native workspace</small>
            <ArrowRight size={15} />
          </a>
          <a class="settings-block" href="#/settings/skills">
            <span class="provider-mark">S</span>
            <strong>Skills &amp; tools</strong>
            <span>
              Documents, PDF, presentations, spreadsheets and native web search
            </span>
            <small>Manage built-in capabilities</small>
            <ArrowRight size={15} />
          </a>
          <a class="settings-block" href="#/settings/orchestrators">
            <span class="provider-mark">O</span>
            <strong>Orchestrators</strong>
            <span>Named workflows with exact planner and executor models</span>
            <small>Create and manage workflows</small>
            <ArrowRight size={15} />
          </a>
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
                  {id === "api"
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
          <UpdateControls />
        </Show>
      </div>
    </div>
  );
}

function UpdateControls() {
  const [configured, setConfigured] = createSignal(false),
    [version, setVersion] = createSignal<string | null>(null),
    [notice, setNotice] = createSignal(""),
    [busy, setBusy] = createSignal(false);
  onMount(() => {
    void call("update_configuration")
      .then((value) => setConfigured(value.configured))
      .catch(() => {});
  });
  return (
    <Show when={configured()}>
      <div class="setting-row">
        <div>
          <strong>Signed updates</strong>
          <small>{notice() || "Check when you choose."}</small>
        </div>
        <Show
          when={version()}
          fallback={
            <button
              class="button button-outline button-small"
              disabled={busy()}
              onClick={async () => {
                setBusy(true);
                try {
                  const update = await call("check_update");
                  setVersion(update.version);
                  setNotice(
                    update.version
                      ? `Version ${update.version} is available.`
                      : "You are up to date.",
                  );
                } catch (error) {
                  setNotice(errorMessage(error));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Check for updates
            </button>
          }
        >
          <button
            class="button button-primary button-small"
            disabled={busy()}
            onClick={async () => {
              setBusy(true);
              try {
                await call("install_update", { version: version()! });
              } catch (error) {
                setNotice(errorMessage(error));
                setBusy(false);
              }
            }}
          >
            Install {version()} & restart
          </button>
        </Show>
      </div>
    </Show>
  );
}

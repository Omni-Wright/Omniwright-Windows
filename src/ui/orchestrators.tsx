import { createMemo, createSignal, For, onMount, Show } from "solid-js";
import type { ProviderAccount } from "../bindings";
import {
  ownerCall,
  call,
  errorMessage,
  type OrchestratorProfile,
  type OrchestratorTarget,
  type ProviderId,
} from "./api";
import { providerName } from "./blocks";
import "../api-models.css";

const emptyTarget = (): OrchestratorTarget => ({
  provider: "openai",
  accountId: "",
  modelId: "",
  reasoningEffort: null,
});
function ready(accounts: ProviderAccount[], target: OrchestratorTarget) {
  const row = accounts.find(
    (row) => row.provider === target.provider && row.id === target.accountId,
  );
  const model = row?.connection.models.find(
    (model) => model.id === target.modelId,
  );
  return !!(
    row?.signedIn &&
    row.status.installed &&
    row.status.enabled &&
    model &&
    (!target.reasoningEffort ||
      model.reasoningEfforts.includes(target.reasoningEffort))
  );
}
function RoleChoice(props: {
  title: string;
  accounts: ProviderAccount[];
  target: OrchestratorTarget;
  onChange: (target: OrchestratorTarget) => void;
}) {
  const rows = createMemo(() =>
    props.accounts.filter(
      (row) =>
        ["openai", "google", "claude", "api"].includes(row.provider) &&
        row.signedIn &&
        row.status.installed &&
        row.status.enabled,
    ),
  );
  const key = (row: { provider: string; id: string }) =>
    JSON.stringify([row.provider, row.id]);
  const selected = createMemo(() =>
    rows().find(
      (row) =>
        row.provider === props.target.provider &&
        row.id === props.target.accountId,
    ),
  );
  const model = createMemo(() =>
    selected()?.connection.models.find(
      (row) => row.id === props.target.modelId,
    ),
  );
  return (
    <fieldset class="orchestrator-role">
      <legend>{props.title}</legend>
      <label>
        {props.title} account
        <select
          required
          aria-label={`${props.title} account`}
          value={
            props.target.accountId
              ? key({
                  provider: props.target.provider,
                  id: props.target.accountId,
                })
              : ""
          }
          onChange={(event) => {
            const row = rows().find(
              (row) => key(row) === event.currentTarget.value,
            );
            props.onChange(
              row
                ? {
                    provider: row.provider as OrchestratorTarget["provider"],
                    accountId: row.id,
                    modelId: "",
                    reasoningEffort: null,
                  }
                : emptyTarget(),
            );
          }}
        >
          <option value="">Choose an account</option>
          <Show when={props.target.accountId && !selected()}>
            <option
              value={key({
                provider: props.target.provider,
                id: props.target.accountId,
              })}
            >
              Selected account unavailable
            </option>
          </Show>
          <For each={rows()}>
            {(row) => (
              <option value={key(row)}>
                {providerName(row.provider)} · {row.email || row.label}
              </option>
            )}
          </For>
        </select>
      </label>
      <label>
        {props.title} model
        <select
          required
          aria-label={`${props.title} model`}
          disabled={!selected()}
          value={props.target.modelId}
          onChange={(event) =>
            props.onChange({
              ...props.target,
              modelId: event.currentTarget.value,
              reasoningEffort: null,
            })
          }
        >
          <option value="">Choose an exact model</option>
          <Show when={props.target.modelId && !model()}>
            <option value={props.target.modelId}>
              Unavailable: {props.target.modelId}
            </option>
          </Show>
          <For
            each={
              selected()?.connection.models.filter(
                (model) => model.id !== "default",
              ) ?? []
            }
          >
            {(model) => (
              <option value={model.id}>
                {model.name || model.id} · {model.id}
              </option>
            )}
          </For>
        </select>
      </label>
      <label>
        {props.title} reasoning effort
        <select
          aria-label={`${props.title} reasoning effort`}
          disabled={!model()?.reasoningEfforts.length}
          value={props.target.reasoningEffort ?? ""}
          onChange={(event) =>
            props.onChange({
              ...props.target,
              reasoningEffort: event.currentTarget.value || null,
            })
          }
        >
          <option value="">
            {!model()
              ? "Choose a model first"
              : model()?.reasoningEfforts.length
                ? "Provider default"
                : "Not configurable for this model"}
          </option>
          <For each={model()?.reasoningEfforts ?? []}>
            {(effort) => <option value={effort}>{effort}</option>}
          </For>
        </select>
      </label>
    </fieldset>
  );
}
export function Orchestrators(props: {
  accounts: ProviderAccount[];
  onChanged: () => Promise<void>;
  onUse: (provider: ProviderId, accountId?: string, modelId?: string) => void;
}) {
  const call = ownerCall();
  const [profiles, setProfiles] = createSignal<OrchestratorProfile[]>([]);
  const [loaded, setLoaded] = createSignal(false);
  const [pending, setPending] = createSignal(false);
  const [draft, setDraft] = createSignal<OrchestratorProfile | null>(null);
  const editing = createMemo(() =>
    profiles().some((profile) => profile.id === draft()?.id),
  );
  const [notice, setNotice] = createSignal<{
    error: boolean;
    text: string;
  } | null>(null);
  async function load() {
    try {
      setProfiles(await call("orchestrators"));
      setLoaded(true);
      setNotice(null);
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error) });
    }
  }
  onMount(() => void load());
  async function save(rows: OrchestratorProfile[]) {
    setPending(true);
    setNotice(null);
    try {
      setProfiles(await call("save_orchestrators", { profiles: rows }));
      setDraft(null);
      await props.onChanged();
      setNotice({
        error: false,
        text: "Orchestrators saved. Choose Use orchestrator or select one in Advanced.",
      });
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error) });
    } finally {
      setPending(false);
    }
  }
  const describe = (target: OrchestratorTarget) => {
    const account = props.accounts.find(
      (row) => row.provider === target.provider && row.id === target.accountId,
    );
    return `${providerName(target.provider)} · ${account?.email || account?.label || "Account unavailable"} · ${target.modelId} · ${target.reasoningEffort ?? "Provider default"}`;
  };
  return (
    <section
      class="connection-card api-models orchestrators"
      aria-label="Named orchestrators"
    >
      <div class="api-models-heading">
        <div>
          <h2>Your orchestrators</h2>
          <p class="muted">
            Name your orchestrator and choose a model and reasoning effort for
            each role. Each role uses its selected account's allowance or API
            billing.
          </p>
        </div>
        <Show when={!draft()}>
          <button
            class="button button-primary button-small"
            disabled={!loaded() || pending()}
            onClick={() =>
              setDraft({
                id: crypto.randomUUID(),
                name: "",
                enabled: true,
                orchestrator: emptyTarget(),
                executor: emptyTarget(),
              })
            }
          >
            Create orchestrator
          </button>
        </Show>
      </div>
      <Show when={!loaded()}>
        <button class="button button-outline" onClick={() => void load()}>
          Retry loading
        </button>
      </Show>
      <Show when={notice()}>
        {(value) => (
          <p
            class={value().error ? "notice error" : "notice"}
            role={value().error ? "alert" : "status"}
          >
            {value().text}
          </p>
        )}
      </Show>
      <Show when={draft()}>
        {(value) => (
          <form
            class="api-model-form"
            aria-label={editing() ? "Edit orchestrator" : "Create orchestrator"}
            onSubmit={(event) => {
              event.preventDefault();
              const row = { ...value(), name: value().name.trim() };
              if (!row.name) return;
              void save(
                editing()
                  ? profiles().map((old) => (old.id === row.id ? row : old))
                  : [...profiles(), row],
              );
            }}
          >
            <label class="api-field-wide">
              Orchestrator name
              <input
                required
                maxLength={60}
                value={value().name}
                onInput={(event) =>
                  setDraft({ ...value(), name: event.currentTarget.value })
                }
                placeholder="My coding team"
              />
            </label>
            <RoleChoice
              title="Orchestrator"
              accounts={props.accounts}
              target={value().orchestrator}
              onChange={(target) =>
                setDraft({ ...value(), orchestrator: target })
              }
            />
            <RoleChoice
              title="Executor"
              accounts={props.accounts}
              target={value().executor}
              onChange={(target) => setDraft({ ...value(), executor: target })}
            />
            <div class="button-row api-field-wide">
              <button
                class="button button-primary"
                type="submit"
                disabled={
                  pending() ||
                  !value().name.trim() ||
                  !ready(props.accounts, value().orchestrator) ||
                  !ready(props.accounts, value().executor)
                }
              >
                {pending()
                  ? "Saving…"
                  : editing()
                    ? "Save changes"
                    : "Create orchestrator"}
              </button>
              <button
                class="button button-ghost"
                type="button"
                disabled={pending()}
                onClick={() => setDraft(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </Show>
      <div class="api-connections">
        <For each={profiles()}>
          {(row) => (
            <article class="api-connection" aria-label={row.name}>
              <div class="api-models-heading">
                <h3>{row.name}</h3>
                <div class="button-row">
                  <label class="api-enabled">
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      disabled={pending() || !!draft()}
                      onChange={(event) => {
                        const enabled = event.currentTarget.checked;
                        void save(
                          profiles().map((old) =>
                            old.id === row.id ? { ...old, enabled } : old,
                          ),
                        );
                      }}
                    />
                    Enabled
                  </label>
                  <button
                    class="button button-outline button-small"
                    disabled={pending() || !!draft()}
                    onClick={() => setDraft(structuredClone(row))}
                  >
                    Edit
                  </button>
                  <button
                    class="button button-ghost button-small"
                    aria-label={`Remove ${row.name}`}
                    disabled={pending() || !!draft()}
                    onClick={() =>
                      void save(profiles().filter((old) => old.id !== row.id))
                    }
                  >
                    Remove
                  </button>
                </div>
              </div>
              <p class="muted">Orchestrator: {describe(row.orchestrator)}</p>
              <p class="muted">Executor: {describe(row.executor)}</p>
              <Show
                when={
                  !ready(props.accounts, row.orchestrator) ||
                  !ready(props.accounts, row.executor)
                }
              >
                <p class="notice" role="status">
                  A selected account, model or reasoning effort is unavailable.
                  Edit this orchestrator or reconnect its account.
                </p>
              </Show>
              <button
                class="button button-primary button-small"
                disabled={
                  pending() ||
                  !!draft() ||
                  !row.enabled ||
                  !ready(props.accounts, row.orchestrator) ||
                  !ready(props.accounts, row.executor)
                }
                onClick={() =>
                  props.onUse("orchestrator", row.id, row.executor.modelId)
                }
              >
                Use orchestrator
              </button>
            </article>
          )}
        </For>
      </div>
      <Show when={loaded() && !profiles().length && !draft()}>
        <p class="muted api-models-empty">
          Create an orchestrator to make it available in the chat model picker.
        </p>
      </Show>
    </section>
  );
}

import { createSignal, For, onMount, Show } from "solid-js";
import { ownerCall, call, errorMessage, type ProviderId } from "./api";
import "../api-models.css";

type Format = "openai-chat" | "openai-responses" | "anthropic" | "gemini";
export interface ApiModel {
  id: string;
  name?: string;
  contextWindow: number;
  maxOutputTokens?: number;
  vision?: boolean;
  reasoningEfforts?: string[];
  nativeTools?: string[];
}
export interface ApiConnection {
  id: string;
  name: string;
  format: Format;
  url: string;
  apiKey?: string;
  enabled?: boolean;
  models: ApiModel[];
}
export interface ApiModelsConfig {
  schemaVersion: number;
  connections: ApiConnection[];
}
const endpoints: Record<Format, string> = {
  "openai-chat": "https://api.openai.com/v1/chat/completions",
  "openai-responses": "https://api.openai.com/v1/responses",
  anthropic: "https://api.anthropic.com/v1/messages",
  gemini:
    "https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse",
};
export function ApiModels(props: {
  onChanged: () => Promise<void>;
  onUse: (provider: ProviderId, accountId?: string, modelId?: string) => void;
}) {
  const call = ownerCall();
  const [config, setConfig] = createSignal<ApiModelsConfig>({
    schemaVersion: 1,
    connections: [],
  });
  const [loaded, setLoaded] = createSignal(false);
  const [editor, setEditor] = createSignal<"add" | "json" | null>(null);
  const [json, setJson] = createSignal("");
  const [pending, setPending] = createSignal(false);
  const [notice, setNotice] = createSignal<{
    error: boolean;
    text: string;
  } | null>(null);
  const [name, setName] = createSignal("");
  const [format, setFormat] = createSignal<Format>("openai-chat");
  const [url, setUrl] = createSignal(endpoints["openai-chat"]);
  const [apiKey, setApiKey] = createSignal("");
  const [models, setModels] = createSignal("");
  const [context, setContext] = createSignal("32768");
  const [output, setOutput] = createSignal("4096");
  const [nativeSearch, setNativeSearch] = createSignal(false);
  function read(value: string) {
    const parsed = JSON.parse(value) as ApiModelsConfig;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.connections))
      throw new Error("API model configuration could not be read.");
    setConfig(parsed);
    setJson(value);
    setLoaded(true);
  }
  async function load() {
    try {
      read(await call("api_models_json"));
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error) });
    }
  }
  onMount(() => void load());
  async function save(value: string) {
    setPending(true);
    setNotice(null);
    try {
      const normalized = await call("save_api_models_json", { json: value });
      read(normalized);
      setApiKey("");
      setNativeSearch(false);
      setName("");
      setModels("");
      setEditor(null);
      await props.onChanged();
      setNotice({
        error: false,
        text: "API models saved. Choose a model here or in Advanced.",
      });
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error) });
    } finally {
      setPending(false);
    }
  }
  function add(event: SubmitEvent) {
    event.preventDefault();
    const ids = models()
      .split(/\r?\n/)
      .map((value) => value.trim())
      .filter(Boolean);
    const connection: ApiConnection = {
      id: crypto.randomUUID(),
      name: name().trim(),
      format: format(),
      url: url().trim(),
      apiKey: apiKey().trim(),
      enabled: true,
      models: ids.map((id) => ({
        id,
        name: id,
        contextWindow: Number(context()),
        maxOutputTokens: Number(output()),
        vision: false,
        reasoningEfforts: [],
        nativeTools: nativeSearch() ? ["web-search"] : [],
      })),
    };
    void save(
      JSON.stringify({
        ...config(),
        connections: [...config().connections, connection],
      }),
    );
  }
  function changeConnection(
    id: string,
    update: (connection: ApiConnection) => ApiConnection | null,
  ) {
    const connections = config().connections.flatMap((connection) =>
      connection.id === id ? (update(connection) ?? []) : connection,
    );
    void save(JSON.stringify({ ...config(), connections }));
  }
  async function test(connection: ApiConnection, model: ApiModel) {
    setPending(true);
    setNotice(null);
    try {
      await call("test_api_model", {
        accountId: connection.id,
        modelId: model.id,
      });
      setNotice({
        error: false,
        text: `${connection.name} · ${model.name || model.id} responded successfully.`,
      });
      await props.onChanged();
    } catch (error) {
      setNotice({ error: true, text: errorMessage(error) });
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      class="connection-card api-models"
      aria-labelledby="api-models-title"
    >
      <div class="api-models-heading">
        <div>
          <h2 id="api-models-title">API models</h2>
          <p class="muted">
            Connect your own models and local endpoints. Your endpoint's billing
            applies. Auto uses signed-in providers.
          </p>
        </div>
        <div class="button-row">
          <button
            class="button button-outline button-small"
            disabled={!loaded() || pending()}
            onClick={() => {
              setEditor("json");
              setJson(JSON.stringify(config(), null, 2));
              setApiKey("");
              setNotice(null);
            }}
          >
            Edit JSON
          </button>
          <button
            class="button button-primary button-small"
            disabled={!loaded() || pending()}
            onClick={() => {
              setEditor("add");
              setNotice(null);
            }}
          >
            Add API connection
          </button>
          <Show when={!loaded()}>
            <button
              class="button button-ghost button-small"
              onClick={() => void load()}
            >
              Retry loading
            </button>
          </Show>
        </div>
      </div>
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
      <Show when={editor() === "add"}>
        <form
          class="api-model-form"
          aria-label="Add API connection"
          onSubmit={add}
        >
          <label>
            Connection name
            <input
              required
              value={name()}
              maxLength={100}
              onInput={(event) => setName(event.currentTarget.value)}
              placeholder="My API connection"
            />
          </label>
          <label>
            API format
            <select
              aria-label="API format"
              value={format()}
              onChange={(event) => {
                const next = event.currentTarget.value as Format;
                setFormat(next);
                setNativeSearch(false);
                setUrl(endpoints[next]);
              }}
            >
              <option value="openai-chat">
                OpenAI-compatible Chat Completions
              </option>
              <option value="openai-responses">OpenAI Responses</option>
              <option value="anthropic">Anthropic Messages</option>
              <option value="gemini">Google Gemini</option>
            </select>
          </label>
          <label class="api-field-wide">
            Endpoint URL
            <input
              required
              type="url"
              value={url()}
              onInput={(event) => setUrl(event.currentTarget.value)}
              spellcheck={false}
            />
          </label>
          <label class="api-field-wide">
            API key or environment reference
            <input
              type="password"
              autocomplete="new-password"
              value={apiKey()}
              onInput={(event) => setApiKey(event.currentTarget.value)}
              placeholder="API key or ${env:VARIABLE_NAME}; leave empty for a keyless local endpoint"
            />
          </label>
          <label class="api-field-wide">
            Models (one ID per line)
            <textarea
              required
              rows={3}
              value={models()}
              onInput={(event) => setModels(event.currentTarget.value)}
              placeholder="model-id&#10;another-model-id"
              spellcheck={false}
            />
          </label>
          <label>
            Context window (tokens)
            <input
              required
              type="number"
              min={8192}
              max={10000000}
              value={context()}
              onInput={(event) => setContext(event.currentTarget.value)}
            />
          </label>
          <label>
            Maximum output tokens
            <input
              required
              type="number"
              min={1}
              max={128000}
              value={output()}
              onInput={(event) => setOutput(event.currentTarget.value)}
            />
          </label>
          <p class="muted api-field-wide">
            Use the model IDs and limits from your provider. Enable vision,
            configure thinking levels, or edit individual models in JSON.
          </p>
          <Show
            when={format() === "openai-responses" || format() === "anthropic"}
          >
            <label class="api-enabled api-field-wide">
              <input
                type="checkbox"
                checked={nativeSearch()}
                onChange={(event) =>
                  setNativeSearch(event.currentTarget.checked)
                }
              />
              These models support provider-native web search
            </label>
            <p class="muted api-field-wide">
              Type @web-search in chat to request a search. Provider tool
              charges may apply.
            </p>
          </Show>
          <div class="button-row api-field-wide">
            <button
              class="button button-primary"
              disabled={pending()}
              type="submit"
            >
              {pending() ? "Saving…" : "Save connection"}
            </button>
            <button
              class="button button-ghost"
              type="button"
              disabled={pending()}
              onClick={() => {
                setEditor(null);
                setApiKey("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      </Show>
      <Show when={editor() === "json"}>
        <div class="api-json-editor">
          <label for="api-models-json">API models JSON</label>
          <p class="muted">
            Saved keys appear as <code>{"${stored}"}</code>. Keep that value to
            reuse a key, replace it with a new key, or use{" "}
            <code>{"${env:VARIABLE_NAME}"}</code>. Invalid JSON leaves your
            saved connections unchanged.
          </p>
          <textarea
            id="api-models-json"
            aria-label="API models JSON"
            rows={20}
            spellcheck={false}
            value={json()}
            onInput={(event) => setJson(event.currentTarget.value)}
          />
          <div class="button-row">
            <button
              class="button button-primary"
              disabled={pending()}
              onClick={() => void save(json())}
            >
              {pending() ? "Saving…" : "Save JSON"}
            </button>
            <button
              class="button button-ghost"
              disabled={pending()}
              onClick={() => setEditor(null)}
            >
              Cancel
            </button>
          </div>
        </div>
      </Show>
      <Show when={loaded() && !config().connections.length && !editor()}>
        <p class="muted api-models-empty">
          Add an API connection to make its models available in chat.
        </p>
      </Show>
      <div class="api-connections">
        <For each={config().connections}>
          {(connection) => (
            <article class="api-connection" aria-label={connection.name}>
              <div class="api-models-heading">
                <div>
                  <h3>{connection.name}</h3>
                  <p class="muted api-endpoint">{connection.url}</p>
                </div>
                <div class="button-row">
                  <label class="api-enabled">
                    <input
                      type="checkbox"
                      checked={connection.enabled !== false}
                      disabled={pending()}
                      onChange={(event) => {
                        const enabled = event.currentTarget.checked;
                        changeConnection(connection.id, (connection) => ({
                          ...connection,
                          enabled,
                        }));
                      }}
                    />
                    Enabled
                  </label>
                  <button
                    class="button button-ghost button-small"
                    disabled={pending()}
                    aria-label={`Remove ${connection.name}`}
                    onClick={() => changeConnection(connection.id, () => null)}
                  >
                    Remove
                  </button>
                </div>
              </div>
              <For each={connection.models}>
                {(model) => (
                  <div class="api-model-row">
                    <div>
                      <strong>{model.name || model.id}</strong>
                      <small>
                        {model.id} · {model.contextWindow.toLocaleString()}{" "}
                        token context{model.vision ? " · Vision" : ""}
                      </small>
                    </div>
                    <div class="button-row">
                      <button
                        class="button button-outline button-small"
                        disabled={pending() || connection.enabled === false}
                        aria-label={`Test ${connection.name} ${model.id}`}
                        title="Sends a short request using this API connection's billing"
                        onClick={() => void test(connection, model)}
                      >
                        {pending() ? "Working…" : "Test"}
                      </button>
                      <button
                        class="button button-primary button-small"
                        disabled={pending() || connection.enabled === false}
                        aria-label={`Use ${connection.name} ${model.id}`}
                        onClick={() =>
                          props.onUse("api", connection.id, model.id)
                        }
                      >
                        Use model
                      </button>
                    </div>
                  </div>
                )}
              </For>
            </article>
          )}
        </For>
      </div>
    </section>
  );
}

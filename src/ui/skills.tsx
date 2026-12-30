import { createSignal, For, onMount, Show } from "solid-js";
import {
  ownerCall,
  call,
  errorMessage,
  type BuiltinSkill,
  type SkillSettings,
} from "./api";
import "../api-models.css";
export function Skills() {
  const call = ownerCall();
  const [catalog, setCatalog] = createSignal<BuiltinSkill[]>([]);
  const [settings, setSettings] = createSignal<SkillSettings | null>(null);
  const [pending, setPending] = createSignal(false);
  const [notice, setNotice] = createSignal("");
  const [failed, setFailed] = createSignal(false);
  async function load() {
    try {
      const [skills, value] = await Promise.all([
        call("builtin_skills"),
        call("skill_settings"),
      ]);
      setCatalog(skills);
      setSettings(value);
      setNotice("");
    } catch (error) {
      setFailed(true);
      setNotice(errorMessage(error));
    }
  }
  onMount(() => void load());
  async function save(value: SkillSettings) {
    const previous = settings();
    setSettings(value);
    setPending(true);
    setNotice("");
    try {
      setSettings(await call("save_skill_settings", { settings: value }));
      setFailed(false);
      setNotice("Skills and tools saved.");
    } catch (error) {
      setSettings(previous);
      setFailed(true);
      setNotice(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <section class="connection-card api-models" aria-label="Skills and tools">
      <h2>Skill defaults</h2>
      <p class="muted">
        Choose which skills to use automatically in all chats. An @ mention
        requests a skill for one message, even when automatic use is off.
      </p>
      <Show when={notice()}>
        <p
          class={failed() ? "notice error" : "notice"}
          role={failed() ? "alert" : "status"}
        >
          {notice()}
        </p>
      </Show>
      <Show
        when={settings()}
        fallback={
          <button
            type="button"
            class="button button-outline"
            onClick={() => void load()}
          >
            Retry loading
          </button>
        }
      >
        {(value) => (
          <>
            <div class="api-connections">
              <For each={catalog()}>
                {(skill) => (
                  <article class="api-connection">
                    <label class="api-enabled">
                      <input
                        type="checkbox"
                        checked={value().enabled.includes(skill.id)}
                        disabled={pending()}
                        onChange={(event) =>
                          void save({
                            ...value(),
                            enabled: event.currentTarget.checked
                              ? [...value().enabled, skill.id]
                              : value().enabled.filter((id) => id !== skill.id),
                          })
                        }
                      />
                      <strong>{skill.name}</strong>
                    </label>
                    <p class="muted">{skill.description}</p>
                    <details>
                      <summary>View skill instructions</summary>
                      <pre class="skill-instructions">{skill.instructions}</pre>
                    </details>
                  </article>
                )}
              </For>
            </div>
            <div class="api-connection">
              <h2>Provider-native tools</h2>
              <label class="api-enabled">
                <input
                  type="checkbox"
                  checked={value().nativeWebSearch}
                  disabled={pending()}
                  onChange={(event) =>
                    void save({
                      ...value(),
                      nativeWebSearch: event.currentTarget.checked,
                    })
                  }
                />
                Allow native web search by default
              </label>
              <p class="muted">
                Use @web-search for a single message. Available for Codex and
                API models explicitly configured for OpenAI Responses or
                Anthropic web search. Queries go to the selected provider and
                tool charges may apply. Enabling search does not run a request.
              </p>
              <label>
                Codex web search
                <select
                  aria-label="Codex web search"
                  value={value().codexSearchMode}
                  disabled={pending()}
                  onChange={(event) =>
                    void save({
                      ...value(),
                      codexSearchMode: event.currentTarget.value as
                        "cached" | "live",
                    })
                  }
                >
                  <option value="cached">Cached web results</option>
                  <option value="live">Live web results</option>
                </select>
              </label>
              <p class="muted">
                API connections also need “These models support provider-native
                web search” enabled in API models, or nativeTools:
                ["web-search"] in their model JSON. Compatible Chat Completions,
                Gemini and other signed-in runtimes are not enabled by this
                control. Other provider tools are not advertised by this
                version.
              </p>
            </div>
          </>
        )}
      </Show>
    </section>
  );
}

import { MessageImages } from "./message-images";
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js";
import { Check, Copy, Download, RefreshCw, LoaderCircle } from "lucide-solid";
import type { Message } from "../bindings";
import { ownerCall, call, errorMessage, type ProviderId } from "./api";
import { Blocks, providerName } from "./blocks";
export function MessageView(props: {
  message: Message;
  busy: boolean;
  latest: boolean;
  retry: (mode?: ProviderId) => void;
  pickModel?: () => void;
  confirm: () => void;
  imported: (text: string) => Promise<void>;
  progress?: string;
  generatedCharacters?: number;
  completionLabel?: string;
  modelName?: string;
}) {
  const call = ownerCall();
  const [answer, setAnswer] = createSignal(""),
    [copied, setCopied] = createSignal(false),
    [notice, setNotice] = createSignal(""),
    [pending, setPending] = createSignal(false),
    [exportOpen, setExportOpen] = createSignal(false),
    [saving, setSaving] = createSignal(false),
    [saved, setSaved] = createSignal("");
  async function saveCopy(
    format: "docx" | "md" | "txt" | "pdf" | "pptx" | "xlsx" | "csv",
  ) {
    if (saving()) return;
    const id = props.message.id;
    setSaving(true);
    setNotice("");
    setSaved("");
    setExportOpen(false);
    try {
      const result = await call("export_response", {
        format,
        text: props.message.content,
      });
      if (id === props.message.id && result)
        setSaved("Saved a copy to " + result);
    } catch (e) {
      if (id === props.message.id) setNotice(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  const [clock, setClock] = createSignal(Date.now());
  const [lastActivity, setLastActivity] = createSignal(Date.now());
  createEffect(() => {
    props.generatedCharacters;
    props.progress;
    setLastActivity(Date.now());
  });
  const quietSeconds = () =>
    Math.max(0, Math.floor((clock() - lastActivity()) / 1000));
  const elapsed = () =>
    Math.max(
      0,
      Math.floor((clock() - Date.parse(props.message.createdAt)) / 1000),
    ) || 0;
  createEffect(() => {
    if (props.message.status !== "running") return;
    setClock(Date.now());
    const interval = setInterval(() => setClock(Date.now()), 1000);
    onCleanup(() => clearInterval(interval));
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  async function copy() {
    try {
      await call("copy_text", { text: props.message.content });
      setCopied(true);
      timer = setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      setNotice(errorMessage(error));
    }
  }
  async function importAnswer() {
    setPending(true);
    try {
      await props.imported(answer());
      setAnswer("");
    } catch (error) {
      setNotice(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  return (
    <Show
      when={props.message.role !== "user"}
      fallback={
        <article class="user-message" aria-label="Your message">
          <div class="user-avatar">Y</div>
          <div>
            <span class="message-author">You</span>
            <p>{props.message.content}</p>
            <Show when={props.message.content.includes("[Image attachment:")}>
              <MessageImages
                conversation={props.message.conversationId}
                message={props.message.id}
              />
            </Show>
          </div>
        </article>
      }
    >
      <article
        class={`assistant-message status-${props.message.status}`}
        aria-label={`${providerName(props.message.providerId)} response`}
      >
        <span class="provider-mark">P</span>
        <div class="assistant-body">
          <Show when={props.message.status === "running"}>
            <div class="response-working" role="status">
              <LoaderCircle size={14} class="spinner" />
              <span>Working{elapsed() > 0 ? ` for ${elapsed()}s` : "..."}</span>
            </div>
          </Show>
          <div class="message-heading">
            <strong>{providerName(props.message.providerId)}</strong>
            <Show when={props.message.modelId}>
              <span class="model-tag" title={props.message.modelId!}>
                {props.modelName || props.message.modelId}
              </span>
            </Show>
            <span class="message-status">
              {props.message.status === "complete"
                ? props.message.routingReason?.startsWith("Manually imported")
                  ? "Manually imported"
                  : props.completionLabel || "Completed"
                : props.message.status}
            </span>
          </div>
          <Show when={props.message.routingReason}>
            <details class="routing-details">
              <summary>Routing details</summary>
              <p>{props.message.routingReason}</p>
            </details>
          </Show>
          <Show
            when={props.message.status === "handoff"}
            fallback={
              <Show
                when={props.message.status !== "confirmation"}
                fallback={
                  <div class="handoff-card">
                    <Show when={props.message.content}>
                      <Blocks blocks={props.message.blocks} />
                    </Show>
                    <p>{props.message.routingReason}</p>
                    <p>Sending may use your plan allowance.</p>
                    <button
                      class="button button-primary button-small"
                      disabled={props.busy || !props.latest}
                      onClick={props.confirm}
                    >
                      Confirm & send to {providerName(props.message.providerId)}
                    </button>
                  </div>
                }
              >
                <Show
                  when={props.message.blocks?.length}
                  fallback={
                    <Show when={props.message.content}>
                      <p class="markdown-loading">{props.message.content}</p>
                    </Show>
                  }
                >
                  <Blocks blocks={props.message.blocks} />
                </Show>
                <Show when={props.message.status === "running"}>
                  <span class="response-thinking">
                    {props.progress || "Preparing a response..."}
                    <Show when={props.generatedCharacters !== undefined}>
                      {" "}
                      {props.generatedCharacters
                        ? `${props.generatedCharacters.toLocaleString()} characters received. `
                        : "No design output received yet. "}
                      {quietSeconds() >= 15
                        ? `No new output for ${quietSeconds()}s. You can stop this attempt and retry; saved screens are kept.`
                        : "Waiting for the next provider update."}
                    </Show>
                  </span>
                </Show>
                <Show when={props.message.status === "error"}>
                  <p class="inline-error">
                    {props.message.errorCode}: {props.message.routingReason}
                  </p>
                </Show>
                <Show when={props.message.status === "cancelled"}>
                  <p class="muted">Generation stopped.</p>
                </Show>
              </Show>
            }
          >
            <div class="handoff-card">
              <h3>Continue with {providerName(props.message.providerId)}</h3>
              <p>
                Copy your prompt into the official app, then paste the answer
                below. This is a manual handoff.
              </p>
              <div class="button-row">
                <button
                  class="button button-primary button-small"
                  onClick={() => void copy()}
                >
                  {copied() ? <Check size={14} /> : <Copy size={14} />}{" "}
                  {copied() ? "Copied prompt" : "Copy prompt"}
                </button>
                <a
                  class="button button-outline button-small"
                  href={
                    props.message.providerId === "google"
                      ? "https://gemini.google.com/app"
                      : "https://claude.ai/new"
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  Open {providerName(props.message.providerId)}
                </a>
              </div>
              <details>
                <summary>Preview copied prompt</summary>
                <pre>{props.message.content}</pre>
              </details>
              <label>
                Paste the external answer
                <textarea
                  aria-label="External answer"
                  value={answer()}
                  onInput={(event) => setAnswer(event.currentTarget.value)}
                  maxLength={100000}
                  rows={5}
                />
              </label>
              <button
                class="button button-primary button-small"
                disabled={!answer().trim() || pending() || props.busy}
                onClick={() => void importAnswer()}
              >
                {pending() ? "Importing..." : "Import answer"}
              </button>
            </div>
          </Show>
          <Show
            when={
              !["running", "handoff", "confirmation"].includes(
                props.message.status,
              )
            }
          >
            <div class="response-actions">
              <button
                class="button button-ghost icon-button"
                aria-label="Copy response"
                onClick={() => void copy()}
              >
                {copied() ? <Check size={14} /> : <Copy size={14} />}
              </button>
              <Show
                when={
                  props.message.content.trim() &&
                  props.message.status === "complete"
                }
              >
                <div
                  class="save-response-controls"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setExportOpen(false);
                  }}
                  onFocusOut={(event) => {
                    if (
                      !event.currentTarget.contains(
                        event.relatedTarget as Node | null,
                      )
                    )
                      setExportOpen(false);
                  }}
                >
                  <button
                    type="button"
                    aria-label="Save response"
                    title="Save response"
                    aria-expanded={exportOpen()}
                    disabled={saving()}
                    class="button button-ghost icon-button"
                    onClick={() => setExportOpen(!exportOpen())}
                  >
                    <Download size={14} />
                  </button>
                  <Show when={exportOpen()}>
                    <div role="group" aria-label="Save a copy as">
                      <For
                        each={
                          [
                            "docx",
                            "pdf",
                            "pptx",
                            "xlsx",
                            "csv",
                            "md",
                            "txt",
                          ] as const
                        }
                      >
                        {(format) => (
                          <button
                            type="button"
                            class="button button-ghost button-small"
                            onClick={() => void saveCopy(format)}
                          >
                            {
                              {
                                docx: "Word · plain text",
                                pdf: "PDF · text",
                                pptx: "PowerPoint · text slides",
                                xlsx: "Excel · table",
                                csv: "CSV · table",
                                md: "Markdown",
                                txt: "Text",
                              }[format]
                            }
                          </button>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>
              <Show when={props.latest}>
                <button
                  class="button button-ghost button-small"
                  disabled={props.busy}
                  title="Regenerate using the current model selection"
                  onClick={() => props.retry()}
                >
                  <RefreshCw size={13} />
                  Regenerate
                </button>
                <Show when={props.pickModel}>
                  <button
                    class="button button-ghost button-small"
                    disabled={props.busy}
                    title="Choose a model, then Regenerate"
                    onClick={() => props.pickModel?.()}
                  >
                    Change model
                  </button>
                </Show>
              </Show>
            </div>
          </Show>
          <Show when={saved()}>
            <small role="status" class="message-save-status">
              {saved()}
            </small>
          </Show>
          <Show when={notice()}>
            <p class="inline-error" role="alert">
              {notice()}
            </p>
          </Show>
        </div>
      </article>
    </Show>
  );
}

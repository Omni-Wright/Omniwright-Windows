import { SkillInput } from "./skill-input";
import { createSignal, For, Show } from "solid-js";
import type { InteractionReply, InteractionRequest } from "../bindings";

export function QuestionCard(props: {
  request: InteractionRequest;
  busy: boolean;
  reply: (reply: InteractionReply) => Promise<void>;
}) {
  const [choice, setChoice] = createSignal("");
  const [text, setText] = createSignal("");
  const [error, setError] = createSignal("");
  const question = () =>
    props.request.tool.name === "request_user_input"
      ? props.request.tool
      : undefined;
  async function submit(kind: InteractionReply["kind"]) {
    if (props.busy) return;
    const content =
      kind === "answer" ? text().trim() || choice() : text().trim();
    if ((kind === "answer" || kind === "revise") && !content) return;
    setError("");
    try {
      await props.reply({
        requestId: props.request.id,
        kind,
        content:
          kind === "cancel" || kind === "delegate" ? null : content || null,
      });
      if (kind === "explain") setText("");
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <form
      class="interaction-question"
      aria-label="Pending question"
      aria-busy={props.busy}
      onSubmit={(event) => {
        event.preventDefault();
        void submit("answer");
      }}
    >
      <div class="interaction-question-heading">
        <span class="eyebrow">Waiting for your answer</span>
        <h3>{question()?.question}</h3>
        <p>{question()?.why}</p>
      </div>
      <fieldset disabled={props.busy}>
        <legend class="sr-only">Choose an answer or enter your own</legend>
        <For each={question()?.options}>
          {(option) => (
            <label class="interaction-choice">
              <input
                type="radio"
                name={`decision-${props.request.id}`}
                value={option.label}
                checked={choice() === option.label}
                onChange={() => {
                  setChoice(option.label);
                  setText("");
                }}
              />
              <span>
                <strong>{option.label}</strong>
                <small>{option.description}</small>
              </span>
            </label>
          )}
        </For>
        <SkillInput
          owner={props.request.id}
          aria-label="Your answer, follow-up, or revised request"
          maxLength={8000}
          rows={2}
          placeholder="Your answer, a question about the choices, or a revised request…"
          value={text()}
          onValue={(value) => {
            setText(value);
            setChoice("");
          }}
        />
      </fieldset>
      <Show when={error()}>
        <p role="alert">{error()}</p>
      </Show>
      <div class="interaction-actions">
        <button
          class="button button-primary"
          type="submit"
          disabled={props.busy || (!text().trim() && !choice())}
        >
          Answer &amp; continue
        </button>
        <button
          class="button button-outline"
          type="button"
          disabled={props.busy}
          onClick={() => void submit("explain")}
        >
          Explain choices
        </button>
        <button
          class="button button-outline"
          type="button"
          disabled={props.busy}
          onClick={() => void submit("delegate")}
        >
          Decide for me
        </button>
        <button
          class="button button-ghost"
          type="button"
          disabled={props.busy || !text().trim()}
          onClick={() => void submit("revise")}
        >
          Change request
        </button>
        <button
          class="button button-ghost"
          type="button"
          disabled={props.busy}
          onClick={() => void submit("cancel")}
        >
          Cancel task
        </button>
      </div>
    </form>
  );
}

export function interactionSummary(request: InteractionRequest): string {
  if (request.tool.name === "list_skills")
    return `Skill discovery ${request.status}: ${request.tool.query}`;
  if (request.tool.name === "read_skill")
    return `Skill read ${request.status}: ${request.tool.id}${request.tool.path ? ` / ${request.tool.path}` : ""}`;
  if (request.tool.name === "search_mcp_tools")
    return `MCP discovery ${request.status}: ${request.tool.query}`;
  if (request.tool.name === "call_mcp_tool")
    return `MCP request ${request.status}: ${request.tool.tool}\n\n${request.reply?.kind === "tool_result" ? (request.reply.content ?? "") : "Execution requires native approval."}`;
  if (request.tool.name === "read_workspace_files") {
    return `Workspace file read ${request.status === "pending" ? "requested" : request.status}: ${request.tool.paths.join(", ")}`;
  }
  if (request.tool.name === "search_workspace_files")
    return `Project search ${request.status}: ${request.tool.query}`;
  if (request.tool.name === "run_workspace_command")
    return `Command request ${request.status}: ${request.tool.program} ${JSON.stringify(request.tool.args)}\n\n${request.reply?.kind === "tool_result" ? (request.reply.content ?? "") : "Execution requires native approval."}`;
  if (request.tool.name !== "request_user_input") {
    const labels = {
      discover_actions: "Action discovery",
      invoke_action: "Saved-state check",
      create_task: "Task plan",
      get_task: "Task progress",
      run_task: "Task checks",
      cancel_task: "Task cancellation",
    };
    return `${labels[request.tool.name]} · ${request.status}\n\n${request.reply?.kind === "tool_result" ? (request.reply.content ?? "") : "Waiting for the native task runtime."}`;
  }
  const response =
    request.reply?.kind === "delegate"
      ? "You delegated this choice."
      : request.reply?.kind === "answer"
        ? `Your answer: ${request.reply.content}`
        : request.status === "cancelled"
          ? "Task cancelled."
          : request.status === "superseded"
            ? "You changed the request."
            : "Waiting for your answer.";
  return `${request.tool.question}\n\n${request.tool.why}\n\n${response}`;
}

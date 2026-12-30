import {
  createSignal,
  createMemo,
  onCleanup,
  onMount,
  For,
  Show,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { ownerCall, call, errorMessage } from "./api";
import type {
  AgentTask,
  TaskStep,
  TaskSummary,
  TaskStatus,
  ActionReceipt,
} from "./agent-types";
import { taskArtwork } from "./shared-png";
import "./tasks.css";

const statusName: Record<TaskStatus, string> = {
  ready: "Ready",
  waiting_for_input: "Waiting for a decision",
  blocked: "Blocked",
  running: "Running",
  staged: "Partial result",
  verifying: "Checking",
  verified: "Verified",
  failed: "Failed",
  cancelled: "Cancelled",
  skipped: "Skipped",
};
type Choice = { id: string; name: string; workspace: string; revision?: number };
const destinations: Record<string, string> = {
  host: "Omniwright",
  extension: "Local extension",
  uiux: "UI/UX",
  image: "Images",
  video: "Video",
  code: "Code",
};
export function TaskConsole(props: {
  owner?: string;
  onOpen: (
    conversation: string,
    action: string,
    revision?: number,
  ) => void | Promise<void>;
}) {
  const call = ownerCall();
  // Save only an opaque navigation hint. Project picks and approvals must
  // come from the current account and generation after each restart.
  const bookmark =
    props.owner && /^[a-f0-9-]{36}$/i.test(props.owner)
      ? "omniwright.pending-task:" + props.owner
      : null;
  function pendingSelection() {
    try {
      return bookmark && localStorage.getItem(bookmark);
    } catch {
      return null;
    }
  }
  const needsDecision = (status: TaskStatus) =>
    ["waiting_for_input", "blocked", "failed"].includes(status);
  const [rows, setRows] = createStore<TaskSummary[]>([]);
  const [selected, setSelected] = createSignal<string | null>(
    new URLSearchParams(location.hash.split("?")[1] || "").get("task"),
  );
  const [details, setDetails] = createStore<{ task: AgentTask | null }>({
    task: null,
  });
  const task = () => details.task;
  function setTask(next: AgentTask | null) {
    if (next && next.id === task()?.id && next.revision < task()!.revision)
      return;
    setDetails("task", reconcile(next, { key: "operationId" }));
    if (bookmark && next) {
      try {
        if (needsDecision(next.status)) localStorage.setItem(bookmark, next.id);
        else if (pendingSelection() === next.id)
          localStorage.removeItem(bookmark);
      } catch {
        // The native task remains available when browser storage is full.
      }
    }
  }
  const [choices, setChoices] = createStore<Choice[]>([]);
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [picks, setPicks] = createSignal<Record<string, string>>({});
  let disposed = false,
    version = 0;
  const verified = () =>
    task()?.steps.filter((s) => s.status === "verified").length || 0;
  const summary = createMemo(() => {
    const current = task();
    if (!current) return "";
    const decision =
      current.status === "cancelled"
        ? undefined
        : current.steps.find((s) => needsDecision(s.status));
    return (
      statusName[current.status] +
      " · " +
      verified() +
      " / " +
      current.steps.length +
      " checks verified" +
      (decision ? ". Review " + decision.spec.title + "." : "")
    );
  });
  async function projects() {
    try {
      const [designs, code] = await Promise.all([
        call("list_design_projects"),
        call("list_conversations", { query: "" }),
      ]);
      if (disposed) return;
      setChoices(
        reconcile([
          ...designs.map((p) => ({
            id: p.id,
            name: p.name,
            revision: p.revision,
            workspace: ["images", "image", "photo", "vector", "pixel-graphics", "vector-graphics"].includes(p.kind)
              ? "image"
              : p.kind === "video"
                ? "video"
                : "uiux",
          })),
          ...code
            .filter((p) => p.workspace === "code")
            .map((p) => ({ id: p.id, name: p.title, workspace: "code" })),
        ]),
      );
    } catch (e) {
      if (!disposed) setError(errorMessage(e));
    }
  }
  async function refresh() {
    if (disposed || busy()) return;
    const request = ++version,
      id = selected();
    try {
      const [list, value] = await Promise.all([
        call("agent_tasks"),
        id ? call("agent_task_get", { id }) : Promise.resolve(null),
      ]);
      if (disposed || version !== request || selected() !== id) return;
      setRows(reconcile(list));
      if (id) setTask(value);
      else if (list[0]) {
        const pending = pendingSelection();
        const remembered = list.find(
          (row) => row.id === pending && needsDecision(row.status),
        );
        select(remembered?.id ?? list[0].id);
      }
    } catch (e) {
      if (disposed || version !== request) return;
      if (id && (e as { code?: string })?.code === "TASK_NOT_FOUND") {
        // A deleted task or an old deep link must not leave actionable details.
        setSelected(null);
        setTask(null);
        setPicks({});
        if (bookmark && pendingSelection() === id) {
          try {
            localStorage.removeItem(bookmark);
          } catch {
            /* Optional hint. */
          }
        }
        setRows(reconcile(rows.filter((row) => row.id !== id)));
        setError("This task is no longer available. Choose another task.");
      } else setError(errorMessage(e));
    }
  }
  function select(id: string) {
    if (selected() === id) return;
    ++version;
    setSelected(id);
    setTask(null);
    setBusy(false);
    setError("");
    setPicks({});
    void refresh();
  }
  const changedPick = (step: TaskStep) =>
    !["verified", "skipped", "cancelled"].includes(step.status) &&
    picks()[step.spec.id] !== undefined &&
    picks()[step.spec.id] !== (step.binding?.conversationId ?? "");
  const needsReview = () => task()?.steps.some(changedPick) ?? false;
  async function act(
    action: "run" | "cancel" | "skip" | "bind" | "artwork",
    step?: TaskStep,
  ) {
    const current = task();
    if (!current || (busy() && action !== "cancel")) return;
    if (action === "run" && needsReview()) return;
    const request = ++version;
    setBusy(true);
    setError("");
    try {
      let value: AgentTask;
      if (action === "run")
        value = await call("agent_task_run", { id: current.id });
      else if (action === "cancel")
        value = await call("agent_task_cancel", {
          id: current.id,
          revision: current.revision,
        });
      else if (action === "artwork") {
        const receipt = step?.receipt;
        if (
          !props.owner ||
          !receipt ||
          typeof receipt.output.revision !== "number"
        )
          throw Error(
            "Review this saved Images revision before attaching a PNG.",
          );
        const proof = await taskArtwork(
          call,
          props.owner,
          receipt.conversationId,
          receipt.output.revision,
        );
        if (disposed || version !== request || selected() !== current.id)
          return;
        value = await call("agent_task_attach_png", {
          id: current.id,
          revision: current.revision,
          stepId: step!.spec.id,
          ...proof,
        });
      } else if (action === "skip")
        value = await call("agent_task_skip", {
          id: current.id,
          revision: current.revision,
          stepId: step!.spec.id,
        });
      else {
        const conversation =
          picks()[step!.spec.id] ??
          step!.binding?.conversationId ??
          (step!.spec.actionId.startsWith("host.") ||
          step!.spec.actionId.startsWith("extension.")
            ? current.conversationId
            : "");
        if (!conversation) throw Error("Choose a project to review.");
        const expectedRevision = selectedProject(step!)?.revision;
        if (
          step!.spec.actionId.endsWith(".project.inspect") &&
          expectedRevision === undefined
        )
          throw Error(
            "Refresh the project list and review its saved revision.",
          );
        value = await call("agent_task_bind", {
          id: current.id,
          revision: current.revision,
          stepId: step!.spec.id,
          conversationId: conversation,
          ...(expectedRevision === undefined ? {} : { expectedRevision }),
        });
      }
      if (disposed || version !== request || selected() !== current.id) return;
      setTask(value);
      setBusy(false);
      void refresh();
    } catch (e) {
      if (!disposed && version === request) {
        setError(errorMessage(e));
        setBusy(false);
        if (action === "bind") void projects();
        void refresh();
      }
    }
  }
  const options = (step: TaskStep) =>
    choices.filter((p) => p.workspace === step.spec.actionId.split(".")[0]);
  const selectedProject = (step: TaskStep) =>
    options(step).find(
      (p) => p.id === (picks()[step.spec.id] ?? step.binding?.conversationId),
    );
  const reason = (text: string) =>
    ({
      code_review_required: "Choose a Code project and review the files this check can read.",
      extension_review_required:
        "Review the extension and the exact text before running.",
      workspace_selection_required: "Choose a project for this check.",
      project_review_required: "Review this check again before it can run.",
      plugin_missing_or_disabled:
        "Install or enable the required workspace plugin.",
      plugin_restart_required: "Restart the app to use the installed plugin.",
      source_revision_changed:
        "The saved project changed. Review its current revision before checking again.",
      dependency_skipped:
        "An earlier required check was skipped. Review that dependency or skip this check.",
      interrupted_before_receipt:
        "This check was interrupted before its receipt was recorded. Review it before retrying.",
      restored_task_requires_review:
        "This check needs your approval after restoration.",
    })[text] || text.replace(/^[A-Z_]+: /, "").replaceAll("_", " ");
  async function open(selectedReceipt: ActionReceipt) {
    const result = {
      ...selectedReceipt,
      output: { ...selectedReceipt.output },
    };
    const current = task();
    if (!current || busy()) return;
    const request = ++version;
    try {
      const latest = await call("agent_task_get", {
        id: current.id,
        ...(result.actionId === "code.session.inspect" ? { openOperation: result.operationId } : {}),
      });
      if (disposed || version !== request || selected() !== current.id) return;
      if (latest.revision < current.revision)
        throw Error("Refresh the task before opening a saved result.");
      setTask(latest);
      const verified = latest.steps.some(
        (step) =>
          step.status === "verified" &&
          step.receipt?.operationId === result.operationId &&
          step.receipt.actionId === result.actionId &&
          step.receipt.conversationId === result.conversationId &&
          step.receipt.pluginVersion === result.pluginVersion &&
          step.receipt.output.revision === result.output.revision &&
          step.receipt.outputDigest === result.outputDigest &&
          step.receipt.completedAt === result.completedAt,
      );
      if (!verified)
        throw Error(
          "This saved result changed. Review the current step and run its check again before opening it.",
        );
      await props.onOpen(
        result.conversationId,
        result.actionId,
        typeof result.output.revision === "number"
          ? result.output.revision
          : undefined,
      );
    } catch (e) {
      if (!disposed) setError(errorMessage(e));
    }
  }
  onMount(() => {
    void projects();
    void refresh();
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 3000);
    onCleanup(() => clearInterval(timer));
  });
  onCleanup(() => {
    disposed = true;
    ++version;
  });
  return (
    <section class="agent-task-page" aria-label="Agent tasks">
      <header class="agent-task-heading">
        <div>
          <span class="eyebrow">Agent work</span>
          <h1>Tasks</h1>
          <p>
            Track saved plans, review project access and keep verified work.
          </p>
        </div>
        <button
          class="button button-outline"
          disabled={busy()}
          onClick={() => {
            void projects();
            void refresh();
          }}
        >
          Refresh tasks
        </button>
      </header>
      <Show when={error()}>
        <p class="agent-task-error" role="alert">
          {error()}
        </p>
      </Show>
      <div class="agent-task-layout">
        <nav class="agent-task-list" aria-label="Saved tasks">
          <Show
            when={rows.length}
            fallback={
              <p>
                No saved tasks yet. Ask your agent to make a task plan for the
                current conversation.
              </p>
            }
          >
            <For each={rows}>
              {(row) => (
                <button
                  aria-current={selected() === row.id ? "true" : undefined}
                  onClick={() => select(row.id)}
                >
                  <strong>{row.goal}</strong>
                  <span>{statusName[row.status]}</span>
                  <small>
                    {row.verified} / {row.total} checks verified
                  </small>
                </button>
              )}
            </For>
          </Show>
        </nav>
        <article class="agent-task-detail" aria-label="Task details">
          <Show
            when={task()}
            fallback={
              <p>Choose a task to review its steps and saved results.</p>
            }
          >
            {(value) => (
              <>
                <header>
                  <h2>{value().goal}</h2>
                  <p role="status" aria-live="polite" aria-atomic="true">
                    {summary()}
                  </p>
                  <progress
                    aria-label="Verified task checks"
                    value={verified()}
                    max={value().steps.length}
                  />
                  <p class="agent-task-explanation">
                    These checks read local saved work at no cost. The agent
                    receives progress and check results. Project selections and
                    detailed receipts stay in your account.
                  </p>
                  <Show when={needsReview()}>
                    <p class="agent-task-warning" role="alert">
                      Review the changed project selection or restore the
                      previous choice before running.
                    </p>
                  </Show>
                  <Show when={value().restored}>
                    <p class="agent-task-warning">
                      This task came from a backup. Review or skip each check
                      before resuming. Review earlier steps first because
                      changes can reset later checks.
                    </p>
                  </Show>
                  <div class="agent-task-controls">
                    <button
                      class="button button-primary"
                      disabled={
                        busy() ||
                        needsReview() ||
                        ["verified", "cancelled"].includes(value().status) ||
                        value().restored
                      }
                      onClick={() => void act("run")}
                    >
                      {busy() ? "Working…" : "Run eligible checks"}
                    </button>
                    <button
                      class="button button-outline"
                      disabled={["verified", "cancelled"].includes(
                        value().status,
                      )}
                      onClick={() => void act("cancel")}
                    >
                      Cancel task
                    </button>
                  </div>
                </header>
                <ol class="agent-task-steps">
                  <For each={value().steps}>
                    {(step) => (
                      <li>
                        <div class="agent-task-step-title">
                          <h3>{step.spec.title}</h3>
                          <span>{statusName[step.status]}</span>
                        </div>
                        <p class="agent-task-explanation">
                          {destinations[step.spec.actionId.split(".")[0]] ??
                            "Unknown workspace"}{" "}
                          · {step.spec.actionId} · v{step.spec.pluginVersion}
                        </p>
                        <Show when={step.spec.dependsOn.length}>
                          <p>
                            Requires{" "}
                            {step.spec.dependsOn
                              .map(
                                (id) =>
                                  value().steps.find((s) => s.spec.id === id)
                                    ?.spec.title ?? id,
                              )
                              .join(", ")}
                          </p>
                        </Show>
                        <Show
                          when={
                            step.status === "blocked" ||
                            step.status === "failed"
                          }
                        >
                          <p>
                            Verified work is saved.{" "}
                            {step.attempts >= 3
                              ? "Review the input to start a new attempt."
                              : "Correct the issue, then run eligible checks again."}
                          </p>
                        </Show>
                        <Show when={step.reason}>
                          <p class="agent-task-warning">
                            {reason(step.reason!)}
                          </p>
                        </Show>
                        <Show
                          when={
                            step.status !== "verified" &&
                            step.status !== "cancelled" &&
                            step.status !== "skipped"
                          }
                        >
                          <div class="agent-task-project">
                            <Show
                              when={
                                !step.spec.actionId.startsWith("host.") &&
                                !step.spec.actionId.startsWith("extension.")
                              }
                            >
                              <label>
                                Project for {step.spec.title}
                                <select
                                  aria-label={"Project for " + step.spec.title}
                                  disabled={busy()}
                                  value={
                                    picks()[step.spec.id] ??
                                    step.binding?.conversationId ??
                                    ""
                                  }
                                  onChange={(e) =>
                                    setPicks((v) => ({
                                      ...v,
                                      [step.spec.id]: e.currentTarget.value,
                                    }))
                                  }
                                >
                                  <option value="">
                                    Choose a saved project
                                  </option>
                                  <For each={options(step)}>
                                    {(p) => (
                                      <option value={p.id}>{p.name}</option>
                                    )}
                                  </For>
                                </select>
                              </label>
                              <Show
                                when={
                                  selectedProject(step)?.revision !== undefined
                                }
                              >
                                <p>
                                  Selected revision{" "}
                                  {selectedProject(step)?.revision}.
                                </p>
                              </Show>
                              <Show when={!options(step).length}>
                                <p>
                                  Create or open a matching project in its
                                  workspace, then refresh this list.
                                </p>
                              </Show>
                            </Show>
                            <p>
                              {step.spec.actionId.startsWith("extension.")
                                ? "Allow this local extension to read the text below."
                                : step.spec.actionId.startsWith("host.")
                                  ? "Allow this check to read this saved conversation."
                                  : step.spec.actionId === "code.session.inspect"
                                    ? "Check the chosen Code session and compare the latest applied files with their saved hashes."
                                    : "Allow this check to read the selected project's saved state."}{" "}
                              Approval lasts five minutes and ends at sign-out
                              or when inputs change.
                            </p>
                            <Show
                              when={
                                step.binding &&
                                !changedPick(step) &&
                                step.binding.approvedAt > 0
                              }
                            >
                              <p>
                                Approval expires at{" "}
                                {new Date(
                                  (step.binding!.approvedAt + 300) * 1000,
                                ).toLocaleTimeString()}
                                .
                                <Show
                                  when={
                                    typeof step.spec.input.expectedRevision ===
                                    "number"
                                  }
                                >
                                  {" "}
                                  Reviewed revision{" "}
                                  {String(step.spec.input.expectedRevision)}.
                                </Show>
                              </p>
                            </Show>
                            <Show
                              when={step.spec.actionId.startsWith("extension.")}
                            >
                              <p>
                                Recipient: <strong>{step.spec.actionId}</strong>{" "}
                                version {step.spec.pluginVersion}.
                                {step.extensionGrants?.includes("storage.local")
                                  ? " It can read its saved private data for this account."
                                  : ""}
                                {step.extensionGrants?.includes("hardware.read")
                                  ? " It can read this computer's hardware summary."
                                  : ""}
                                {" "}The result is saved in this task. No external send or write is approved.
                              </p>
                              <pre
                                style={{
                                  "white-space": "pre-wrap",
                                  "overflow-wrap": "anywhere",
                                }}
                              >
                                {String(step.spec.input.text)}
                              </pre>
                            </Show>
                            <button
                              class="button button-outline"
                              disabled={busy() || (step.spec.actionId.startsWith("extension.") && !step.extensionGrants)}
                              onClick={() => void act("bind", step)}
                            >
                              {step.spec.actionId.startsWith("extension.")
                                ? "Approve extension read"
                                : step.spec.actionId.startsWith("host.")
                                  ? "Review saved conversation"
                                  : "Review selected project"}
                            </button>
                            <button
                              class="button button-ghost"
                              disabled={busy()}
                              onClick={() => void act("skip", step)}
                            >
                              Skip check
                            </button>
                          </div>
                        </Show>
                        <Show when={step.status === "verified" && step.receipt}>
                          {(result) => (
                            <div class="agent-task-result">
                              <strong>
                                {result().verification === "worker_result"
                                  ? "Extension result verified"
                                  : "Saved-state check verified"}
                              </strong>
                              <Show when={result().actionId === "code.session.inspect"}>
                                <p>
                                  {Number(result().output.savedFiles) > 0
                                    ? String(result().output.savedFiles) + " applied files matched their saved hashes. Opening checks them again."
                                    : result().output.proposalStatus === "review"
                                      ? "Proposal awaiting Apply. No applied file verified."
                                      : "Session only. No applied file verified."}
                                </p>
                              </Show>
                              <Show
                                when={result().verification === "worker_result"}
                              >
                                <p>{String(result().output.text)}</p>
                              </Show>
                              <Show
                                when={typeof result().output.name === "string"}
                              >
                                <p>{String(result().output.name)}</p>
                              </Show>
                              <Show
                                when={
                                  typeof result().output.revision === "number"
                                }
                              >
                                <p>
                                  Saved revision{" "}
                                  {Number(result().output.revision)}
                                </p>
                              </Show>
                              <p>
                                {new Date(
                                  result().completedAt,
                                ).toLocaleString()}
                              </p>
                              <Show
                                when={
                                  result().actionId === "image.project.inspect"
                                }
                              >
                                <Show when={step.artwork}>
                                  {(artwork) => (
                                    <figure>
                                      <img
                                        src={
                                          "data:image/png;base64," +
                                          artwork().thumbnail
                                        }
                                        alt="Verified PNG from Images"
                                      />
                                      <figcaption>
                                        Verified PNG, {artwork().width} by {artwork().height} pixels, {artwork().bytes}{" "}
                                        bytes
                                      </figcaption>
                                    </figure>
                                  )}
                                </Show>
                                <button
                                  class="button button-outline"
                                  disabled={busy()}
                                  onClick={() => void act("artwork", step)}
                                >
                                  {step.artwork
                                    ? "Verify shared PNG again"
                                    : "Attach verified PNG"}
                                </button>
                              </Show>
                              <Show
                                when={result().verification !== "worker_result"}
                              >
                                <button
                                  class="button button-outline"
                                  onClick={() => void open(result())}
                                >
                                  Open saved result
                                </button>
                              </Show>
                            </div>
                          )}
                        </Show>
                        <Show when={step.previousReceipts.length}>
                          <p>
                            Earlier checks are retained. A changed source needs
                            a fresh check.
                          </p>
                        </Show>
                      </li>
                    )}
                  </For>
                </ol>
                <p class="agent-task-saved">
                  Last saved {new Date(value().updatedAt).toLocaleString()}
                </p>
              </>
            )}
          </Show>
        </article>
      </div>
    </section>
  );
}

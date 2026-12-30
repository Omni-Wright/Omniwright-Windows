// Synthetic IPC and model responses; the bundled Rust editor runs its actual compiled code.
import { render } from "solid-js/web";
import { Design } from "@omniwright/core/src/ui/design.tsx";
import { refreshModules } from "@omniwright/core/src/ui/modules.tsx";
import { accountFixture } from "@omniwright/core/tests/account-fixtures.ts";
import { designPlanFixture } from "@omniwright/core/tests/design-plan-fixture.ts";
import "@omniwright/core/src/styles.css";
import "@omniwright/core/src/workspace.css";
import "@omniwright/core/src/product-workspace.css";

const win = window as any;
win.designPlanFixture = designPlanFixture;
const account = accountFixture("google");
const projects = JSON.parse(
  localStorage.getItem("studio-smoke-projects") ?? "[]",
);
const messages: any[] = [];
let channel: any, assistant: any;
const interactionState: any = { objective: "", requests: [], receipts: [] };
function event(type: string, data: unknown) {
  channel.onmessage({
    executionId: "synthetic",
    conversationId: "studio-smoke",
    type,
    data: structuredClone(data),
  });
}
win.isTauri = true;
win.__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  unregisterCallback: () => {},
  invoke: async (command: string, args: any = {}) => {
    if (command === "data_info")
      return { ownerGeneration: "synthetic-editor-session", member: true };
    if (command === "desktop_modules")
      return ["code", "uiux", "image", "video"].map((id) => ({
        id,
        listing: {
          name: id,
          description: "Editor fixture",
          logo: { color: "#4473D9", path: "M1 1L5 5" },
        },
        version: "0.1.0",
        available: true,
        installed: true,
        bytes: 0,
        pendingRestart: false,
      }));
    if (command === "export_artwork") {
      if (args.source) {
        win.lastArtworkSource = { id: args.source.id, revision: args.source.revision };
        const saved = projects.find((p: any) => p.id === args.source.id);
        if (saved?.revision !== args.source.revision)
          throw Error("The saved artwork changed. Export again from its current revision.");
      }
      if (win.cancelExport) return null;
      if (win.failExport) throw Error("Fixture artwork save failed");
      const link = document.createElement("a");
      link.download = args.name;
      link.href = "data:application/octet-stream;base64," + args.data;
      link.click();
      return args.source ? { path: args.name, source: win.lastArtworkSource } : args.name;
    }
    if (command === "list_design_projects") return structuredClone(projects);
    if (command === "chat_draft_save") {
      localStorage.setItem("fixture-draft:" + args.key, args.text);
      return;
    }
    if (command === "chat_draft_read")
      return localStorage.getItem("fixture-draft:" + args.key) ?? "";
    if (command === "delete_conversation") {
      const index = projects.findIndex(
        (project: any) => project.id === args.id,
      );
      if (index >= 0) projects.splice(index, 1);
      localStorage.setItem("studio-smoke-projects", JSON.stringify(projects));
      return { ok: true };
    }
    if (command === "create_design_project") {
      const project = {
        ...args,
        id: projects.length ? crypto.randomUUID() : "studio-smoke",
        updatedAt: new Date().toISOString(),
        revision: 0,
        document: { version: 1, screens: [], elements: [] },
      };
      projects.push(project);
      return structuredClone(project);
    }
    if (command === "get_design_project")
      return structuredClone(projects.find((p: any) => p.id === args.id));
    if (command === "save_design_project") {
      if (win.failSave) throw Error("Synthetic disk failure");
      const project = projects.find((p: any) => p.id === args.id);
      if (project.revision !== args.revision) throw Error("Revision conflict");
      project.document = structuredClone(args.document);
      project.revision++;
      const messageId = project.document.lastAppliedMessage;
      if (
        messageId &&
        !interactionState.receipts.some(
          (receipt: any) => receipt.messageId === messageId,
        )
      )
        interactionState.receipts.push({
          id: crypto.randomUUID(),
          conversationId: project.id,
          messageId,
          kind: "design_saved",
          target: project.id,
          detail: `Saved design revision ${project.revision}`,
          createdAt: new Date().toISOString(),
        });
      localStorage.setItem("studio-smoke-projects", JSON.stringify(projects));
      win.savedProject = structuredClone(project);
      return structuredClone(project);
    }
    if (command === "get_conversation")
      return {
        id: args.id,
        title: "Studio",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        favorite: false,
        messages: structuredClone(messages),
        interactionState: structuredClone(interactionState),
        hasMore: false,
        totalMessages: messages.length,
      };
    if (command === "active_chats") return [];
    if (command === "context_status")
      return {
        budgetChars: 1e6,
        windowTokens: 1e6,
        estimatedTokens: 1000,
        usedChars: 1000,
        triggerPercent: 80,
        automatic: false,
        summary: "",
        coveredMessages: 0,
        updatedAt: null,
      };
    if (command === "refresh_provider_account") return account;
    if (command === "cancel_execution") {
      win.cancelledExecution = args.executionId;
      return true;
    }
    if (command === "start_chat") {
      win.chatStarts = (win.chatStarts ?? 0) + 1;
      if (
        typeof args.input.content === "string" &&
        [...args.input.content].length > 16000
      )
        throw Error("User message exceeds the backend limit.");
      win.lastChatInput = structuredClone(args.input);
      channel = args.onEvent;
      let content = args.input.content ?? "Continue the task";
      const reply = args.input.interactionReply;
      if (reply) {
        const request = interactionState.requests.find(
          (request: any) =>
            request.id === reply.requestId && request.status === "pending",
        );
        if (!request) throw Error("Interaction expired");
        if (reply.kind !== "explain") {
          request.status =
            reply.kind === "cancel"
              ? "cancelled"
              : reply.kind === "revise"
                ? "superseded"
                : "answered";
          request.reply = structuredClone(reply);
        }
        content =
          reply.content ??
          (reply.kind === "cancel"
            ? "Cancel this task"
            : reply.kind === "explain"
              ? "Explain the choices; I am not choosing yet"
              : "Decide for me on this question only");
        event("interaction", interactionState);
      }
      if (!interactionState.objective) interactionState.objective = content;
      win.lastPrompt = content + (args.input.workspaceContext ?? "");
      const base = {
        conversationId: "studio-smoke",
        createdAt: new Date().toISOString(),
        blocks: [],
        providerId: "google",
        modelId: "first",
        category: null,
        routingReason: null,
        errorCode: null,
        providerConversationId: null,
      };
      const user = {
        ...base,
        id: `u-${messages.length}`,
        sequence: messages.length + 1,
        role: "user",
        content: win.lastPrompt,
        status: "complete",
      };
      if (reply?.kind === "cancel") {
        messages.push(user);
        event("user", user);
        event("done", {});
        return "synthetic";
      }
      assistant = {
        ...base,
        id: `a-${messages.length}`,
        sequence: messages.length + 2,
        role: "assistant",
        content: "",
        status: "running",
      };
      messages.push(user, assistant);
      for (const [type, data] of [
        ["user", user],
        ["assistant", assistant],
      ])
        channel.onmessage({
          executionId: "synthetic",
          conversationId: "studio-smoke",
          type,
          data: structuredClone(data),
        });
      return "synthetic";
    }
    throw Error(`Unexpected fixture command: ${command}`);
  },
};
win.finishStudioText = (content: string, status = "complete", done = true) => {
  assistant.content = content;
  assistant.status = status;
  channel.onmessage({
    executionId: "synthetic",
    conversationId: "studio-smoke",
    type: "complete",
    data: structuredClone(assistant),
  });
  if (done)
    channel.onmessage({
      executionId: "synthetic",
      conversationId: "studio-smoke",
      type: "done",
      data: {},
    });
};
win.designWorkerEvent = (data: unknown) => event("design_job", data);
win.finishStudioExecution = () => event("done", {});
win.finishStudioReply = (commands: unknown[]) =>
  win.finishStudioText(
    "Updated the design.\n```json\n" + JSON.stringify({ commands }) + "\n```",
  );
win.finishStudioQuestion = (tool: unknown) => {
  interactionState.requests.push({
    id: crypto.randomUUID(),
    conversationId: "studio-smoke",
    messageId: assistant.id,
    tool,
    status: "pending",
    reply: null,
    createdAt: new Date().toISOString(),
  });
  event("interaction", interactionState);
  win.finishStudioText(
    JSON.stringify({ prompt_router_tool: tool }),
    "interaction",
  );
};
document.body.style.margin = "0";
document.body.style.height = "100vh";
document.body.style.fontFamily = "system-ui, sans-serif";
document.documentElement.dataset.theme = "dark";
await refreshModules();
render(
  () => (
    <div
      class="unified-workspace"
      style="height:100%;display:flex;min-height:0;width:100%"
    >
      <Design
        kind={
          location.pathname === "/image-check"
            ? "images"
            : location.pathname === "/video-check"
              ? "video"
              : "ui-ux"
        }
        active={true}
        storageKey={
          location.pathname === "/video-check" ? "video-test" : undefined
        }
        createRequest={0}
        mode="google"
        setMode={() => {}}
        providers={[account.status]}
        accounts={[account]}
        modelId="first"
        refreshChats={async () => {}}
        refreshProviders={async () => {}}
      />
    </div>
  ),
  document.body,
);

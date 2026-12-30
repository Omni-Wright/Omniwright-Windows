// Synthetic accounts and IPC only. No live provider execution.
export const installLayoutFixture = () => {
  if (window.top !== window) return;
  const now = new Date().toISOString();
  const accounts = ["openai", "google", "claude"].map((provider, index) => ({
    id: "default",
    provider,
    label: "Personal",
    selected: true,
    signedIn: true,
    email: `personal@${provider}.example.test`,
    emailSource: "provider",
    checkedAt: now,
    status: {
      id: provider,
      name: provider,
      state: "unverified",
      detail: "Controlled fixture",
      enabled: true,
      installed: true,
      eligible: true,
      capabilities: [],
      models: [],
      quota: "Fixture",
      lastSuccessfulAt: null,
    },
    connection: {
      provider,
      model: `model-${index}`,
      binaryPath: null,
      reportedEmail: null,
      models: [
        {
          id: `model-${index}`,
          name: ["GPT-6.1 Sol", "Gemini 4 Argon", "Claude Opus 5.5"][index],
          reasoningEfforts: ["low", "medium", "high"],
          recommendedEffort: "medium",
        },
      ],
      autoRouting: false,
      checkedAt: now,
    },
    usage: {
      windows: [],
      credits: null,
      note: "Fixture",
      checkedAt: now,
      requests: 0,
      inputTokens: 0,
      outputTokens: 0,
    },
  }));
  const google = accounts.find((account) => account.provider === "google");
  google.connection.model = "gemini-4-argon-medium";
  google.connection.models = [
    ...["medium", "high", "low"].map((effort) => ({
      id: `gemini-4-argon-${effort}`,
      name: `Gemini 4 Argon (${effort.charAt(0).toUpperCase() + effort.slice(1)})`,
      reasoningEfforts: [],
      recommendedEffort: null,
    })),
    ...["high", "xhigh", "medium", "low"].map((effort) => ({
      id: `gemini-4-hydrogen-${effort}`,
      name: `Gemini 4 Hydrogen (${effort === "xhigh" ? "XHigh" : effort.charAt(0).toUpperCase() + effort.slice(1)})`,
      reasoningEfforts: [],
      recommendedEffort: null,
    })),
  ];
  const settings = {
    defaultProvider: "google",
    defaultMode: "google",
    fallbackEnabled: true,
    confirmFallback: true,
    dailyLimit: 100,
    contextChars: 24000,
    compactionEnabled: true,
    compactionTriggerPercent: 80,
    compactionTargetChars: 4000,
    compactionKeepMessages: 8,
    timeoutSeconds: 180,
    onboardingComplete: true,
    rules: {},
    providers: accounts.map((a) => ({
      providerId: a.provider,
      enabled: true,
      dailyLimit: 100,
    })),
    memoryEnabled: false,
    memoryLimit: 5,
    projectContext: "Keep answers concise.",
    restoreConversation: true,
    showRoutingDetails: false,
    retryLimit: 1,
    windowWarmMinutes: 2,
  };
  const designProjects = new Map();
  const chats = [
      {
        id: "empty",
        title: "Previous conversation",
        createdAt: now,
        updatedAt: now,
        favorite: false,
      },
      ...[
        "Review the onboarding flow",
        "Plan a weekend trip",
        "Draft a project update",
        "Compare backup options",
        "Build a reading list",
        "Polish keyboard navigation",
        "Investigate a slow startup",
        "Organize meeting notes",
        "Sketch a study plan",
        "Summarize the release changes",
        "Try an alternate color palette",
        "Write a short introduction",
      ].map((title, index) => ({
        id: `recent-${index}`,
        title,
        createdAt: now,
        updatedAt: now,
        favorite: false,
      })),
    ],
    messages = [];
  let active = false,
    channel,
    assistant,
    counter = 1;
  const callbacks = new Map();
  const interactions = new Map();
  const stateFor = (id) => {
    if (!interactions.has(id))
      interactions.set(id, { objective: "", requests: [], receipts: [] });
    return interactions.get(id);
  };
  let channelConversation;
  window.fixtureModelCalls = 0;
  window.fixtureRecordFileSaved = (
    conversationId,
    messageId,
    target,
    detail,
  ) => {
    if (!conversationId || !messageId) return;
    stateFor(conversationId).receipts.push({
      id: crypto.randomUUID(),
      conversationId,
      messageId,
      kind: "file_saved",
      target,
      detail,
      createdAt: new Date().toISOString(),
    });
  };
  localStorage.setItem(
    "prompt-router-desktop-ui",
    JSON.stringify({
      state: { selected: "empty", mode: "google", theme: "dark" },
      version: 0,
    }),
  );
  window.isTauri = true;
  window.fixtureConversationReads = 0;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  const event = (type, data) =>
    channel.onmessage({
      ownerGeneration: "synthetic-layout-session",
      executionId: "fixture-stream",
      conversationId:
        channelConversation ?? assistant?.conversationId ?? "empty",
      type,
      data,
    });
  window.finishFixtureCodeReply = (state, content) => {
    event("code_state", structuredClone(state));
    window.finishFixtureReply(content);
  };
  window.fixtureAssistantId = () => assistant.id;
  window.finishFixtureReply = (content, status = "complete") => {
    active = false;
    assistant.status = status;
    assistant.content =
      typeof content === "string"
        ? content
        : "Hello! We can work through an idea, explore a question, or make something clearer together. What is on your mind?";
    assistant.blocks = [];
    event("complete", structuredClone(assistant));
    event("done", {});
  };
  window.finishFixtureTool = (tool) => {
    const state = stateFor(assistant.conversationId);
    state.requests.push({
      id: crypto.randomUUID(),
      conversationId: assistant.conversationId,
      messageId: assistant.id,
      tool: structuredClone(tool),
      status: "pending",
      reply: null,
      createdAt: new Date().toISOString(),
    });
    event("interaction", structuredClone(state));
    window.finishFixtureReply(
      JSON.stringify({ prompt_router_tool: tool }),
      "interaction",
    );
  };
  window.finishFixtureExplanation = (content) =>
    window.finishFixtureReply(content, "interaction");
  window.__TAURI_INTERNALS__ = {
    transformCallback: (callback) => {
      const id = counter++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (command, args) => {
      if (command === "data_info")
        return {
          ownerGeneration: "synthetic-layout-session",
          path: "synthetic-profile/router.db",
          bytes: 0,
          encrypted: false,
          member: true,
        };
      if (command === "chat_draft_read")
        return window.fixtureTextDrafts?.[args.key] ?? null;
      if (command === "chat_draft_save") {
        (window.fixtureTextDrafts ??= {})[args.key] = args.text;
        return;
      }
      if (command === "auth_status")
        return {
          id: "member",
          generation: "synthetic-layout-session",
          email: "member@example.org",
          expiresAt: 4102444800,
        };
      if (command === "desktop_modules")
        return Object.entries({
          code: "Code",
          uiux: "UI/UX",
          image: "Images",
          video: "Video",
        }).map(([id, name]) => ({
          id,
          available: true,
          installed: true,
          pendingRestart: false,
          version: "0.1.0",
          bytes: 0,
          listing: {
            name,
            description: "Layout fixture",
            logo: { color: "#4473D9", path: "M1 1L5 5" },
          },
        }));
      if (command === "code_session_index") return {};
      if (command === "code_projects") return [];
      if (command === "code_workbench_state")
        return {
          projects: [],
          projectId: null,
          options: {
            archived: false,
            tracked: false,
            folder: "",
            agentMode: "build",
          },
          items: [],
        };
      if (command === "code_agent_state")
        return {
          root: null,
          files: [],
          shared: {},
          proposals: [],
          result: null,
        };
      if (command === "get_settings") return structuredClone(settings);
      if (command === "save_settings") {
        Object.assign(settings, args.settings);
        window.fixtureSavedSettings = structuredClone(settings);
        return structuredClone(settings);
      }
      if (command === "list_conversations")
        return structuredClone(
          chats.filter((chat) => !designProjects.has(chat.id)),
        );
      if (command === "list_design_projects")
        return [...designProjects.values()].map(
          ({ document, revision, ...info }) => structuredClone(info),
        );
      if (command === "get_design_project")
        return structuredClone(designProjects.get(args.id));
      if (command === "create_design_project") {
        const project = {
          id: `project-${counter++}`,
          name: args.name,
          description: args.description,
          kind: args.kind,
          updatedAt: now,
          revision: 0,
          // Keep the original editor's regression suite on its existing page format.
          document: {
            version: 1,
            screens: [],
            elements: [],
            pageId: "legacy-page",
            pages: [
              {
                id: "legacy-page",
                name: "Page 1",
                screens: [],
                elements: [],
              },
            ],
          },
        };
        designProjects.set(project.id, project);
        chats.unshift({
          id: project.id,
          title: project.name,
          createdAt: now,
          updatedAt: now,
          favorite: false,
        });
        return structuredClone(project);
      }
      if (command === "save_design_project") {
        const project = designProjects.get(args.id);
        if (project.revision !== args.revision) throw Error("Design conflict");
        project.document = structuredClone(args.document);
        project.revision++;
        return structuredClone(project);
      }
      if (command === "create_conversation") {
        const chat = {
          id: `design-${chats.length}`,
          title: "Untitled design",
          createdAt: now,
          updatedAt: now,
          favorite: false,
        };
        chats.unshift(chat);
        return structuredClone(chat);
      }
      if (command === "get_conversation") {
        window.fixtureConversationReads++;
        return {
          ...chats.find((chat) => chat.id === args.id),
          interactionState: structuredClone(stateFor(args.id)),
          messages: structuredClone(
            messages.filter((message) => message.conversationId === args.id),
          ),
          hasMore: false,
          totalMessages: messages.length,
        };
      }
      if (command === "active_chats")
        return active
          ? [
              {
                executionId: "fixture-stream",
                conversationId: assistant.conversationId,
              },
            ]
          : [];
      if (command === "provider_accounts") return structuredClone(accounts);
      if (command === "provider_status") return accounts.map((a) => a.status);
      if (command === "provider_packages")
        return accounts.map((a) => ({
          id: a.provider,
          name: a.provider,
          version: "fixture",
          installed: true,
          downloadBytes: 0,
          sourceUrl: "",
        }));
      if (command === "provider_install_status")
        return { active: false, items: [] };
      if (command === "provider_operations") return [];
      if (command === "provider_connections")
        return accounts.map((a) => a.connection);
      if (command === "refresh_provider_account")
        return structuredClone(
          accounts.find((a) => a.provider === args.provider),
        );
      if (command === "context_status")
        return {
          budgetChars: 1_000_000,
          windowTokens: 1_000_000,
          estimatedTokens: 1000,
          usedChars: 1000,
          triggerPercent: 80,
          automatic: true,
          summary: "",
          coveredMessages: 0,
          updatedAt: null,
        };
      if (command === "pending_permissions") return [];
      if (command === "plugin:event|listen") return args.handler;
      if (command === "plugin:event|unlisten") return;
      if (command === "start_chat") {
        window.fixtureChatStarts = (window.fixtureChatStarts ?? 0) + 1;
        if (window.fixtureBlockAI)
          throw Error("AI quota exhausted in manual-editor fixture");
        window.fixtureLastInput = structuredClone(args.input);
        active = true;
        channel = args.onEvent;
        const base = {
          conversationId: args.input.conversationId,
          providerId: null,
          modelId: null,
          category: null,
          routingReason: null,
          errorCode: null,
          providerConversationId: null,
          createdAt: new Date().toISOString(),
          blocks: [],
        };
        channelConversation = args.input.conversationId;
        const state = stateFor(channelConversation);
        const reply = args.input.interactionReply;
        let userContent = args.input.content ?? "Continue the task";
        if (reply) {
          const request = state.requests.find(
            (request) =>
              request.id === reply.requestId && request.status === "pending",
          );
          if (!request) throw Error("Interaction expired");
          if (reply.kind !== "explain") {
            request.status =
              reply.kind === "cancel"
                ? "cancelled"
                : reply.kind === "revise"
                  ? "superseded"
                  : reply.kind === "tool_result"
                    ? "completed"
                    : "answered";
            request.reply = structuredClone(reply);
          }
          userContent =
            reply.content ??
            (reply.kind === "cancel"
              ? "Cancel this task"
              : reply.kind === "explain"
                ? "Explain the choices; I am not choosing yet"
                : "Decide for me on this question only");
          event("interaction", structuredClone(state));
        } else if (
          state.requests.some((request) => request.status === "pending")
        )
          throw Error("Decision pending");
        if (!state.objective) state.objective = userContent;
        const user = {
          ...base,
          id: `user-${messages.length + 1}`,
          role: "user",
          content: userContent + (args.input.workspaceContext ?? ""),
          status: "complete",
          sequence: messages.length + 1,
        };
        if (reply?.kind === "cancel") {
          messages.push(user);
          event("user", structuredClone(user));
          active = false;
          event("done", {});
          return "fixture-stream";
        }
        window.fixtureModelCalls++;
        assistant = {
          ...base,
          id: `assistant-${messages.length + 2}`,
          role: "assistant",
          content: "",
          status: "running",
          sequence: messages.length + 2,
          providerId: args.input.mode,
          modelId: args.input.modelId,
          routingReason: "Used your selected Antigravity model.",
        };
        messages.push(user, assistant);
        chats[0].title = "A new idea";
        event("user", structuredClone(user));
        event("assistant", structuredClone(assistant));
        event("progress", {
          messageId: assistant.id,
          text: "Preparing a response...",
        });
        return "fixture-stream";
      }
      if (command === "copy_text") {
        window.fixtureCopiedText = args.text;
        return;
      }
      throw new Error(`Action disabled in fixture: ${command}`);
    },
  };
};

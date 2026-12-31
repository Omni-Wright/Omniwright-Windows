import { invoke as tauriInvoke, Channel, isTauri } from "@tauri-apps/api/core";
import { OwnerTransport } from "./owner-transport";
import { getOwner, onCleanup } from "solid-js";
const ownerTransport = new OwnerTransport(tauriInvoke);
const invoke = <T>(command: string, args?: Record<string, unknown>) =>
  ownerTransport.invoke<T>(command, args);
export function ownerCall(): typeof call {
  const bound = ownerTransport.scope();
  let disposed = false;
  if (getOwner())
    onCleanup(() => {
      disposed = true;
    });
  return (async (command: string, args?: Record<string, unknown>) => {
    if (disposed)
      throw Object.assign(new Error("This account view is closed."), {
        code: "OWNER_CHANGED",
      });
    const result = await bound(command, args);
    if (disposed)
      throw Object.assign(new Error("This account view is closed."), {
        code: "OWNER_CHANGED",
      });
    return result;
  }) as typeof call;
}
import type {
  BlockDiff,
  ChatInput,
  Conversation,
  ConversationDetail,
  ImportPreview,
  ImportReport,
  Memory,
  MemoryInput,
  ProviderStatus,
  Settings,
} from "../bindings";
export type ProviderId =
  "auto" | "openai" | "google" | "claude" | "acp" | "api" | "orchestrator";
export interface OrchestratorTarget {
  provider: "openai" | "google" | "claude" | "api";
  accountId: string;
  modelId: string;
  reasoningEffort: string | null;
}
export interface SkillSettings {
  enabled: string[];
  nativeWebSearch: boolean;
  codexSearchMode: "cached" | "live";
}
export interface BuiltinSkill {
  id: string;
  name: string;
  description: string;
  instructions: string;
}
export interface OrchestratorProfile {
  id: string;
  name: string;
  enabled: boolean;
  orchestrator: OrchestratorTarget;
  executor: OrchestratorTarget;
}
export interface Usage {
  today: { provider: string; _count: number }[];
  history: {
    id: string;
    provider: string;
    startedAt: string;
    durationMs: number | null;
    outcome: string;
    errorCode: string | null;
    tokenUsage: string | null;
  }[];
}
export interface PreviewState {
  ownerGeneration?: string;
  conversationId: string;
  url: string;
  title: string;
  selected: Record<string, unknown> | null;
  errors: string[];
  history: string[];
  zoom?: number;
  device?: number;
  pageTheme?: number;
}
export interface PreviewBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface AndroidSpec {
  name: string;
  model: string;
  image: string;
  width: number;
  height: number;
  density: number;
  ram: number;
  cores: number;
}
export type BuildPackage = {
  id: string;
  url: string;
  installed: boolean;
  bytes: number;
};
export type CheckTask = {
  id: string;
  label: string;
  program: string;
  args: string[];
  detail: string;
  android: boolean;
};
export type CheckRun = {
  id: string;
  task: string;
  startedAt: string;
  status:
    "running" | "cancelled" | "failed" | "passed" | "interrupted" | "timed out";
  exitCode: number | null;
  head: string | null;
  durationMs: number | null;
  output?: string;
};
export interface AndroidStatus {
  buildPackages?: BuildPackage[];
  toolchains?: {
    id: string;
    label: string;
    installed: boolean;
    bytes: number;
    urls: string[];
  }[];
  supported: boolean;
  project: boolean;
  packages: {
    id: string;
    bytes: number;
    installed: boolean;
    wear?: string | null;
    archive?: string;
  }[];
  devices: { id: string; spec: AndroidSpec }[];
  running: { id: string; ready: boolean } | null;
  elsewhere: boolean;
  progress: {
    active: boolean;
    phase: string;
    done: number;
    total: number;
    error: string | null;
  };
  error: string | null;
  accepted: boolean;
}
export type InspectRequest =
  | { op: "attach" | "sample"; package: string }
  | { op: "source"; path: string }
  | {
      op: "sources" | "poll" | "continue" | "over" | "into" | "out" | "detach";
    }
  | {
      op: "sync";
      points: {
        class: string;
        line: number;
        hit?: number;
        condition?: string;
        log?: boolean;
      }[];
    }
  | { op: "record"; package: string; mode: "heap" | "sampled" | "traced" }
  | { op: "finishCapture"; artifact: string; export: boolean }
  | { op: "frame"; index: number };
export type AndroidAction =
  | { kind: "key"; key: string }
  | { kind: "text"; text: string }
  | { kind: "tap"; x: number; y: number }
  | {
      kind: "swipe";
      x: number;
      y: number;
      to_x: number;
      to_y: number;
      ms: number;
    }
  | { kind: "display"; index: number }
  | { kind: "rotate" }
  | { kind: "capture" | "apps" }
  | { kind: "logcat"; tag?: string }
  | { kind: "install"; path: string | null }
  | { kind: "launch"; package: string }
  | { kind: "location"; lat: number; lon: number }
  | { kind: "network"; speed: string }
  | { kind: "charger"; connected: boolean }
  | { kind: "battery"; level: number };
export type AndroidManagement =
  | { kind: "create"; spec: AndroidSpec }
  | { kind: "start"; id: string; cold: boolean; wipe: boolean }
  | { kind: "stop" | "delete"; id: string };
export interface Identity {
  id: string;
  storageKey?: string;
  generation?: string;
  email: string;
  expiresAt: number;
}
export interface Commands {
  chat_draft_read: { args: { key: string }; result: string | null };
  chat_draft_save: { args: { key: string; text: string }; result: void };
  agent_extension_connect: {
    args: {
      channel: Channel<{
        ticket: string;
        request: import("./agent-types").ActionRequest | null;
      }>;
    };
    result: void;
  };
  agent_extension_reply: {
    args: { ticket: string; result?: unknown; error?: string };
    result: void;
  };
  agent_catalog: {
    args: { conversationId: string };
    result: import("./agent-types").ActionCatalog;
  };
  agent_invoke: {
    args: {
      conversationId: string;
      request: import("./agent-types").ActionRequest;
    };
    result: import("./agent-types").ActionReceipt;
  };
  agent_tasks: { args?: never; result: import("./agent-types").TaskSummary[] };
  agent_task_create: {
    args: { conversationId: string; plan: import("./agent-types").TaskPlan };
    result: import("./agent-types").AgentTask;
  };
  agent_task_get: {
    args: { id: string; openOperation?: string };
    result: import("./agent-types").AgentTask;
  };
  agent_task_run: {
    args: { id: string };
    result: import("./agent-types").AgentTask;
  };
  agent_task_bind: {
    args: {
      id: string;
      revision: number;
      stepId: string;
      conversationId: string;
      expectedRevision?: number;
    };
    result: import("./agent-types").AgentTask;
  };
  agent_task_attach_png: {
    args: {
      id: string;
      revision: number;
      stepId: string;
      artwork: import("./agent-types").Artwork;
      data: string;
    };
    result: import("./agent-types").AgentTask;
  };
  agent_task_skip: {
    args: { id: string; revision: number; stepId: string };
    result: import("./agent-types").AgentTask;
  };
  agent_task_cancel: {
    args: { id: string; revision: number };
    result: import("./agent-types").AgentTask;
  };
  auth_status: { args?: never; result: Identity | null };
  auth_login: {
    args: { email: string; password: string; signup: boolean };
    result: Identity;
  };
  auth_email: { args: { email: string; reset: boolean }; result: null };
  auth_code: { args: { email: string | null; code: string; attempt?: string }; result: Identity };
  auth_browser_begin: { args?: never; result: { url: string; attempt: string } };
  auth_browser_wait: { args: { attempt: string }; result: string };
  auth_browser_cancel: { args: { attempt: string }; result: void };
  auth_logout: { args?: never; result: boolean };
  publisher_policy: { args?: never; result: unknown };
  plugin_hardware: {
    args?: never;
    result: {
      os: string;
      arch: string;
      workers: number;
      availableMiB: number | null;
      totalMiB: number | null;
      displays: number;
    };
  };
  desktop_modules: { args?: never; result: import("./modules").ModuleStatus[] };
  module_check: {
    args: { id: string };
    result: import("./modules").PluginUpdate | null;
  };
  module_rollback: {
    args: { id: string };
    result: import("./modules").ModuleStatus[];
  };
  module_install: {
    args: {
      id: string;
      updateHash?: string;
      onProgress: Channel<import("./modules").ModuleProgress>;
    };
    result: import("./modules").ModuleStatus[];
  };
  module_remove: {
    args: { id: string };
    result: import("./modules").ModuleStatus[];
  };
  module_cancel: { args: { id: string }; result: null };
  module_restart: { args?: never; result: null };
  code_check_tasks: { args: { conversationId: string }; result: CheckTask[] };
  code_check_history: {
    args: { conversationId: string };
    result: { busy: boolean; history: CheckRun[] };
  };
  code_check_cancel: {
    args: { conversationId: string; runId: string };
    result: null;
  };
  code_check_run: {
    args: { conversationId: string; taskId: string; jdk: string | null };
    result: null;
  };
  code_tool_install: { args: { tool: string }; result: null };
  android_build_install: {
    args: { platform: string; tools: string; jdk: string; accepted: boolean };
    result: null;
  };
  android_state: {
    args: { conversationId: string | null };
    result: AndroidStatus;
  };
  android_install: { args: { image: string; accepted: boolean }; result: null };
  android_cancel_install: { args: {}; result: null };
  android_manage: {
    args: { conversationId: string; action: AndroidManagement };
    result: string;
  };
  android_inspect: {
    args: {
      conversationId: string;
      id: string;
      key: string;
      request: InspectRequest;
      onChange?: Channel<null>;
    };
    result: unknown;
  };
  android_action: {
    args: { conversationId: string; id: string; action: AndroidAction };
    result: string;
  };
  android_apks: { args: { conversationId: string }; result: string[] };
  android_end_stream: { args: { streamId: string }; result: null };
  android_stream: {
    args: {
      conversationId: string;
      id: string;
      streamId: string;
      onData: Channel<ArrayBuffer>;
    };
    result: null;
  };

  code_git_identity_state: {
    args: { conversationId: string };
    result: import("../bindings").GitIdentityState;
  };
  code_git_identity_save: {
    args: {
      conversationId: string;
      identity: import("../bindings").GitIdentity;
    };
    result: import("../bindings").GitIdentity;
  };
  code_git_identity_apply: {
    args: { conversationId: string; identityId: string | null };
    result: import("../bindings").GitIdentityState;
  };
  code_git_identity_remove: {
    args: { conversationId: string; identityId: string };
    result: void;
  };
  code_git_identity_detach: {
    args: { conversationId: string };
    result: import("../bindings").GitIdentityState;
  };
  code_git_host_state: {
    args: { conversationId: string };
    result: import("../bindings").GitHostState;
  };
  code_git_account_save: {
    args: {
      conversationId: string;
      account: import("../bindings").GitAccount;
      secret: string | null;
    };
    result: import("../bindings").GitAccount;
  };
  code_git_account_remove: {
    args: { conversationId: string; accountId: string };
    result: void;
  };
  code_git_account_verify: {
    args: { conversationId: string; accountId: string };
    result: import("../bindings").GitAccount;
  };
  code_git_host_bind: {
    args: { conversationId: string; binding: import("../bindings").GitBinding };
    result: import("../bindings").GitBinding;
  };
  code_git_host_list: {
    args: {
      conversationId: string;
      reviews: boolean;
      page: number;
      status: string;
    };
    result: import("../bindings").GitHostPage;
  };
  code_git_host_diff: {
    args: { conversationId: string; number: number };
    result: string;
  };
  code_git_host_publish: {
    args: {
      conversationId: string;
      mutation: import("../bindings").GitMutation;
    };
    result: import("../bindings").JsonValue;
  };
  code_skills: {
    args: { conversationId: string };
    result: import("../bindings").SkillInfo[];
  };
  code_project_action: {
    args: { conversationId: string; itemId: string; revision: number };
    result: import("../bindings").TerminalSession;
  };
  message_images: {
    args: { conversationId: string; messageId: string };
    result: import("../bindings").ImageAttachment[];
  };
  code_preview_listeners: {
    args: { conversationId: string };
    result: { url: string; port: number; processId: number; process: string }[];
  };
  code_preview_state: {
    args: { conversationId: string };
    result: PreviewState;
  };
  code_preview_open: {
    args: { conversationId: string; address: string; bounds: PreviewBounds };
    result: PreviewState;
  };
  code_preview_bounds: {
    args: { conversationId: string; bounds: PreviewBounds };
    result: void;
  };
  code_preview_hide: {
    args: { conversationId: string; close: boolean };
    result: void;
  };
  code_preview_action: {
    args: {
      conversationId: string;
      action:
        | "back"
        | "forward"
        | "reload"
        | "inspect"
        | "draw"
        | "region"
        | "clear_annotations"
        | "viewport"
        | "theme"
        | "devtools"
        | "zoom"
        | "read"
        | "capture"
        | "reload_no_cache"
        | "clear_cache"
        | "clear_cookies";
      value?: number;
    };
    result: import("../bindings").JsonValue;
  };
  code_goals: {
    args: { conversationId: string };
    result: import("../bindings").Goal[];
  };
  code_goal_save: {
    args: { conversationId: string; goal: import("../bindings").Goal };
    result: import("../bindings").Goal;
  };
  code_goal_control: {
    args: { conversationId: string; goalId: string; action: "start" | "pause" };
    result: import("../bindings").Goal;
  };
  code_schedules: {
    args: { conversationId: string };
    result: import("../bindings").Schedule[];
  };
  code_schedule_cancel_run: {
    args: { conversationId: string; scheduleId: string; runId: string };
    result: void;
  };
  code_schedule_run_now: {
    args: { conversationId: string; scheduleId: string };
    result: import("../bindings").Schedule;
  };
  code_schedule_save: {
    args: { conversationId: string; schedule: import("../bindings").Schedule };
    result: import("../bindings").Schedule;
  };
  code_automation_remove: {
    args: { conversationId: string; itemId: string };
    result: void;
  };
  code_session_new: { args: { conversationId: string }; result: Conversation };
  code_worktrees: {
    args: { conversationId: string };
    result: import("../bindings").Worktree[];
  };
  code_worktree_review: {
    args: { conversationId: string; worktreeId: string };
    result: import("../bindings").IntegrationReview;
  };
  code_worktree_integrate: {
    args: {
      conversationId: string;
      review: import("../bindings").IntegrationReview;
      squash: boolean;
    };
    result: import("../bindings").GitState;
  };
  code_worktree_create: {
    args: { conversationId: string; branch: string; base: string };
    result: Conversation;
  };
  code_worktree_archive: {
    args: { conversationId: string; worktreeId: string; archived: boolean };
    result: import("../bindings").Worktree[];
  };
  code_multi_runs: {
    args: { conversationId: string };
    result: import("../bindings").MultiRun[];
  };
  code_multi_run: {
    args: {
      conversationId: string;
      name: string;
      prompt: string;
      models: import("../bindings").RunModel[];
      isolated: boolean;
    };
    result: import("../bindings").MultiRun;
  };
  code_fusion: {
    args: {
      conversationId: string;
      groupId: string;
      selection: import("../bindings").RunModel;
    };
    result: Conversation;
  };
  code_mcp_servers: {
    args: { conversationId: string };
    result: import("../bindings").McpServer[];
  };
  code_mcp_save: {
    args: { conversationId: string; server: import("../bindings").McpServer };
    result: import("../bindings").McpServer;
  };
  code_mcp_remove: {
    args: { conversationId: string; serverId: string };
    result: void;
  };
  code_mcp_tools: {
    args: { conversationId: string; serverId: string };
    result: import("../bindings").McpTool[];
  };
  code_mcp_disconnect: {
    args: { conversationId: string; serverId: string };
    result: void;
  };
  code_terminal_open: {
    args: {
      conversationId: string;
      command?: import("../bindings").TerminalCommand;
      rows: number;
      cols: number;
    };
    result: import("../bindings").TerminalSession;
  };
  code_terminal_list: {
    args: { conversationId: string };
    result: import("../bindings").TerminalSession[];
  };
  code_terminal_read: {
    args: { conversationId: string; terminalId: string; cursor: number };
    result: import("../bindings").TerminalRead;
  };
  code_terminal_write: {
    args: { conversationId: string; terminalId: string; input: string };
    result: void;
  };
  code_terminal_resize: {
    args: {
      conversationId: string;
      terminalId: string;
      rows: number;
      cols: number;
    };
    result: void;
  };
  code_terminal_close: {
    args: { conversationId: string; terminalId: string };
    result: void;
  };
  code_projects: {
    args?: never;
    result: import("../bindings").CodeProjectInfo[];
  };
  code_session_index: {
    args?: never;
    result: Record<string, import("../bindings").SessionOptions>;
  };
  code_workbench_state: {
    args: { conversationId: string };
    result: import("../bindings").WorkbenchState;
  };
  code_session_options: {
    args: {
      conversationId: string;
      options: import("../bindings").SessionOptions;
    };
    result: import("../bindings").SessionOptions;
  };
  code_project_item_save: {
    args: { conversationId: string; item: import("../bindings").ProjectItem };
    result: import("../bindings").ProjectItem;
  };
  code_session_fork: {
    args: { conversationId: string; throughMessage?: string };
    result: Conversation;
  };
  code_session_export: { args: { conversationId: string }; result: string };
  code_project_new_session: {
    args: { projectId: string };
    result: Conversation;
  };
  code_git_state: {
    args: { conversationId: string };
    result: import("../bindings").GitState;
  };
  code_git_diff: {
    args: {
      conversationId: string;
      path?: string;
      staged: boolean;
      commit?: string;
    };
    result: string;
  };
  code_git_operate: {
    args: {
      conversationId: string;
      operation: import("../bindings").GitOperation;
    };
    result: import("../bindings").GitState;
  };
  code_agent_state: {
    args: { conversationId: string };
    result: import("../bindings").CodeState;
  };
  code_agent_share: {
    args: { conversationId: string; path: string };
    result: import("../bindings").CodeState;
  };
  code_agent_apply: {
    args: { conversationId: string; path: string };
    result: import("../bindings").CodeState;
  };
  code_agent_discard: {
    args: { conversationId: string };
    result: import("../bindings").CodeState;
  };
  release_window: {
    args: { generation: number; dirty: boolean };
    result: null;
  };
  get_interaction_state: {
    args: { id: string };
    result: import("../bindings").InteractionState;
  };
  code_workspace_open: {
    args?: never;
    result: { root: string; files: string[]; conversationId?: string } | null;
  };
  code_workspace_restore: {
    args: { conversationId: string };
    result: { root: string; files: string[]; conversationId?: string } | null;
  };
  code_workspace_files: {
    args: { expectedRoot: string; conversationId: string };
    result: { root: string; files: string[]; conversationId?: string };
  };
  code_workspace_read: {
    args: { path: string; expectedRoot: string; conversationId: string };
    result: { path: string; content: string; hash: string | null };
  };
  code_workspace_import_png: {
    args: {
      expectedRoot: string;
      conversationId: string;
      image: {
        project: string;
        revision: number;
        sourceDigest: string;
        digest: string;
        data: string;
      };
    };
    result: string | null;
  };
  code_workspace_save: {
    args: {
      path: string;
      content: string;
      expectedHash: string | null;
      expectedRoot: string;
      conversationId?: string;
      messageId?: string;
    };
    result: { path: string; content: string; hash: string | null };
  };
  list_design_projects: {
    args?: never;
    result: (import("@omniwright/uiux/src/ui/design-document.ts").DesignProjectInfo & { revision: number })[];
  };
  create_design_project: {
    args: {
      name: string;
      description: string;
      kind: import("@omniwright/uiux/src/ui/design-document.ts").DesignProjectInfo["kind"];
    };
    result: import("@omniwright/uiux/src/ui/design-document.ts").DesignProject;
  };
  get_design_project: {
    args: { id: string };
    result: import("@omniwright/uiux/src/ui/design-document.ts").DesignProject;
  };
  save_design_project: {
    args: {
      id: string;
      revision: number;
      document: import("@omniwright/uiux/src/ui/design-document.ts").DesignDocument;
    };
    result: import("@omniwright/uiux/src/ui/design-document.ts").DesignProject;
  };
  manage_design_project: {
    args: { id: string; name: string; duplicate: boolean };
    result: string;
  };
  context_status: {
    args: {
      conversationId: string;
      provider?: string;
      modelId?: string;
      accountId?: string;
    };
    result: import("../bindings").ContextStatus;
  };
  compact_conversation: {
    args: {
      conversationId: string;
      provider: string;
      accountId: string;
      modelId: string;
      reasoningEffort: string | null;
    };
    result: import("../bindings").ContextStatus;
  };
  clear_compaction: { args: { conversationId: string }; result: void };
  set_provider_account_email: {
    args: { provider: string; accountId: string; email: string };
    result: void;
  };
  provider_accounts: {
    args?: never;
    result: import("../bindings").ProviderAccount[];
  };
  api_models_json: { args?: never; result: string };
  orchestrators: { args?: never; result: OrchestratorProfile[] };
  skill_settings: { args?: never; result: SkillSettings };
  save_skill_settings: {
    args: { settings: SkillSettings };
    result: SkillSettings;
  };
  builtin_skills: { args?: never; result: BuiltinSkill[] };
  save_orchestrators: {
    args: { profiles: OrchestratorProfile[] };
    result: OrchestratorProfile[];
  };
  save_api_models_json: { args: { json: string }; result: string };
  test_api_model: {
    args: { accountId: string; modelId: string };
    result: void;
  };
  provider_operations: {
    args?: never;
    result: import("../bindings").ProviderOperation[];
  };
  add_provider_account: { args: { provider: string }; result: string };
  rename_provider_account: {
    args: { provider: string; accountId: string; label: string };
    result: void;
  };
  select_provider_account: {
    args: { provider: string; accountId: string };
    result: void;
  };
  refresh_provider_account: {
    args: {
      provider: string;
      accountId: string;
      refresh?: boolean;
      includeUsage?: boolean;
    };
    result: import("../bindings").ProviderAccount;
  };
  sign_out_provider_account: {
    args: { provider: string; accountId: string };
    result: void;
  };
  provider_packages: {
    args?: never;
    result: import("../bindings").RuntimeOffer[];
  };
  check_provider_updates: {
    args: { provider: string };
    result: import("../bindings").RuntimeOffer[];
  };
  provider_install_status: {
    args?: never;
    result: import("../bindings").InstallSnapshot;
  };
  provider_connections: {
    args?: never;
    result: import("../bindings").AgentConnection[];
  };
  set_provider_enabled: {
    args: { provider: string; enabled: boolean };
    result: Settings;
  };
  set_provider_default: { args: { provider: string }; result: Settings };
  configure_agent_provider: {
    args: {
      provider: string;
      model: string;
      autoRouting: boolean;
      accountId?: string;
    };
    result: import("../bindings").AgentConnection;
  };
  sign_in_provider: {
    args: { provider: string; accountId?: string };
    result: { ok: boolean };
  };
  active_chats: {
    args?: never;
    result: import("../bindings").ActiveChatInfo[];
  };
  update_configuration: {
    args?: never;
    result: {
      configured: boolean;
      currentVersion: string;
      storeManaged: boolean;
    };
  };
  check_update: { args?: never; result: { version: string | null } };
  install_update: { args: { version: string }; result: void };
  get_settings: { args?: never; result: Settings };
  save_settings: { args: { settings: Settings }; result: Settings };
  list_conversations: {
    args: { query?: string | null };
    result: Conversation[];
  };
  create_conversation: {
    args: { title?: string | null; workspace?: string; projectRoot?: string };
    result: Conversation;
  };
  get_conversation_context: {
    args: { conversationId: string };
    result: import("../bindings").ConversationContext;
  };
  save_conversation_context: {
    args: { input: import("../bindings").ConversationContext };
    result: import("../bindings").ConversationContext;
  };
  get_conversation: {
    args: { id: string; before?: number | null; limit?: number };
    result: ConversationDetail;
  };
  update_conversation: {
    args: { id: string; data: { title?: string; favorite?: boolean } };
    result: Conversation;
  };
  delete_conversation: { args: { id: string }; result: { ok: boolean } };
  provider_status: {
    args?: { refresh?: boolean; localOnly?: boolean };
    result: ProviderStatus[];
  };
  test_provider: {
    args: { provider: string; accountId?: string };
    result: { ok: boolean; response: string; model?: string | null };
  };
  list_memories: { args: { query?: string }; result: Memory[] };
  save_memory: { args: { input: MemoryInput }; result: Memory };
  delete_memory: { args: { id: string }; result: void };
  get_usage: { args?: never; result: Usage };
  clear_history: { args?: never; result: { ok: boolean } };
  reset_settings: { args?: never; result: Settings };
  data_info: {
    args?: never;
    result: {
      path: string | null;
      bytes: number;
      encrypted: boolean;
      locked?: boolean;
      legacyAvailable?: boolean;
      restoreId: string | null;
      ownerGeneration?: string;
      member?: boolean;
    };
  };
  choose_legacy: {
    args?: { previousDevice: boolean };
    result: ImportPreview | null;
  };
  cancel_import: { args: { ticket: string }; result: void };
  import_legacy: {
    args: {
      ticket: string;
      fingerprint: string;
      preferences: boolean;
      approved: boolean;
      editorInventorySha256?: string;
    };
    result: ImportReport;
  };
  read_document: { args: { kind: string; data: string }; result: string };
  export_response: {
    args: {
      format: "md" | "txt" | "docx" | "pdf" | "pptx" | "xlsx" | "csv";
      text: string;
    };
    result: string | null;
  };
  export_artwork: {
    args: { name: string; data: string; source?: { id: string; revision: number; restoreId: string | null; editor?: "ui-ux" | "video" } };
    result: string | { path: string; source: { id: string; revision: number } } | null;
  };
  export_data: { args?: never; result: string | null };
  copy_text: { args: { text: string }; result: void };
  open_external: { args: { url: string }; result: void };
  auth_browser_url: { args: { method: "google" | "email" }; result: string };
  import_answer: {
    args: { conversationId: string; messageId: string; content: string };
    result: { ok: boolean };
  };
  cancel_execution: { args: { executionId: string }; result: boolean };
  window_state: {
    args?: never;
    result: { visible: boolean; windowCount: number; ecoQos: boolean };
  };
  respond_permission: {
    args: { ticket: string; optionId: string | null };
    result: void;
  };
  pending_permissions: {
    args?: never;
    result: import("../bindings").PermissionRequest[];
  };
}
export function installProviders(
  providers: string[],
  onProgress: (progress: import("../bindings").InstallProgress) => void,
  versions?: Record<string, string>,
) {
  const channel = new Channel<import("../bindings").InstallProgress>();
  channel.onmessage = onProgress;
  return invoke<import("../bindings").InstallResult[]>("install_providers", {
    providers,
    versions,
    onProgress: channel,
  });
}
export async function call<K extends keyof Commands>(
  command: K,
  args?: Commands[K]["args"],
): Promise<Commands[K]["result"]> {
  if (!isTauri())
    throw new Error(
      "Open the Omniwright desktop app. This browser has no native backend.",
    );
  try {
    return await invoke(command, args as Record<string, unknown>);
  } catch (error) {
    if (typeof error === "object" && error && "code" in error)
      throw Object.assign(new Error(errorMessage(error)), { code: error.code });
    throw new Error(
      typeof error === "object" && error && "message" in error
        ? String(error.message)
        : String(error),
    );
  }
}
export interface NativeEvent {
  ownerGeneration?: string;
  executionId: string;
  conversationId: string;
  type: string;
  data: Record<string, unknown> & {
    messageId?: string;
    diff?: BlockDiff;
    error?: string;
    code?: string;
    text?: string;
  };
}
export function stream(
  input: ChatInput,
  onEvent: (event: NativeEvent) => void,
  signal: AbortSignal,
  observer?: AbortSignal,
): Promise<void> {
  if (signal.aborted)
    return Promise.reject(
      new DOMException("Generation was stopped before starting.", "AbortError"),
    );
  const scoped = ownerTransport.scope();
  const owner = ownerTransport.ownerSignal;
  return new Promise((resolve, reject) => {
    let executionId: string | undefined;
    let finished = false;
    const detach = () => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", cancel);
      observer?.removeEventListener("abort", detach);
      owner.removeEventListener("abort", detach);
      resolve();
    };
    const cancel = () => {
      if (executionId)
        void scoped("cancel_execution", { executionId }).catch(() => {});
    };
    const fail = (error: unknown) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", cancel);
      observer?.removeEventListener("abort", detach);
      owner.removeEventListener("abort", detach);
      reject(new Error(errorMessage(error)));
    };
    const channel = new Channel<NativeEvent>();
    channel.onmessage = (event) => {
      if (finished) return;
      executionId = event.executionId;
      try {
        onEvent(event);
      } catch (error) {
        cancel();
        fail(error);
        return;
      }
      if (event.type === "done") detach();
    };
    owner.addEventListener("abort", detach, { once: true });
    signal.addEventListener("abort", cancel, { once: true });
    observer?.addEventListener("abort", detach, { once: true });
    if (observer?.aborted) detach();
    void scoped<string>("start_chat", { input, onEvent: channel })
      .then((id) => {
        executionId = id;
        if (signal.aborted && !finished) cancel();
      })
      .catch(fail);
  });
}
export function resumeStream(
  executionId: string,
  onEvent: (event: NativeEvent) => void,
  signal: AbortSignal,
  observer?: AbortSignal,
): Promise<void> {
  if (signal.aborted)
    return Promise.reject(
      new DOMException(
        "Generation was stopped before reconnecting.",
        "AbortError",
      ),
    );
  const scoped = ownerTransport.scope();
  const owner = ownerTransport.ownerSignal;
  return new Promise((resolve, reject) => {
    let finished = false;
    const detach = () => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", cancel);
      observer?.removeEventListener("abort", detach);
      owner.removeEventListener("abort", detach);
      resolve();
    };
    const cancel = () => {
      void scoped("cancel_execution", { executionId }).catch(() => {});
    };
    const fail = (error: unknown) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", cancel);
      observer?.removeEventListener("abort", detach);
      owner.removeEventListener("abort", detach);
      reject(new Error(errorMessage(error)));
    };
    const channel = new Channel<NativeEvent>();
    channel.onmessage = (event) => {
      if (finished) return;
      try {
        onEvent(event);
      } catch (error) {
        cancel();
        fail(error);
        return;
      }
      if (event.type === "done") detach();
    };
    owner.addEventListener("abort", detach, { once: true });
    signal.addEventListener("abort", cancel, { once: true });
    observer?.addEventListener("abort", detach, { once: true });
    if (observer?.aborted) detach();
    void scoped<boolean>("attach_execution", { executionId, onEvent: channel })
      .then((attached) => {
        if (finished) return;
        if (!attached) detach();
        else if (signal.aborted) cancel();
      })
      .catch(fail);
  });
}
export function errorMessage(error: unknown) {
  return typeof error === "object" && error && "message" in error
    ? String(error.message)
    : String(error);
}

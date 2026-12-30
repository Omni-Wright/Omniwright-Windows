// Generated from Rust by npm run types:generate. Do not edit.
export type JsonValue =
  | number
  | string
  | boolean
  | Array<JsonValue>
  | { [key in string]: JsonValue }
  | null;
export type Token = { text: string; color: string };
export type CodeLine = { id: number; tokens: Array<Token> };
export type Node = {
  kind: string;
  text: string;
  href: string | null;
  level: number;
  language: string;
  start: number | null;
  checked: boolean | null;
  children: Array<Node>;
  lines: Array<CodeLine>;
};
export type Block = { id: number; node: Node };
export type BlockDiff = {
  revision: number;
  from: number;
  blocks: Array<Block>;
  finalized: number;
  complete: boolean;
};
export type ActiveChatInfo = { executionId: string; conversationId: string };
export type Conversation = {
  id: string;
  workspace: string;
  projectId?: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
  favorite: boolean;
};
export type ConversationContext = {
  conversationId: string;
  workspace: string;
  projectId: string | null;
  projectName: string | null;
  projectRoot: string | null;
  instructions: string;
  projectInstructions: string;
  useGlobalContext: boolean;
  useGlobalMemory: boolean;
};
export type Message = {
  id: string;
  conversationId: string;
  role: string;
  content: string;
  providerId: string | null;
  modelId: string | null;
  category: string | null;
  routingReason: string | null;
  status: string;
  errorCode: string | null;
  providerConversationId: string | null;
  createdAt: string;
  sequence: number;
  blocks: Array<Block>;
};
export type ConversationDetail = {
  messages: Array<Message>;
  hasMore: boolean;
  totalMessages: number;
  interactionState?: InteractionState;
  id: string;
  workspace: string;
  projectId?: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
  favorite: boolean;
};
export type ProviderConfig = { providerId: string; enabled: boolean };
export type Settings = {
  defaultProvider: string;
  fallbackEnabled: boolean;
  confirmFallback: boolean;
  contextChars: number;
  timeoutSeconds: number;
  onboardingComplete: boolean;
  rules: { [key in string]: string };
  providers: Array<ProviderConfig>;
  memoryEnabled: boolean;
  memoryLimit: number;
  projectContext: string;
  defaultMode: string;
  retryLimit: number;
  windowWarmMinutes: number;
  compactionEnabled: boolean;
  compactionTriggerPercent: number;
  compactionTargetChars: number;
  compactionKeepMessages: number;
};
export type ProviderStatus = {
  id: string;
  name: string;
  state: string;
  detail: string;
  enabled: boolean;
  installed: boolean;
  eligible: boolean;
  lastSuccessfulAt: string | null;
  capabilities: Array<string>;
  models: Array<string>;
  quota: string;
};
export type ProviderOperation = {
  executionId: string;
  provider: string;
  accountId: string;
};
export type Memory = {
  id: string;
  title: string;
  content: string;
  enabled: boolean;
  conversationId: string | null;
  projectId?: string | null;
  project: string;
  expiresAt: string | null;
  createdAt: string;
  updatedAt: string;
};
export type MemoryInput = {
  id: string | null;
  title: string;
  content: string;
  enabled: boolean;
  conversationId: string | null;
  projectId?: string | null;
  project: string;
  expiresAt: string | null;
};
export type ChatInput = {
  documents?: Array<DocumentInput>;
  images?: Array<ImageAttachment>;
  workspaceRoot?: string;
  designHasArtwork?: boolean;
  interactionReply?: InteractionReply;
  workspace?: string;
  conversationId: string;
  content: string | null;
  workspaceContext?: string | null;
  mode: string;
  modelId: string | null;
  accountId: string | null;
  reasoningEffort: string | null;
  retryMessageId: string | null;
  confirmFallback: boolean;
  confirmedProvider: string | null;
};
export type DocumentInput = { name: string; text: string; description: string };
export type ImageAttachment = { name: string; mime: string; data: string };
export type SkillInfo = {
  id: string;
  name: string;
  description: string;
  source: string;
};
export type GitIdentity = {
  id: string;
  label: string;
  name: string;
  email: string;
  revision: number;
};
export type GitIdentityState = {
  identities: Array<GitIdentity>;
  selected: string | null;
  name: string;
  email: string;
  managed: boolean;
};
export type GitHostKind = "github" | "gitlab" | "gitea" | "forgejo" | "gerrit";
export type GitAccount = {
  id: string;
  name: string;
  kind: GitHostKind;
  server: string;
  username: string;
  hasSecret: boolean;
  verifiedUser: string | null;
  revision: number;
};
export type GitBinding = {
  projectId: string;
  accountId: string;
  repository: string;
  revision: number;
};
export type GitHostState = {
  projectId: string;
  accounts: Array<GitAccount>;
  binding: GitBinding | null;
};
export type GitHostItem = {
  id: string;
  number: number;
  kind: string;
  title: string;
  body: string;
  state: string;
  url: string;
  author: string;
  head: string | null;
  base: string | null;
};
export type GitHostPage = {
  items: Array<GitHostItem>;
  page: number;
  more: boolean;
};
export type GitMutation = {
  action: string;
  number: number;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
};
export type GitFile = {
  path: string;
  previousPath: string | null;
  index: string;
  worktree: string;
};
export type GitCommit = {
  hash: string;
  subject: string;
  author: string;
  date: string;
};
export type GitBranch = {
  name: string;
  current: boolean;
  upstream: string | null;
};
export type GitState = {
  repository: boolean;
  branch: string;
  head: string | null;
  files: Array<GitFile>;
  branches: Array<GitBranch>;
  history: Array<GitCommit>;
  stashes: Array<string>;
  remotes: Array<string>;
};
export type GitAction =
  | "stage"
  | "unstage"
  | "commit"
  | "fetch"
  | "pull"
  | "push"
  | "create_branch"
  | "checkout"
  | "rename_branch"
  | "delete_branch"
  | "stash"
  | "stash_apply"
  | "stash_pop"
  | "stash_drop"
  | "merge"
  | "rebase"
  | "merge_continue"
  | "merge_abort"
  | "rebase_continue"
  | "rebase_abort"
  | "cherry_pick"
  | "cherry_pick_continue"
  | "cherry_pick_abort";
export type GitOperation = {
  action: GitAction;
  paths: Array<string>;
  value: string | null;
  expectedHead: string | null;
};
export type AgentMode = "build" | "plan";
export type SessionOptions = {
  archived: boolean;
  tracked: boolean;
  folder: string;
  agentMode: AgentMode;
  revision: number;
};
export type ItemKind =
  "note" | "todo" | "plan" | "snippet" | "command" | "action" | "skill";
export type ProjectItem = {
  id: string;
  kind: ItemKind;
  title: string;
  body: string;
  done: boolean;
  deleted: boolean;
  revision: number;
  pinned: boolean;
  updatedAt: string;
};
export type CodeProjectInfo = {
  id: string;
  name: string;
  root: string;
  sessions: number;
  lastSession: string | null;
};
export type WorkbenchState = {
  projects: Array<CodeProjectInfo>;
  projectId: string | null;
  options: SessionOptions;
  items: Array<ProjectItem>;
};
export type TerminalCommand = { program: string; args: Array<string> };
export type TerminalSession = {
  id: string;
  conversationId: string;
  title: string;
  root: string;
  exited: boolean;
  exitCode: number | null;
};
export type TerminalRead = {
  data: string;
  cursor: number;
  reset: boolean;
  exited: boolean;
  exitCode: number | null;
};
export type McpServer = {
  id: string;
  name: string;
  projectId: string | null;
  transport: McpTransport;
  command: string;
  args: Array<string>;
  env: { [key in string]: string };
  url: string;
  headers: { [key in string]: string };
  enabled: boolean;
  revision: number;
};
export type McpTool = {
  name: string;
  description: string;
  inputSchema: JsonValue;
};
export type McpTransport = "local" | "remote";
export type IntegrationReview = {
  worktreeId: string;
  sourceHead: string;
  targetHead: string;
  sourceBranch: string;
  targetBranch: string;
  summary: string;
  commits: string;
};
export type Worktree = {
  id: string;
  projectId: string;
  root: string;
  branch: string;
  archived: boolean;
  createdAt: string;
  sessions: Array<string>;
};
export type RunModel = {
  provider: string;
  modelId: string | null;
  accountId: string | null;
  reasoningEffort: string | null;
};
export type RunEntry = {
  conversationId: string;
  selection: RunModel;
  error: string | null;
};
export type MultiRun = {
  id: string;
  name: string;
  prompt: string;
  isolated: boolean;
  entries: Array<RunEntry>;
  createdAt: string;
  fusionSession: string | null;
};
export type Goal = {
  id: string;
  conversationId: string;
  objective: string;
  selection: RunModel;
  maxTurns: number;
  tokenBudget?: number;
  tokensUsed: number;
  usageUnknown: boolean;
  turns: number;
  status: string;
  note: string;
  executionId: string | null;
  revision: number;
  audits: Array<GoalAudit>;
  updatedAt: string;
};
export type GoalAudit = { verdict: string; reason: string; createdAt: string };
export type Schedule = {
  id: string;
  conversationId: string;
  name: string;
  prompt: string;
  selection: RunModel;
  frequency: string;
  expression: string;
  timezone: string;
  enabled: boolean;
  nextAt: string | null;
  revision: number;
  history: Array<ScheduledRun>;
  updatedAt: string;
};
export type ScheduledRun = {
  id: string;
  conversationId: string;
  executionId: string | null;
  status: string;
  note: string;
  startedAt: string;
  finishedAt: string | null;
};
export type CodeState = {
  root: string | null;
  files: Array<string>;
  shared: { [key in string]: CodeFile };
  proposals: Array<Proposal>;
  result: ProposalResult | null;
};
export type CodeFile = { path: string; content: string; hash: string | null };
export type Proposal = {
  path: string;
  content: string;
  before: CodeFile;
  messageId: string;
};
export type ProposalResult = {
  messageId: string;
  status: ProposalStatus;
  error: string | null;
};
export type ProposalStatus = "review" | "applied" | "rejected" | "discarded";
export type QuestionOption = { label: string; description: string };
export type ApplicationTool =
  | { name: "discover_actions" }
  | { name: "invoke_action"; request: JsonValue }
  | { name: "create_task"; plan: JsonValue }
  | { name: "get_task"; id: string }
  | { name: "run_task"; id: string }
  | { name: "cancel_task"; id: string }
  | { name: "list_skills"; query: string }
  | {
      name: "read_skill";
      id: string;
      path: string | null;
      offset: number | null;
    }
  | { name: "search_mcp_tools"; query: string }
  | {
      name: "call_mcp_tool";
      server_id: string;
      tool: string;
      arguments: JsonValue;
    }
  | {
      name: "request_user_input";
      decision?: string;
      question: string;
      why: string;
      options: Array<QuestionOption>;
    }
  | { name: "read_workspace_files"; root: string; paths: Array<string> }
  | { name: "search_workspace_files"; root: string; query: string }
  | {
      name: "run_workspace_command";
      root: string;
      program: string;
      args: Array<string>;
    };
export type InteractionReplyKind =
  "answer" | "explain" | "delegate" | "cancel" | "revise" | "tool_result";
export type InteractionReply = {
  requestId: string;
  kind: InteractionReplyKind;
  content: string | null;
};
export type InteractionRequest = {
  id: string;
  conversationId: string;
  messageId: string;
  tool: ApplicationTool;
  status: string;
  reply: InteractionReply | null;
  createdAt: string;
};
export type InteractionState = {
  objective: string;
  requests: Array<InteractionRequest>;
  receipts: Array<ActionReceipt>;
  latestIssue?: string;
};
export type ActionReceipt = {
  id: string;
  conversationId: string;
  messageId: string;
  kind: string;
  target: string;
  detail: string;
  createdAt: string;
};
export type ContextStatus = {
  budgetChars: number;
  windowTokens: number;
  estimatedTokens: number;
  usedChars: number;
  triggerPercent: number;
  automatic: boolean;
  summary: string;
  coveredMessages: number;
  updatedAt: string | null;
};
export type ImportPreview = {
  restore: boolean;
  ticket: string;
  source: string;
  fingerprint: string;
  conversations: number;
  messages: number;
  executionLogs: number;
  alreadyImported: boolean;
  warnings: Array<string>;
};
export type ImportReport = {
  journal: string;
  importedConversations: number;
  importedMessages: number;
  importedLogs: number;
  skipped: number;
  sourceBackup: string;
  destinationBackup: string;
  warnings: Array<string>;
};
export type PermissionOption = { id: string; label: string; kind: string };
export type PermissionRequest = {
  ticket: string;
  title: string;
  options: Array<PermissionOption>;
};
export type AgentEvent =
  | { kind: "progress"; text: string }
  | { kind: "text_snapshot"; text: string }
  | { kind: "text"; delta: string }
  | { kind: "reasoning"; delta: string }
  | { kind: "tool"; id: string; title: string; status: string }
  | { kind: "usage"; input: number | null; output: number | null }
  | { kind: "permission"; request: PermissionRequest }
  | { kind: "error"; code: string; message: string };
export type Catalog = {
  schemaVersion: number;
  providers: Array<CatalogProvider>;
};
export type CatalogProvider = {
  id: string;
  transport: string;
  capabilities: Array<string>;
  manualOnly: boolean;
  models: Array<Model>;
};
export type Model = {
  id: string;
  capabilities: Array<string>;
  contextTokens: number | null;
  inputCostPerMillion: number | null;
  outputCostPerMillion: number | null;
  latencyP95Ms: number | null;
};
export type AgentModel = {
  id: string;
  name: string;
  reasoningEfforts: Array<string>;
  recommendedEffort: string | null;
  contextWindowTokens?: number;
};
export type AgentConnection = {
  provider: string;
  binaryPath: string | null;
  model: string | null;
  models: Array<AgentModel>;
  autoRouting: boolean;
  checkedAt: string | null;
  reportedEmail: string | null;
  planName?: string;
};
export type ProviderAccount = {
  id: string;
  provider: string;
  label: string;
  email: string | null;
  emailSource: string | null;
  selected: boolean;
  signedIn: boolean;
  status: ProviderStatus;
  connection: AgentConnection;
  usage: AccountUsage;
  checkedAt: string | null;
};
export type AccountUsage = {
  windows: Array<UsageWindow>;
  credits: string | null;
  checkedAt: string | null;
  note: string;
  requests: number;
  inputTokens: number;
  outputTokens: number;
};
export type UsageWindow = {
  id: string;
  label: string;
  usedPercent: number;
  remainingPercent: number;
  resetsAt: number | null;
  groupName?: string;
};
export type RuntimeOffer = {
  id: string;
  name: string;
  version: string;
  installed: boolean;
  downloadBytes: number | null;
  sourceUrl: string;
};
export type InstallProgress = {
  provider: string;
  phase: string;
  downloaded: number;
  total: number | null;
  message: string;
};
export type InstallSnapshot = {
  active: boolean;
  items: Array<InstallProgress>;
};
export type InstallResult = {
  provider: string;
  installed: boolean;
  error: string | null;
};

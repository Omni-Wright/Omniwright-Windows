export type TaskStatus =
  | "ready"
  | "waiting_for_input"
  | "blocked"
  | "running"
  | "staged"
  | "verifying"
  | "verified"
  | "failed"
  | "cancelled"
  | "skipped";
export interface ActionRequest {
  actionId: string;
  pluginVersion: string;
  input: Record<string, unknown>;
}
export interface ActionDescriptor {
  schemaVersion: number;
  id: string;
  plugin: string;
  pluginVersion: string;
  workspace: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  requiredGrants: string[];
  scope: string;
  sideEffects: string;
  cancellation: boolean;
  verification: string;
  maxOutputBytes: number;
}
export interface ActionCatalog {
  schemaVersion: number;
  taskProtocol: string;
  available: ActionDescriptor[];
  unavailable: { id: string; reason: string }[];
}
export interface ActionReceipt {
  schemaVersion: number;
  operationId: string;
  actionId: string;
  pluginVersion: string;
  conversationId: string;
  verification: string;
  outputDigest: string;
  output: Record<string, unknown>;
  completedAt: string;
  elapsedMs: number;
  costMicrounits: number;
}
export interface TaskStepSpec extends ActionRequest {
  id: string;
  title: string;
  dependsOn: string[];
  checks: string[];
}
export interface TaskPlan {
  goal: string;
  steps: TaskStepSpec[];
}
export interface Artwork {
  project: string;
  revision: number;
  sourceDigest: string;
  digest: string;
  width: number;
  height: number;
  bytes: number;
  thumbnail: string;
}
export interface TaskStep {
  spec: TaskStepSpec;
  operationId: string;
  attemptId: string | null;
  generation: string | null;
  attempts: number;
  status: TaskStatus;
  reason: string | null;
  binding: {
    conversationId: string;
    approvedAt: number;
    generation: string;
    inputDigest: string;
  } | null;
  receipt: ActionReceipt | null;
  artwork?: Artwork;
  extensionGrants?: string[];
  previousReceipts: ActionReceipt[];
}
export interface AgentTask {
  schemaVersion: number;
  id: string;
  conversationId: string;
  goal: string;
  revision: number;
  status: TaskStatus;
  restored: boolean;
  steps: TaskStep[];
  createdAt: string;
  updatedAt: string;
}
export interface TaskSummary {
  id: string;
  conversationId: string;
  goal: string;
  revision: number;
  status: TaskStatus;
  verified: number;
  total: number;
  updatedAt: string;
}

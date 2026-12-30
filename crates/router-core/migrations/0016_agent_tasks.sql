CREATE TABLE IF NOT EXISTS agent_tasks (
 id TEXT PRIMARY KEY NOT NULL,
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL CHECK(revision>=0),
 state_json TEXT NOT NULL CHECK(json_valid(state_json)),
 updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_tasks_scope ON agent_tasks(conversation_id,updated_at);
CREATE TABLE IF NOT EXISTS agent_action_receipts (
 task_id TEXT NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
 operation_id TEXT NOT NULL,
 attempt_id TEXT NOT NULL,
 input_digest TEXT NOT NULL,
 receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
 PRIMARY KEY(operation_id,attempt_id)
);
PRAGMA user_version=16;

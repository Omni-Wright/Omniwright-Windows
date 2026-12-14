CREATE TABLE IF NOT EXISTS code_session_options (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  options_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS code_project_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES agent_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS code_project_items_scope ON code_project_items(project_id,kind,updated_at);
CREATE TABLE IF NOT EXISTS code_context_pins (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES code_project_items(id) ON DELETE CASCADE,
  PRIMARY KEY(conversation_id,item_id)
);

CREATE TABLE IF NOT EXISTS code_mcp_servers (
 id TEXT PRIMARY KEY,
 project_id TEXT REFERENCES agent_projects(id) ON DELETE CASCADE,
 name TEXT NOT NULL,
 config_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS code_worktrees (
 id TEXT PRIMARY KEY,
 project_id TEXT NOT NULL REFERENCES agent_projects(id) ON DELETE CASCADE,
 root TEXT NOT NULL UNIQUE,
 branch TEXT NOT NULL,
 archived INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS code_session_worktrees (
 conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
 worktree_id TEXT NOT NULL REFERENCES code_worktrees(id)
);
CREATE TABLE IF NOT EXISTS code_multi_runs (
 id TEXT PRIMARY KEY,
 project_id TEXT NOT NULL REFERENCES agent_projects(id) ON DELETE CASCADE,
 state_json TEXT NOT NULL,
 created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS code_automations (
 id TEXT PRIMARY KEY,
 conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
 kind TEXT NOT NULL,
 state_json TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS code_automations_owner ON code_automations(conversation_id,kind);

CREATE TABLE IF NOT EXISTS message_images (
 message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL,
 name TEXT NOT NULL,
 mime TEXT NOT NULL,
 data TEXT NOT NULL,
 PRIMARY KEY(message_id,ordinal)
);

CREATE TABLE IF NOT EXISTS code_git_accounts (
 id TEXT PRIMARY KEY,
 config_json TEXT NOT NULL,
 secret BLOB
);
CREATE TABLE IF NOT EXISTS code_git_bindings (
 project_id TEXT PRIMARY KEY REFERENCES agent_projects(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES code_git_accounts(id) ON DELETE CASCADE,
 repository TEXT NOT NULL,
 revision INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS code_preview_history (
 project_id TEXT PRIMARY KEY REFERENCES agent_projects(id) ON DELETE CASCADE,
 state_json TEXT NOT NULL,
 updated INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS code_git_identities(id TEXT PRIMARY KEY,state_json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS code_git_identity_bindings(repository TEXT PRIMARY KEY,identity_id TEXT NOT NULL,previous_json TEXT NOT NULL,applied_json TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS code_agent_sessions (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS code_agent_commands (
  request_id TEXT PRIMARY KEY REFERENCES interaction_requests(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  result_json TEXT
);

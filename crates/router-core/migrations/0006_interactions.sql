CREATE TABLE IF NOT EXISTS interaction_requests (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
    tool_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','answered','cancelled','superseded','completed')),
    reply_json TEXT,
    created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS interaction_pending ON interaction_requests(conversation_id) WHERE status='pending';
CREATE TABLE IF NOT EXISTS action_receipts (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('file_saved','design_saved')),
    target TEXT NOT NULL,
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(message_id,kind,target)
);
PRAGMA user_version=6;

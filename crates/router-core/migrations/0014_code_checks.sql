CREATE TABLE IF NOT EXISTS code_checks(
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  root TEXT NOT NULL,
  task TEXT NOT NULL,
  started_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('running','passed','failed','cancelled','interrupted','timed out')),
  duration_ms INTEGER,
  exit_code INTEGER,
  head TEXT
);
CREATE INDEX IF NOT EXISTS checks_by_checkout ON code_checks(root,started_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS checks_one_active ON code_checks(root) WHERE status='running';

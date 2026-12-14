import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const db = new DatabaseSync(":memory:");
db.exec(readFileSync("crates/router-core/migrations/0001_initial.sql", "utf8"));
db.exec(
  readFileSync(
    "crates/router-core/migrations/0011_indexed_message_search.sql",
    "utf8",
  ),
);
db.exec(
  readFileSync("crates/router-core/migrations/0006_interactions.sql", "utf8"),
);
db.exec(
  readFileSync("crates/router-core/migrations/0012_code_agent.sql", "utf8"),
);
db.exec("CREATE TABLE agent_projects(id TEXT PRIMARY KEY)");
db.exec(
  readFileSync("crates/router-core/migrations/0013_code_workbench.sql", "utf8"),
);
db.exec(
  readFileSync("crates/router-core/migrations/0014_code_checks.sql", "utf8"),
);
for (const table of [
  "code_checks",
  "code_session_options",
  "code_project_items",
  "code_context_pins",
  "code_mcp_servers",
  "code_worktrees",
  "code_session_worktrees",
  "code_multi_runs",
  "code_automations",
  "message_images",
  "code_git_accounts",
  "code_git_identities",
  "code_git_identity_bindings",
  "code_git_bindings",
  "code_preview_history",
]) {
  assert.equal(
    db
      .prepare(
        "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name=?",
      )
      .get(table).n,
    1,
  );
}
const now = "2026-11-12T12:00:00.000Z";
db.prepare(
  "INSERT INTO conversations(id,title,created_at,updated_at) VALUES(?,?,?,?)",
).run("c", "Source title", now, now);
db.prepare(
  "INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,?,?,?,?,?)",
).run("m", "c", "user", "cerulean testing", "complete", now, 1);
assert.equal(
  db
    .prepare(
      "SELECT count(*) AS n FROM conversation_fts WHERE conversation_fts MATCH 'cerulean'",
    )
    .get().n,
  1,
);
db.prepare("UPDATE messages SET content=? WHERE id=?").run(
  "updated violet",
  "m",
);
assert.equal(
  db
    .prepare(
      "SELECT count(*) AS n FROM conversation_fts WHERE conversation_fts MATCH 'cerulean'",
    )
    .get().n,
  0,
);
assert.equal(
  db
    .prepare(
      "SELECT count(*) AS n FROM conversation_fts WHERE conversation_fts MATCH 'violet'",
    )
    .get().n,
  1,
);
db.prepare(
  "INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,?,?,?,?,?)",
).run("duplicate", "c", "assistant", "updated violet", "complete", now, 2);
db.prepare("UPDATE messages SET content=? WHERE id=?").run(
  "changed",
  "duplicate",
);
assert.equal(
  db
    .prepare(
      "SELECT count(*) AS n FROM conversation_fts WHERE conversation_fts MATCH 'violet'",
    )
    .get().n,
  1,
);
db.prepare("UPDATE messages SET content=? WHERE id=?").run(
  "updated violet",
  "duplicate",
);
db.prepare("DELETE FROM messages WHERE id=?").run("duplicate");
assert.equal(
  db
    .prepare(
      "SELECT count(*) AS n FROM conversation_fts WHERE conversation_fts MATCH 'violet'",
    )
    .get().n,
  1,
);
db.prepare(
  "INSERT INTO memories(id,title,content,project,conversation_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
).run("memory", "Rust", "Use SQLx", "Router", "c", now, now);
const result = db
  .prepare(
    "SELECT m.* FROM memories m JOIN memory_fts f ON m.id=f.id WHERE memory_fts MATCH ? AND m.enabled=1 AND (m.conversation_id IS NULL OR m.conversation_id=?) AND (m.expires_at IS NULL OR julianday(m.expires_at)>julianday('now')) ORDER BY bm25(memory_fts),m.updated_at DESC LIMIT ?",
  )
  .all("SQLx", "c", 5);
assert.equal(result.length, 1);
db.prepare(
  "INSERT INTO execution_logs(id,message_id,provider,started_at,outcome) VALUES(?,?,?,?,?)",
).run("log", "m", "openai", now, "complete");
db.prepare("DELETE FROM conversations WHERE id=?").run("c");
assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, 0);
assert.equal(db.prepare("SELECT count(*) AS n FROM memories").get().n, 0);
assert.equal(
  db.prepare("SELECT message_id FROM execution_logs").get().message_id,
  null,
);
assert.equal(
  db.prepare("SELECT count(*) AS n FROM conversation_fts").get().n,
  0,
);
assert.throws(() =>
  db
    .prepare(
      "INSERT INTO messages(id,conversation_id,role,content,status,created_at,sequence) VALUES(?,?,?,?,?,?,?)",
    )
    .run("orphan", "missing", "user", "x", "complete", now, 1),
);
assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
db.close();
console.log(
  "PASS: actual native SQL migration, FTS5 insert/update/delete, ranked memory query, foreign keys, cascades, usage retention and integrity. Executed with Node SQLite; not Rust runtime evidence.",
);

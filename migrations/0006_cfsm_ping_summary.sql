CREATE TABLE IF NOT EXISTS cfsm_ping_summary (
  node_id TEXT PRIMARY KEY,
  received_ms INTEGER NOT NULL,
  summary TEXT NOT NULL
);

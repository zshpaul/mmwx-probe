CREATE TABLE IF NOT EXISTS cfsm_samples (
  node_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  received_ms INTEGER NOT NULL,
  metrics TEXT NOT NULL,
  PRIMARY KEY (node_id, minute)
);
CREATE INDEX IF NOT EXISTS cfsm_samples_received ON cfsm_samples(received_ms);

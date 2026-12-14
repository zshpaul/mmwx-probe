CREATE TABLE IF NOT EXISTS agy_quota (
  source_id TEXT NOT NULL,
  group_key TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  source_label TEXT NOT NULL,
  title TEXT NOT NULL,
  remaining_5h INTEGER,
  remaining_7d INTEGER,
  reset_5h_at TEXT,
  reset_7d_at TEXT,
  reported_at TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  synced_ms INTEGER NOT NULL,
  PRIMARY KEY (source_id, group_key)
);

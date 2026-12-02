CREATE TABLE IF NOT EXISTS client_latency_minute_summary (
  group_id TEXT NOT NULL,
  minute INTEGER NOT NULL,
  latency_sum REAL NOT NULL,
  ok_count INTEGER NOT NULL,
  failed_count INTEGER NOT NULL,
  PRIMARY KEY (group_id, minute)
);

CREATE TRIGGER IF NOT EXISTS client_latency_minute_summary_insert AFTER INSERT ON client_latency
WHEN NEW.group_id IN ('8a0929c0a3e3ad68ff8be667470b45ca', 'f2f12d63d35852638ee68073d60e2028')
  AND ((NEW.status = 'ok' AND NEW.delay_ms IS NOT NULL AND NEW.delay_ms >= 0) OR (NEW.status = 'failed' AND NEW.delay_ms IS NULL))
BEGIN
  INSERT INTO client_latency_minute_summary (group_id, minute, latency_sum, ok_count, failed_count)
  VALUES (NEW.group_id, CAST(NEW.measured_ms / 60000 AS INTEGER), CASE WHEN NEW.status = 'ok' THEN NEW.delay_ms ELSE 0 END, NEW.status = 'ok', NEW.status = 'failed')
  ON CONFLICT(group_id, minute) DO UPDATE SET latency_sum = latency_sum + excluded.latency_sum, ok_count = ok_count + excluded.ok_count, failed_count = failed_count + excluded.failed_count;
END;


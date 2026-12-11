import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

const db = new DatabaseSync(":memory:");
const schema0001 = await readFile(new URL("../migrations/0001_client_latency.sql", import.meta.url), "utf8");
const migration0004 = await readFile(new URL("../migrations/0004_client_latency_sequence.sql", import.meta.url), "utf8");
const migration0008 = await readFile(new URL("../migrations/0008_client_latency_minute_summary.sql", import.meta.url), "utf8");
const migration0009 = await readFile(new URL("../migrations/0009_client_latency_write_optimization.sql", import.meta.url), "utf8");

db.exec(schema0001);
const insert = db.prepare(`INSERT INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,node,status,delay_ms,segment)
 VALUES ('default', ?, '8a0929c0a3e3ad68ff8be667470b45ca', 'BWH-US', '2026-11-13T00:00:00Z', 1794528000000, '2026-11-13T00:00:00Z', NULL, 'ok', 42, 'segment')`);
insert.run("old-a");
insert.run("old-b");
db.exec(migration0004);
db.exec(migration0008);
insert.run("old-c");

const beforeLatency = db.prepare("SELECT * FROM client_latency ORDER BY id").all();
const beforeSummary = db.prepare("SELECT * FROM client_latency_minute_summary ORDER BY group_id, minute").all();
assert.equal(beforeSummary.length, 1);

db.exec(migration0009);
// Verify idempotency by running 0009 a second time.
db.exec(migration0009);

assert.deepEqual(db.prepare("SELECT * FROM client_latency ORDER BY id").all(), beforeLatency);
assert.deepEqual(db.prepare("SELECT * FROM client_latency_minute_summary ORDER BY group_id, minute").all(), beforeSummary);

const remainingLegacy = db.prepare(
  "SELECT name FROM sqlite_schema WHERE name IN ('client_latency_sequence', 'client_latency_sequence_insert', 'client_latency_sequence_delete', 'client_latency_measured_ms')",
).all();
assert.deepEqual(remainingLegacy, []);

// Subsequent writes and deletes continue working and still update minute summary.
const oldRowid = db.prepare("SELECT rowid FROM client_latency WHERE id = 'old-c'").get().rowid;
db.prepare("DELETE FROM client_latency WHERE id = ?").run("old-b");
insert.run("new-d");
assert.ok(db.prepare("SELECT rowid FROM client_latency WHERE id = 'new-d'").get().rowid > oldRowid);
assert.equal(db.prepare("SELECT ok_count FROM client_latency_minute_summary").get().ok_count, 2);

db.close();
console.log("PASS: existing rows preserved; 0009 drops sequence table, triggers, and measured_ms index cleanly");

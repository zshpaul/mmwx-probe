import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { cfsmReport, cfsmNodes, cfsmServerList, cfsmHistory, cfsmTrafficBaseline } from "../worker/cfsm.ts";
import { advanceTrafficState, parseCounter } from "../worker/cfsm-traffic.ts";
import worker from "../worker/index.ts";
import { clientLatency } from "../worker/client-latency.ts";
import { resolve } from "node:path";
const db = new DatabaseSync(":memory:");
for (const path of ["0001_client_latency.sql", "0002_client_quota.sql", "0003_client_rate.sql", "0004_client_latency_sequence.sql"]) db.exec(readFileSync(resolve("migrations", path), "utf8"));
db.prepare("INSERT INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,status,segment) VALUES ('old','1','g','G','t',1,'t','ok','s')").run();
const before = db.prepare("SELECT * FROM client_latency").get();
db.exec(readFileSync(resolve("migrations/0005_cfsm_samples.sql"), "utf8"));
db.exec(readFileSync(resolve("migrations/0006_cfsm_ping_summary.sql"), "utf8"));
db.exec(readFileSync(resolve("migrations/0008_client_latency_minute_summary.sql"), "utf8"));
db.exec(readFileSync(resolve("migrations/0009_client_latency_write_optimization.sql"), "utf8"));
assert.deepEqual(db.prepare("SELECT * FROM client_latency").get(), before);
assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE name IN ('client_latency_sequence', 'client_latency_sequence_insert', 'client_latency_sequence_delete', 'client_latency_measured_ms')").all(), []);
const batchStatements = [];
const d1 = {
  prepare(sql) { let params = []; return { sql, bind(...args) { params = args; return this; }, async run() { const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; }, async first() { return db.prepare(sql).get(...params); }, async all() { return { results: db.prepare(sql).all(...params) }; } }; },
  async batch(statements) {
    batchStatements.push(...statements);
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  },
};
{
  const now = Math.floor(Date.now() / 60000) * 60000;
  const insert = db.prepare("INSERT INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,node,status,delay_ms,segment) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
  for (const [id, offset, status, delay] of [["hour-a", 3599999, "ok", 100], ["hour-b", 3599998, "failed", null], ["hour-c", 3239999, "ok", 200], ["hour-d", 1000, "unknown", null]]) {
    const t = now-offset; insert.run("test",id,"8a0929c0a3e3ad68ff8be667470b45ca","Hour",new Date(t).toISOString(),t,new Date(now).toISOString(),null,status,delay,"seg");
  }
  const originalNow = Date.now; Date.now = () => now;
  try {
    const body = await (await clientLatency(new Request("https://example.test/api/client-latency/v1/samples?summary=1"), {CLIENT_LATENCY_DB:d1})).json();
    assert.equal(body.buckets["8a0929c0a3e3ad68ff8be667470b45ca"].length,10);
    assert.equal(body.buckets["8a0929c0a3e3ad68ff8be667470b45ca"][0].latency_ms,100);
    assert.equal(body.buckets["8a0929c0a3e3ad68ff8be667470b45ca"][0].failure_pct,50);
    assert.equal(body.buckets["8a0929c0a3e3ad68ff8be667470b45ca"][1].latency_ms,200);
    assert.equal(body.buckets["8a0929c0a3e3ad68ff8be667470b45ca"][2].failure_pct,null);
    assert.equal(body.buckets["8a0929c0a3e3ad68ff8be667470b45ca"][9].failure_pct,null);
    assert.equal(body.samples.filter(s => s.group_id === "8a0929c0a3e3ad68ff8be667470b45ca").length,4);
    assert.deepEqual(Object.keys(body.buckets).sort(), ["8a0929c0a3e3ad68ff8be667470b45ca", "f2f12d63d35852638ee68073d60e2028"].sort());
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM client_latency_minute_summary WHERE group_id = 'hour-group'").get().n, 0);
    assert.equal(db.prepare("SELECT SUM(ok_count) AS n FROM client_latency_minute_summary").get().n, 2);
    assert.throws(() => insert.run("test","hour-a","8a0929c0a3e3ad68ff8be667470b45ca","Hour",new Date(now-3599999).toISOString(),now-3599999,new Date(now).toISOString(),null,"ok",100,"seg"));
    assert.equal(db.prepare("SELECT SUM(ok_count) AS n FROM client_latency_minute_summary").get().n, 2);
    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT measured_ms FROM client_latency INDEXED BY client_latency_group_time WHERE group_id = ? AND measured_ms >= ? AND measured_ms < ?").all("hour-group",now-3600000,now);
    assert.ok(plan.some(row => String(row.detail).includes("client_latency_group_time")));

    // Verify all client-latency and scheduled cleanup queries avoid table scans.
    const explainNoScan = (sql, table) => {
      const rows = db.prepare("EXPLAIN QUERY PLAN " + sql).all();
      assert.equal(rows.some(row => String(row.detail).includes(`SCAN ${table}`)), false, `Unexpected full table scan on ${table}: ${JSON.stringify(rows)}`);
      return rows;
    };
    const afterPlan = explainNoScan("SELECT rowid AS page_seq, group_id, group_alias, node, measured_at, status, delay_ms, segment FROM client_latency WHERE rowid > ? AND rowid <= ? AND +group_id = ? AND +measured_ms >= ? ORDER BY rowid ASC LIMIT ?", "client_latency");
    assert.ok(afterPlan.some(row => String(row.detail).includes("INTEGER PRIMARY KEY")));
    assert.equal(afterPlan.some(row => String(row.detail).includes("TEMP B-TREE")), false);
    explainNoScan("SELECT rowid AS page_seq, measured_ms AS page_time, group_id, group_alias, node, measured_at, status, delay_ms, segment FROM client_latency WHERE group_id = ? AND measured_ms >= ? AND measured_ms <= ? AND rowid <= ? AND (measured_ms < ? OR (measured_ms = ? AND rowid < ?)) ORDER BY measured_ms DESC, rowid DESC LIMIT ?", "client_latency");
    explainNoScan("WITH RECURSIVE groups(group_id) AS (SELECT MIN(group_id) FROM client_latency UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id) FROM groups WHERE group_id IS NOT NULL) SELECT sample.rowid AS page_seq FROM groups JOIN client_latency AS sample ON sample.rowid IN (SELECT rowid FROM client_latency WHERE group_id = groups.group_id AND measured_ms >= ? AND measured_ms <= ? AND rowid <= ? AND (measured_ms < ? OR (measured_ms = ? AND rowid < ?)) ORDER BY measured_ms DESC, rowid DESC LIMIT ?) ORDER BY sample.measured_ms DESC, sample.rowid DESC LIMIT ?", "client_latency");
    explainNoScan("SELECT group_id FROM (SELECT group_id, measured_ms, rowid FROM client_latency WHERE group_id = ? AND measured_ms >= ? ORDER BY measured_ms DESC, rowid DESC LIMIT ?) ORDER BY measured_ms ASC, rowid ASC", "client_latency");
    explainNoScan("DELETE FROM client_latency WHERE group_id IN (WITH RECURSIVE groups(group_id) AS (SELECT MIN(group_id) FROM client_latency UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id) FROM groups WHERE group_id IS NOT NULL) SELECT group_id FROM groups WHERE group_id IS NOT NULL) AND measured_ms < ?", "client_latency");
    explainNoScan("DELETE FROM client_latency_minute_summary WHERE group_id IN (WITH RECURSIVE summary_groups(group_id) AS (SELECT MIN(group_id) FROM client_latency_minute_summary UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency_minute_summary WHERE group_id > summary_groups.group_id) FROM summary_groups WHERE group_id IS NOT NULL) SELECT group_id FROM summary_groups WHERE group_id IS NOT NULL) AND minute < ?", "client_latency_minute_summary");

    // Verify POST no longer executes DELETE statements inline.
    const postResponse = await clientLatency(new Request("https://example.test/api/client-latency/v1/samples", {
      method: "POST",
      headers: { Authorization: "Bearer lat-token", "Content-Type": "application/json" },
      body: JSON.stringify({
        version: 1,
        samples: [{ id: "no-inline-delete", group_id: "8a0929c0a3e3ad68ff8be667470b45ca", group_alias: "Hour", measured_at: new Date(now).toISOString(), observed_at: new Date(now).toISOString(), node: null, status: "ok", delay_ms: 55, segment: "seg" }],
      }),
    }), { CLIENT_LATENCY_DB: d1, CLIENT_LATENCY_TOKEN: "lat-token" });
    assert.equal(postResponse.status, 200);
    assert.equal(batchStatements.length, 1);
    assert.equal(batchStatements.some(stmt => String(stmt.sql || "").toUpperCase().includes("DELETE")), false);
  } finally { Date.now = originalNow; }
  db.prepare("DELETE FROM client_latency WHERE writer_id IN (?, ?)").run("test", "default");
  db.prepare("DELETE FROM client_latency_minute_summary").run();
}
const nodes = [
  { id: "cfsm-3", name: "Third", secret: "secret-three" },
  { id: "cfsm-1", name: "First", secret: "secret-one" },
  { id: "cfsm-4", name: "Second", secret: "secret-two" },
];
const env = { CLIENT_LATENCY_DB: d1, CFSM_NODES: JSON.stringify(nodes) };
const send = (id, secret, metrics = {}) => cfsmReport(new Request("https://example.test/api/cfsm/report", { method: "POST", body: JSON.stringify({id,secret,metrics,report_interval:60}) }), env);
for (const node of nodes) {
  for (const other of nodes.filter(candidate => candidate.id !== node.id)) {
    assert.equal((await send(node.id, other.secret)).status, 401);
  }
}
assert.equal((await send("unregistered", "secret-one")).status, 401);
assert.equal((await send("cfsm-1", "secret-one", {cpu:"12.3",ram_total:"1024",ping_ct:false,loss_ct:false,ping_cu:"null",loss_cu:"100",ping_cm:"32",loss_cm:"16"})).status, 200);
assert.equal((await send("cfsm-4", "secret-two", {cpu:"21"})).status, 200);
assert.equal((await send("cfsm-3", "secret-three", {cpu:"33"})).status, 200);
const data = await (await cfsmNodes(env)).json();
assert.deepEqual(data.servers.map(server => [server.cfsm_id, server.name]), [["cfsm-3","Third"],["cfsm-1","First"],["cfsm-4","Second"]]);
assert.equal(data.servers[1].mem_total, 1024 ** 3);
assert.deepEqual(data.servers[1].ping.map(x => [x.current_ms,x.loss_pct]), [[-1,-1],[-1,100],[32,16]]);
assert.equal(data.servers[1].ping_summary.length, 6);
assert.deepEqual(data.servers[1].ping_summary[0].at(-1), [-1, -1]);
assert.deepEqual(data.servers[1].ping_summary[1].at(-1), [-1, 100]);
assert.deepEqual(data.servers[1].ping_summary[2].at(-1), [32, 16]);
assert.deepEqual(data.servers[1].ping_summary[3].at(-1), [-1, -1]);
assert.ok(!JSON.stringify(data).includes("secret-"));
const metadata = { region_country:"US", region_city:"Los Angeles", renewal_price_cny:2.99, renewal_cycle:"month", cfsm_traffic_reset_day:30, cfsm_traffic_reset_time:"00:05:00", cfsm_traffic_allowance:"100 G", cfsm_traffic_mode:"both", cfsm_expiry_rule:"day_after_30_1000_hkt" };
metadata.cfsm_traffic_snapshot = { used: 4.05, total: 100, unit: "GB", reported_at: "2026-12-02T09:00:00+08:00", valid_until: "2026-12-30T00:05:00+08:00" };
const metadataEnv = { ...env, CFSM_NODES: JSON.stringify(nodes.map(node => node.id === "cfsm-1" ? { ...node, metadata } : node)) };
const metadataServers = (await (await cfsmNodes(metadataEnv)).json()).servers;
assert.deepEqual(Object.fromEntries(Object.keys(metadata).map(key => [key, metadataServers[1][key]])), metadata);
assert.equal(metadataServers[1].expires_at, undefined);
assert.equal(metadataServers[1].traffic_limit, undefined);
assert.equal(metadataServers[0].region_country, undefined);
assert.ok(!JSON.stringify(metadataServers).includes("secret-"));
const emptyMetadataEnv = { ...env, CFSM_NODES: JSON.stringify([{id:"never-reported", name:"Offline", secret:"not-a-real-secret", metadata}]) };
const emptyMetadataServer = (await (await cfsmNodes(emptyMetadataEnv)).json()).servers[0];
assert.equal(emptyMetadataServer.online, false);
assert.equal(emptyMetadataServer.renewal_price_cny, 2.99);
assert.equal(emptyMetadataServer.region_city, "Los Angeles");
for (const badMetadata of [
  null, [], { region_country:"usa" }, { region_city:" " },
  { renewal_price_cny:-1 }, { renewal_price_cny:"2.99" }, { renewal_cycle:"unknown" },
  { cfsm_traffic_reset_day:0 }, { cfsm_traffic_reset_day:32 }, { cfsm_traffic_reset_day:1.5 },
  { cfsm_traffic_reset_time:"00:05:00" }, { cfsm_traffic_reset_day:30, cfsm_traffic_reset_time:"24:00:00" },
  { cfsm_traffic_reset_day:30, cfsm_traffic_reset_time:"00:05" }, { cfsm_traffic_reset_day:30, cfsm_traffic_reset_time:"00:60:00" },
  { cfsm_traffic_allowance:"100 \u0000" }, { cfsm_renewal_day:32 }, { cfsm_next_renewal_at:"2026-12-31" },
  { cfsm_next_renewal_at:"2027-02-31T00:00:00+08:00" }, { cfsm_next_renewal_at:"2026-12-31T00:00:00+14:30" },
  { cfsm_expiry_rule:"month_end" }, { cfsm_traffic_mode:"upload" },
  { cfsm_price_note:"bad\nvalue" },
  { cfsm_traffic_snapshot: { used: -1, total: 100, unit: "GB", reported_at: "2026-12-02T09:00:00+08:00", valid_until: "2026-12-30T00:05:00+08:00" } },
  { cfsm_traffic_snapshot: { used: 4.05, total: 100, unit: "GB", reported_at: "2026-12-30T00:05:00+08:00", valid_until: "2026-12-02T09:00:00+08:00" } },
  { secret:"leak" }, { expires_at:"2027-01-01" },
]) {
  assert.equal((await cfsmNodes({...env, CFSM_NODES:JSON.stringify([{...nodes[0],metadata:badMetadata}])})).status, 503);
}
assert.equal(db.prepare("SELECT count(*) AS n FROM cfsm_samples").get().n, 3);
assert.ok(!db.prepare("SELECT metrics FROM cfsm_samples LIMIT 1").get().metrics.includes("secret"));
const hist = await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1&range=1h"),env)).json();
assert.equal(hist.samples.length, 1);
for (const [id, cpu] of [["cfsm-1",12.3],["cfsm-4",21],["cfsm-3",33]]) {
  const history = await (await cfsmHistory(new Request(`https://example.test/api/cfsm/history?id=${id}&range=1h`),env)).json();
  assert.equal(history.samples.length, 1);
  assert.equal(history.samples[0].server.cpu_pct, cpu);
  assert.ok(!JSON.stringify(history).includes("secret-"));
}
const renamed = { ...env, CFSM_NODES: JSON.stringify(nodes.map(node => node.id === "cfsm-1" ? {...node,name:"Renamed"} : node)) };
assert.equal((await (await cfsmNodes(renamed)).json()).servers[1].name, "Renamed");
assert.equal((await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1&range=1h"),renamed)).json()).samples[0].server.cpu_pct, 12.3);
for (const subset of [nodes.slice(0,1), nodes.slice(0,2)]) {
  const subsetEnv = {...env, CFSM_NODES: JSON.stringify(subset)};
  const result = await (await cfsmNodes(subsetEnv)).json();
  assert.deepEqual(result.servers.map(server => server.cfsm_id), subset.map(node => node.id));
  for (const node of subset) {
    const history = await (await cfsmHistory(new Request(`https://example.test/api/cfsm/history?id=${node.id}`),subsetEnv)).json();
    assert.equal(history.samples.length, 1);
    const metrics = node.id === "cfsm-3" ? {cpu:"33"} : {cpu:"12.3",ram_total:"1024",ping_ct:false,loss_ct:false,ping_cu:"null",loss_cu:"100",ping_cm:"32",loss_cm:"16"};
    const report = await cfsmReport(new Request("https://example.test/api/cfsm/report", {method:"POST",body:JSON.stringify({id:node.id,secret:node.secret,metrics})}),subsetEnv);
    assert.equal(report.status, 200);
  }
}
const reorder = { ...env, CFSM_NODES: JSON.stringify([...nodes].reverse()) };
assert.deepEqual((await (await cfsmNodes(reorder)).json()).servers.map(server => server.cfsm_id), ["cfsm-4","cfsm-1","cfsm-3"]);
assert.equal((await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=removed&range=1h"),env)).status, 404);
const removed = {...env, CFSM_NODES: JSON.stringify(nodes.filter(node => node.id !== "cfsm-1"))};
assert.equal((await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1"),removed)).status, 404);
const readded = {...env, CFSM_NODES: JSON.stringify(nodes.map(node => node.id === "cfsm-1" ? {...node,secret:"new-secret"} : node))};
assert.equal((await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1"),readded)).json()).samples[0].server.cpu_pct, 12.3);
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {method:"POST",body:JSON.stringify({id:"cfsm-1",secret:"secret-one",metrics:{}})}),readded)).status, 401);
const invalid = [
  "{", "{}", "null", " ", JSON.stringify([nodes[0],nodes[0]]),
  JSON.stringify([nodes[0],{...nodes[1],secret:nodes[0].secret}]),
  JSON.stringify([{...nodes[0],id:"123"}]),
  JSON.stringify([{...nodes[0],id:"bad/id"}]),
  JSON.stringify([{...nodes[0],name:"  "}]),
  JSON.stringify([{...nodes[0],secret:""}]),
  JSON.stringify([{...nodes[0],extra:true}]),
  JSON.stringify(Array.from({length:101}, (_, i) => ({id:`node-${i}`,name:`Node ${i}`,secret:`secret-${i}`}))),
];
for (const config of invalid) {
  const badEnv = { ...env, CFSM_NODES: config };
  assert.equal((await cfsmNodes(badEnv)).status, 503);
  assert.equal((await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1"),badEnv)).status, 503);
  assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {method:"POST",body:JSON.stringify({id:"cfsm-1",secret:"secret-one",metrics:{}})}),badEnv)).status, 503);
}
assert.deepEqual(await (await cfsmNodes({...env,CFSM_NODES:"[]"})).json(), {servers:[]});
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {method:"POST",body:"{}"}),{...env,CFSM_NODES:"[]"})).status, 503);
const hundred = Array.from({length:100}, (_, i) => ({id:`node-${i}`,name:`Node ${i}`,secret:`secret-${i}`}));
const hundredResult = await (await cfsmNodes({...env, CFSM_NODES:JSON.stringify(hundred)})).json();
assert.deepEqual(hundredResult.servers.map(server => server.cfsm_id), hundred.map(node => node.id));
assert.equal(hundredResult.servers.every(server => server.online === false), true);
assert.equal((await cfsmNodes({ CFSM_NODES: JSON.stringify(nodes) })).status, 503);
assert.equal(db.prepare("SELECT count(*) AS n FROM client_latency").get().n, 1);
const oldMinute = Math.floor(Date.now() / 60000) - 10;
db.prepare("UPDATE cfsm_samples SET minute=?, received_ms=? WHERE node_id='cfsm-1'").run(oldMinute, oldMinute * 60000);
const offline = await (await cfsmNodes(env)).json();
assert.equal(offline.servers[1].online, false);
assert.equal(offline.servers[2].online, true);
const offlineHistory = await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1&range=1h"), env)).json();
assert.equal(offlineHistory.samples.length, 1);
assert.equal(offlineHistory.samples[0].server.ping[1].loss_pct, 100);
const bucketStart = Math.floor((oldMinute - 120) / 60) * 60;
db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", bucketStart + 1, (bucketStart + 1) * 60000, JSON.stringify({cpu:"10"}));
db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", bucketStart + 2, (bucketStart + 2) * 60000, JSON.stringify({cpu:"20"}));
const longHistory = await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1&range=30d"),env)).json();
assert.equal(longHistory.bucket_sec, 3600);
assert.equal(longHistory.samples.find(sample => sample.minute === bucketStart + 2).server.cpu_pct, 20);
assert.equal(longHistory.samples.some(sample => sample.minute === bucketStart + 1), false);
const past = await (await cfsmHistory(new Request(`https://example.test/api/cfsm/history?id=cfsm-1&range=1h&before=${bucketStart + 1}`),env)).json();
assert.equal(past.samples.at(-1).server.cpu_pct, 10);
// Compare minute-sized history with the original grouped query, including
// gaps, boundaries, another node, and a fixed historical endpoint.
for (const offset of [-60, -59, 1]) {
  const sampleMinute = oldMinute + offset;
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sampleMinute, sampleMinute * 60000, "{}");
}
for (const [range, duration] of [["1h",60],["6h",360],["12h",720],["24h",1440]]) {
  const end = oldMinute;
  const original = db.prepare("SELECT s.minute FROM cfsm_samples s JOIN (SELECT MAX(minute) AS minute FROM cfsm_samples WHERE node_id = ? AND minute > ? AND minute <= ? GROUP BY CAST(minute / ? AS INTEGER)) b ON s.node_id = ? AND s.minute = b.minute ORDER BY s.minute")
    .all("cfsm-1", end - duration, end, 1, "cfsm-1").map(row => row.minute);
  const actual = await (await cfsmHistory(new Request(`https://example.test/api/cfsm/history?id=cfsm-1&range=${range}&before=${end}`),env)).json();
  assert.deepEqual(actual.samples.map(sample => sample.minute), original);
  assert.equal(actual.bucket_sec, 60);
  if (range === "1h") assert.deepEqual(actual.samples.map(sample => sample.minute), [end - 59, end]);
}
for (const [range, duration, step] of [["7d",10080,10],["30d",43200,60]]) {
  const end = oldMinute;
  const original = db.prepare("SELECT s.minute FROM cfsm_samples s JOIN (SELECT MAX(minute) AS minute FROM cfsm_samples WHERE node_id = ? AND minute > ? AND minute <= ? GROUP BY CAST(minute / ? AS INTEGER)) b ON s.node_id = ? AND s.minute = b.minute ORDER BY s.minute")
    .all("cfsm-1", end - duration, end, step, "cfsm-1").map(row => row.minute);
  const actual = await (await cfsmHistory(new Request(`https://example.test/api/cfsm/history?id=cfsm-1&range=${range}&before=${end}`),env)).json();
  assert.deepEqual(actual.samples.map(sample => sample.minute), original);
  assert.equal(actual.bucket_sec, step * 60);
}
// Only the explicitly enrolled node's new samples may interpret node_1..3.
const customMetrics = { ping_node_1: "42", loss_node_1: "0", ping_node_2: false, loss_node_2: "100", ping_node_3: "0", loss_node_3: "16", ping_node_4: "999" };
assert.equal((await send("cfsm-4", "secret-two", customMetrics)).status, 200);
assert.equal((await (await cfsmNodes(env)).json()).servers[2].ping.length, 3);
const v6Env = { ...env, CFSM_NODES: JSON.stringify(nodes.map(node => node.id === "cfsm-1" ? { ...node, ipv6_nodes: true } : node)) };
assert.equal((await (await cfsmHistory(new Request(`https://example.test/api/cfsm/history?id=cfsm-1&range=1h&before=${oldMinute}`),v6Env)).json()).samples.at(-1).server.ping.length, 3);
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", { method:"POST", body:JSON.stringify({id:"cfsm-1",secret:"secret-one",metrics:customMetrics}) }),v6Env)).status, 200);
const six = (await (await cfsmNodes(v6Env)).json()).servers[1].ping;
assert.deepEqual(six.map(x => x.key), ["ct", "cu", "cm", "node_1_v6", "node_2_v6", "node_3_v6"]);
assert.deepEqual(six.slice(3).map(x => [x.current_ms,x.loss_pct]), [[42,0],[-1,100],[0,16]]);
const v6History = await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1&range=1h"),v6Env)).json();
assert.deepEqual(v6History.samples.at(-1).server.ping.slice(3).map(x => [x.current_ms,x.loss_pct]), [[42,0],[-1,100],[0,16]]);
const v6Stored = JSON.parse(db.prepare("SELECT metrics FROM cfsm_samples WHERE node_id=? ORDER BY minute DESC LIMIT 1").get("cfsm-1").metrics);
assert.equal(v6Stored.ipv6_nodes, true);
assert.equal("ping_node_4" in v6Stored, false);
const unregisteredStored = JSON.parse(db.prepare("SELECT metrics FROM cfsm_samples WHERE node_id=? ORDER BY minute DESC LIMIT 1").get("cfsm-4").metrics);
assert.equal("ping_node_1" in unregisteredStored, false);
assert.equal("ipv6_nodes" in unregisteredStored, false);
assert.equal((await cfsmNodes({...env, CFSM_NODES: JSON.stringify([{...nodes[0], ipv6_nodes:"true"}])})).status, 503);
assert.equal((await cfsmReport(new Request("http://example.test/api/cfsm/report", {method:"POST",body:"{}"}),env)).status, 400);
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {method:"POST",body:"x".repeat(32769)}),env)).status, 413);
assert.deepEqual(await (await cfsmNodes({})).json(), {servers:[]});
const priorFetch = globalThis.fetch;
let upstreamCalled = false;
globalThis.fetch = async request => { upstreamCalled = true; assert.equal(new URL(request.url).pathname, "/api/public/probe-servers"); return Response.json({enabled:true,servers:[{name:"old",online:true}]}); };
try {
  const legacyEnv = { ASSETS: { fetch: async () => new Response("asset") }, MMWX_ORIGIN:"https://origin.test", PROBE_TOKEN:"old-token" };
  const legacy = await worker.fetch(new Request("https://probe.test/api/probe", {headers:{Origin:"https://probe.test"}}), legacyEnv);
  assert.equal((await legacy.json()).servers[0].name, "old");
  assert.equal(upstreamCalled, true);
  const noConfig = await worker.fetch(new Request("https://probe.test/api/cfsm/nodes", {headers:{Origin:"https://probe.test"}}), legacyEnv);
  assert.deepEqual(await noConfig.json(), {servers:[]});
  const invalidLegacy = await worker.fetch(new Request("https://probe.test/api/probe", {headers:{Origin:"https://probe.test"}}), {...legacyEnv, CFSM_NODES:"{bad"});
  assert.equal((await invalidLegacy.json()).servers[0].name, "old");
  const forbidden = await worker.fetch(new Request("https://probe.test/api/cfsm/nodes", {headers:{Origin:"https://other.test"}}), {...legacyEnv, ...env});
  assert.equal(forbidden.status, 404);
  const reported = await worker.fetch(new Request("https://probe.test/api/cfsm/report", {method:"POST", body:JSON.stringify({id:"cfsm-1",secret:"secret-one",metrics:{cpu:"12"}})}), {...legacyEnv, ...env});
  assert.equal(reported.status, 200);
} finally { globalThis.fetch = priorFetch; }
for (const registry of [undefined, "[]", "{invalid"]) {
  const expired = Date.now() - 31 * 86400_000;
  const expiredMin = Math.floor(Date.now() / 60000) - 120;
  const freshMin = Math.floor(Date.now() / 60000) - 10;
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("retention-test", Math.floor(expired / 60000), expired, "{}");
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("retention-test", Math.floor(Date.now() / 60000), Date.now(), "{}");
  db.prepare("INSERT OR REPLACE INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,node,status,delay_ms,segment) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run("test", "expired-lat", "retention-group", "Ret", new Date(expired).toISOString(), expired, new Date(expired).toISOString(), null, "ok", 10, "s");
  db.prepare("INSERT OR REPLACE INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,node,status,delay_ms,segment) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run("test", "fresh-lat", "retention-group", "Ret", new Date().toISOString(), Date.now(), new Date().toISOString(), null, "ok", 10, "s");
  db.prepare("INSERT OR REPLACE INTO client_latency_minute_summary VALUES (?,?,?,?,?)").run("8a0929c0a3e3ad68ff8be667470b45ca", expiredMin, 10, 1, 0);
  db.prepare("INSERT OR REPLACE INTO client_latency_minute_summary VALUES (?,?,?,?,?)").run("8a0929c0a3e3ad68ff8be667470b45ca", freshMin, 20, 1, 0);
  await worker.scheduled({}, { CLIENT_LATENCY_DB: d1, CFSM_NODES: registry });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cfsm_samples WHERE node_id='retention-test'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM client_latency WHERE group_id='retention-group'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM client_latency_minute_summary WHERE group_id='8a0929c0a3e3ad68ff8be667470b45ca' AND minute=?").get(expiredMin).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM client_latency_minute_summary WHERE group_id='8a0929c0a3e3ad68ff8be667470b45ca' AND minute=?").get(freshMin).n, 1);
  db.prepare("DELETE FROM client_latency WHERE group_id='retention-group'").run();
  db.prepare("DELETE FROM client_latency_minute_summary").run();
}
const legacyDb = new DatabaseSync(":memory:");
legacyDb.exec(readFileSync(resolve("migrations/0001_client_latency.sql"), "utf8"));
const legacyD1 = { prepare(sql) { let params = []; return { bind(...values) { params = values; return this; }, async run() { legacyDb.prepare(sql).run(...params); }, async first() { return legacyDb.prepare(sql).get(...params); } }; } };
await worker.scheduled({}, { CLIENT_LATENCY_DB: legacyD1 });
legacyDb.close();

// Traffic baseline & bidirectional cumulative RX/TX delta tests (migration 0007)
db.exec(readFileSync(resolve("migrations/0007_cfsm_traffic.sql"), "utf8"));
const trafficToken = "traffic-admin-token-001";
const trafficEnv = { ...env, CFSM_TRAFFIC_TOKEN: trafficToken };
const baselineReq = (method, path, body, auth = `Bearer ${trafficToken}`) =>
  cfsmTrafficBaseline(new Request(`https://probe.test${path}`, {
    method,
    headers: { ...(auth ? { Authorization: auth } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  }), trafficEnv);

// Auth & protocol guards: never allow anonymous writes or non-HTTPS
assert.equal((await cfsmTrafficBaseline(new Request("https://probe.test/api/cfsm/traffic-baseline", { method: "POST", body: "{}" }), env)).status, 503);
assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {}, "")).status, 401);
assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {}, "Bearer wrong")).status, 401);
assert.equal((await cfsmTrafficBaseline(new Request("http://probe.test/api/cfsm/traffic-baseline", { method: "POST", headers: { Authorization: `Bearer ${trafficToken}` }, body: "{}" }), trafficEnv)).status, 400);
assert.equal((await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1", undefined, "")).status, 401);
assert.equal((await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=unknown")).status, 404);

// Strict counter parsing avoids whitespace coercion & float precision loss
assert.equal(parseCounter(" "), undefined);
assert.equal(parseCounter("-1"), undefined);
assert.equal(parseCounter("1.5"), undefined);
assert.equal(parseCounter("9007199254740993"), 9007199254740993n);

// Seed realistic anchor & intermediate samples for cfsm-1 around now - 2 minutes
const baseNow = Date.now();
const min0 = Math.floor((baseNow - 120_000) / 60000);
const min1 = min0 + 1;
const rx0 = 5_000_000_000n;
const tx0 = 4_000_000_000n;
const rx1 = rx0 + 300_000_000n;
const tx1 = tx0 + 200_000_000n;
const bootMs = baseNow - 10 * 86400_000;
db.prepare("DELETE FROM cfsm_samples WHERE node_id = 'cfsm-1' AND minute >= ?").run(min0 - 5);
db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", min0, min0 * 60000 + 5000, JSON.stringify({ net_rx: rx0.toString(), net_tx: tx0.toString(), boot_time: String(bootMs) }));
db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", min1, min1 * 60000 + 5000, JSON.stringify({ net_rx: rx1.toString(), net_tx: tx1.toString(), boot_time: String(bootMs + 1500) }));

const observedAt = new Date(min0 * 60000 + 10000).toISOString();
const validUntil = new Date(baseNow + 10 * 86400_000).toISOString();
const farPastObserved = new Date(min0 * 60000 - 3_600_000).toISOString();
assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
  node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000, observed_at: farPastObserved, valid_until: validUntil,
})).status, 409);

// Establish baseline: auto-anchors at min0 (+5s) and replays min1 (+300MB RX, +200MB TX)
const created = await baselineReq("POST", "/api/cfsm/traffic-baseline", {
  node_id: "cfsm-1",
  used_bytes: 5_000_000_000,
  total_bytes: 100_000_000_000,
  observed_at: observedAt,
  valid_until: validUntil,
});
assert.equal(created.status, 200);
const createdJson = await created.json();
assert.equal(createdJson.baseline_revision, 1);
assert.equal(createdJson.baseline.status, "active");
assert.equal(createdJson.baseline.accumulated_rx, 300_000_000);
assert.equal(createdJson.baseline.accumulated_tx, 200_000_000);
assert.equal(createdJson.baseline.estimated_used_bytes, 5_500_000_000);

// New live report adds bidirectional delta even with normal ~2s boot_time jitter
const rx2 = rx1 + 100_000_000n;
const tx2 = tx1 + 50_000_000n;
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
  method: "POST",
  body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: rx2.toString(), net_tx: tx2.toString(), boot_time: String(bootMs - 1200) } }),
}), trafficEnv)).status, 200);
const nodesAfterReport = await (await cfsmNodes(trafficEnv)).json();
const cfsm1Traffic = nodesAfterReport.servers.find(s => s.cfsm_id === "cfsm-1").cfsm_traffic;
assert.equal(cfsm1Traffic.status, "active");
assert.equal(cfsm1Traffic.accumulated_rx, 400_000_000);
assert.equal(cfsm1Traffic.accumulated_tx, 250_000_000);
assert.equal(cfsm1Traffic.estimated_used_bytes, 5_650_000_000);

// Out-of-order & duplicate transitions never subtract or double-count
const activeRow = db.prepare("SELECT * FROM cfsm_traffic_state WHERE node_id='cfsm-1'").get();
assert.equal(advanceTrafficState(activeRow, { net_rx: rx2.toString(), net_tx: tx2.toString(), boot_time: String(bootMs) }, activeRow.last_received_ms).kind, "noop");
assert.equal(advanceTrafficState(activeRow, { net_rx: "1", net_tx: "1", boot_time: String(bootMs) }, activeRow.last_received_ms - 1000).kind, "noop");

// Counter regression (without reboot) freezes accumulation and marks recalibrate
const regressed = advanceTrafficState(activeRow, { net_rx: "167707", net_tx: "104458", boot_time: String(bootMs) }, activeRow.last_received_ms + 60_000);
assert.equal(regressed.kind, "update");
assert.equal(regressed.next.status, "recalibrate");
assert.equal(regressed.next.reason, "counter_reset");
assert.equal(regressed.next.accumulated_rx, activeRow.accumulated_rx);
assert.equal(regressed.next.accumulated_tx, activeRow.accumulated_tx);

// Reboot (>30s boot_time jump) even when counters appear larger freezes & marks recalibrate
const rebooted = advanceTrafficState(activeRow, { net_rx: (rx2 + 100n).toString(), net_tx: (tx2 + 100n).toString(), boot_time: String(bootMs + 120_000) }, activeRow.last_received_ms + 60_000);
assert.equal(rebooted.kind, "update");
assert.equal(rebooted.next.status, "recalibrate");
assert.equal(rebooted.next.reason, "reboot");

// Missing counters freeze & mark recalibrate
const missingCounter = advanceTrafficState(activeRow, { cpu: "5" }, activeRow.last_received_ms + 60_000);
assert.equal(missingCounter.next.status, "recalibrate");
assert.equal(missingCounter.next.reason, "missing_counters");

// Cross billing period freezes accumulation & marks expired
const crossed = advanceTrafficState(activeRow, { net_rx: (rx2 + 500n).toString(), net_tx: (tx2 + 500n).toString(), boot_time: String(bootMs) }, activeRow.valid_until_ms);
assert.equal(crossed.next.status, "expired");
assert.equal(crossed.next.reason, "period_ended");
assert.equal(crossed.next.accumulated_rx, activeRow.accumulated_rx);

// Live counter regression via cfsmReport persists recalibrate and stops future updates
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
  method: "POST",
  body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: "100", net_tx: "100", boot_time: String(bootMs) } }),
}), trafficEnv)).status, 200);
const recalState = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
assert.equal(recalState.status, "recalibrate");
assert.equal(recalState.reason, "counter_reset");
assert.equal(recalState.estimated_used_bytes, 5_650_000_000);

// Subsequent report while recalibrating must not advance usage
assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
  method: "POST",
  body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: "999999", net_tx: "999999", boot_time: String(bootMs) } }),
}), trafficEnv)).status, 200);
assert.equal((await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline.estimated_used_bytes, 5_650_000_000);

// Recalibrating with explicit post-reset counters increments baseline_revision cleanly
const recalibrated = await baselineReq("POST", "/api/cfsm/traffic-baseline", {
  node_id: "cfsm-1",
  used_bytes: 5_950_000_000,
  total_bytes: 100_000_000_000,
  observed_at: new Date(Date.now() - 1000).toISOString(),
  valid_until: validUntil,
  baseline_rx: "167707",
  baseline_tx: "104458",
});
assert.equal(recalibrated.status, 200);
assert.equal((await recalibrated.json()).baseline_revision, 2);

// Delete baseline reverts node cleanly
assert.equal((await baselineReq("DELETE", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).status, 200);
assert.equal((await (await cfsmNodes(trafficEnv)).json()).servers.find(s => s.cfsm_id === "cfsm-1").cfsm_traffic, undefined);

// Concurrent interleaved regression tests (non-sequential async interleaving)
function hookableDb(onQuery) {
  return {
    prepare(sql) {
      let params = [];
      return {
        bind(...args) { params = args; return this; },
        async run() { await onQuery?.("run", sql, params); const r = db.prepare(sql).run(...params); return { meta: { changes: Number(r.changes) } }; },
        async first() { await onQuery?.("first", sql, params); return db.prepare(sql).get(...params); },
        async all() { await onQuery?.("all", sql, params); return { results: db.prepare(sql).all(...params) }; },
      };
    },
  };
}
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

// 1. Concurrent counter reset during baseline activation (between replay and insert) -> 409 + fenced recalibrate
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(min0);
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", min0, min0 * 60000 + 5000, JSON.stringify({ net_rx: rx0.toString(), net_tx: tx0.toString(), boot_time: String(bootMs) }));
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", min1, min1 * 60000 + 5000, JSON.stringify({ net_rx: rx1.toString(), net_tx: tx1.toString(), boot_time: String(bootMs) }));
  const hitInsert = deferred();
  const releaseInsert = deferred();
  const hooked = hookableDb(async (op, sql) => {
    if (op === "run" && sql.includes("INSERT INTO cfsm_traffic_state")) {
      hitInsert.resolve();
      await releaseInsert.promise;
    }
  });
  const actPromise = cfsmTrafficBaseline(new Request("https://probe.test/api/cfsm/traffic-baseline", {
    method: "POST",
    headers: { Authorization: `Bearer ${trafficToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ node_id: "cfsm-1", used_bytes: 5_000_000_000, total_bytes: 100_000_000_000, observed_at: observedAt, valid_until: validUntil }),
  }), { ...trafficEnv, CLIENT_LATENCY_DB: hooked });
  await hitInsert.promise;
  // Interleave a counter-reset report before activation commits
  assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: "50", net_tx: "50", boot_time: String(bootMs) } }),
  }), trafficEnv)).status, 200);
  releaseInsert.resolve();
  const actRes = await actPromise;
  assert.equal(actRes.status, 409);
  assert.equal((await actRes.json()).error, "concurrent_report_during_activation");
  const fenced = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(fenced.status, "recalibrate");
  assert.equal(fenced.reason, "concurrent_activation");
  // Subsequent recovered report must NOT resume accumulation on the fenced baseline
  assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: (rx1 + 9_000_000n).toString(), net_tx: (tx1 + 9_000_000n).toString(), boot_time: String(bootMs) } }),
  }), trafficEnv)).status, 200);
  assert.equal((await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline.status, "recalibrate");
}

// 2. Concurrent missing-counter report during baseline activation -> 409 + fenced recalibrate
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const hitInsert = deferred();
  const releaseInsert = deferred();
  const hooked = hookableDb(async (op, sql) => {
    if (op === "run" && sql.includes("INSERT INTO cfsm_traffic_state")) {
      hitInsert.resolve();
      await releaseInsert.promise;
    }
  });
  const actPromise = cfsmTrafficBaseline(new Request("https://probe.test/api/cfsm/traffic-baseline", {
    method: "POST",
    headers: { Authorization: `Bearer ${trafficToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ node_id: "cfsm-1", used_bytes: 5_000_000_000, total_bytes: 100_000_000_000, observed_at: observedAt, valid_until: validUntil }),
  }), { ...trafficEnv, CLIENT_LATENCY_DB: hooked });
  await hitInsert.promise;
  assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { cpu: "22" } }),
  }), trafficEnv)).status, 200);
  releaseInsert.resolve();
  assert.equal((await actPromise).status, 409);
  assert.equal((await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline.status, "recalibrate");
}

// 3. Same-minute overwrite (reset + recovery in same minute) during activation -> 409 + fenced
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const sameMinNow = Date.now();
  const sameMin = Math.floor(sameMinNow / 60000);
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(sameMin - 2);
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMin, sameMinNow - 5000, JSON.stringify({ net_rx: rx0.toString(), net_tx: tx0.toString(), boot_time: String(bootMs) }));
  const hitInsert = deferred();
  const releaseInsert = deferred();
  const hooked = hookableDb(async (op, sql) => {
    if (op === "run" && sql.includes("INSERT INTO cfsm_traffic_state")) {
      hitInsert.resolve();
      await releaseInsert.promise;
    }
  });
  const actPromise = cfsmTrafficBaseline(new Request("https://probe.test/api/cfsm/traffic-baseline", {
    method: "POST",
    headers: { Authorization: `Bearer ${trafficToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ node_id: "cfsm-1", used_bytes: 5_000_000_000, total_bytes: 100_000_000_000, observed_at: new Date(sameMinNow - 4000).toISOString(), valid_until: validUntil }),
  }), { ...trafficEnv, CLIENT_LATENCY_DB: hooked });
  await hitInsert.promise;
  // Two reports overwrite the exact same minute row in cfsm_samples: reset then higher counters
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMin, sameMinNow - 2000, JSON.stringify({ net_rx: "10", net_tx: "10", boot_time: String(bootMs) }));
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMin, sameMinNow - 1000, JSON.stringify({ net_rx: (rx0 + 1000n).toString(), net_tx: (tx0 + 1000n).toString(), boot_time: String(bootMs) }));
  releaseInsert.resolve();
  const res = await actPromise;
  assert.equal(res.status, 409);
  assert.equal((await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline.status, "recalibrate");
}

// 4. Concurrent counter reset modifies an existing active baseline before CAS update -> 409 preserves reset
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const baseT = Date.now() - 10_000;
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(Math.floor(baseT / 60000) - 2);
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1_000_000, total_bytes: 100_000_000_000,
    observed_at: new Date(baseT).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  const hitUpdate = deferred();
  const releaseUpdate = deferred();
  const hooked = hookableDb(async (op, sql) => {
    if (op === "run" && sql.includes("UPDATE cfsm_traffic_state SET") && sql.includes("WHERE node_id=? AND baseline_revision=?")) {
      hitUpdate.resolve();
      await releaseUpdate.promise;
    }
  });
  const recalPromise = cfsmTrafficBaseline(new Request("https://probe.test/api/cfsm/traffic-baseline", {
    method: "POST",
    headers: { Authorization: `Bearer ${trafficToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      node_id: "cfsm-1", used_bytes: 2_000_000, total_bytes: 100_000_000_000,
      observed_at: new Date(baseT + 1000).toISOString(), valid_until: validUntil,
      baseline_rx: "2000", baseline_tx: "2000", baseline_boot_ms: bootMs,
    }),
  }), { ...trafficEnv, CLIENT_LATENCY_DB: hooked });
  await hitUpdate.promise;
  assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: "500", net_tx: "500", boot_time: String(bootMs) } }),
  }), trafficEnv)).status, 200);
  releaseUpdate.resolve();
  const recalRes = await recalPromise;
  assert.equal(recalRes.status, 409);
  assert.equal((await recalRes.json()).error, "concurrent_traffic_update");
  const preserved = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(preserved.status, "recalibrate");
  assert.equal(preserved.reason, "counter_reset");
}

// 5. Concurrent updateTrafficOnReport CAS race & retry (both commit orderings, zero double-count / loss)
{
  const { updateTrafficOnReport } = await import("../worker/cfsm-traffic.ts");
  // Order A: fast (T+2s, +200) commits first; slow (T+1s, +80) loses CAS, retries, sees T+1s <= T+2s -> noop
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const t0 = Date.now() - 10_000;
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(Math.floor(t0 / 60000) - 2);
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(t0).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  const hitSlowUpdate = deferred();
  const releaseSlowUpdate = deferred();
  let slowPaused = false;
  const slowDb = hookableDb(async (op, sql) => {
    if (!slowPaused && op === "run" && sql.includes("UPDATE cfsm_traffic_state") && sql.includes("baseline_revision = ? AND last_received_ms = ?")) {
      slowPaused = true;
      hitSlowUpdate.resolve();
      await releaseSlowUpdate.promise;
    }
  });
  const slowCall = updateTrafficOnReport(slowDb, "cfsm-1", { net_rx: "1080", net_tx: "1000", boot_time: String(bootMs) }, t0 + 1000);
  await hitSlowUpdate.promise;
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "1200", net_tx: "1000", boot_time: String(bootMs) }, t0 + 2000);
  releaseSlowUpdate.resolve();
  await slowCall;
  let raced = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(raced.status, "recalibrate");
  assert.equal(raced.reason, "out_of_order_unverifiable");
  assert.equal(raced.accumulated_rx, 200);
  assert.equal(raced.estimated_used_bytes, 1200);

  // Order B: slow (T+1s, +80) commits first; fast (T+2s, +200) loses CAS, retries from T+1s, adds remaining +120
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(t0).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  const hitFastUpdate = deferred();
  const releaseFastUpdate = deferred();
  let fastPaused = false;
  const fastDb = hookableDb(async (op, sql) => {
    if (!fastPaused && op === "run" && sql.includes("UPDATE cfsm_traffic_state") && sql.includes("baseline_revision = ? AND last_received_ms = ?")) {
      fastPaused = true;
      hitFastUpdate.resolve();
      await releaseFastUpdate.promise;
    }
  });
  const fastCall = updateTrafficOnReport(fastDb, "cfsm-1", { net_rx: "1200", net_tx: "1000", boot_time: String(bootMs) }, t0 + 2000);
  await hitFastUpdate.promise;
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "1080", net_tx: "1000", boot_time: String(bootMs) }, t0 + 1000);
  releaseFastUpdate.resolve();
  await fastCall;
  raced = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(raced.status, "active");
  assert.equal(raced.accumulated_rx, 200);
  assert.equal(raced.estimated_used_bytes, 1200);
}

// 6. Earlier anomaly report (missing counters / counter reset) completes AFTER a later valid report commits -> preserves recalibrate
{
  const { updateTrafficOnReport } = await import("../worker/cfsm-traffic.ts");
  const t0 = Date.now() - 10_000;
  // 6a: Missing counters on earlier report A loses CAS to later valid report B -> must transition to recalibrate
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(Math.floor(t0 / 60000) - 2);
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(t0).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  const hitMissingCas = deferred();
  const releaseMissingCas = deferred();
  let missingPaused = false;
  const missingDb = hookableDb(async (op, sql) => {
    if (!missingPaused && op === "run" && sql.includes("UPDATE cfsm_traffic_state") && sql.includes("baseline_revision = ? AND last_received_ms = ?")) {
      missingPaused = true;
      hitMissingCas.resolve();
      await releaseMissingCas.promise;
    }
  });
  const missingCall = updateTrafficOnReport(missingDb, "cfsm-1", { cpu: "10" }, t0 + 1000);
  await hitMissingCas.promise;
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "1500", net_tx: "1000", boot_time: String(bootMs) }, t0 + 2000);
  releaseMissingCas.resolve();
  await missingCall;
  const missingState = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(missingState.status, "recalibrate");
  assert.equal(missingState.reason, "missing_counters");

  // 6b: Counter reset on earlier report A (rx=50 < 1000) loses CAS to later report B (rx=1500 > 1000) -> must transition to recalibrate
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(t0).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  const hitResetCas = deferred();
  const releaseResetCas = deferred();
  let resetPaused = false;
  const resetDb = hookableDb(async (op, sql) => {
    if (!resetPaused && op === "run" && sql.includes("UPDATE cfsm_traffic_state") && sql.includes("baseline_revision = ? AND last_received_ms = ?")) {
      resetPaused = true;
      hitResetCas.resolve();
      await releaseResetCas.promise;
    }
  });
  const resetCall = updateTrafficOnReport(resetDb, "cfsm-1", { net_rx: "50", net_tx: "1000", boot_time: String(bootMs) }, t0 + 1000);
  await hitResetCas.promise;
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "1500", net_tx: "1000", boot_time: String(bootMs) }, t0 + 2000);
  releaseResetCas.resolve();
  await resetCall;
  const resetState = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(resetState.status, "recalibrate");
  assert.equal(resetState.reason, "counter_reset");

  // 6c: Even when B finishes completely before A enters updateTrafficOnReport (with prior T0 sample in cfsm_samples) -> detects reset
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const prevMin = Math.floor(t0 / 60000);
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", prevMin, t0, JSON.stringify({ net_rx: "1000", net_tx: "1000", boot_time: String(bootMs) }));
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(t0).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "1500", net_tx: "1000", boot_time: String(bootMs) }, t0 + 70_000);
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "50", net_tx: "1000", boot_time: String(bootMs) }, t0 + 60_000);
  const lateResetState = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(lateResetState.status, "recalibrate");
  assert.equal(lateResetState.reason, "counter_reset");
}

// 7. Report sees initialTrafficRow=null, pauses before inserting sample while baseline activates -> re-reads & catches reset
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const baseNow2 = Date.now();
  const baseMin2 = Math.floor(baseNow2 / 60000);
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(baseMin2 - 2);
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", baseMin2 - 1, baseNow2 - 60_000, JSON.stringify({ net_rx: "1000", net_tx: "1000", boot_time: String(bootMs) }));
  const hitSampleInsert = deferred();
  const releaseSampleInsert = deferred();
  let pausedSampleInsert = false;
  const reportHooked = hookableDb(async (op, sql) => {
    if (!pausedSampleInsert && op === "run" && sql.includes("INSERT INTO cfsm_samples")) {
      pausedSampleInsert = true;
      hitSampleInsert.resolve();
      await releaseSampleInsert.promise;
    }
  });
  const resetReportPromise = cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: "50", net_tx: "50", boot_time: String(bootMs) } }),
  }), { ...trafficEnv, CLIENT_LATENCY_DB: reportHooked });
  await hitSampleInsert.promise;
  // Concurrent baseline activation completes cleanly before the paused report resumes
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(baseNow2 - 60_000).toISOString(), valid_until: validUntil,
  })).status, 200);
  releaseSampleInsert.resolve();
  assert.equal((await resetReportPromise).status, 200);
  const afterPauseState = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(afterPauseState.status, "recalibrate");
  assert.equal(afterPauseState.reason, "counter_reset");
}

// 8. Same-minute overwrite leaves no surviving prior sample in [baseline_at, now) -> falls back to baseline_rx/tx
{
  const { updateTrafficOnReport } = await import("../worker/cfsm-traffic.ts");
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const sameBaseMs = Date.now() - 10_000;
  const sameMinute = Math.floor(sameBaseMs / 60000);
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(sameMinute - 2);
  // Pre-baseline sample in sameMinute - 1 (must be skipped because received_ms < baseline_at_ms)
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMinute - 1, sameBaseMs - 60_000, JSON.stringify({ net_rx: "500", net_tx: "500", boot_time: String(bootMs) }));
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(sameBaseMs).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  // Report B finishes first in the SAME minute with rx=1500, overwriting cfsm_samples(sameMinute)
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMinute, sameBaseMs + 2000, JSON.stringify({ net_rx: "1500", net_tx: "1000", boot_time: String(bootMs) }));
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "1500", net_tx: "1000", boot_time: String(bootMs) }, sameBaseMs + 2000);
  // Report A (sameMinute, t+1000, reset rx=50) arrives late with no surviving prior sample in [baseline_at, now)
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "50", net_tx: "1000", boot_time: String(bootMs) }, sameBaseMs + 1000);
  const sameMinFallback = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(sameMinFallback.status, "recalibrate");
  assert.equal(sameMinFallback.reason, "counter_reset");
}

// 9. Report caches an initially inactive (recalibrate) row, pauses before inserting sample while replacement activates -> re-reads & catches reset
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const baseNow3 = Date.now();
  const baseMin3 = Math.floor(baseNow3 / 60000);
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(baseMin3 - 2);
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", baseMin3 - 1, baseNow3 - 60_000, JSON.stringify({ net_rx: "1000", net_tx: "1000", boot_time: String(bootMs) }));
  // Seed an existing baseline and force it into 'recalibrate'
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(baseNow3 - 60_000).toISOString(), valid_until: validUntil,
  })).status, 200);
  db.prepare("UPDATE cfsm_traffic_state SET status = 'recalibrate', reason = 'counter_reset' WHERE node_id = 'cfsm-1'").run();

  const hitSampleInsert = deferred();
  const releaseSampleInsert = deferred();
  let pausedSampleInsert = false;
  const reportHooked = hookableDb(async (op, sql) => {
    if (!pausedSampleInsert && op === "run" && sql.includes("INSERT INTO cfsm_samples")) {
      pausedSampleInsert = true;
      hitSampleInsert.resolve();
      await releaseSampleInsert.promise;
    }
  });
  const resetReportPromise = cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { net_rx: "50", net_tx: "50", boot_time: String(bootMs) } }),
  }), { ...trafficEnv, CLIENT_LATENCY_DB: reportHooked });
  await hitSampleInsert.promise;
  // Concurrent POST installs active replacement baseline while report holds cached recalibrate initialRow
  const replaced = await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 2000, total_bytes: 100_000_000_000,
    observed_at: new Date(baseNow3 - 60_000).toISOString(), valid_until: validUntil,
  });
  assert.equal(replaced.status, 200);
  assert.equal((await replaced.json()).baseline_revision, 2);
  releaseSampleInsert.resolve();
  assert.equal((await resetReportPromise).status, 200);
  const postReplace = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(postReplace.baseline_revision, 2);
  assert.equal(postReplace.status, "recalibrate");
  assert.equal(postReplace.reason, "counter_reset");
}

// 10. Same-minute intermediate peak reset (1000 -> 10000 -> 5000 late -> 11000 overwrote 10000) fails closed
{
  const { updateTrafficOnReport } = await import("../worker/cfsm-traffic.ts");
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  const t0 = Date.now() - 10_000;
  const sameMin = Math.floor(t0 / 60000);
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1' AND minute >= ?").run(sameMin - 2);
  assert.equal((await baselineReq("POST", "/api/cfsm/traffic-baseline", {
    node_id: "cfsm-1", used_bytes: 1000, total_bytes: 100_000_000_000,
    observed_at: new Date(t0).toISOString(), valid_until: validUntil,
    baseline_rx: "1000", baseline_tx: "1000", baseline_boot_ms: bootMs,
  })).status, 200);
  // Intermediate report reaches 10000 in sameMin
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMin, t0 + 1000, JSON.stringify({ net_rx: "10000", net_tx: "1000", boot_time: String(bootMs) }));
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "10000", net_tx: "1000", boot_time: String(bootMs) }, t0 + 1000);
  // Later report reaches 11000 in sameMin, overwriting 10000 sample in cfsm_samples
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", sameMin, t0 + 3000, JSON.stringify({ net_rx: "11000", net_tx: "1000", boot_time: String(bootMs) }));
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "11000", net_tx: "1000", boot_time: String(bootMs) }, t0 + 3000);
  // Earlier in-flight report A (t+2000, post-reset RX=5000) arrives late; 1000 < 5000 < 11000, must fail closed
  await updateTrafficOnReport(d1, "cfsm-1", { net_rx: "5000", net_tx: "1000", boot_time: String(bootMs) }, t0 + 2000);
  const failedClosed = (await (await baselineReq("GET", "/api/cfsm/traffic-baseline?node_id=cfsm-1")).json()).baseline;
  assert.equal(failedClosed.status, "recalibrate");
  assert.equal(failedClosed.reason, "out_of_order_unverifiable");
}

// 11. Rolling cfsm_ping_summary: cold-start fallback, consecutive minute, same-minute overwrite, multi-minute gap, >=60m gap, ipv6_nodes boundary, out-of-order protection, corrupted fallback, CAS retry
{
  db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id='cfsm-1'").run();
  db.prepare("DELETE FROM cfsm_samples WHERE node_id='cfsm-1'").run();
  db.prepare("DELETE FROM cfsm_ping_summary WHERE node_id='cfsm-1'").run();

  const baseMin = Math.floor(Date.now() / 60000);
  const t0 = baseMin * 60000 + 10_000;
  // Seed historical samples at baseMin-3 and baseMin-1 (leaving baseMin-2 missing) with no summary row
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", baseMin - 3, t0 - 180_000, JSON.stringify({ ping_ct: "10", loss_ct: "0" }));
  db.prepare("INSERT INTO cfsm_samples VALUES (?,?,?,?)").run("cfsm-1", baseMin - 1, t0 - 60_000, JSON.stringify({ ping_ct: "20", loss_ct: "5" }));

  const queries = [];
  const trackedDb = hookableDb(async (op, sql) => { queries.push({ op, sql }); });
  const trackedEnv = { ...env, CLIENT_LATENCY_DB: trackedDb };
  const trackedV6Env = { ...env, CLIENT_LATENCY_DB: trackedDb, CFSM_NODES: JSON.stringify(nodes.map(n => n.id === "cfsm-1" ? { ...n, ipv6_nodes: true } : n)) };
  const originalNow = Date.now;
  let fakeNow = t0;
  Date.now = () => fakeNow;
  try {
    const postTracked = (metrics, targetEnv = trackedEnv) => cfsmReport(new Request("https://example.test/api/cfsm/report", {
      method: "POST",
      body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics }),
    }), targetEnv);

    // 11a. Cold start (no cfsm_ping_summary row): falls back to cfsm_samples once and seeds 60-minute summary
    assert.equal((await postTracked({ ping_ct: "30", loss_ct: "1" })).status, 200);
    assert.equal(queries.some(q => q.sql.includes("FROM cfsm_samples")), true);
    let row = db.prepare("SELECT received_ms, summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get();
    assert.equal(row.received_ms, t0);
    let parsed = JSON.parse(row.summary);
    assert.equal(parsed.length, 6);
    assert.equal(parsed[0].length, 60);
    assert.deepEqual(parsed[0][56], [10, 0]);
    assert.deepEqual(parsed[0][57], [-1, -1]);
    assert.deepEqual(parsed[0][58], [20, 5]);
    assert.deepEqual(parsed[0][59], [30, 1]);

    // 11b. Consecutive minute (delta = 1): reads 1 row from cfsm_ping_summary, 0 rows from cfsm_samples
    queries.length = 0;
    fakeNow = t0 + 60_000;
    assert.equal((await postTracked({ ping_ct: "40", loss_ct: "2" })).status, 200);
    assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_samples")).length, 0);
    assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_ping_summary")).length, 1);
    parsed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
    assert.deepEqual(parsed[0][55], [10, 0]);
    assert.deepEqual(parsed[0][56], [-1, -1]);
    assert.deepEqual(parsed[0][57], [20, 5]);
    assert.deepEqual(parsed[0][58], [30, 1]);
    assert.deepEqual(parsed[0][59], [40, 2]);

    // 11c. Same-minute overwrite (delta = 0): updates last bucket in place without shifting
    queries.length = 0;
    fakeNow = t0 + 75_000;
    assert.equal((await postTracked({ ping_ct: "45", loss_ct: "3" })).status, 200);
    assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_samples")).length, 0);
    row = db.prepare("SELECT received_ms, summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get();
    assert.equal(row.received_ms, t0 + 75_000);
    parsed = JSON.parse(row.summary);
    assert.deepEqual(parsed[0][58], [30, 1]);
    assert.deepEqual(parsed[0][59], [45, 3]);
    const nodesAfterSameMin = await (await cfsmNodes(trackedEnv)).json();
    assert.deepEqual(nodesAfterSameMin.servers.find(s => s.cfsm_id === "cfsm-1").ping_summary[0][59], [45, 3]);

    // 11d. Multi-minute gap (delta = 4, 3 missed minutes): shifts left by 4 and fills gaps with [-1, -1]
    queries.length = 0;
    fakeNow = t0 + 5 * 60_000;
    assert.equal((await postTracked({ ping_ct: "50", loss_ct: "0" })).status, 200);
    assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_samples")).length, 0);
    parsed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
    assert.equal(parsed[0].length, 60);
    assert.deepEqual(parsed[0][54], [30, 1]);
    assert.deepEqual(parsed[0][55], [45, 3]);
    assert.deepEqual(parsed[0][56], [-1, -1]);
    assert.deepEqual(parsed[0][57], [-1, -1]);
    assert.deepEqual(parsed[0][58], [-1, -1]);
    assert.deepEqual(parsed[0][59], [50, 0]);

    // 11e. >= 60-minute gap (delta = 60 and delta = 90): fills 59 prior slots with [-1, -1] without querying cfsm_samples
    for (const gapMinutes of [60, 90]) {
      queries.length = 0;
      fakeNow += gapMinutes * 60_000;
      assert.equal((await postTracked({ ping_ct: String(gapMinutes), loss_ct: "4" })).status, 200);
      assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_samples")).length, 0);
      parsed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
      assert.equal(parsed[0].length, 60);
      assert.equal(parsed[0].slice(0, 59).every(([r, l]) => r === -1 && l === -1), true);
      assert.deepEqual(parsed[0][59], [gapMinutes, 4]);
    }

    // 11f. ipv6_nodes switch boundary: Off -> On -> Off -> same-minute On
    queries.length = 0;
    fakeNow += 60_000;
    assert.equal((await postTracked({ ping_ct: "11", loss_ct: "0", ping_node_1: "18", loss_node_1: "2" }, trackedV6Env)).status, 200);
    assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_samples")).length, 0);
    parsed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
    assert.equal(parsed[3].slice(0, 59).every(([r, l]) => r === -1 && l === -1), true);
    assert.deepEqual(parsed[3][59], [18, 2]);

    fakeNow += 60_000;
    assert.equal((await postTracked({ ping_ct: "12", loss_ct: "0", ping_node_1: "99", loss_node_1: "5" }, trackedEnv)).status, 200);
    parsed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
    assert.deepEqual(parsed[3][58], [18, 2]);
    assert.deepEqual(parsed[3][59], [-1, -1]);

    // Same-minute toggle On overwrites bucket 59 with IPv6 sample while preserving bucket 58
    fakeNow += 5_000;
    assert.equal((await postTracked({ ping_ct: "12", loss_ct: "0", ping_node_1: "22", loss_node_1: "1" }, trackedV6Env)).status, 200);
    parsed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
    assert.deepEqual(parsed[3][58], [18, 2]);
    assert.deepEqual(parsed[3][59], [22, 1]);

    // 11g. Out-of-order old report protection (same minute older & earlier minute older)
    const latestMs = fakeNow;
    const latestSummary = db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary;
    for (const staleOffset of [1_000, 120_000]) {
      queries.length = 0;
      fakeNow = latestMs - staleOffset;
      assert.equal((await postTracked({ ping_ct: "999", loss_ct: "99" })).status, 200);
      assert.equal(queries.filter(q => q.sql.includes("FROM cfsm_samples")).length, 0);
      const afterStale = db.prepare("SELECT received_ms, summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get();
      assert.equal(afterStale.received_ms, latestMs);
      assert.equal(afterStale.summary, latestSummary);
    }

    // 11h. Corrupted summary data triggers fallback to cfsm_samples and heals the summary row
    fakeNow = latestMs;
    const prevMinuteSamples = Math.floor(latestMs / 60000);
    for (const badSummary of ["{bad-json", "[]", JSON.stringify(Array.from({ length: 6 }, () => [[10, 101]])), JSON.stringify(Array.from({ length: 6 }, () => Array.from({ length: 60 }, () => [-5, 0])))]) {
      db.prepare("UPDATE cfsm_ping_summary SET summary = ? WHERE node_id = 'cfsm-1'").run(badSummary);
      queries.length = 0;
      fakeNow += 60_000;
      assert.equal((await postTracked({ ping_ct: "77", loss_ct: "0" })).status, 200);
      assert.equal(queries.some(q => q.sql.includes("FROM cfsm_samples")), true);
      const healed = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
      assert.equal(healed.length, 6);
      assert.equal(healed[0].length, 60);
      assert.deepEqual(healed[0][59], [77, 0]);
      // Prior sample written at prevMinuteSamples is recovered from cfsm_samples
      assert.equal(db.prepare("SELECT minute FROM cfsm_samples WHERE node_id='cfsm-1' AND minute=?").get(prevMinuteSamples).minute, prevMinuteSamples);
    }

    // 11i. Concurrent CAS retry on cfsm_ping_summary preserves both minute reports
    const baseRaceMs = fakeNow;
    const hitSummaryUpdate = deferred();
    const releaseSummaryUpdate = deferred();
    let pausedSummary = false;
    const raceDb = hookableDb(async (op, sql) => {
      if (!pausedSummary && op === "run" && sql.includes("UPDATE cfsm_ping_summary SET received_ms")) {
        pausedSummary = true;
        hitSummaryUpdate.resolve();
        await releaseSummaryUpdate.promise;
      }
    });
    fakeNow = baseRaceMs + 120_000;
    const laterReportPromise = cfsmReport(new Request("https://example.test/api/cfsm/report", {
      method: "POST",
      body: JSON.stringify({ id: "cfsm-1", secret: "secret-one", metrics: { ping_ct: "88", loss_ct: "0" } }),
    }), { ...env, CLIENT_LATENCY_DB: raceDb });
    await hitSummaryUpdate.promise;
    fakeNow = baseRaceMs + 60_000;
    assert.equal((await postTracked({ ping_ct: "66", loss_ct: "1" })).status, 200);
    releaseSummaryUpdate.resolve();
    assert.equal((await laterReportPromise).status, 200);
    const raceSummary = JSON.parse(db.prepare("SELECT summary FROM cfsm_ping_summary WHERE node_id='cfsm-1'").get().summary);
    assert.deepEqual(raceSummary[0][58], [66, 1]);
    assert.deepEqual(raceSummary[0][59], [88, 0]);
  } finally {
    Date.now = originalNow;
  }
}

// Retired cfsm-2 (TAIPEI101-US) is ignored even when still present in CFSM_NODES.
{
  const retiredNodes = [
    { id: "cfsm-1", name: "COGENT-US", secret: "secret-one" },
    { id: "cfsm-2", name: "TAIPEI101-US", secret: "secret-taipei" },
  ];
  const retiredEnv = { CLIENT_LATENCY_DB: d1, CFSM_NODES: JSON.stringify(retiredNodes), CFSM_TRAFFIC_TOKEN: "traffic-token" };
  const sampleMinute = Math.floor(Date.now() / 60000);
  db.prepare("INSERT OR REPLACE INTO cfsm_samples (node_id, minute, received_ms, metrics) VALUES (?,?,?,?)").run("cfsm-2", sampleMinute, sampleMinute * 60000, JSON.stringify({ cpu: "19.9" }));
  const retiredReport = await cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-2", secret: "secret-taipei", metrics: { cpu: "25.0" } }),
  }), retiredEnv);
  assert.equal(retiredReport.status, 401);
  assert.equal(JSON.parse(db.prepare("SELECT metrics FROM cfsm_samples WHERE node_id='cfsm-2' AND minute=?").get(sampleMinute).metrics).cpu, "19.9");
  const listJson = await (await cfsmNodes(retiredEnv)).json();
  assert.deepEqual(listJson.servers.map(server => server.cfsm_id), ["cfsm-1"]);
  const widgetList = await cfsmServerList(retiredEnv);
  assert.deepEqual(widgetList.servers.map(server => server.cfsm_id), ["cfsm-1"]);
  assert.equal((await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-2&range=1h"), retiredEnv)).status, 404);
  assert.equal((await cfsmTrafficBaseline(new Request("https://example.test/api/cfsm/traffic-baseline?node_id=cfsm-2", {
    headers: { Authorization: "Bearer traffic-token" },
  }), retiredEnv)).status, 404);
  const onlyRetiredEnv = { CLIENT_LATENCY_DB: d1, CFSM_NODES: JSON.stringify([retiredNodes[1]]) };
  assert.deepEqual(await (await cfsmNodes(onlyRetiredEnv)).json(), { servers: [] });
  assert.equal((await cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST",
    body: JSON.stringify({ id: "cfsm-2", secret: "secret-taipei", metrics: { cpu: "1" } }),
  }), onlyRetiredEnv)).status, 503);
}

// Monthly rollover through the authenticated report and public node-list paths.
{
  const { monthlyTrafficPeriod } = await import("../worker/cfsm-traffic.ts");
  const firstReset = "2026-12-31T10:47:58+08:00";
  const start = Date.parse(firstReset);
  assert.equal(monthlyTrafficPeriod(firstReset, start - 1), undefined);
  assert.equal(monthlyTrafficPeriod("2026-12-31T10:47:58", start), undefined);
  for (const february of ["2027-02-28", "2028-02-29"]) {
    const reset = Date.parse(february + "T10:47:58+08:00");
    assert.equal(monthlyTrafficPeriod(firstReset, reset - 1).end, reset);
    assert.deepEqual(monthlyTrafficPeriod(firstReset, reset), {
      start: reset,
      end: Date.parse(february.slice(0, 4) + "-03-31T10:47:58+08:00"),
    });
  }

  const node = { id: "monthly-test", name: "COGENT-US", secret: "monthly-test-secret" };
  const monthlyEnv = {
    CLIENT_LATENCY_DB: d1,
    CFSM_NODES: JSON.stringify([node]),
    COGENT_US_TRAFFIC_RESET_AT: firstReset,
  };
  db.prepare(`INSERT INTO cfsm_traffic_state VALUES
    (?, 1, 2240000000, 100000000000, 1000, ?, ?, '5', '9', 'expired', 'period_ended',
     ?, NULL, '99', '100', 94, 91, ?)`).run(node.id, start - 100000, start - 5000, start - 6000, start - 5000);
  const report = metrics => cfsmReport(new Request("https://example.test/api/cfsm/report", {
    method: "POST", body: JSON.stringify({ id: node.id, secret: node.secret, metrics }),
  }), monthlyEnv);
  const current = () => db.prepare("SELECT * FROM cfsm_traffic_state WHERE node_id=?").get(node.id);
  const originalNow = Date.now;
  try {
    Date.now = () => start - 1;
    await report({ net_rx: 100, net_tx: 110 });
    assert.equal(current().status, "expired");
    Date.now = () => start;
    await report({ net_rx: 101 });
    assert.equal(current().baseline_revision, 1);
    await Promise.all([report({ net_rx: 101, net_tx: 120 }), report({ net_rx: 101, net_tx: 120 })]);
    assert.equal(current().baseline_revision, 2);
    assert.equal(current().baseline_used_bytes, 0);
    Date.now = () => start + 60000;
    await report({ net_rx: 111, net_tx: 140 });
    const [server] = (await (await cfsmNodes(monthlyEnv)).json()).servers;
    assert.equal(server.cfsm_traffic_reset_day, 31);
    assert.equal(server.cfsm_traffic_reset_time, "10:47:58");
    assert.equal(server.cfsm_traffic.status, "active");
    assert.equal(server.cfsm_traffic.estimated_used_bytes, 30);
    assert.equal(server.cfsm_traffic.total_bytes, 100000000000);
    assert.equal(server.cfsm_traffic.valid_until, "2027-01-31T02:47:58.000Z");
    Date.now = () => Date.parse(server.cfsm_traffic.valid_until);
    await report({ net_rx: 1, net_tx: 2 });
    assert.equal(current().baseline_revision, 3);
    assert.equal(current().accumulated_rx, 0);
    assert.equal(current().valid_until_ms, Date.parse("2027-02-28T02:47:58Z"));
  } finally {
    Date.now = originalNow;
  }
}

db.close();
console.log("PASS cfsm migration, protocol, authentication and history");

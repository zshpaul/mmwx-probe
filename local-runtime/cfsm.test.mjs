import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { cfsmReport, cfsmNodes, cfsmHistory } from "../worker/cfsm.ts";
import worker from "../worker/index.ts";
import { resolve } from "node:path";
const db = new DatabaseSync(":memory:");
for (const path of ["0001_client_latency.sql", "0002_client_quota.sql", "0003_client_rate.sql", "0004_client_latency_sequence.sql"]) db.exec(readFileSync(resolve("migrations", path), "utf8"));
db.prepare("INSERT INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,status,segment) VALUES ('old','1','g','G','t',1,'t','ok','s')").run();
const before = db.prepare("SELECT * FROM client_latency").get();
db.exec(readFileSync(resolve("migrations/0005_cfsm_samples.sql"), "utf8"));
assert.deepEqual(db.prepare("SELECT * FROM client_latency").get(), before);
const d1 = { prepare(sql) { let params = []; return { bind(...args) { params = args; return this; }, async run() { db.prepare(sql).run(...params); }, async first() { return db.prepare(sql).get(...params); }, async all() { return { results: db.prepare(sql).all(...params) }; } }; } };
const nodes = [
  { id: "cfsm-3", name: "Third", secret: "secret-three" },
  { id: "cfsm-1", name: "First", secret: "secret-one" },
  { id: "cfsm-2", name: "Second", secret: "secret-two" },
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
assert.equal((await send("cfsm-2", "secret-two", {cpu:"21"})).status, 200);
assert.equal((await send("cfsm-3", "secret-three", {cpu:"33"})).status, 200);
const data = await (await cfsmNodes(env)).json();
assert.deepEqual(data.servers.map(server => [server.cfsm_id, server.name]), [["cfsm-3","Third"],["cfsm-1","First"],["cfsm-2","Second"]]);
assert.equal(data.servers[1].mem_total, 1024 ** 3);
assert.deepEqual(data.servers[1].ping.map(x => [x.current_ms,x.loss_pct]), [[-1,-1],[-1,100],[32,16]]);
assert.ok(!JSON.stringify(data).includes("secret-"));
assert.equal(db.prepare("SELECT count(*) AS n FROM cfsm_samples").get().n, 3);
assert.ok(!db.prepare("SELECT metrics FROM cfsm_samples LIMIT 1").get().metrics.includes("secret"));
const hist = await (await cfsmHistory(new Request("https://example.test/api/cfsm/history?id=cfsm-1&range=1h"),env)).json();
assert.equal(hist.samples.length, 1);
for (const [id, cpu] of [["cfsm-1",12.3],["cfsm-2",21],["cfsm-3",33]]) {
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
assert.deepEqual((await (await cfsmNodes(reorder)).json()).servers.map(server => server.cfsm_id), ["cfsm-2","cfsm-1","cfsm-3"]);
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
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("retention-test", Math.floor(expired / 60000), expired, "{}");
  db.prepare("INSERT OR REPLACE INTO cfsm_samples VALUES (?,?,?,?)").run("retention-test", Math.floor(Date.now() / 60000), Date.now(), "{}");
  await worker.scheduled({}, { CLIENT_LATENCY_DB: d1, CFSM_NODES: registry });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cfsm_samples WHERE node_id='retention-test'").get().n, 1);
}
const legacyDb = new DatabaseSync(":memory:");
legacyDb.exec(readFileSync(resolve("migrations/0001_client_latency.sql"), "utf8"));
const legacyD1 = { prepare(sql) { let params = []; return { bind(...values) { params = values; return this; }, async run() { legacyDb.prepare(sql).run(...params); }, async first() { return legacyDb.prepare(sql).get(...params); } }; } };
await worker.scheduled({}, { CLIENT_LATENCY_DB: legacyD1 });
legacyDb.close();
db.close();
console.log("PASS cfsm migration, protocol, authentication and history");

import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const directory = mkdtempSync(join(tmpdir(), "widget-test-"));
try {
  const widgetBundle = join(directory, "widget.mjs");
  buildSync({
    entryPoints: ["worker/widget.ts"],
    outfile: widgetBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
  const { widgetSummary, buildWidgetSummary } = await import(pathToFileURL(widgetBundle).href);

  const workerBundle = join(directory, "index.mjs");
  buildSync({
    entryPoints: ["worker/index.ts"],
    outfile: workerBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
  const worker = (await import(pathToFileURL(workerBundle).href)).default;

  const token = "widget-secret-token";
  const baseEnv = {
    MMWX_ORIGIN: "https://panel.example.com",
    PROBE_TOKEN: "upstream-probe-secret",
    WIDGET_TOKEN: token,
  };

  // Auth, method, and configuration checks
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary", { method: "POST" }), baseEnv)).status, 405);
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary"), { ...baseEnv, WIDGET_TOKEN: "" })).status, 503);
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary"), baseEnv)).status, 401);
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary", { headers: { Authorization: "Bearer wrong" } }), baseEnv)).status, 401);
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary", { headers: { Authorization: `Bearer ${token}` } }), { WIDGET_TOKEN: token })).status, 503);
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary", { headers: { Authorization: `Bearer ${token}` } }), { ...baseEnv, MMWX_ORIGIN: "http://panel.example.com" })).status, 503);

  // Upstream failure without CFSM/D1 returns 502
  const failingFetch = async () => new Response("error", { status: 502 });
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary", { headers: { Authorization: `Bearer ${token}` } }), baseEnv, failingFetch)).status, 502);

  // Upstream + CFSM + Client groups combined summary (all 3 web sources)
  const db = new DatabaseSync(":memory:");
  for (const file of [
    "0001_client_latency.sql",
    "0002_client_quota.sql",
    "0003_client_rate.sql",
    "0005_cfsm_samples.sql",
    "0006_cfsm_ping_summary.sql",
    "0007_cfsm_traffic.sql",
  ]) {
    db.exec(readFileSync(resolve("migrations", file), "utf8"));
  }
  const d1 = {
    prepare(sql) {
      let params = [];
      return {
        bind(...args) { params = args; return this; },
        async run() {
          const r = db.prepare(sql).run(...params);
          return { meta: { changes: Number(r.changes) } };
        },
        async first() {
          return db.prepare(sql).get(...params);
        },
        async all() {
          return { results: db.prepare(sql).all(...params) };
        },
      };
    },
  };

  const now = Date.now();
  const minute = Math.floor(now / 60000);
  db.prepare("INSERT INTO cfsm_samples (node_id, minute, received_ms, metrics) VALUES (?, ?, ?, ?)").run(
    "cfsm-jp",
    minute,
    now - 10_000,
    JSON.stringify({
      cpu: "42.5",
      ram_used: "2048",
      ram_total: "4096",
      net_in_speed: 3_000_000,
      net_out_speed: 1_500_000,
      ping_ct: 45,
      loss_ct: 0,
      ping_cu: 65,
      loss_cu: 2,
      ping_cm: 999,
      loss_cm: 100,
    }),
  );

  const bwhId = "8a0929c0a3e3ad68ff8be667470b45ca";
  const dmitClientId = "f2f12d63d35852638ee68073d60e2028";
  db.prepare(
    "INSERT INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,node,status,delay_ms,segment) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run("w1", "s1", bwhId, "BWH-US", new Date(now - 20_000).toISOString(), now - 20_000, new Date(now).toISOString(), null, "ok", 180, "seg1");
  db.prepare(
    "INSERT INTO client_latency (writer_id,id,group_id,group_alias,measured_at,measured_ms,observed_at,node,status,delay_ms,segment) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
  ).run("w1", "s2", bwhId, "BWH-US", new Date(now - 10_000).toISOString(), now - 10_000, new Date(now).toISOString(), null, "failed", null, "seg1");
  db.prepare(
    "INSERT INTO client_quota (group_id,revision,updated_at,upload_bytes,download_bytes,total_bytes,expires_at) VALUES (?,?,?,?,?,?,?)",
  ).run(bwhId, 1, new Date(now).toISOString(), 100_000_000, 300_000_000, 1_000_000_000, null);
  db.prepare(
    "INSERT INTO client_quota (group_id,revision,updated_at,upload_bytes,download_bytes,total_bytes,expires_at) VALUES (?,?,?,?,?,?,?)",
  ).run(dmitClientId, 1, new Date(now).toISOString(), 100_000_000, 100_000_000, 1_000_000_000, null);
  db.prepare(
    "INSERT INTO client_rate (group_id,observed_at,received_ms,status,upload_bps,download_bps) VALUES (?,?,?,?,?,?)",
  ).run(bwhId, new Date(now - 5_000).toISOString(), now - 5_000, "ok", 1000, 2000);
  db.prepare(
    "INSERT INTO client_rate (group_id,observed_at,received_ms,status,upload_bps,download_bps) VALUES (?,?,?,?,?,?)",
  ).run(dmitClientId, new Date(now - 5_000).toISOString(), now - 5_000, "ok", 500, 600);

  const gib = 1024 ** 3;
  const mockUpstreamPayload = {
    enabled: true,
    title: "Ignored",
    servers: [
      {
        name: "🇭🇰 香港 · 01",
        online: true,
        traffic_used: 120 * gib,
        traffic_limit: 1000 * gib,
        download_speed: 2_000_000,
        upload_speed: 500_000,
        ping: [
          { key: "ct", current_ms: 40, loss_pct: 0 },
          { key: "cu", current_ms: 60, loss_pct: 2.0 },
        ],
      },
      {
        name: "Offline Node",
        region_country: "US",
        online: false,
        traffic_used: 50 * gib,
        traffic_limit: 500 * gib,
        download_speed: 9_999_999,
        upload_speed: 9_999_999,
        ping: [{ key: "ct", current_ms: 120, loss_pct: 0 }],
      },
    ],
  };

  let forwardedHeaders;
  const okFetch = async (req) => {
    forwardedHeaders = req.headers;
    return Response.json(mockUpstreamPayload);
  };

  const fullEnv = {
    ...baseEnv,
    CLIENT_LATENCY_DB: d1,
    CFSM_NODES: JSON.stringify([
      {
        id: "cfsm-jp",
        name: "Tokyo CFSM",
        secret: "cfsm-secret-do-not-leak",
        metadata: {
          region_country: "JP",
          cfsm_traffic_snapshot: {
            used: 25,
            total: 100,
            unit: "GB",
            reported_at: new Date(now - 60_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
            valid_until: new Date(now + 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
          },
        },
      },
    ]),
  };

  const res = await widgetSummary(
    new Request("https://probe.example/api/widget/v1/summary", {
      headers: { Authorization: `Bearer ${token}` },
    }),
    fullEnv,
    okFetch,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(forwardedHeaders.get("X-MMwx-Probe-Token"), "upstream-probe-secret");
  assert.equal(forwardedHeaders.get("X-Forwarded-Host"), "probe.example");
  assert.equal(forwardedHeaders.get("Origin"), "https://probe.example");
  assert.equal(forwardedHeaders.get("Referer"), "https://probe.example/");
  assert.ok(forwardedHeaders.get("User-Agent"), "Upstream fetch must include User-Agent");
  assert.equal(forwardedHeaders.get("Accept"), "application/json");

  const body = await res.json();
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes("upstream-probe-secret"));
  assert.ok(!serialized.includes("cfsm-secret-do-not-leak"));
  assert.equal(body.version, 1);
  assert.equal(body.enabled, true);
  assert.equal(typeof body.updated_at, "string");
  assert.equal(typeof body.updated_ms, "number");
  // Online count covers all 4 active nodes (2 servers + 2 client groups); total 5 (incl. 1 offline server)
  assert.deepEqual(body.summary, {
    online_count: 4,
    total_count: 5,
    download_bps: 5_000_000,
    upload_bps: 2_000_000,
  });

  assert.equal(body.nodes.length, 5);
  assert.deepEqual(body.nodes[0], {
    id: "0",
    kind: "server",
    name: "香港 · 01",
    online: true,
    country_code: "HK",
    flag_emoji: "🇭🇰",
    traffic_used_bytes: 120 * gib,
    traffic_total_bytes: 1000 * gib,
    traffic_unit_base: 1024,
    traffic_pct: 12,
    latency_ms: 50,
    loss_pct: 1,
  });
  assert.equal("cpu_pct" in body.nodes[0], false);
  assert.equal("mem_pct" in body.nodes[0], false);

  // Offline server ignores stale ping but keeps traffic
  assert.deepEqual(body.nodes[1], {
    id: "1",
    kind: "server",
    name: "Offline Node",
    online: false,
    country_code: "US",
    flag_emoji: "🇺🇸",
    traffic_used_bytes: 50 * gib,
    traffic_total_bytes: 500 * gib,
    traffic_unit_base: 1024,
    traffic_pct: 10,
    latency_ms: null,
    loss_pct: null,
  });

  // CFSM node reads snapshot traffic (decimal 1000 base) and excludes 100% loss series from RTT
  assert.deepEqual(body.nodes[2], {
    id: "cfsm-jp",
    kind: "cfsm",
    name: "Tokyo CFSM",
    online: true,
    country_code: "JP",
    flag_emoji: "🇯🇵",
    traffic_used_bytes: 25_000_000_000,
    traffic_total_bytes: 100_000_000_000,
    traffic_unit_base: 1000,
    traffic_pct: 25,
    latency_ms: 55,
    loss_pct: 34,
  });

  // Client groups: BWH-US and DMIT-US (DMIT-US applies 2x quota multiplier matching App.tsx)
  const bwhNode = body.nodes.find((n) => n.name === "BWH-US");
  assert.ok(bwhNode);
  assert.equal(bwhNode.kind, "client");
  assert.equal(bwhNode.online, true);
  assert.equal(bwhNode.country_code, "US");
  assert.equal(bwhNode.flag_emoji, "🇺🇸");
  assert.equal(bwhNode.traffic_used_bytes, 400_000_000);
  assert.equal(bwhNode.traffic_total_bytes, 1_000_000_000);
  assert.equal(bwhNode.traffic_pct, 40);
  assert.equal(bwhNode.loss_pct, 50);

  const dmitClientNode = body.nodes.find((n) => n.id === `client:${dmitClientId}`);
  assert.ok(dmitClientNode);
  assert.equal(dmitClientNode.name, "DMIT-US");
  assert.equal(dmitClientNode.traffic_used_bytes, 400_000_000);
  assert.equal(dmitClientNode.traffic_total_bytes, 2_000_000_000);
  assert.equal(dmitClientNode.traffic_pct, 20);

  // Fallback to latest bucket when current_ms is absent
  const bucketSummary = buildWidgetSummary([
    {
      name: "SG Node",
      region: "sg",
      online: true,
      ping: [{ key: "ct", buckets: [{ ms: -1, loss: 100 }, { ms: 72, loss: 1.5 }] }],
    },
  ], 1700000000000);
  assert.equal(bucketSummary.nodes[0].country_code, "SG");
  assert.equal(bucketSummary.nodes[0].flag_emoji, "🇸🇬");
  assert.equal(bucketSummary.nodes[0].latency_ms, 72);
  assert.equal(bucketSummary.nodes[0].loss_pct, 1.5);

  // Worker router integration
  const routeUnauthorized = await worker.fetch(
    new Request("https://probe.example/api/widget/v1/summary"),
    { ...baseEnv, ASSETS: { fetch: async () => new Response("asset", { status: 200 }) } },
  );
  assert.equal(routeUnauthorized.status, 401);
} finally {
  rmSync(directory, { recursive: true, force: true });
}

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

  // Upstream failure without CFSM returns 502
  const failingFetch = async () => new Response("error", { status: 502 });
  assert.equal((await widgetSummary(new Request("https://probe.example/api/widget/v1/summary", { headers: { Authorization: `Bearer ${token}` } }), baseEnv, failingFetch)).status, 502);

  // Upstream + CFSM combined summary
  const db = new DatabaseSync(":memory:");
  for (const file of ["0005_cfsm_samples.sql", "0006_cfsm_ping_summary.sql", "0007_cfsm_traffic.sql"]) {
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
      disk_used: "10",
      disk_total: "100",
      net_in_speed: 3000000,
      net_out_speed: 1500000,
      ping_ct: 45,
      loss_ct: 0,
      ping_cu: 65,
      loss_cu: 2,
      ping_cm: 999,
      loss_cm: 100,
      os: "Debian 12",
    }),
  );

  const gib = 1024 ** 3;
  const mockUpstreamPayload = {
    enabled: true,
    title: "Ignored",
    servers: [
      {
        name: "🇭🇰 香港 · 01",
        region_city: "香港",
        os: "Ubuntu 24.04",
        online: true,
        cpu_pct: 25.44,
        mem_used: 2 * gib,
        mem_total: 8 * gib,
        disk_used: 20 * gib,
        disk_total: 100 * gib,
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
        region_city: "Los Angeles",
        online: false,
        cpu_pct: 99,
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
        metadata: { region_country: "JP", region_city: "Tokyo" },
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

  const body = await res.json();
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes("upstream-probe-secret"));
  assert.ok(!serialized.includes("cfsm-secret-do-not-leak"));
  assert.equal(body.version, 1);
  assert.equal(body.enabled, true);
  assert.equal(typeof body.updated_at, "string");
  assert.equal(typeof body.updated_ms, "number");
  assert.deepEqual(body.summary, {
    online_count: 2,
    total_count: 3,
    download_bps: 5_000_000,
    upload_bps: 2_000_000,
  });

  assert.equal(body.nodes.length, 3);
  assert.deepEqual(body.nodes[0], {
    id: "0",
    name: "香港 · 01",
    online: true,
    country_code: "HK",
    flag_emoji: "🇭🇰",
    region_label: "香港",
    os: "Ubuntu 24.04",
    cpu_pct: 25.4,
    mem_pct: 25,
    disk_pct: 20,
    download_bps: 2_000_000,
    upload_bps: 500_000,
    latency_ms: 50,
    loss_pct: 1,
  });
  // Offline server ignores stale speed and ping
  assert.deepEqual(body.nodes[1], {
    id: "1",
    name: "Offline Node",
    online: false,
    country_code: "US",
    flag_emoji: "🇺🇸",
    region_label: "Los Angeles",
    os: null,
    cpu_pct: 99,
    mem_pct: null,
    disk_pct: null,
    download_bps: null,
    upload_bps: null,
    latency_ms: null,
    loss_pct: null,
  });
  // CFSM node excludes 100% loss series from RTT average: (45 + 65) / 2 = 55; loss avg: (0 + 2 + 100) / 3 = 34.0
  assert.deepEqual(body.nodes[2], {
    id: "cfsm-jp",
    name: "Tokyo CFSM",
    online: true,
    country_code: "JP",
    flag_emoji: "🇯🇵",
    region_label: "Tokyo",
    os: "Debian 12",
    cpu_pct: 42.5,
    mem_pct: 50,
    disk_pct: 10,
    download_bps: 3_000_000,
    upload_bps: 1_500_000,
    latency_ms: 55,
    loss_pct: 34,
  });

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

  // Worker router integration: native client without Origin/Referer reaches /api/widget/v1/summary
  const routeUnauthorized = await worker.fetch(
    new Request("https://probe.example/api/widget/v1/summary"),
    { ...baseEnv, ASSETS: { fetch: async () => new Response("asset", { status: 200 }) } },
  );
  assert.equal(routeUnauthorized.status, 401);
} finally {
  rmSync(directory, { recursive: true, force: true });
}

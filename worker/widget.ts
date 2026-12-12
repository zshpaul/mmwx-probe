import { cfsmServerList, type CfsmEnv } from "./cfsm";
import { authorized } from "./client-latency";

export interface WidgetEnv extends CfsmEnv {
  MMWX_ORIGIN?: string;
  PROBE_TOKEN?: string;
  WIDGET_TOKEN?: string;
}

interface RawPingBucket {
  ms?: unknown;
  loss?: unknown;
}

interface RawPingSeries {
  key?: unknown;
  current_ms?: unknown;
  loss_pct?: unknown;
  buckets?: unknown;
}

interface RawCfsmTrafficSnapshot {
  used?: unknown;
  total?: unknown;
  unit?: unknown;
  reported_at?: unknown;
  valid_until?: unknown;
}

interface RawCfsmTrafficEstimate {
  status?: unknown;
  total_bytes?: unknown;
  unit_base?: unknown;
  estimated_used_bytes?: unknown;
  baseline_at?: unknown;
  valid_until?: unknown;
}

interface RawServer {
  cfsm_id?: unknown;
  name?: unknown;
  online?: unknown;
  region?: unknown;
  region_country?: unknown;
  upload_speed?: unknown;
  download_speed?: unknown;
  traffic_used?: unknown;
  traffic_used_total?: unknown;
  traffic_limit?: unknown;
  cfsm_traffic_snapshot?: RawCfsmTrafficSnapshot;
  cfsm_traffic?: RawCfsmTrafficEstimate;
  ping?: unknown;
}

export interface ClientGroupSource {
  group_id: string;
  group_alias: string;
  samples: Array<{
    measured_at: string;
    status: string;
    delay_ms: number | null;
  }>;
  quota?: {
    upload_bytes: number | null;
    download_bytes: number | null;
    total_bytes: number | null;
  };
  rate?: {
    observed_at: string;
    received_ms: number;
    status: string;
    upload_bps: number | null;
    download_bps: number | null;
  };
}

export interface WidgetNode {
  id: string;
  kind: "server" | "cfsm" | "client";
  name: string;
  online: boolean;
  country_code: string | null;
  flag_emoji: string | null;
  traffic_used_bytes: number | null;
  traffic_total_bytes: number | null;
  traffic_unit_base: 1000 | 1024;
  traffic_pct: number | null;
  latency_ms: number | null;
  loss_pct: number | null;
}

export interface WidgetSummaryPayload {
  version: 1;
  enabled: boolean;
  title: string;
  updated_at: string;
  updated_ms: number;
  summary: {
    online_count: number;
    total_count: number;
    download_bps: number | null;
    upload_bps: number | null;
  };
  nodes: WidgetNode[];
}

const CLIENT_DMIT_US_GROUP_ID = "f2f12d63d35852638ee68073d60e2028";
const CLIENT_COUNTRY_HINTS: Record<string, { alias: string; country: string }> = {
  "8a0929c0a3e3ad68ff8be667470b45ca": { alias: "BWH-US", country: "US" },
  [CLIENT_DMIT_US_GROUP_ID]: { alias: "DMIT-US", country: "US" },
};
const CLIENT_LATENCY_RETENTION_MS = 30 * 86400_000;
const CLIENT_LATENCY_FRESH_MS = 300_000;
const CLIENT_RATE_TTL_MS = 90_000;

const json = (value: unknown, status = 200) =>
  Response.json(value, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });

const finiteNumber = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const nonNegativeNumber = (value: unknown): number | undefined => {
  const num = finiteNumber(value);
  return num !== undefined && num >= 0 ? num : undefined;
};

const round1 = (value: number): number => Math.round(value * 10) / 10;

const clampPct = (value: number): number => round1(Math.min(100, Math.max(0, value)));

function ratioPct(used: number | null, total: number | null): number | null {
  if (used === null || total === null || total <= 0) return null;
  return clampPct((used / total) * 100);
}

function countryCodeToFlag(code: string): string {
  return String.fromCodePoint(
    ...[...code].map((ch) => 127397 + ch.charCodeAt(0)),
  );
}

function extractLeadingFlagCode(name: string): string | null {
  const chars = [...name];
  if (chars.length < 2) return null;
  const first = chars[0].codePointAt(0) ?? 0;
  const second = chars[1].codePointAt(0) ?? 0;
  const isRi = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
  if (!isRi(first) || !isRi(second)) return null;
  return String.fromCharCode(first - 127397, second - 127397);
}

function extractCountrySuffix(name: string): string | null {
  const match = /(?:^|[-_\s·])([A-Z]{2})(?:$|[-_\s·])/.exec(name.trim().toUpperCase());
  return match ? match[1] : null;
}

function resolveCountryAndName(
  server: RawServer,
  index: number,
): { name: string; countryCode: string | null; flagEmoji: string | null } {
  const rawName =
    typeof server.name === "string" && server.name.trim()
      ? server.name.trim()
      : `节点 ${index + 1}`;
  const leadingCode = extractLeadingFlagCode(rawName);
  const candidate = [
    server.region_country,
    server.region,
    leadingCode,
    extractCountrySuffix(rawName),
  ].find(
    (code): code is string =>
      typeof code === "string" && /^[A-Za-z]{2}$/.test(code.trim()),
  );
  const countryCode = candidate ? candidate.trim().toUpperCase() : null;
  const flagEmoji = countryCode ? countryCodeToFlag(countryCode) : null;
  const stripped = leadingCode
    ? rawName.replace(/^[\u{1F1E6}-\u{1F1FF}]{2}\s*/u, "").trim()
    : rawName;
  return {
    name: stripped || rawName,
    countryCode,
    flagEmoji,
  };
}

function average(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((acc, item) => acc + item, 0) / values.length;
}

function latestBucketReading(series: RawPingSeries): { ms?: number; loss?: number } {
  if (!Array.isArray(series.buckets)) return {};
  for (let i = series.buckets.length - 1; i >= 0; i--) {
    const bucket = series.buckets[i] as RawPingBucket | undefined;
    if (!bucket || typeof bucket !== "object") continue;
    const ms = nonNegativeNumber(bucket.ms);
    const loss = nonNegativeNumber(bucket.loss);
    if (ms !== undefined || (loss !== undefined && loss <= 100)) {
      return { ms, loss: loss !== undefined && loss <= 100 ? loss : undefined };
    }
  }
  return {};
}

function resolvePingMetrics(server: RawServer, online: boolean): {
  latency_ms: number | null;
  loss_pct: number | null;
} {
  if (!online || !Array.isArray(server.ping) || server.ping.length === 0) {
    return { latency_ms: null, loss_pct: null };
  }
  const allSeries = server.ping.filter(
    (item): item is RawPingSeries => Boolean(item && typeof item === "object"),
  );
  const isCfsm = typeof server.cfsm_id === "string" && server.cfsm_id.length > 0;
  const cfsmTri = isCfsm
    ? allSeries.filter(
        (item) => typeof item.key === "string" && ["ct", "cu", "cm"].includes(item.key),
      )
    : [];
  const selected = cfsmTri.length > 0 ? cfsmTri : allSeries;

  const latencies: number[] = [];
  const losses: number[] = [];

  for (const series of selected) {
    const fallback = latestBucketReading(series);
    const rawLoss = nonNegativeNumber(series.loss_pct);
    const loss =
      rawLoss !== undefined && rawLoss <= 100 ? rawLoss : fallback.loss;
    if (loss !== undefined && loss <= 100) {
      losses.push(loss);
    }

    const rawMs = nonNegativeNumber(series.current_ms);
    const ms = rawMs !== undefined ? rawMs : fallback.ms;
    if (ms !== undefined && (loss === undefined || loss < 100)) {
      latencies.push(ms);
    }
  }

  const avgLatency = average(latencies);
  const avgLoss = average(losses);
  return {
    latency_ms: avgLatency !== null ? Math.round(avgLatency) : null,
    loss_pct: avgLoss !== null ? round1(avgLoss) : null,
  };
}

function resolveServerTraffic(server: RawServer, now: number): {
  used: number | null;
  total: number | null;
  unitBase: 1000 | 1024;
} {
  const snap = server.cfsm_traffic_snapshot;
  const snapUsed = nonNegativeNumber(snap?.used);
  const snapTotal = nonNegativeNumber(snap?.total);
  const snapStart = typeof snap?.reported_at === "string" ? Date.parse(snap.reported_at) : NaN;
  const snapUntil = typeof snap?.valid_until === "string" ? Date.parse(snap.valid_until) : NaN;
  const snapValid =
    snap?.unit === "GB" &&
    snapUsed !== undefined &&
    snapTotal !== undefined &&
    snapTotal > 0 &&
    Number.isFinite(snapStart) &&
    Number.isFinite(snapUntil) &&
    snapStart < snapUntil &&
    now >= snapStart &&
    now < snapUntil;

  const est = server.cfsm_traffic;
  const estUsed = nonNegativeNumber(est?.estimated_used_bytes);
  const estTotal = nonNegativeNumber(est?.total_bytes);
  const estStart = typeof est?.baseline_at === "string" ? Date.parse(est.baseline_at) : NaN;
  const estUntil = typeof est?.valid_until === "string" ? Date.parse(est.valid_until) : NaN;
  const estValid =
    est &&
    estUsed !== undefined &&
    estTotal !== undefined &&
    estTotal > 0 &&
    Number.isFinite(estStart) &&
    Number.isFinite(estUntil) &&
    estStart < estUntil &&
    now >= estStart;

  if (estValid) {
    if (snapValid && snapStart > estStart) {
      return {
        used: Math.round(snapUsed! * 1_000_000_000),
        total: Math.round(snapTotal! * 1_000_000_000),
        unitBase: 1000,
      };
    }
    const unitBase: 1000 | 1024 = est.unit_base === 1024 ? 1024 : 1000;
    const active = now < estUntil && est.status === "active";
    return {
      used: active ? Math.round(estUsed!) : null,
      total: Math.round(estTotal!),
      unitBase,
    };
  }

  if (snapValid) {
    return {
      used: Math.round(snapUsed! * 1_000_000_000),
      total: Math.round(snapTotal! * 1_000_000_000),
      unitBase: 1000,
    };
  }

  const usedRaw = nonNegativeNumber(server.traffic_used) ?? nonNegativeNumber(server.traffic_used_total);
  const totalRaw = nonNegativeNumber(server.traffic_limit);
  return {
    used: usedRaw !== undefined ? Math.round(usedRaw) : null,
    total: totalRaw !== undefined && totalRaw > 0 ? Math.round(totalRaw) : null,
    unitBase: 1024,
  };
}

function buildClientNode(group: ClientGroupSource, now: number): {
  node: WidgetNode;
  downloadBps: number | null;
  uploadBps: number | null;
} {
  const hint = CLIENT_COUNTRY_HINTS[group.group_id];
  const name = group.group_alias || hint?.alias || group.group_id;
  const countryCode = hint?.country ?? extractCountrySuffix(name);
  const flagEmoji = countryCode ? countryCodeToFlag(countryCode) : null;

  const rate = group.rate;
  const rateObserved = rate ? Date.parse(rate.observed_at) : NaN;
  const rateExpires =
    rate && Number.isFinite(rateObserved)
      ? Math.max(0, Math.min(CLIENT_RATE_TTL_MS, rate.received_ms + CLIENT_RATE_TTL_MS - now, rateObserved + CLIENT_RATE_TTL_MS - now))
      : 0;
  const rateFresh = rateExpires > 0;
  const downloadBps =
    rateFresh && rate?.status === "ok" && nonNegativeNumber(rate.download_bps) !== undefined
      ? Math.round(rate.download_bps!)
      : null;
  const uploadBps =
    rateFresh && rate?.status === "ok" && nonNegativeNumber(rate.upload_bps) !== undefined
      ? Math.round(rate.upload_bps!)
      : null;

  const latest = group.samples[group.samples.length - 1];
  const latestMs = latest ? Date.parse(latest.measured_at) : NaN;
  const latencyFresh = Number.isFinite(latestMs) && latestMs <= now && now - latestMs <= CLIENT_LATENCY_FRESH_MS;
  const validSamples = group.samples.slice(-10).filter((sample) => {
    const t = Date.parse(sample.measured_at);
    return (
      Number.isFinite(t) &&
      t <= now &&
      ((sample.status === "failed" && sample.delay_ms === null) ||
        (sample.status === "ok" && nonNegativeNumber(sample.delay_ms) !== undefined))
    );
  });

  const online = rateFresh || latencyFresh;
  const latencyMs =
    latencyFresh && latest?.status === "ok" && nonNegativeNumber(latest.delay_ms) !== undefined
      ? Math.round(latest.delay_ms!)
      : null;
  const lossPct =
    latencyFresh && validSamples.length > 0
      ? round1((validSamples.filter((s) => s.status === "failed").length * 100) / validSamples.length)
      : null;

  const multiplier = group.group_id === CLIENT_DMIT_US_GROUP_ID ? 2 : 1;
  const up = nonNegativeNumber(group.quota?.upload_bytes);
  const down = nonNegativeNumber(group.quota?.download_bytes);
  const totalRaw = nonNegativeNumber(group.quota?.total_bytes);
  const used = up !== undefined && down !== undefined ? Math.round((up + down) * multiplier) : null;
  const total = totalRaw !== undefined && totalRaw > 0 ? Math.round(totalRaw * multiplier) : null;

  return {
    node: {
      id: `client:${group.group_id}`,
      kind: "client",
      name,
      online,
      country_code: countryCode,
      flag_emoji: flagEmoji,
      traffic_used_bytes: used,
      traffic_total_bytes: total,
      traffic_unit_base: 1024,
      traffic_pct: ratioPct(used, total),
      latency_ms: latencyMs,
      loss_pct: lossPct,
    },
    downloadBps,
    uploadBps,
  };
}

function sumRates(values: Array<number | null>): number | null {
  let hasValue = false;
  let total = 0;
  for (const value of values) {
    if (value !== null) {
      total += value;
      hasValue = true;
    }
  }
  return hasValue ? Math.round(total) : null;
}

export function buildWidgetSummary(
  servers: RawServer[],
  now = Date.now(),
  enabled = true,
  clientGroups: ClientGroupSource[] = [],
): WidgetSummaryPayload {
  const serverDownRates: Array<number | null> = [];
  const serverUpRates: Array<number | null> = [];

  const serverNodes: WidgetNode[] = servers.map((server, index) => {
    const online = server.online === true;
    const isCfsm = typeof server.cfsm_id === "string" && server.cfsm_id.trim().length > 0;
    const { name, countryCode, flagEmoji } = resolveCountryAndName(server, index);
    const { latency_ms, loss_pct } = resolvePingMetrics(server, online);
    const traffic = resolveServerTraffic(server, now);

    if (online) {
      const dl = nonNegativeNumber(server.download_speed);
      const ul = nonNegativeNumber(server.upload_speed);
      serverDownRates.push(dl !== undefined ? dl : null);
      serverUpRates.push(ul !== undefined ? ul : null);
    }

    return {
      id: isCfsm ? String(server.cfsm_id).trim() : String(index),
      kind: isCfsm ? "cfsm" : "server",
      name,
      online,
      country_code: countryCode,
      flag_emoji: flagEmoji,
      traffic_used_bytes: traffic.used,
      traffic_total_bytes: traffic.total,
      traffic_unit_base: traffic.unitBase,
      traffic_pct: ratioPct(traffic.used, traffic.total),
      latency_ms,
      loss_pct,
    };
  });

  const clientBuilt = clientGroups.map((group) => buildClientNode(group, now));
  const nodes = [...serverNodes, ...clientBuilt.map((entry) => entry.node)];
  const onlineCount = nodes.reduce((count, node) => count + (node.online ? 1 : 0), 0);

  const serverDl = sumRates(serverDownRates);
  const serverUl = sumRates(serverUpRates);
  const downloadBps = serverNodes.length > 0 ? serverDl : sumRates(clientBuilt.map((e) => e.downloadBps));
  const uploadBps = serverNodes.length > 0 ? serverUl : sumRates(clientBuilt.map((e) => e.uploadBps));

  return {
    version: 1,
    enabled,
    title: "ZSH",
    updated_at: new Date(now).toISOString(),
    updated_ms: now,
    summary: {
      online_count: onlineCount,
      total_count: nodes.length,
      download_bps: downloadBps,
      upload_bps: uploadBps,
    },
    nodes,
  };
}

async function readClientGroups(db: D1Database | undefined, now: number): Promise<ClientGroupSource[]> {
  if (!db) return [];
  const cutoff = now - CLIENT_LATENCY_RETENTION_MS;
  try {
    const latencyPromise = db.prepare(
      `WITH RECURSIVE groups(group_id) AS (
        SELECT MIN(group_id) FROM client_latency
        UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id)
          FROM groups WHERE group_id IS NOT NULL
      ) SELECT sample.group_id, sample.group_alias, sample.measured_at, sample.status, sample.delay_ms
        FROM groups JOIN client_latency AS sample ON sample.rowid IN (
          SELECT rowid FROM client_latency WHERE group_id = groups.group_id AND measured_ms >= ?
          ORDER BY measured_ms DESC, rowid DESC LIMIT 10
        ) ORDER BY sample.measured_ms ASC, sample.rowid ASC`,
    ).bind(cutoff).all<{
      group_id: string;
      group_alias: string;
      measured_at: string;
      status: string;
      delay_ms: number | null;
    }>();

    const quotaPromise = db.prepare(
      "SELECT group_id, upload_bytes, download_bytes, total_bytes FROM client_quota",
    ).all<{
      group_id: string;
      upload_bytes: number | null;
      download_bytes: number | null;
      total_bytes: number | null;
    }>().catch(() => ({ results: [] }));

    const ratePromise = db.prepare(
      "SELECT group_id, observed_at, received_ms, status, upload_bps, download_bps FROM client_rate",
    ).all<{
      group_id: string;
      observed_at: string;
      received_ms: number;
      status: string;
      upload_bps: number | null;
      download_bps: number | null;
    }>().catch(() => ({ results: [] }));

    const [latencyRes, quotaRes, rateRes] = await Promise.all([
      latencyPromise,
      quotaPromise,
      ratePromise,
    ]);

    const byGroup = new Map<string, ClientGroupSource>();
    for (const row of latencyRes.results) {
      let entry = byGroup.get(row.group_id);
      if (!entry) {
        entry = {
          group_id: row.group_id,
          group_alias: row.group_alias,
          samples: [],
        };
        byGroup.set(row.group_id, entry);
      }
      entry.group_alias = row.group_alias;
      entry.samples.push({
        measured_at: row.measured_at,
        status: row.status,
        delay_ms: row.delay_ms,
      });
    }

    for (const q of quotaRes.results) {
      let entry = byGroup.get(q.group_id);
      if (!entry) {
        const hint = CLIENT_COUNTRY_HINTS[q.group_id];
        if (!hint) continue;
        entry = { group_id: q.group_id, group_alias: hint.alias, samples: [] };
        byGroup.set(q.group_id, entry);
      }
      entry.quota = {
        upload_bytes: q.upload_bytes,
        download_bytes: q.download_bytes,
        total_bytes: q.total_bytes,
      };
    }

    for (const r of rateRes.results) {
      let entry = byGroup.get(r.group_id);
      if (!entry) {
        const hint = CLIENT_COUNTRY_HINTS[r.group_id];
        if (!hint) continue;
        entry = { group_id: r.group_id, group_alias: hint.alias, samples: [] };
        byGroup.set(r.group_id, entry);
      }
      entry.rate = {
        observed_at: r.observed_at,
        received_ms: r.received_ms,
        status: r.status,
        upload_bps: r.upload_bps,
        download_bps: r.download_bps,
      };
    }

    return [...byGroup.values()];
  } catch {
    return [];
  }
}

export async function widgetSummary(
  request: Request,
  env: WidgetEnv,
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== "GET") {
    return json({ error: "method not allowed" }, 405);
  }
  if (!env.WIDGET_TOKEN) {
    return json({ error: "not configured" }, 503);
  }
  if (!(await authorized(request.headers.get("Authorization"), env.WIDGET_TOKEN))) {
    return json({ error: "unauthorized" }, 401);
  }

  const hasUpstream = Boolean(env.MMWX_ORIGIN && env.PROBE_TOKEN);
  const hasCfsm = Boolean(env.CFSM_NODES && env.CFSM_NODES.trim() && env.CFSM_NODES.trim() !== "[]");
  const hasClientDb = Boolean(env.CLIENT_LATENCY_DB);
  if (!hasUpstream && !hasCfsm && !hasClientDb) {
    return json({ error: "probe source not configured" }, 503);
  }

  let upstreamEnabled = false;
  let upstreamServers: RawServer[] = [];

  if (hasUpstream) {
    let target: URL;
    try {
      target = new URL(env.MMWX_ORIGIN!);
    } catch {
      return json({ error: "invalid upstream origin" }, 503);
    }
    if (
      target.protocol !== "https:" &&
      target.hostname !== "127.0.0.1" &&
      target.hostname !== "localhost"
    ) {
      return json({ error: "MMWX_ORIGIN must use HTTPS" }, 503);
    }
    target.pathname = "/api/public/probe-servers";
    target.search = "";

    const incomingUrl = new URL(request.url);
    const upstreamHeaders = new Headers();
    upstreamHeaders.set("Accept", "application/json");
    upstreamHeaders.set(
      "User-Agent",
      request.headers.get("User-Agent") || "Mozilla/5.0 (compatible; MMWX-Probe-Widget/1.0)",
    );
    upstreamHeaders.set("Origin", incomingUrl.origin);
    upstreamHeaders.set("Referer", `${incomingUrl.origin}/`);
    upstreamHeaders.set("X-Forwarded-Host", incomingUrl.host);
    upstreamHeaders.set("X-MMwx-Probe-Token", env.PROBE_TOKEN!);

    try {
      const upstream = await fetcher(
        new Request(target, {
          method: "GET",
          headers: upstreamHeaders,
        }),
      );
      if (!upstream.ok) {
        if (!hasCfsm && !hasClientDb) return json({ error: "upstream unavailable" }, 502);
      } else {
        const body = (await upstream.json()) as {
          enabled?: unknown;
          servers?: unknown;
        };
        upstreamEnabled = body?.enabled === true;
        if (upstreamEnabled && Array.isArray(body.servers)) {
          upstreamServers = body.servers as RawServer[];
        }
      }
    } catch {
      if (!hasCfsm && !hasClientDb) return json({ error: "upstream unavailable" }, 502);
    }
  }

  let cfsmServers: RawServer[] = [];
  let cfsmActive = false;
  if (hasCfsm) {
    const cfsmResult = await cfsmServerList(env);
    if (cfsmResult.status === 200) {
      cfsmServers = cfsmResult.servers as RawServer[];
      cfsmActive = cfsmServers.length > 0;
    } else if (!hasUpstream && !hasClientDb) {
      return json({ error: "cfsm unavailable" }, cfsmResult.status);
    }
  }

  const now = Date.now();
  const clientGroups = await readClientGroups(env.CLIENT_LATENCY_DB, now);
  const combined = [...upstreamServers, ...cfsmServers];
  const enabled = upstreamEnabled || cfsmActive || clientGroups.length > 0;
  return json(buildWidgetSummary(combined, now, enabled, clientGroups));
}

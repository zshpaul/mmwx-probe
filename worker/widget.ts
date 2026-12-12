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

interface RawServer {
  cfsm_id?: unknown;
  name?: unknown;
  online?: unknown;
  region?: unknown;
  region_country?: unknown;
  region_name?: unknown;
  region_city?: unknown;
  os?: unknown;
  cpu_pct?: unknown;
  mem_used?: unknown;
  mem_total?: unknown;
  disk_used?: unknown;
  disk_total?: unknown;
  upload_speed?: unknown;
  download_speed?: unknown;
  ping?: unknown;
}

export interface WidgetNode {
  id: string;
  name: string;
  online: boolean;
  country_code: string | null;
  flag_emoji: string | null;
  region_label: string | null;
  os: string | null;
  cpu_pct: number | null;
  mem_pct: number | null;
  disk_pct: number | null;
  download_bps: number | null;
  upload_bps: number | null;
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

function ratioPct(used: unknown, total: unknown): number | null {
  const u = nonNegativeNumber(used);
  const t = nonNegativeNumber(total);
  if (u === undefined || t === undefined || t <= 0) return null;
  return clampPct((u / t) * 100);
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

function resolveCountryAndName(
  server: RawServer,
  index: number,
): { name: string; countryCode: string | null; flagEmoji: string | null } {
  const rawName =
    typeof server.name === "string" && server.name.trim()
      ? server.name.trim()
      : `节点 ${index + 1}`;
  const leadingCode = extractLeadingFlagCode(rawName);
  const candidate = [server.region_country, server.region, leadingCode].find(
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

function resolveRegionLabel(server: RawServer): string | null {
  for (const field of [server.region_city, server.region_name]) {
    if (
      typeof field === "string" &&
      field.trim() &&
      !/^(unknown|未知|[-—]+)$/i.test(field.trim())
    ) {
      return field.trim();
    }
  }
  return null;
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

function sumOnlineRates(nodes: WidgetNode[], field: "download_bps" | "upload_bps"): number | null {
  let hasValue = false;
  let total = 0;
  for (const node of nodes) {
    if (!node.online) continue;
    const value = node[field];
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
): WidgetSummaryPayload {
  const nodes: WidgetNode[] = servers.map((server, index) => {
    const online = server.online === true;
    const { name, countryCode, flagEmoji } = resolveCountryAndName(server, index);
    const cpuRaw = nonNegativeNumber(server.cpu_pct);
    const downloadRaw = online ? nonNegativeNumber(server.download_speed) : undefined;
    const uploadRaw = online ? nonNegativeNumber(server.upload_speed) : undefined;
    const { latency_ms, loss_pct } = resolvePingMetrics(server, online);

    return {
      id:
        typeof server.cfsm_id === "string" && server.cfsm_id.trim()
          ? server.cfsm_id.trim()
          : String(index),
      name,
      online,
      country_code: countryCode,
      flag_emoji: flagEmoji,
      region_label: resolveRegionLabel(server),
      os:
        typeof server.os === "string" && server.os.trim()
          ? server.os.trim()
          : null,
      cpu_pct: cpuRaw !== undefined ? clampPct(cpuRaw) : null,
      mem_pct: ratioPct(server.mem_used, server.mem_total),
      disk_pct: ratioPct(server.disk_used, server.disk_total),
      download_bps: downloadRaw !== undefined ? Math.round(downloadRaw) : null,
      upload_bps: uploadRaw !== undefined ? Math.round(uploadRaw) : null,
      latency_ms,
      loss_pct,
    };
  });

  const onlineCount = nodes.reduce((count, node) => count + (node.online ? 1 : 0), 0);

  return {
    version: 1,
    enabled,
    title: "ZSH",
    updated_at: new Date(now).toISOString(),
    updated_ms: now,
    summary: {
      online_count: onlineCount,
      total_count: nodes.length,
      download_bps: sumOnlineRates(nodes, "download_bps"),
      upload_bps: sumOnlineRates(nodes, "upload_bps"),
    },
    nodes,
  };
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
  if (!hasUpstream && !hasCfsm) {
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

    try {
      const upstream = await fetcher(
        new Request(target.toString(), {
          method: "GET",
          headers: {
            "X-Forwarded-Host": new URL(request.url).host,
            "X-MMwx-Probe-Token": env.PROBE_TOKEN!,
          },
        }),
      );
      if (!upstream.ok) {
        if (!hasCfsm) return json({ error: "upstream unavailable" }, 502);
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
      if (!hasCfsm) return json({ error: "upstream unavailable" }, 502);
    }
  }

  let cfsmServers: RawServer[] = [];
  let cfsmActive = false;
  if (hasCfsm) {
    const cfsmResult = await cfsmServerList(env);
    if (cfsmResult.status === 200) {
      cfsmServers = cfsmResult.servers as RawServer[];
      cfsmActive = cfsmServers.length > 0;
    } else if (!hasUpstream) {
      return json({ error: "cfsm unavailable" }, cfsmResult.status);
    }
  }

  const combined = [...upstreamServers, ...cfsmServers];
  const enabled = upstreamEnabled || cfsmActive;
  return json(buildWidgetSummary(combined, Date.now(), enabled));
}

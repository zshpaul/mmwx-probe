import { handleTrafficBaseline, readTrafficStateRow, readTrafficStates, updateTrafficOnReport, validRenewalTime, type CfsmTrafficEnv } from "./cfsm-traffic";

// HTTP report format: cfsm-agent v1.1.4 (4645cca395a96061e1a979c970507fce12053123).
export interface CfsmEnv extends CfsmTrafficEnv {
  CLIENT_LATENCY_DB?: D1Database;
  CFSM_NODES?: string;
  COGENT_US_TRAFFIC_RESET_AT?: string;
}
type CfsmMetadata = {
  region_country?: string;
  region_city?: string;
  renewal_price_cny?: number;
  renewal_cycle?: "month" | "quarter" | "half_year" | "year" | "two_year" | "three_year" | "permanent";
  cfsm_traffic_reset_day?: number;
  cfsm_traffic_reset_time?: string;
  cfsm_traffic_allowance?: string;
  cfsm_renewal_day?: number;
  cfsm_next_renewal_at?: string;
  cfsm_expiry_rule?: "day_after_30_1000_hkt" | "monthly_1_1500_hkt";
  cfsm_price_note?: string;
  cfsm_traffic_mode?: "both";
  cfsm_traffic_snapshot?: { used: number; total: number; unit: "GB"; reported_at: string; valid_until: string };
};
type CfsmNode = { id: string; name: string; secret: string; ipv6_nodes?: boolean; metadata?: CfsmMetadata };
type CfsmConfig = { status: "disabled" | "invalid"; nodes: [] } | { status: "enabled"; nodes: CfsmNode[] };

// Retired CFSM node IDs filtered out in code so write-only CFSM_NODES secrets
// containing active siblings (e.g. cfsm-1) do not need to be rotated/rewritten.
const RETIRED_CFSM_IDS = new Set(["cfsm-2"]);

// Treat the whole registry as invalid if any entry is ambiguous or malformed.
function configFor(env: CfsmEnv): CfsmConfig {
  if (env.CFSM_NODES === undefined || env.CFSM_NODES === "") return { status: "disabled", nodes: [] };
  let parsed: unknown;
  try { parsed = JSON.parse(env.CFSM_NODES); } catch { return { status: "invalid", nodes: [] }; }
  if (!Array.isArray(parsed) || parsed.length > 100) return { status: "invalid", nodes: [] };
  if (parsed.length === 0) return { status: "disabled", nodes: [] };
  const ids = new Set<string>(), secrets = new Set<string>();
  const nodes: CfsmNode[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
      Object.keys(entry).some(key => !["id", "name", "secret", "ipv6_nodes", "metadata"].includes(key))) return { status: "invalid", nodes: [] };
    const { id, name, secret, ipv6_nodes, metadata } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || /^\d+$/.test(id) ||
      typeof name !== "string" || name.length > 100 || !name.trim() || name !== name.trim() || /[\u0000-\u001f\u007f]/.test(name) ||
      typeof secret !== "string" || !secret.trim() || secret !== secret.trim() || secret.length > 512 ||
      (ipv6_nodes !== undefined && typeof ipv6_nodes !== "boolean") ||
      ids.has(id) || secrets.has(secret)) return { status: "invalid", nodes: [] };
    let publicMetadata: CfsmMetadata | undefined;
    if (metadata !== undefined) {
      if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return { status: "invalid", nodes: [] };
      const m = metadata as Record<string, unknown>;
      if (Object.keys(m).some(key => !["region_country", "region_city", "renewal_price_cny", "renewal_cycle", "cfsm_traffic_reset_day", "cfsm_traffic_reset_time", "cfsm_traffic_allowance", "cfsm_renewal_day", "cfsm_next_renewal_at", "cfsm_expiry_rule", "cfsm_price_note", "cfsm_traffic_mode", "cfsm_traffic_snapshot"].includes(key)) ||
        (m.region_country !== undefined && (typeof m.region_country !== "string" || !/^[A-Z]{2}$/.test(m.region_country))) ||
        (m.region_city !== undefined && (typeof m.region_city !== "string" || !m.region_city.trim() || m.region_city !== m.region_city.trim() || m.region_city.length > 100 || /[\u0000-\u001f\u007f]/.test(m.region_city))) ||
        (m.renewal_price_cny !== undefined && (typeof m.renewal_price_cny !== "number" || !Number.isFinite(m.renewal_price_cny) || m.renewal_price_cny < 0 || m.renewal_price_cny > 1_000_000_000)) ||
        (m.renewal_cycle !== undefined && (typeof m.renewal_cycle !== "string" || !["month", "quarter", "half_year", "year", "two_year", "three_year", "permanent"].includes(m.renewal_cycle))) ||
        (m.cfsm_traffic_reset_day !== undefined && (!Number.isInteger(m.cfsm_traffic_reset_day) || (m.cfsm_traffic_reset_day as number) < 1 || (m.cfsm_traffic_reset_day as number) > 31)) ||
        (m.cfsm_traffic_reset_time !== undefined && (m.cfsm_traffic_reset_day === undefined || typeof m.cfsm_traffic_reset_time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(m.cfsm_traffic_reset_time))) ||
        (m.cfsm_traffic_allowance !== undefined && (typeof m.cfsm_traffic_allowance !== "string" || !/^[1-9]\d{0,8}(?:\.\d{1,3})? ?(?:G|GB|GiB|T|TB|TiB)$/.test(m.cfsm_traffic_allowance))) ||
        (m.cfsm_renewal_day !== undefined && (!Number.isInteger(m.cfsm_renewal_day) || (m.cfsm_renewal_day as number) < 1 || (m.cfsm_renewal_day as number) > 31)) ||
        (m.cfsm_next_renewal_at !== undefined && !validRenewalTime(m.cfsm_next_renewal_at)) ||
        (m.cfsm_expiry_rule !== undefined && !["day_after_30_1000_hkt", "monthly_1_1500_hkt"].includes(String(m.cfsm_expiry_rule))) ||
        (m.cfsm_price_note !== undefined && (typeof m.cfsm_price_note !== "string" || !m.cfsm_price_note.trim() || m.cfsm_price_note.length > 200 || /[\u0000-\u001f\u007f]/.test(m.cfsm_price_note))) ||
        (m.cfsm_traffic_mode !== undefined && m.cfsm_traffic_mode !== "both")) return { status: "invalid", nodes: [] };
      if (m.cfsm_traffic_snapshot !== undefined) {
        const v = m.cfsm_traffic_snapshot;
        if (!v || typeof v !== "object" || Array.isArray(v)) return { status: "invalid", nodes: [] };
        const t = v as Record<string, unknown>;
        if (Object.keys(t).some(key => !["used", "total", "unit", "reported_at", "valid_until"].includes(key)) ||
          typeof t.used !== "number" || !Number.isFinite(t.used) || t.used < 0 ||
          typeof t.total !== "number" || !Number.isFinite(t.total) || t.total <= 0 ||
          t.unit !== "GB" || !validRenewalTime(t.reported_at) || !validRenewalTime(t.valid_until) ||
          Date.parse(t.valid_until) <= Date.parse(t.reported_at)) return { status: "invalid", nodes: [] };
      }
      publicMetadata = m as CfsmMetadata;
    }
    ids.add(id); secrets.add(secret);
    if (!RETIRED_CFSM_IDS.has(id)) {
      nodes.push({ id, name, secret, ipv6_nodes: ipv6_nodes === true, metadata: publicMetadata });
    }
  }
  if (nodes.length === 0) return { status: "disabled", nodes: [] };
  return { status: "enabled", nodes };
}
type Metrics = Record<string, unknown>;
const response = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
const number = (v: unknown): number | undefined => {
  if ((typeof v !== "string" && typeof v !== "number") || v === "" || v === "null") return undefined;
  const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : undefined;
};
const text = (v: unknown) => typeof v === "string" && v.length <= 512 ? v : undefined;
async function equalSecret(a: string, b: string) {
  const encoder = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", encoder.encode(a)), crypto.subtle.digest("SHA-256", encoder.encode(b))]);
  const p = new Uint8Array(x), q = new Uint8Array(y); let diff = 0;
  for (let i = 0; i < p.length; i++) diff |= p[i] ^ q[i];
  return diff === 0;
}
const SUMMARY_KEYS = ["ct", "cu", "cm", "node_1", "node_2", "node_3"] as const;
const SUMMARY_WINDOW = 60;
type PingPoint = [number, number];
type SummaryRow = { received_ms: number; summary: string };
type RunResult = { meta?: { changes?: number } } | void;

function pointForSample(sample: Metrics | undefined, key: string, seriesIndex: number): PingPoint {
  if (!sample || (seriesIndex >= 3 && sample.ipv6_nodes !== true)) return [-1, -1];
  const rtt = number(sample[`ping_${key}`]);
  const loss = number(sample[`loss_${key}`]);
  return [rtt ?? -1, loss !== undefined && loss <= 100 ? loss : -1];
}

function parsePingSummary(raw: string): PingPoint[][] | null {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length !== SUMMARY_KEYS.length) return null;
  for (const series of parsed) {
    if (!Array.isArray(series) || series.length !== SUMMARY_WINDOW) return null;
    for (const point of series) {
      if (!Array.isArray(point) || point.length !== 2) return null;
      const [rtt, loss] = point;
      if (typeof rtt !== "number" || !Number.isFinite(rtt) || (rtt !== -1 && rtt < 0)) return null;
      if (typeof loss !== "number" || !Number.isFinite(loss) || (loss !== -1 && (loss < 0 || loss > 100))) return null;
    }
  }
  return parsed as PingPoint[][];
}

function shiftPingSummary(existing: PingPoint[][], prevMinute: number, minute: number, stored: Metrics): PingPoint[][] {
  const delta = minute - prevMinute;
  return SUMMARY_KEYS.map((key, i) => {
    const current = pointForSample(stored, key, i);
    if (delta === 0) {
      return [...existing[i].slice(0, SUMMARY_WINDOW - 1).map(([rtt, loss]): PingPoint => [rtt, loss]), current];
    }
    if (delta > 0 && delta < SUMMARY_WINDOW) {
      const kept = existing[i].slice(delta).map(([rtt, loss]): PingPoint => [rtt, loss]);
      const gaps = Array.from({ length: delta - 1 }, (): PingPoint => [-1, -1]);
      return [...kept, ...gaps, current];
    }
    return [...Array.from({ length: SUMMARY_WINDOW - 1 }, (): PingPoint => [-1, -1]), current];
  });
}

async function readPingSummaryRow(db: D1Database, nodeId: string): Promise<SummaryRow | null> {
  return (await db.prepare("SELECT received_ms, summary FROM cfsm_ping_summary WHERE node_id = ?").bind(nodeId).first<SummaryRow>()) ?? null;
}

async function buildPingSummaryFromSamples(db: D1Database, nodeId: string, minute: number, stored: Metrics): Promise<PingPoint[][]> {
  const history = await db.prepare("SELECT minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? AND minute >= ? AND minute < ? ORDER BY minute")
    .bind(nodeId, minute - (SUMMARY_WINDOW - 1), minute).all<Row>();
  const samples = new Map<number, Metrics>();
  for (const row of history.results) {
    try { samples.set(row.minute, JSON.parse(row.metrics) as Metrics); } catch { /* ignore malformed historical sample */ }
  }
  samples.set(minute, stored);
  return SUMMARY_KEYS.map((key, i) =>
    Array.from({ length: SUMMARY_WINDOW }, (_, index) => pointForSample(samples.get(minute - (SUMMARY_WINDOW - 1) + index), key, i))
  );
}

async function updatePingSummaryOnReport(
  db: D1Database,
  nodeId: string,
  minute: number,
  now: number,
  stored: Metrics,
  initialRow: SummaryRow | null,
): Promise<void> {
  let row = initialRow;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) row = await readPingSummaryRow(db, nodeId);
    if (row && typeof row.received_ms === "number" && Number.isFinite(row.received_ms) && row.received_ms >= 0) {
      if (now < row.received_ms) return;
      const parsed = parsePingSummary(row.summary);
      if (parsed) {
        const next = shiftPingSummary(parsed, Math.floor(row.received_ms / 60000), minute, stored);
        const res = await db.prepare("UPDATE cfsm_ping_summary SET received_ms = ?, summary = ? WHERE node_id = ? AND received_ms = ?")
          .bind(now, JSON.stringify(next), nodeId, row.received_ms).run() as RunResult;
        if (!res?.meta || res.meta.changes === 1) return;
        continue;
      }
    }
    const rebuilt = await buildPingSummaryFromSamples(db, nodeId, minute, stored);
    const res = await db.prepare("INSERT INTO cfsm_ping_summary (node_id, received_ms, summary) VALUES (?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET received_ms=excluded.received_ms, summary=excluded.summary WHERE excluded.received_ms >= cfsm_ping_summary.received_ms OR typeof(cfsm_ping_summary.received_ms) NOT IN ('integer', 'real') OR cfsm_ping_summary.received_ms < 0")
      .bind(nodeId, now, JSON.stringify(rebuilt)).run() as RunResult;
    if (!res?.meta || res.meta.changes === 1) return;
  }
}

export async function cfsmReport(request: Request, env: CfsmEnv): Promise<Response> {
  if (request.method !== "POST") return response({}, 405);
  if (new URL(request.url).protocol !== "https:") return response({}, 400);
  const config = configFor(env);
  if (!env.CLIENT_LATENCY_DB || config.status !== "enabled") return response({}, 503);
  if (Number(request.headers.get("content-length")) > 32768) return response({}, 413);
  let body: Record<string, unknown>;
  try {
    if (!request.body) return response({}, 400);
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 32768) { await reader.cancel(); return response({}, 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size); let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return response({}, 400); }
  if (!body || typeof body.id !== "string" || typeof body.secret !== "string") return response({}, 401);
  const node = config.nodes.find(node => node.id === body.id);
  if (!node || !await equalSecret(body.secret, node.secret)) return response({}, 401);
  if (!body.metrics || typeof body.metrics !== "object" || Array.isArray(body.metrics)) return response({}, 400);
  const metrics = body.metrics as Metrics;
  // Restrict storage to telemetry fields. Never persist the secret, IPs, or arbitrary input.
  const allowed = ["cpu", "ram_total", "ram_used", "swap_total", "swap_used", "disk_total", "disk_used", "load_avg", "boot_time", "net_rx", "net_tx", "net_rx_monthly", "net_tx_monthly", "net_in_speed", "net_out_speed", "os", "arch", "kernel_version", "cpu_info", "cpu_cores", "gpu_info", "processes", "tcp_conn", "udp_conn", "disk", "ping_ct", "ping_cu", "ping_cm", "loss_ct", "loss_cu", "loss_cm"];
  const stored: Metrics = {}; for (const key of allowed) if (key in metrics) stored[key] = metrics[key];
  if (node.ipv6_nodes) {
    // Persist the operator-declared mapping with each sample, not retroactively.
    stored.ipv6_nodes = true;
    for (const key of ["ping_node_1", "ping_node_2", "ping_node_3", "loss_node_1", "loss_node_2", "loss_node_3"]) {
      const raw = metrics[key];
      const value = typeof raw === "string" && !/^\d+(?:\.\d+)?$/.test(raw) ? undefined : number(raw);
      if (value !== undefined && (!key.startsWith("loss_") || value <= 100)) stored[key] = value;
    }
  }
  const now = Date.now();
  const minute = Math.floor(now / 60000);
  const [initialSummaryRow, initialTrafficRow] = await Promise.all([
    readPingSummaryRow(env.CLIENT_LATENCY_DB, body.id),
    readTrafficStateRow(env.CLIENT_LATENCY_DB, body.id),
  ]);
  await env.CLIENT_LATENCY_DB.prepare("INSERT INTO cfsm_samples (node_id, minute, received_ms, metrics) VALUES (?, ?, ?, ?) ON CONFLICT(node_id, minute) DO UPDATE SET received_ms=excluded.received_ms, metrics=excluded.metrics WHERE excluded.received_ms >= cfsm_samples.received_ms")
    .bind(body.id, minute, now, JSON.stringify(stored)).run();
  await updatePingSummaryOnReport(env.CLIENT_LATENCY_DB, body.id, minute, now, stored, initialSummaryRow);
  const firstReset = node.name === "COGENT-US" ? env.COGENT_US_TRAFFIC_RESET_AT : undefined;
  await updateTrafficOnReport(env.CLIENT_LATENCY_DB, body.id, stored, now, initialTrafficRow, firstReset);
  return response({});
}
export function cfsmEnabled(env: CfsmEnv) { return !!env.CLIENT_LATENCY_DB && configFor(env).status === "enabled"; }
function asServer(id: string, name: string, received: number, m: Metrics) {
  const mb = (key: string) => { const n = number(m[key]); return n === undefined ? undefined : n * 1024 * 1024; };
  const ping: { key: string; label: string; isp: string; current_ms: number; loss_pct: number; buckets: never[] }[] = (["ct", "cu", "cm"] as const).map((key, i) => {
    const rtt = number(m[`ping_${key}`]); const loss = number(m[`loss_${key}`]);
    return { key, label: ["电信", "联通", "移动"][i], isp: ["telecom", "unicom", "mobile"][i], current_ms: rtt ?? -1, loss_pct: loss !== undefined && loss <= 100 ? loss : -1, buckets: [] };
  });
  if (m.ipv6_nodes === true) {
    for (const [i, isp] of ["telecom", "unicom", "mobile"].entries()) {
      const rtt = number(m[`ping_node_${i + 1}`]), loss = number(m[`loss_node_${i + 1}`]);
      ping.push({ key: `node_${i + 1}_v6`, label: ["电信 IPv6", "联通 IPv6", "移动 IPv6"][i], isp, current_ms: rtt ?? -1, loss_pct: loss !== undefined && loss <= 100 ? loss : -1, buckets: [] });
    }
  }
  const boot = number(m.boot_time);
  return { cfsm_id: id, name, online: Date.now() - received <= 180000, last_seen: new Date(received).toISOString(), cpu_pct: number(m.cpu), mem_used: mb("ram_used"), mem_total: mb("ram_total"), disk_used: mb("disk_used"), disk_total: mb("disk_total"), swap_used: mb("swap_used"), swap_total: mb("swap_total"), process_count: number(m.processes), disk_io: m.disk, gpu_info: m.gpu_info, monthly_rx: number(m.net_rx_monthly), monthly_tx: number(m.net_tx_monthly), upload_speed: number(m.net_out_speed), download_speed: number(m.net_in_speed), cumulative_up: number(m.net_tx), cumulative_down: number(m.net_rx), loadavg: text(m.load_avg), uptime: boot === undefined ? undefined : Math.max(0, Math.floor((received - boot) / 1000)), os: text(m.os), arch: text(m.arch), kernel: text(m.kernel_version), cpu_model: text(m.cpu_info), cpu_cores: number(m.cpu_cores), tcp_connections: number(m.tcp_conn), udp_connections: number(m.udp_conn), ping };
}
type Row = { node_id: string; minute: number; received_ms: number; metrics: string };
export async function cfsmServerList(env: CfsmEnv): Promise<{ status: number; servers: Record<string, unknown>[] }> {
  const config = configFor(env);
  if (config.status === "disabled") return { status: 200, servers: [] };
  if (config.status === "invalid" || !env.CLIENT_LATENCY_DB) return { status: 503, servers: [] };
  const ids = config.nodes.map(node => node.id);
  // json_each provides the IDs in one bound value without D1's compound SELECT limit.
  const sql = "SELECT s.node_id, s.minute, s.received_ms, s.metrics FROM json_each(?) AS wanted JOIN cfsm_samples AS s ON s.node_id = wanted.value AND s.minute = (SELECT MAX(minute) FROM cfsm_samples WHERE node_id = wanted.value)";
  const [result, summaries, trafficById] = await Promise.all([
    env.CLIENT_LATENCY_DB.prepare(sql).bind(JSON.stringify(ids)).all<Row>(),
    env.CLIENT_LATENCY_DB.prepare("SELECT node_id, received_ms, summary FROM cfsm_ping_summary WHERE node_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all<{ node_id: string; received_ms: number; summary: string }>(),
    readTrafficStates(env.CLIENT_LATENCY_DB, ids),
  ]);
  const byId = new Map(result.results.map(row => [row.node_id, row]));
  const summaryById = new Map(summaries.results.map(row => [row.node_id, row]));
  return {
    status: 200,
    servers: config.nodes.map(({ id, name, metadata }) => {
      const row = byId.get(id);
      const metrics = row ? JSON.parse(row.metrics) as Metrics : undefined;
      const summary = summaryById.get(id);
      const traffic = trafficById.get(id);
      const reset = name === "COGENT-US" ? env.COGENT_US_TRAFFIC_RESET_AT : undefined;
      return {
        ...(row && metrics ? { ...asServer(id, name, row.received_ms, metrics), ping_summary: summary?.received_ms === row.received_ms ? JSON.parse(summary.summary) : undefined } : { cfsm_id: id, name, online: false }),
        ...metadata,
        ...(validRenewalTime(reset) ? {
          cfsm_traffic_reset_day: Number(reset.slice(8, 10)),
          cfsm_traffic_reset_time: reset.slice(11, 19),
        } : {}),
        ...(traffic ? { cfsm_traffic: traffic } : {}),
      };
    }),
  };
}
export async function cfsmNodes(env: CfsmEnv): Promise<Response> {
  const result = await cfsmServerList(env);
  if (result.status !== 200) return response({}, result.status);
  return response({ servers: result.servers });
}

export async function cfsmTrafficBaseline(request: Request, env: CfsmEnv): Promise<Response> {
  const config = configFor(env);
  if (config.status !== "enabled") return response({ error: "cfsm not enabled" }, 503);
  return handleTrafficBaseline(request, env, new Set(config.nodes.map(node => node.id)));
}
export async function cfsmHistory(request: Request, env: CfsmEnv): Promise<Response> {
  const config = configFor(env);
  if (config.status === "disabled") return response({}, 404);
  if (config.status === "invalid" || !env.CLIENT_LATENCY_DB) return response({}, 503);
  const url = new URL(request.url); const id = url.searchParams.get("id") || "";
  const node = config.nodes.find(node => node.id === id);
  if (!node) return response({}, 404);
  const range = url.searchParams.get("range") || "1h";
  const durations: Record<string, number> = { "1h": 60, "6h": 360, "12h": 720, "24h": 1440, "7d": 10080, "30d": 43200 };
  const duration = durations[range]; if (!duration) return response({}, 400);
  const currentMinute = Math.floor(Date.now() / 60000);
  const before = url.searchParams.get("before");
  const minute = before === null ? currentMinute : Number(before);
  if (!Number.isSafeInteger(minute) || minute > currentMinute || minute < currentMinute - 43200) return response({}, 400);
  const step = range === "30d" ? 60 : range === "7d" ? 10 : 1;
  // Select the most recent actual observation in each bucket; absent buckets remain absent.
  // The primary key guarantees one sample per node and minute, so minute-sized
  // buckets need neither grouping nor a second lookup for each sample.
  const db = env.CLIENT_LATENCY_DB!;
  const result = step === 1
    ? await db.prepare("SELECT node_id, minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? AND minute > ? AND minute <= ? ORDER BY minute").bind(id, minute - duration, minute).all<Row>()
    : await db.prepare("SELECT s.node_id, s.minute, s.received_ms, s.metrics FROM (SELECT MAX(minute) AS minute FROM cfsm_samples WHERE node_id = ? AND minute > ? AND minute <= ? GROUP BY CAST(minute / ? AS INTEGER)) b CROSS JOIN cfsm_samples s WHERE s.node_id = ? AND s.minute = b.minute ORDER BY s.minute").bind(id, minute - duration, minute, step, id).all<Row>();
  const samples = result.results.map(row => ({ minute: row.minute, server: asServer(id, id, row.received_ms, JSON.parse(row.metrics)) }));
  return response({ samples, generated_at: minute * 60, bucket_sec: step * 60, ipv6_nodes: node.ipv6_nodes === true });
}

// HTTP report format: cfsm-agent v1.1.4 (4645cca395a96061e1a979c970507fce12053123).
export interface CfsmEnv {
  CLIENT_LATENCY_DB?: D1Database;
  CFSM_NODES?: string;
}
type CfsmNode = { id: string; name: string; secret: string };
type CfsmConfig = { status: "disabled" | "invalid"; nodes: [] } | { status: "enabled"; nodes: CfsmNode[] };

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
      Object.keys(entry).some(key => !["id", "name", "secret"].includes(key))) return { status: "invalid", nodes: [] };
    const { id, name, secret } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || /^\d+$/.test(id) ||
      typeof name !== "string" || name.length > 100 || !name.trim() || name !== name.trim() || /[\u0000-\u001f\u007f]/.test(name) ||
      typeof secret !== "string" || !secret.trim() || secret !== secret.trim() || secret.length > 512 ||
      ids.has(id) || secrets.has(secret)) return { status: "invalid", nodes: [] };
    ids.add(id); secrets.add(secret); nodes.push({ id, name, secret });
  }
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
  const secret = config.nodes.find(node => node.id === body.id)?.secret;
  if (!secret || !await equalSecret(body.secret, secret)) return response({}, 401);
  if (!body.metrics || typeof body.metrics !== "object" || Array.isArray(body.metrics)) return response({}, 400);
  const metrics = body.metrics as Metrics;
  // Restrict storage to telemetry fields. Never persist the secret, IPs, or arbitrary input.
  const allowed = ["cpu", "ram_total", "ram_used", "swap_total", "swap_used", "disk_total", "disk_used", "load_avg", "boot_time", "net_rx", "net_tx", "net_rx_monthly", "net_tx_monthly", "net_in_speed", "net_out_speed", "os", "arch", "kernel_version", "cpu_info", "cpu_cores", "gpu_info", "processes", "tcp_conn", "udp_conn", "disk", "ping_ct", "ping_cu", "ping_cm", "loss_ct", "loss_cu", "loss_cm"];
  const stored: Metrics = {}; for (const key of allowed) if (key in metrics) stored[key] = metrics[key];
  const now = Date.now();
  await env.CLIENT_LATENCY_DB.prepare("INSERT INTO cfsm_samples (node_id, minute, received_ms, metrics) VALUES (?, ?, ?, ?) ON CONFLICT(node_id, minute) DO UPDATE SET received_ms=excluded.received_ms, metrics=excluded.metrics")
    .bind(body.id, Math.floor(now / 60000), now, JSON.stringify(stored)).run();
  return response({});
}
export function cfsmEnabled(env: CfsmEnv) { return !!env.CLIENT_LATENCY_DB && configFor(env).status === "enabled"; }
function asServer(id: string, name: string, received: number, m: Metrics) {
  const mb = (key: string) => { const n = number(m[key]); return n === undefined ? undefined : n * 1024 * 1024; };
  const ping = (["ct", "cu", "cm"] as const).map((key, i) => {
    const rtt = number(m[`ping_${key}`]); const loss = number(m[`loss_${key}`]);
    return { key, label: ["电信", "联通", "移动"][i], isp: ["telecom", "unicom", "mobile"][i], current_ms: rtt ?? -1, loss_pct: loss !== undefined && loss <= 100 ? loss : -1, buckets: [] };
  });
  const boot = number(m.boot_time);
  return { cfsm_id: id, name, online: Date.now() - received <= 180000, last_seen: new Date(received).toISOString(), cpu_pct: number(m.cpu), mem_used: mb("ram_used"), mem_total: mb("ram_total"), disk_used: mb("disk_used"), disk_total: mb("disk_total"), swap_used: mb("swap_used"), swap_total: mb("swap_total"), process_count: number(m.processes), disk_io: m.disk, gpu_info: m.gpu_info, monthly_rx: number(m.net_rx_monthly), monthly_tx: number(m.net_tx_monthly), upload_speed: number(m.net_out_speed), download_speed: number(m.net_in_speed), cumulative_up: number(m.net_tx), cumulative_down: number(m.net_rx), loadavg: text(m.load_avg), uptime: boot === undefined ? undefined : Math.max(0, Math.floor((received - boot) / 1000)), os: text(m.os), arch: text(m.arch), kernel: text(m.kernel_version), cpu_model: text(m.cpu_info), cpu_cores: number(m.cpu_cores), tcp_connections: number(m.tcp_conn), udp_connections: number(m.udp_conn), ping };
}
type Row = { node_id: string; minute: number; received_ms: number; metrics: string };
export async function cfsmNodes(env: CfsmEnv): Promise<Response> {
  const config = configFor(env);
  if (config.status === "disabled") return response({ servers: [] });
  if (config.status === "invalid" || !env.CLIENT_LATENCY_DB) return response({}, 503);
  // json_each provides the IDs in one bound value without D1's compound SELECT limit.
  const sql = "SELECT s.node_id, s.minute, s.received_ms, s.metrics FROM json_each(?) AS wanted JOIN cfsm_samples AS s ON s.node_id = wanted.value AND s.minute = (SELECT MAX(minute) FROM cfsm_samples WHERE node_id = wanted.value)";
  const result = await env.CLIENT_LATENCY_DB.prepare(sql).bind(JSON.stringify(config.nodes.map(node => node.id))).all<Row>();
  const byId = new Map(result.results.map(row => [row.node_id, row]));
  return response({ servers: config.nodes.map(({ id, name }) => {
    const row = byId.get(id);
    return row ? asServer(id, name, row.received_ms, JSON.parse(row.metrics)) : { cfsm_id: id, name, online: false };
  }) });
}
export async function cfsmHistory(request: Request, env: CfsmEnv): Promise<Response> {
  const config = configFor(env);
  if (config.status === "disabled") return response({}, 404);
  if (config.status === "invalid" || !env.CLIENT_LATENCY_DB) return response({}, 503);
  const url = new URL(request.url); const id = url.searchParams.get("id") || "";
  if (!config.nodes.some(node => node.id === id)) return response({}, 404);
  const range = url.searchParams.get("range") || "1h";
  const durations: Record<string, number> = { "1h": 60, "6h": 360, "12h": 720, "24h": 1440, "7d": 10080, "30d": 43200 };
  const duration = durations[range]; if (!duration) return response({}, 400);
  const currentMinute = Math.floor(Date.now() / 60000);
  const before = url.searchParams.get("before");
  const minute = before === null ? currentMinute : Number(before);
  if (!Number.isSafeInteger(minute) || minute > currentMinute || minute < currentMinute - 43200) return response({}, 400);
  const step = range === "30d" ? 60 : range === "7d" ? 10 : 1;
  // Select the most recent actual observation in each bucket; absent buckets remain absent.
  const result = await env.CLIENT_LATENCY_DB!.prepare("SELECT s.node_id, s.minute, s.received_ms, s.metrics FROM cfsm_samples s JOIN (SELECT MAX(minute) AS minute FROM cfsm_samples WHERE node_id = ? AND minute > ? AND minute <= ? GROUP BY CAST(minute / ? AS INTEGER)) b ON s.node_id = ? AND s.minute = b.minute ORDER BY s.minute").bind(id, minute - duration, minute, step, id).all<Row>();
  const samples = result.results.map(row => ({ minute: row.minute, server: asServer(id, id, row.received_ms, JSON.parse(row.metrics)) }));
  return response({ samples, generated_at: minute * 60, bucket_sec: step * 60 });
}

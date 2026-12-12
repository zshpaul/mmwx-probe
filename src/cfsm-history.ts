import { requestJson } from "./request-json";
import { probePath } from "./probe-path";
import type { ProbeServer } from "./types";
import type { SystemResponse } from "./emerald-model";
import type { PingResponse } from "./emerald-ping";

type Sample = { minute: number; server: ProbeServer };
type History = { generated_at: number; bucket_sec: number; samples: Sample[]; ipv6_nodes?: boolean };
export async function cfsmHistory(id: string, range: string, signal: AbortSignal): Promise<History> {
  return requestJson(probePath(`/api/cfsm/history?id=${encodeURIComponent(id)}&range=${encodeURIComponent(range)}`), { signal, cache: "no-store" });
}
export async function cfsmSystemHistory(id: string, range: string, signal: AbortSignal): Promise<SystemResponse> {
  const data = await cfsmHistory(id, range, signal);
  const keys = ["cpu_pct", "mem_used", "mem_total", "disk_used", "disk_total", "upload_speed", "download_speed", "tcp_connections", "udp_connections"] as const;
  const series: NonNullable<SystemResponse["series"]> = {};
  for (const key of keys) series[key] = data.samples.flatMap(({minute, server}) => {
    const value = server[key];
    return typeof value === "number" && Number.isFinite(value) ? [{t: Math.floor(minute * 60 / data.bucket_sec) * data.bucket_sec, value}] : [];
  });
  const seconds: Record<string, number> = {"1h":3600,"6h":21600,"12h":43200,"24h":86400,"7d":604800,"30d":2592000};
  return {success:true, generated_at:data.generated_at, bucket_sec:data.bucket_sec, buckets:Math.ceil(seconds[range] / data.bucket_sec), series};
}
export async function cfsmPingHistory(id: string, range: string, signal: AbortSignal): Promise<PingResponse> {
  const data = await cfsmHistory(id, range, signal);
  const seconds: Record<string, number> = {"1h":3600,"6h":21600,"12h":43200,"24h":86400,"7d":604800,"30d":2592000};
  const count = Math.ceil(seconds[range] / data.bucket_sec);
  const end = Math.floor(data.generated_at / data.bucket_sec);
  const slots = new Map(data.samples.map(sample => [Math.floor(sample.minute * 60 / data.bucket_sec), sample.server]));
  const targets = [
    { key: "ct", label: "电信 IPv4", isp: "telecom" },
    { key: "cu", label: "联通 IPv4", isp: "unicom" },
    { key: "cm", label: "移动 IPv4", isp: "mobile" },
    { key: "node_1_v6", label: "电信 IPv6", isp: "telecom" },
    { key: "node_2_v6", label: "联通 IPv6", isp: "unicom" },
    { key: "node_3_v6", label: "移动 IPv6", isp: "mobile" },
  ];
  const hasIPv6 = data.ipv6_nodes === true || data.samples.some(sample => sample.server.ping?.some(point => point.key === "node_1_v6" || point.key === "node_2_v6" || point.key === "node_3_v6"));
  const all_series = targets.slice(0, hasIPv6 ? 6 : 3).map(({ key, label, isp }) => {
    const buckets = Array.from({length: count}, (_, i) => {
      const point = slots.get(end - count + 1 + i)?.ping?.find(item => item.key === key);
      return {ms: point?.current_ms ?? -1, loss: point?.loss_pct ?? -1};
    });
    const latest = data.samples.at(-1)?.server.ping?.find(item => item.key === key);
    return {key, label, isp, current_ms:latest?.current_ms ?? -1, loss_pct:latest?.loss_pct ?? -1, buckets};
  });
  return { success:true, generated_at:data.generated_at, bucket_sec:data.bucket_sec, all_series };
}

import { requestJson } from "./request-json";
import type { ProbeServer } from "./types";
import type { SystemResponse } from "./emerald-model";
import type { PingResponse } from "./emerald-ping";

type Sample = { minute: number; server: ProbeServer };
type History = { generated_at: number; bucket_sec: number; samples: Sample[] };
export async function cfsmHistory(id: string, range: string, signal: AbortSignal): Promise<History> {
  return requestJson(`/api/cfsm/history?id=${encodeURIComponent(id)}&range=${encodeURIComponent(range)}`, { signal, cache: "no-store" });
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
  const all_series = ["ct", "cu", "cm"].map((key, index) => {
    const buckets = Array.from({length: count}, (_, i) => {
      const point = slots.get(end - count + 1 + i)?.ping?.[index];
      return {ms: point?.current_ms ?? -1, loss: point?.loss_pct ?? -1};
    });
    const latest = data.samples.at(-1)?.server.ping?.[index];
    return {key, label:["电信","联通","移动"][index], isp:["telecom","unicom","mobile"][index], current_ms:latest?.current_ms ?? -1, loss_pct:latest?.loss_pct ?? -1, buckets};
  });
  return { success:true, generated_at:data.generated_at, bucket_sec:data.bucket_sec, all_series };
}

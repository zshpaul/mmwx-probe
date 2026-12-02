import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ProbePayload, ProbeServer } from "./types";
import { EmeraldPingSummary } from "./EmeraldPing";
import { OsIcon, RegionFlag } from "./ServerSymbols";
import { cfsmTrafficTooltip, trafficReading, trafficUsageLabel } from "./traffic-display";
import { bytes, isNumber, nodeLocation, percent, ratio, speed } from "./emerald-model";
import { loadAverageTitle } from "./telemetry-display";
import { serverDetailHref } from "./probe-view";
import { clientHealth, type ClientGroup, type ClientPresence } from "./ClientLatency";
import { quotaUsage, type ClientQuota, type QuotaMode } from "./client-quota";
import type { ClientRate } from "./client-rate";

export type ClientTableRow = { group: ClientGroup; presence: ClientPresence; quota?: ClientQuota; quotaMode?: QuotaMode; rate?: ClientRate };

const columns = [
  { key: "status", label: "状态" }, { key: "os", label: "系统" }, { key: "name", label: "节点" },
  { key: "cpu", label: "CPU" }, { key: "mem", label: "内存" }, { key: "disk", label: "硬盘" },
  { key: "traffic", label: "流量" }, { key: "rate", label: "速率" },
] as const;
type SortKey = typeof columns[number]["key"];
export function serverSortValue(server: ProbeServer, key: SortKey, now = Date.now()): string | number | undefined {
  switch (key) {
    case "status": return Number(server.online);
    case "os": return server.os;
    case "name": return server.name;
    case "cpu": return server.cpu_pct;
    case "mem": return ratio(server.mem_used, server.mem_total);
    case "disk": return ratio(server.disk_used, server.disk_total);
    case "traffic": { const reading = trafficReading(server, now); return ratio(reading.used, reading.total); }
    case "rate": return isNumber(server.upload_speed) || isNumber(server.download_speed) ? (server.upload_speed ?? 0) + (server.download_speed ?? 0) : undefined;
  }
}
function Metric({ label, value, title, text }: { label: string; value?: number; title?: string; text?: string }) {
  return <span className="table-metric" title={title} data-label={label}><span>{text ?? percent(value)}</span><span className="track"><i style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></span></span>;
}
function TrafficMetric({ server, now }: { server: ProbeServer; now: number }) {
  const reading = trafficReading(server, now);
  const estimate = reading.estimate;
  const snapshot = reading.snapshot;
  if (estimate) {
    const pct = ratio(reading.used, estimate.total);
    const text = estimate.status === "active" ? `${percent(pct)} 估算` : estimate.status === "recalibrate" ? "需重校" : "已跨期";
    return <Metric label="流量" value={pct} text={text} title={cfsmTrafficTooltip(estimate)} />;
  }
  const title = snapshot ? `人工快照报告或录入时间：${snapshot.reported_at}；${snapshot.used} / ${snapshot.total} ${snapshot.unit}；有效至 ${snapshot.valid_until}，不会自动累计` : `${trafficUsageLabel(server)}：${bytes(reading.used)}${reading.total ? ` / ${bytes(reading.total)}` : ""}`;
  return <Metric label="流量" value={ratio(reading.used, reading.total)} title={title} />;
}
export function ServerList({ nodes, tri, onPing, clients = [], onClientPing, now = Date.now() }: { nodes: { server: ProbeServer; index: number }[]; tri?: ProbePayload["tri_isp"]; onPing: (index: number) => void; clients?: ClientTableRow[]; onClientPing?: (id: string) => void; now?: number }) {
  const [sort, setSort] = useState<{ key: SortKey; direction: number }>();
  const sorted = [...nodes].sort((left, right) => {
    if (!sort) return 0;
    const first = serverSortValue(left.server, sort.key, now), second = serverSortValue(right.server, sort.key, now);
    if (first === undefined) return second === undefined ? 0 : 1;
    if (second === undefined) return -1;
    return sort.direction * (typeof first === "number" && typeof second === "number" ? first - second : String(first).localeCompare(String(second), "zh-CN"));
  });
  return <div className="server-table">
    <div className="table-heading">{columns.map(column => <button key={column.key} className={`column-${column.key}`} aria-label={`按${column.label}排序`} aria-pressed={sort?.key === column.key} onClick={() => setSort({ key: column.key, direction: sort?.key === column.key ? -sort.direction : 1 })}>{column.label}{sort?.key === column.key && (sort.direction === 1 ? <ChevronUp size={10} /> : <ChevronDown size={10} />)}</button>)}<span>延迟</span></div>
    {sorted.map(({ server, index }) => <div key={index} className={`server-row ${server.online ? "" : "offline"}`}>
      <span className="column-status" title={server.online ? "在线" : "离线"}><span className={`status-dot ${server.online ? "" : "down"}`} /></span>
      <span className="column-os"><OsIcon os={server.os} /></span>
      <span className="column-name"><RegionFlag server={server} /><strong><a className="card-link" href={serverDetailHref(server, index)} aria-label={`查看 ${server.name || `节点 ${index + 1}`} 详情`}>{server.name || `节点 ${index + 1}`}</a></strong>{nodeLocation(server) && <span className="node-city" title={nodeLocation(server)}>{nodeLocation(server)}</span>}{!server.online && <small className="negative">离线</small>}</span>
      <Metric label="CPU" value={server.cpu_pct} title={loadAverageTitle(server.loadavg)} />
      <Metric label="内存" value={ratio(server.mem_used, server.mem_total)} title={`${bytes(server.mem_used)} / ${bytes(server.mem_total)}`} />
      <Metric label="硬盘" value={ratio(server.disk_used, server.disk_total)} title={`${bytes(server.disk_used)} / ${bytes(server.disk_total)}`} />
      <TrafficMetric server={server} now={now} />
      <span className="table-speed"><span className="upload"><ChevronUp size={12} />{speed(server.upload_speed)}</span><span className="download"><ChevronDown size={12} />{speed(server.download_speed)}</span></span>
      <button className="table-ping" aria-label={`${server.name || "节点"} 三网延迟`} onClick={() => onPing(index)}><EmeraldPingSummary server={server} index={index} tri={tri} onOpen={() => onPing(index)} compact /></button>
    </div>)}
    {clients.map(({ group, presence, quota, quotaMode, rate }) => {
      const usage = quotaUsage(quota, quotaMode);
      const health = clientHealth(group.samples, now);
      const latency = health.fresh && health.latest?.status === "ok" ? health.latest.delay_ms : undefined;
      const rateTime = rate ? Date.parse(rate.observed_at) : NaN;
      const freshRate = presence === "online" && Number.isFinite(rateTime) && rateTime <= now && now - rateTime <= 30_000 ? rate : undefined;
      const state = presence === "online" ? "在线" : presence === "offline" ? "离线" : "状态未知";
      return <div key={`client-${group.id}`} className={`server-row ${presence === "offline" ? "offline" : ""}`}>
        <span className="column-status" title={state} aria-label={state}><span className={`status-dot ${presence === "offline" ? "down" : presence === "unknown" ? "pending" : ""}`} /></span>
        <span className="column-os" />
        <span className="column-name"><strong>{group.alias}</strong><small>客户端代理 · {state}</small></span>
        <Metric label="CPU" /><Metric label="内存" /><Metric label="硬盘" />
        <Metric label="流量" value={ratio(usage.used, usage.total)} title={quota ? `订阅快照：${bytes(usage.used)} / ${bytes(usage.total)}；更新时间 ${quota.updated_at}，非实时值` : "订阅流量暂无数据"} />
        <span className="table-speed"><span className="upload"><ChevronUp size={12} />{speed(freshRate?.upload_bps)}</span><span className="download"><ChevronDown size={12} />{speed(freshRate?.download_bps)}</span></span>
        <button className="table-ping" aria-label={`查看 ${group.alias} 客户端代理延迟历史`} onClick={() => onClientPing?.(group.id)} title="客户端 URLTest 延迟"><span>代理 {typeof latency === "number" ? `${Math.round(latency)} ms` : health.fresh && health.latest?.status === "failed" ? "失败" : "—"}</span></button>
      </div>;
    })}
  </div>;
}

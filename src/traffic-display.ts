import type { ProbeServer } from './types'
import { bytes } from './emerald-model'

export type TrafficRange = 'period' | 'recent7'

export function billableTraffic(server: ProbeServer): number | undefined {
  return server.traffic_used ?? server.traffic_used_total
}

export function hasTrafficPeriod(server: ProbeServer): boolean {
  return Boolean(server.period_start && server.period_end)
}

export function trafficUsageLabel(server: ProbeServer): string {
  if (
    server.traffic_used_scope === 'configured_period' ||
    hasTrafficPeriod(server)
  ) {
    return '本周期计费用量'
  }
  if (server.traffic_used_scope === 'counter_since_reset') {
    return '计数器重置以来计费用量'
  }
  return '当前计费用量'
}

export function trafficSourceLabel(server: ProbeServer): string | undefined {
  if (server.traffic_source === 'system') return '系统网卡'
  if (server.traffic_source === 'xray') return 'Xray 节点'
  return undefined
}

export function trafficModeLabel(server: ProbeServer): string | undefined {
  switch (server.traffic_stats_mode) {
    case 'both':
      return '上行 + 下行'
    case 'upload':
      return '仅上行'
    case 'download':
      return '仅下行'
    case 'max':
      return '上/下行取较大值'
    default:
      return undefined
  }
}

export function trafficRuleLabel(server: ProbeServer): string {
  const parts = [trafficSourceLabel(server), trafficModeLabel(server)].filter(
    (value): value is string => Boolean(value)
  )
  return parts.length > 0 ? parts.join(' · ') : '主控计费口径'
}

export function trafficFormulaLabel(server: ProbeServer): string | undefined {
  if (
    server.traffic_used_up === undefined ||
    server.traffic_used_down === undefined
  ) {
    return undefined
  }
  const mode = trafficModeLabel(server)
  if (!mode) return undefined
  return server.traffic_adjustment !== undefined
    ? `${mode} + 对账调整`
    : mode
}

export function bootTraffic(server: ProbeServer): {
  uplink?: number
  downlink?: number
} {
  return {
    uplink: server.boot_traffic_up ?? server.cumulative_up,
    downlink: server.boot_traffic_down ?? server.cumulative_down,
  }
}

export function dailyTrafficRows(
  server: ProbeServer,
  range: TrafficRange
): NonNullable<ProbeServer['daily_traffic']> {
  const rows = [...(server.daily_traffic || [])].sort((left, right) =>
    left.date.localeCompare(right.date)
  )
  if (
    range === 'period' &&
    server.period_start &&
    server.period_end
  ) {
    return rows.filter(
      (row) =>
        row.date >= server.period_start! && row.date < server.period_end!
    )
  }
  return rows.slice(-7)
}

/** A manually recorded provider reading; never extrapolate beyond its stated interval. */
export function cfsmTrafficSnapshot(server: ProbeServer, now: number) {
  const s = server.cfsm_traffic_snapshot
  if (!s || !Number.isFinite(now) || !Number.isFinite(s.used) || s.used < 0 || !Number.isFinite(s.total) || s.total <= 0 || s.unit !== 'GB') return undefined
  const observed = Date.parse(s.reported_at), until = Date.parse(s.valid_until)
  if (!Number.isFinite(observed) || !Number.isFinite(until) || now < observed || now >= until || observed >= until) return undefined
  return s
}

export type CfsmTrafficEstimate = {
  status: 'active' | 'recalibrate' | 'expired'
  reason?: string
  used?: number
  lastEstimatedUsed: number
  total: number
  unitBase: 1000 | 1024
  baselineUsed: number
  deltaRx: number
  deltaTx: number
  baselineAt: string
  validUntil: string
  lastSyncedAt: string
}

const validTrafficNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

export function formatCfsmTrafficAmount(value: number, unitBase: 1000 | 1024, includeUnit = true): string {
  const giga = unitBase ** 3
  const unit = unitBase === 1024 ? 'GiB' : 'GB'
  if (value >= giga) {
    const amount = value / giga
    const text = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/\.?0+$/, '')
    return includeUnit ? `${text} ${unit}` : text
  }
  return bytes(value, unitBase)
}

export function cfsmTrafficQuantity(estimate: CfsmTrafficEstimate, allowance?: string): string {
  const unit = estimate.unitBase === 1024 ? 'GiB' : 'GB'
  const totalText = formatCfsmTrafficAmount(estimate.total, estimate.unitBase, true)
  if (estimate.status === 'active' && estimate.used !== undefined) {
    const usedText = estimate.used >= estimate.unitBase ** 3
      ? formatCfsmTrafficAmount(estimate.used, estimate.unitBase, false)
      : bytes(estimate.used, estimate.unitBase)
    const tag = estimate.unitBase === 1000 ? '暂按 GB 估算' : '估算'
    return `${usedText} / ${totalText} · ${tag}`
  }
  if (estimate.status === 'recalibrate') {
    return `需重校 / ${totalText}`
  }
  return `已跨期 / ${allowance || totalText || unit}`
}

export function cfsmTrafficEstimate(server: ProbeServer, now: number): CfsmTrafficEstimate | undefined {
  const t = server.cfsm_traffic
  if (!t || !Number.isFinite(now)) return undefined
  if (!validTrafficNumber(t.baseline_used_bytes) || !validTrafficNumber(t.total_bytes) || t.total_bytes <= 0 ||
      !validTrafficNumber(t.accumulated_rx) || !validTrafficNumber(t.accumulated_tx) || !validTrafficNumber(t.estimated_used_bytes)) {
    return undefined
  }
  const baselineAt = Date.parse(t.baseline_at)
  const validUntil = Date.parse(t.valid_until)
  const lastSynced = Date.parse(t.last_synced_at)
  if (!Number.isFinite(baselineAt) || !Number.isFinite(validUntil) || !Number.isFinite(lastSynced) || baselineAt >= validUntil || now < baselineAt) {
    return undefined
  }
  const unitBase: 1000 | 1024 = t.unit_base === 1024 ? 1024 : 1000
  const status: CfsmTrafficEstimate['status'] =
    now >= validUntil || t.status === 'expired'
      ? 'expired'
      : t.status === 'recalibrate'
        ? 'recalibrate'
        : 'active'
  const reason = status === 'expired' ? (t.reason ?? 'period_ended') : t.reason
  return {
    status,
    reason,
    used: status === 'active' ? t.estimated_used_bytes : undefined,
    lastEstimatedUsed: t.estimated_used_bytes,
    total: t.total_bytes,
    unitBase,
    baselineUsed: t.baseline_used_bytes,
    deltaRx: t.accumulated_rx,
    deltaTx: t.accumulated_tx,
    baselineAt: t.baseline_at,
    validUntil: t.valid_until,
    lastSyncedAt: t.last_synced_at,
  }
}

export function trafficRecalibrationLabel(reason?: string): string {
  switch (reason) {
    case 'counter_reset':
      return '累计计数回退或网卡变化'
    case 'reboot':
      return '机器重启导致计数器重置'
    case 'missing_counters':
    case 'missing_boot_time':
      return '上报缺少累计计数或启动时间'
    case 'overflow':
      return '累计字节超出安全整数范围'
    case 'concurrent_activation':
      return '基线激活期间收到并发上报'
    case 'out_of_order_unverifiable':
      return '乱序上报无法验证严格前序连续性'
    case 'period_ended':
      return '已跨账期或基线已过期'
    default:
      return '无法可靠衔接累计增量'
  }
}

function formatHktOrIso(iso: string): string {
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  return `${new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Hong_Kong',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(ms)} HKT`
}

export function cfsmTrafficTooltip(estimate: CfsmTrafficEstimate): string {
  const unitNote = estimate.unitBase === 1000 ? '暂按十进制 GB（10^9）估算，可通过重校修正' : '按二进制 GiB（1024^3）估算'
  if (estimate.status === 'active') {
    return `${unitNote}（服务商基线 + CFSM 双向累计 RX/TX 增量，非实时账单）；基线 ${formatCfsmTrafficAmount(estimate.baselineUsed, estimate.unitBase)}（${formatHktOrIso(estimate.baselineAt)}）；增量 ↓ ${bytes(estimate.deltaRx, estimate.unitBase)} + ↑ ${bytes(estimate.deltaTx, estimate.unitBase)}；同步至 ${formatHktOrIso(estimate.lastSyncedAt)}；保守截止至 ${formatHktOrIso(estimate.validUntil)}（不代表服务商实际重置时刻）`
  }
  if (estimate.status === 'recalibrate') {
    return `流量累计已停止，需要重校基线（${trafficRecalibrationLabel(estimate.reason)}）；中断前最后估算：${formatCfsmTrafficAmount(estimate.lastEstimatedUsed, estimate.unitBase)}（${formatHktOrIso(estimate.lastSyncedAt)}）`
  }
  return `本期基线已过期（保守截止至 ${formatHktOrIso(estimate.validUntil)}，不代表服务商实际重置时刻），已停止累计，需重校新周期基线`
}

export function trafficReading(server: ProbeServer, now: number) {
  const snapshot = cfsmTrafficSnapshot(server, now)
  const estimate = cfsmTrafficEstimate(server, now)
  if (estimate) {
    if (snapshot && Date.parse(snapshot.reported_at) > Date.parse(estimate.baselineAt)) {
      return { used: snapshot.used, total: snapshot.total, snapshot, estimate: undefined }
    }
    return { used: estimate.used, total: estimate.total, snapshot: undefined, estimate }
  }
  if (snapshot) return { used: snapshot.used, total: snapshot.total, snapshot, estimate: undefined }
  return { used: billableTraffic(server), total: server.traffic_limit, snapshot: undefined, estimate: undefined }
}

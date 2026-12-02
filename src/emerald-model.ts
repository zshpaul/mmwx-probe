import type { ProbeServer } from "./types";
import { clientGroupCalendarDays } from "./client-latency-prices";
import type { ProbeMetricPoint } from "./conn-sparkline";
import { probeRangeBucketCount, probeRangeBucketSec } from "./probe-ranges";
import { resourceHistoryFromSeries, type ResourceSeriesInput } from "./resource-history";
import { cityDisplay, frankfurtDisplay } from "./location-display";

export const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
export const ratio = (used?: number, total?: number) => isNumber(used) && isNumber(total) && total > 0 ? Math.min(100, Math.max(0, used / total * 100)) : undefined;
export const percent = (value?: number) => isNumber(value) ? `${value.toFixed(1)}%` : "—";
export function bytes(value?: number, base = 1024) {
  if (!isNumber(value)) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let amount = Math.max(0, value), unit = 0;
  while (amount >= base && unit < units.length - 1) { amount /= base; unit++; }
  return `${amount.toFixed(unit > 1 ? 1 : 0)} ${units[unit]}`;
}
export const speed = (value?: number) => isNumber(value) ? `${bytes(value)}/s` : "—";
export const locationName = (server: Partial<ProbeServer>) => [server.region_name || server.region || server.region_country, server.region_city].filter((value): value is string => !!value).map(frankfurtDisplay).join(" · ");
export function nodeLocation(server: Partial<ProbeServer>): string {
  const location = [server.region_city, server.region_name, server.region].find(value => value?.trim() && !/^(unknown|未知|[-—]+)$/i.test(value.trim()))?.trim() || "";
  return cityDisplay(location);
}
export function uptime(value?: number) {
  if (!isNumber(value) || value < 0) return undefined;
  const days = Math.floor(value / 86400);
  const hours = Math.floor(value % 86400 / 3600);
  const minutes = Math.floor(value % 3600 / 60);
  return `${days ? `${days} 天 ` : ""}${hours ? `${hours} 小时 ` : ""}${!days && !hours ? `${minutes} 分钟` : ""}`.trim();
}
export const cycleNames = { month: "月", quarter: "季度", half_year: "半年", year: "年", two_year: "两年", three_year: "三年", permanent: "永久" };
const cycleDays = { month: 30, quarter: 90, half_year: 180, year: 365, two_year: 730, three_year: 1095, permanent: 0 };
const symbols: Record<string, string> = { CNY: "¥", USD: "$", HKD: "HK$", EUR: "€", GBP: "£", JPY: "¥" };
export function expiryTime(server: Partial<ProbeServer>, now: number): number | undefined {
  if (server.expires_at) {
    const explicit = Date.parse(server.expires_at);
    return Number.isFinite(explicit) ? explicit : undefined;
  }
  if (server.cfsm_next_renewal_at) {
    const explicit = Date.parse(server.cfsm_next_renewal_at);
    return Number.isFinite(explicit) ? explicit : undefined;
  }
  if (!Number.isFinite(now)) return undefined;
  const local = new Date(now + 8 * 3600_000);
  const year = local.getUTCFullYear(), month = local.getUTCMonth();
  if (server.cfsm_expiry_rule === "monthly_1_1500_hkt") {
    const current = Date.UTC(year, month, 1, 7);
    return now < current ? current : Date.UTC(year, month + 1, 1, 7);
  }
  if (server.cfsm_expiry_rule !== "day_after_30_1000_hkt") return undefined;
  const candidate = (offset: number) => {
    const first = new Date(Date.UTC(year, month + offset, 1));
    const y = first.getUTCFullYear(), m = first.getUTCMonth();
    if (new Date(Date.UTC(y, m + 1, 0)).getUTCDate() < 30) return undefined;
    return Date.UTC(y, m, 31, 2); // 30th + one day at 10:00 Hong Kong
  };
  const prior = candidate(-1);
  if (prior !== undefined && now < prior) return prior;
  const current = candidate(0);
  if (current === undefined) return undefined;
  return now < current ? current : candidate(1);
}
export function financeSummary(servers: (Partial<ProbeServer> & { expiry_date?: string })[], now: number, calendarDates = false) {
  const totals = new Map<string, { currency: string; total: number; monthly: number; remaining: number; priced: number; periodic: number; estimated: number }>();
  for (const server of servers) {
    const price = isNumber(server.renewal_price_cny) ? server.renewal_price_cny : server.renewal_price;
    const currency = isNumber(server.renewal_price_cny) ? "CNY" : server.renewal_currency || (price === 0 ? "未指定币种" : undefined);
    if (!currency || !isNumber(price) || price < 0) continue;
    const group = totals.get(currency) || { currency, total: 0, monthly: 0, remaining: 0, priced: 0, periodic: 0, estimated: 0 };
    group.total += price;
    group.priced++;
    const days = server.renewal_cycle ? cycleDays[server.renewal_cycle] : undefined;
    const expiry = expiryTime(server, now) ?? NaN;
    const remainingDays = calendarDates && server.expiry_date !== undefined
      ? clientGroupCalendarDays(server.expiry_date, now)
      : Number.isFinite(expiry) && Number.isFinite(now) ? (expiry - now) / 86400000 : undefined;
    if (price === 0) {
      group.periodic++;
      group.estimated++;
    } else if (days) {
      group.periodic++;
      group.monthly += price / days * 30;
      if (remainingDays !== undefined) {
        group.remaining += price * Math.max(0, remainingDays) / days;
        group.estimated++;
      }
    }
    totals.set(currency, group);
  }
  return [...totals.values()];
}
export type PriceCard = { label: string; value: string; unit?: string; title?: string; tone?: string };
export function cfsmRenewalDays(server: Partial<ProbeServer>, now: number): number | undefined {
  if (server.cfsm_renewal_day === undefined || !Number.isFinite(now)) return undefined;
  if (server.cfsm_next_renewal_at) {
    const at = Date.parse(server.cfsm_next_renewal_at);
    return Number.isFinite(at) && at >= now ? Math.ceil((at - now) / 86400_000) : undefined;
  }
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Hong_Kong", year: "numeric", month: "numeric", day: "numeric" }).formatToParts(now);
  const part = (name: string) => Number(parts.find(item => item.type === name)?.value);
  const year = part("year"), month = part("month"), day = part("day"), target = server.cfsm_renewal_day;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (target > lastDay || target < day) return undefined;
  return target - day;
}
export function priceCards(server: Partial<ProbeServer>, now: number): PriceCard[] {
  const currency = isNumber(server.renewal_price_cny) ? "CNY" : server.renewal_currency;
  const price = isNumber(server.renewal_price_cny) ? server.renewal_price_cny : server.renewal_price;
  const hasPrice = isNumber(price) && price >= 0 && !!currency;
  const free = price === 0 || (server.renewal_cycle === "permanent" && server.renewal_price == null && server.renewal_price_cny == null);
  const money = (amount: number) => `${symbols[currency!] || ""}${amount.toFixed(2)}`;
  const days = server.renewal_cycle ? cycleDays[server.renewal_cycle] : undefined;
  const expiration = expiryTime(server, now) ?? NaN;
  const remaining = Number.isFinite(expiration) ? (expiration - now) / 86400000 : undefined;
  const cards: PriceCard[] = [];
  if (free) cards.push({ label: "节点价格", value: "免费" });
  else if (hasPrice) cards.push({ label: "节点价格", value: money(price), unit: `${currency}${server.renewal_cycle ? ` / ${cycleNames[server.renewal_cycle]}` : ""}`, title: server.cfsm_price_note });
  if (hasPrice && !free && days) cards.push({ label: "月均支出", value: money(price / days * 30), unit: `${currency} / 月`, title: `按 ${days} 天计费周期折算 30 天月均支出，非实际账单` });
  if (remaining !== undefined) cards.push({ label: "剩余时间", value: remaining <= 0 ? "已到期" : `${Math.ceil(remaining)}`, unit: remaining > 0 ? "天" : undefined, tone: remaining > 7 ? "positive" : "warning", title: `到期时间（香港时间${server.cfsm_expiry_rule && !server.expires_at && !server.cfsm_next_renewal_at ? "，规则推算" : ""}）：${new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Hong_Kong", dateStyle: "medium", timeStyle: "medium", hour12: false }).format(expiration)}` });
  else if (server.renewal_cycle === "permanent") cards.push({ label: "剩余时间", value: "长期" });
  if (hasPrice && !free && days && remaining !== undefined) cards.push({ label: "剩余价值", value: money(price * Math.max(0, remaining) / days), unit: currency, title: `按剩余天数 / ${days} 天周期估算${server.cfsm_expiry_rule && !server.expires_at && !server.cfsm_next_renewal_at ? "；到期时间按香港时间规则推算" : ""}，非可退款金额` });
  return cards;
}

export const detailRanges = ["1h", "6h", "12h", "24h"] as const;
export type DetailRange = typeof detailRanges[number] | "7d" | "30d";
export const cfsmDetailRanges: DetailRange[] = [...detailRanges, "7d", "30d"];
export const requestRange = (range: DetailRange) => range === "12h" ? "24h" : range;
export type SystemResponse = {
  success?: boolean;
  generated_at?: number;
  bucket_sec?: number;
  buckets?: number;
  series?: ResourceSeriesInput & Record<string, ProbeMetricPoint[] | undefined>;
};
export type ChartRow = Record<string, number | null>;
export function historyRows(system: SystemResponse | undefined, range: DetailRange, now = Date.now() / 1000): ChartRow[] {
  const requested = requestRange(range);
  const bucket = isNumber(system?.bucket_sec) && system.bucket_sec > 0 ? system.bucket_sec : probeRangeBucketSec(requested);
  const count = isNumber(system?.buckets) && system.buckets > 0 ? Math.min(10000, Math.floor(system.buckets)) : probeRangeBucketCount(requested);
  const generated = isNumber(system?.generated_at) ? system.generated_at : Math.floor(now);
  const resource = resourceHistoryFromSeries(system?.series, generated, bucket, count);
  const keys = ["mem_used", "disk_used", "upload_speed", "download_speed", "tcp_connections", "udp_connections"];
  const maps = Object.fromEntries(keys.map(key => [key, new Map(system?.series?.[key]?.map(point => [point.t, point.value]))]));
  const end = resource.times.at(-1) ?? generated;
  const start = end - Number.parseInt(range, 10) * (range.endsWith("d") ? 86400 : 3600);
  return resource.times.flatMap((time, index) => {
    if (time <= start) return [];
    const row: ChartRow = { time, cpu: isNumber(resource.cpu[index]) ? resource.cpu[index] : null };
    for (const key of keys) {
      const value = maps[key].get(time);
      row[key] = isNumber(value) && value >= 0 ? value / (key.endsWith("_used") ? 1024 ** 3 : key.endsWith("_speed") ? 1024 ** 2 : 1) : null;
    }
    return [row];
  });
}

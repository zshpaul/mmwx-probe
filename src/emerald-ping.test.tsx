import { renderToStaticMarkup } from "react-dom/server";
import { EmeraldPingSummary, PingHistory, PingPanels } from "./EmeraldPing";
import { pingSummary, pingHistoryRows, pingSampleTooltip, pingTone, smoothPingRows } from "./emerald-ping";
import { financeSummary } from "./emerald-model";
import type { ProbeServer } from "./types";
import { shouldPrefetchPingHistory } from "./use-ping-history";

function check(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}
const server: ProbeServer = { name: "Example", online: true, ping: [
  { isp: "telecom", label: "电信", current_ms: 20, loss_pct: 0, buckets: [{ ms: 10, loss: 0 }, { ms: -1, loss: 100 }] },
  { isp: "unicom", label: "联通", current_ms: 40, loss_pct: 0, buckets: [{ ms: 30, loss: 0 }, { ms: 40, loss: 0 }] },
] };
const stats = pingSummary(server.ping!);
check(stats.latency === 30 && stats.loss === 25, "Timeout must contribute loss without inventing latency");
check(stats.bars[1].latency === 40 && stats.bars[1].loss === 50, "Aligned carrier sampling failed");
const missing = pingSummary([{ label: "Missing", current_ms: -1, loss_pct: -1, buckets: [{ ms: -1, loss: -1 }] }]);
check(missing.latency === undefined && missing.loss === undefined, "Missing data must not become zero");
check(pingSummary([]).bars.length === 10, "Empty display must retain ten muted slots");
check(pingTone(240, "latency") === "level-3" && pingTone(9.1, "loss") === "level-4", "Emerald thresholds changed");
const markup = renderToStaticMarkup(<EmeraldPingSummary server={server} onOpen={() => {}} />);
for (const text of ["三网", "20ms", "40ms", "—", "加载中", "Example 延迟"]) check(markup.includes(text), `Missing card content: ${text}`);
check(!markup.includes("采样 1"), "Sequence tooltip must not remain");
const cfsm = { ...server, cfsm_id: "cfsm-1", ping: [
  { ...server.ping![0], key: "ct" },
  { ...server.ping![1], key: "cu" },
  { key: "node_1_v6", isp: "telecom", label: "电信 IPv6", current_ms: 999, loss_pct: 0, buckets: [] },
] };
const cfsmMarkup = renderToStaticMarkup(<EmeraldPingSummary server={cfsm} onOpen={() => {}} />);
check(cfsmMarkup.includes("20ms") && cfsmMarkup.includes("40ms") && cfsmMarkup.includes("ping-panels"), "CFSM snapshot and history panels must remain visible");
check(!cfsmMarkup.includes("999ms"), "CFSM homepage must show IPv4 only");
const cfsmWithLegacyTargets = renderToStaticMarkup(<EmeraldPingSummary server={cfsm} tri={{ enabled: true, targets: [{ isp: "telecom", key: "legacy-target", label: "旧目标" }] }} onOpen={() => {}} />);
check(cfsmWithLegacyTargets.includes("20ms") && !cfsmWithLegacyTargets.includes("旧目标"), "CFSM snapshot must use its own carrier identity");
check(!cfsmMarkup.includes("加载中") && cfsmMarkup.includes("ping-sample missing"), "CFSM history slots must remain missing without a request");
check(!shouldPrefetchPingHistory(cfsm, false) && !shouldPrefetchPingHistory(cfsm, true), "CFSM cards must not prefetch");
for (const id of ["cfsm-1", "cfsm-2"]) {
  const dialog = renderToStaticMarkup(<PingHistory server={{...cfsm, cfsm_id:id}} index={0} />);
  for (const range of ["1H", "6H", "12H", "24H"]) check(dialog.includes(`>${range}</button>`), `Missing ${range}`);
  check(!dialog.includes(">7D</button>") && !dialog.includes(">30D</button>"), "CFSM dialog must not offer long ranges");
  check(!dialog.includes("三网结果为 Agent") && dialog.includes("丢包率") && !dialog.includes("并非 IP 层丢包率") && !dialog.includes("Agent 最近最多六次探测"), "CFSM dialog must keep label without verbose failure-rate tooltip");
}
const detail = renderToStaticMarkup(<PingHistory server={cfsm} index={0} showRoutes />);
check(!detail.includes(">7D</button>") && !detail.includes(">30D</button>") && !detail.includes("三网结果为 Agent") && detail.includes("丢包率") && !detail.includes("并非 IP 层丢包率") && !detail.includes("Agent 最近最多六次探测"), "CFSM detail ping history must match the dialog");
check(cfsmMarkup.includes("丢包率") && !cfsmMarkup.includes("并非 IP 层丢包率") && !cfsmMarkup.includes("Agent 最近最多六次探测"), "CFSM card must keep label without verbose failure-rate tooltip");
const summaryNode: ProbeServer = { ...cfsm, last_seen: "2026-12-02T02:00:00Z", ping_summary: [Array.from({length:60}, (_, i) => i === 59 ? [100, 0] : [-1, -1]), Array.from({length:60}, (_, i) => i === 59 ? [-1, 100] : [-1, -1])] };
const summaryMarkup = renderToStaticMarkup(<EmeraldPingSummary server={summaryNode} onOpen={() => {}} />);
check(summaryMarkup.includes("100 ms") && summaryMarkup.includes("50.0%"), "CFSM summary must preserve real failure and missing values");
check(!renderToStaticMarkup(<EmeraldPingSummary server={{...summaryNode, online:false}} onOpen={() => {}} />).includes("100 ms"), "Offline snapshot must not appear current");
check(shouldPrefetchPingHistory(server, false) && !shouldPrefetchPingHistory(server, true), "Legacy card and list polling must remain unchanged");
const timed = pingSummary(server.ping!, { generated_at: 36059, bucket_sec: 1800 });
check(timed.bars[0].time === 34200 && timed.bars[1].time === 35100, "Segments must use time boundaries, not last samples");
const clock = new Date(2026, 10, 10, 9, 8, 7).getTime() / 1000;
check(pingSampleTooltip(clock, 165.8, "latency") === "09:08:07\n166 ms", "Local latency time format");
check(pingSampleTooltip(clock, 2.54, "loss") === "09:08:07\n2.5%", "Local loss time format");
check(pingSampleTooltip(clock, undefined, "loss") === "09:08:07 N/A", "Missing loss");
check(pingSampleTooltip(clock, undefined, "latency") === "09:08:07 N/A", "Missing latency");
check(pingSampleTooltip(undefined, 1, "latency") === "时间未知", "Do not invent a timestamp");
const many = pingSummary([{ label: "test", current_ms: 1, loss_pct: 0, buckets: Array.from({ length: 12 }, (_, index) => ({ ms: index, loss: 0 })) }], { generated_at: 36000, bucket_sec: 300 });
check(many.bars.length === 10 && many.bars[1].time === 33030 && many.bars[0].latency === .5, "Time segmentation must match Emerald");
check(!renderToStaticMarkup(<EmeraldPingSummary server={{ ...server, online: false }} onOpen={() => {}} />).includes("20ms"), "Offline current values must not look live");
const rows = pingHistoryRows({ generated_at: 36000, bucket_sec: 1800, buckets: 2, all_series: server.ping }, 12);
check(rows.length === 2 && rows[0].time === 34200 && rows[1].latency0 === null && rows[1].loss0 === 100, "History time metadata or loss gap failed");
check(pingHistoryRows({ all_series: server.ping }, 1).length === 0, "No timestamps may be invented");
const smoothed = smoothPingRows([{ latency0: 10 }, { latency0: null }, { latency0: 20 }], ["latency0"]);
check(smoothed[1].latency0 === null && smoothed[2].latency0 === 20, "Smoothing must preserve missing samples");
const now = Date.parse("2026-11-10T00:00:00Z");
const finance = financeSummary([
  { online: true, renewal_price_cny: 365, renewal_cycle: "year", expires_at: "2026-11-20T00:00:00Z" },
  { online: false, renewal_price: 100, renewal_currency: "USD", renewal_cycle: "year", expires_at: "2026-11-20T00:00:00Z" },
  { online: true, renewal_price: 99 },
], now);
check(finance.length === 2 && finance[0].remaining === 10 && finance[0].monthly === 30 && finance[1].currency === "USD", "Currency separation or remaining value calculation failed");
check(financeSummary([{ online: true, renewal_price_cny: 99 }], now)[0].periodic === 0, "Unknown billing cycle must not imply a measured zero monthly cost");

const clientMarkup = renderToStaticMarkup(<PingPanels name="Client" bars={[]} client onOpen={() => {}} />);
check(clientMarkup.includes("\u672a\u6d4b\u91cf\u4e22\u5305") && !clientMarkup.includes("0.0%"), "Client loss must be unavailable, not a measured zero");

import { renderToStaticMarkup } from "react-dom/server";
import { cfsmRenewalDays, financeSummary, locationName, nodeLocation, priceCards } from "./emerald-model";
import { ServerCard } from "./App";
import { ServerList, serverSortValue } from "./ServerList";
import { ServerDetails } from "./ServerDetails";
import { fleetFinance } from "./FleetSummary";
import type { ProbeServer } from "./types";

function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`Expected ${expected}, received ${actual}`);
}
equal(nodeLocation({ online: true, region_city: "Los Angeles", region_name: "California", region: "US" }), "洛杉矶");
equal(nodeLocation({ online: true, region_city: "San Jose" }), "圣何塞");
equal(nodeLocation({ online: true, region_city: "Osaka" }), "大阪");
equal(nodeLocation({ online: true, region_city: " ", region_name: "Osaka", region: "JP" }), "大阪");
equal(nodeLocation({ online: true, region_city: "", region_name: "", region: "Custom region" }), "Custom region");
equal(nodeLocation({ online: true, region_country: "US" }), "");
equal(nodeLocation({ online: true, region_city: "Unknown City" }), "Unknown City");
equal(nodeLocation({ online: true, region_city: "广州" }), "广州");
equal(nodeLocation({ online: true, region_city: " osaka " }), "大阪");
equal(nodeLocation({ online: true }), "");
equal(nodeLocation({ online: true, region_city: "Unknown", region_name: "未知", region: "—" }), "");
for (const city of ["Frankfurt", " frankfurt ", "FRANKFURT AM MAIN", " Frankfurt  am\tMain ", "法兰克福"]) {
  const frankfurt = { online: true, name: "Frankfurt · EU", region_city: city, region_country: "DE" };
  equal(nodeLocation(frankfurt), "法兰克福");
  equal(locationName(frankfurt), "DE · 法兰克福");
  for (const markup of [
    renderToStaticMarkup(<ServerCard server={frankfurt} index={0} now={0} onPing={() => {}} />),
    renderToStaticMarkup(<ServerList nodes={[{ server: frankfurt, index: 0 }]} onPing={() => {}} />),
    renderToStaticMarkup(<ServerDetails server={frankfurt} index={0} updatedAt={0} />),
  ]) {
    equal(markup.includes('class="node-city" title="法兰克福">法兰克福</span>'), true);
    equal(markup.includes("Frankfurt · EU"), true);
    equal(markup.includes('title="DE · 法兰克福"'), true);
  }
}
equal(nodeLocation({ online: true, region_name: " Frankfurt am Main " }), "法兰克福");
equal(nodeLocation({ online: true, region: "FRANKFURT" }), "法兰克福");
equal(nodeLocation({ online: true, region_city: "Frankfurt Airport" }), "Frankfurt Airport");
equal(locationName({ online: true, region_name: "Frankfurt Airport" }), "Frankfurt Airport");
const server = { online: true, name: "Example", region_city: "San Jose", cpu_pct: 5, loadavg: "1.64 1.39 1.20 4/278 41234" };
const card = renderToStaticMarkup(<ServerCard server={server} index={0} now={0} onPing={() => {}} />);
equal(card.includes('class="node-city" title="圣何塞">圣何塞</span>'), true);
equal(card.includes('class="resource-quantity">1.64, 1.39, 1.20</p>'), true);
equal(card.includes('title="1.64 1.39 1.20 4/278 41234"'), true);
const list = renderToStaticMarkup(<ServerList nodes={[{ server, index: 0 }]} onPing={() => {}} />);
equal(list.includes('class="node-city" title="圣何塞">圣何塞</span>'), true);
equal(list.includes("1.64, 1.39, 1.20\n1.64 1.39 1.20 4/278 41234"), true);
const empty = renderToStaticMarkup(<ServerCard server={{ online: true }} index={0} now={0} onPing={() => {}} />);
equal(empty.includes('class="node-city"'), false);
const cfsmMetadata: ProbeServer = { cfsm_id:"cfsm-1", name:"COGENT-US", online:true, region_country:"US", region_city:"Los Angeles", renewal_price_cny:2.99, renewal_cycle:"month", cfsm_traffic_reset_day:30, cfsm_traffic_reset_time:"00:05:00", cfsm_traffic_allowance:"100 G", cfsm_renewal_day:31, monthly_rx:100, monthly_tx:200 };
const cfsmCard = renderToStaticMarkup(<ServerCard server={cfsmMetadata} index={0} now={0} onPing={() => {}} />);
const cfsmDetails = renderToStaticMarkup(<ServerDetails server={cfsmMetadata} index={0} updatedAt={0} />);
for (const markup of [cfsmCard, cfsmDetails]) {
  equal(markup.includes("洛杉矶"), true);
  equal(markup.includes("¥2.99"), true);
  equal(markup.includes("剩余时间"), false);
}
equal(cfsmCard.includes("每月 30 日"), false);
equal(cfsmDetails.includes("每月 30 日"), false);
equal(cfsmCard.includes("— / 100 G"), true);
equal(cfsmCard.includes("续费时间未知"), false);
equal(cfsmCard.includes("0.0%"), false);
const snapshotServer: ProbeServer = { ...cfsmMetadata, cfsm_traffic_snapshot: { used: 4.05, total: 100, unit: "GB", reported_at: "2026-12-02T09:00:00+08:00", valid_until: "2026-12-30T00:05:00+08:00" } };
const snapshotCard = (at: string) => renderToStaticMarkup(<ServerCard server={snapshotServer} index={0} now={Date.parse(at)} onPing={() => {}} />);
equal(snapshotCard("2026-12-02T09:00:00+08:00").includes("4.05 / 100 GB"), true);
equal(snapshotCard("2026-12-02T09:00:00+08:00").includes("4.0%"), true);
equal(snapshotCard("2026-12-02T09:00:00+08:00").includes("人工快照报告或录入时间"), false);
equal(snapshotCard("2026-12-02T09:00:00+08:00").includes("不会自动累计"), false);
const cfsmRuleCard = renderToStaticMarkup(<ServerCard server={{ ...cfsmMetadata, cfsm_expiry_rule: "day_after_30_1000_hkt", cfsm_price_note: "价格说明不应该出现" }} index={0} now={Date.parse("2026-12-02T09:00:00+08:00")} onPing={() => {}} />);
equal(cfsmRuleCard.includes("价格说明不应该出现"), false);
equal(cfsmRuleCard.includes("规则推算"), false);
equal(cfsmRuleCard.includes("到期时间（香港时间）："), true);
equal(snapshotCard("2026-12-02T08:59:59+08:00").includes("4.05 / 100 GB"), false);
equal(snapshotCard("2026-12-30T00:05:00+08:00").includes("— / 100 G"), true);
const snapshotNow = Date.parse("2026-12-02T09:00:00+08:00");
const snapshotList = renderToStaticMarkup(<ServerList nodes={[{server: snapshotServer, index: 0}]} now={snapshotNow} onPing={() => {}} />);
equal(snapshotList.includes("4.0%"), true);
equal(snapshotList.includes("人工快照报告或录入时间"), false);
equal(snapshotList.includes("不会自动累计"), false);
equal(serverSortValue(snapshotServer, "traffic", snapshotNow), 4.05);
equal(serverSortValue(snapshotServer, "traffic", Date.parse("2026-12-30T00:05:00+08:00")), undefined);
equal(serverSortValue({online:true, traffic_used: 25, traffic_limit:100}, "traffic", snapshotNow), 25);
const clientRow = { group: { id: "client-bwh", alias: "COGENT-US", samples: [{ group_id: "client-bwh", group_alias: "COGENT-US", measured_at: "2026-12-02T01:00:00Z", node: null, status: "ok" as const, delay_ms: 123, segment: "a" }] }, presence: "online" as const, rate: { observed_at: "2026-12-02T01:00:00Z", upload_bps: 100, download_bps: 200 }, quota: { version: 1 as const, group_id: "client-bwh", revision: 1, updated_at: "2026-12-02T01:00:00Z", upload_bytes: 10, download_bytes: 20, total_bytes: 100, expires_at: null } };
const combined = renderToStaticMarkup(<ServerList nodes={[{server:snapshotServer,index:0}]} clients={[clientRow]} now={snapshotNow} onPing={() => {}} onClientPing={() => {}} />);
equal((combined.match(/class="table-heading"/g) || []).length, 1);
equal(combined.indexOf('查看 COGENT-US 详情') < combined.indexOf('客户端代理 · 在线'), true);
equal(combined.includes('查看 COGENT-US 客户端代理延迟历史'), true);
equal(combined.includes('代理 123 ms'), true);
equal(combined.includes('30.0%'), true);
const staleClient = renderToStaticMarkup(<ServerList nodes={[]} clients={[clientRow]} now={snapshotNow + 600_000} onPing={() => {}} />);
equal(staleClient.includes('代理 123 ms'), false);
equal(staleClient.includes('30.0%'), true);
equal(staleClient.includes('非实时值'), true);
const zeroCard = renderToStaticMarkup(<ServerCard server={{...snapshotServer, cfsm_traffic_snapshot: {...snapshotServer.cfsm_traffic_snapshot!, used: 0}}} index={0} now={Date.parse("2026-12-02T09:00:00+08:00")} onPing={() => {}} />);
equal(zeroCard.includes("0 / 100 GB"), true);
const datedCard = renderToStaticMarkup(<ServerCard server={{ ...cfsmMetadata, cfsm_next_renewal_at:"2026-12-31T00:00:00+08:00" }} index={0} now={Date.parse("2026-12-01T16:00:00Z")} onPing={() => {}} />);
equal(datedCard.includes("29 天"), true);
const explicitOnly: ProbeServer = { ...cfsmMetadata, cfsm_renewal_day: undefined, cfsm_next_renewal_at: "2026-12-31T00:00:00+08:00" };
const explicitNow = Date.parse("2026-12-01T16:00:00Z");
const explicitCard = renderToStaticMarkup(<ServerCard server={explicitOnly} index={0} now={explicitNow} onPing={() => {}} />);
equal(explicitCard.includes("29 \u5929"), true);
const explicitFinance = fleetFinance([explicitOnly], [], explicitNow)[0];
equal(explicitFinance.estimated, 1);
equal(Math.round(explicitFinance.remaining * 100), 289);
equal(priceCards(explicitOnly, explicitNow).find(card => card.label === "\u5269\u4f59\u4ef7\u503c")?.value, "\u00a52.89");
const cfsmFinance = fleetFinance([cfsmMetadata], [], 0)[0];
equal(cfsmFinance.monthly, 2.99);
equal(cfsmFinance.total, 2.99);
equal(cfsmFinance.priced, 1);
equal(cfsmFinance.estimated, 0);
const dayOnlyCard = renderToStaticMarkup(<ServerCard server={{ ...cfsmMetadata, cfsm_traffic_reset_time:undefined }} index={0} now={0} onPing={() => {}} />);
equal(dayOnlyCard.includes("每月 30 日"), false);
equal(dayOnlyCard.includes("00:05:00"), false);
equal(cfsmRenewalDays(cfsmMetadata, Date.parse("2026-12-01T15:59:59Z")), 30);
equal(cfsmRenewalDays(cfsmMetadata, Date.parse("2026-12-01T16:00:00Z")), 29);
equal(cfsmRenewalDays(cfsmMetadata, Date.parse("2026-12-30T16:00:00Z")), 0);
equal(cfsmRenewalDays(cfsmMetadata, Date.parse("2026-11-15T00:00:00Z")), undefined);
equal(cfsmRenewalDays(cfsmMetadata, Date.parse("2027-02-01T00:00:00Z")), undefined);
equal(cfsmRenewalDays({...cfsmMetadata,cfsm_next_renewal_at:"2026-12-31T00:00:00+08:00"},Date.parse("2026-11-29T16:00:00Z")), 31);
for (const pricing of [{ renewal_price: 0, renewal_currency: "USD" }, { renewal_price: 0 }, { renewal_price_cny: 0 }]) {
  const free: ProbeServer = { online: true, ...pricing, renewal_cycle: "year", expires_at: "2026-11-20T00:00:00Z" };
  const cards = priceCards(free, Date.parse("2026-11-10T00:00:00Z"));
  equal(cards.find(card => card.label === "节点价格")?.value, "免费");
  equal(cards.find(card => card.label === "节点价格")?.unit, undefined);
  equal(cards.some(card => ["月均支出", "剩余价值"].includes(card.label)), false);
  equal(cards.find(card => card.label === "剩余时间")?.value, "10");
  equal(financeSummary([free], 0)[0].total, 0);
  equal(financeSummary([free], 0)[0].monthly, 0);
  const freeCard = renderToStaticMarkup(<ServerCard server={free} index={0} now={0} onPing={() => {}} />);
  const freeDetail = renderToStaticMarkup(<ServerDetails server={free} index={0} updatedAt={0} />);
  equal(freeCard.includes("免费"), true);
  equal(freeDetail.includes("<strong>免费</strong>"), true);
  equal(freeCard.includes("undefined") || freeDetail.includes("undefined"), false);
}
for (const pricing of [{}, { renewal_price: null }, { renewal_price_cny: null }, { renewal_price: null, renewal_price_cny: null }]) {
  const free: ProbeServer = JSON.parse(JSON.stringify({ online: true, renewal_cycle: "permanent", ...pricing }));
  const cards = priceCards(free, 0);
  equal(cards.find(card => card.label === "节点价格")?.value, "免费");
  equal(cards.find(card => card.label === "节点价格")?.unit, undefined);
  equal(cards.find(card => card.label === "剩余时间")?.value, "长期");
  equal(cards.some(card => ["月均支出", "剩余价值"].includes(card.label)), false);
  equal(financeSummary([free], 0).length, 0);
  const paid: ProbeServer = { online: true, renewal_price_cny: 30, renewal_cycle: "month" };
  equal(JSON.stringify(financeSummary([paid, free], 0)), JSON.stringify(financeSummary([paid], 0)));
  equal(renderToStaticMarkup(<ServerCard server={free} index={0} now={0} onPing={() => {}} />).includes("免费"), true);
  equal(renderToStaticMarkup(<ServerDetails server={free} index={0} updatedAt={0} />).includes("<strong>免费</strong>"), true);
}
equal(priceCards({ online: true, renewal_cycle: "month" }, 0).length, 0);
equal(priceCards({ online: true, renewal_cycle: "permanent", renewal_price: 5, renewal_currency: "USD" }, 0)[0].value, "$5.00");
equal(priceCards({ online: true, renewal_cycle: "permanent", renewal_price_cny: 10 }, 0)[0].value, "¥10.00");
equal(priceCards({ online: true, renewal_cycle: "permanent", renewal_price: -1 }, 0).some(card => card.value === "免费"), false);
equal(priceCards({ online: true }, 0).length, 0);
equal(priceCards({ online: true, renewal_price: 0, renewal_cycle: "permanent" }, 0).length, 2);

const gb = 1000 ** 3;
const estimateBase = {
  ...snapshotServer,
  cfsm_traffic: {
    status: "active" as const,
    baseline_used_bytes: 5.95 * gb,
    total_bytes: 100 * gb,
    unit_base: 1000 as const,
    accumulated_rx: 300_000_000,
    accumulated_tx: 200_000_000,
    estimated_used_bytes: 6.45 * gb,
    baseline_at: "2026-12-02T10:46:00+08:00",
    valid_until: "2026-12-30T00:05:00+08:00",
    last_synced_at: "2026-12-02T10:47:00+08:00",
  },
};
const estimateNow = Date.parse("2026-12-02T10:47:00+08:00");
const estimateCard = renderToStaticMarkup(<ServerCard server={estimateBase} index={0} now={estimateNow} onPing={() => {}} />);
const estimateList = renderToStaticMarkup(<ServerList nodes={[{ server: estimateBase, index: 0 }]} now={estimateNow} onPing={() => {}} />);
const estimateDetails = renderToStaticMarkup(<ServerDetails server={estimateBase} index={0} updatedAt={estimateNow} />);
for (const markup of [estimateCard, estimateList, estimateDetails]) {
  equal(markup.includes("估算"), false);
  equal(markup.includes("6.45 / 100 GB") || markup.includes("6.5%"), true);
}
equal(estimateCard.includes("6.5%"), true);
equal(estimateCard.includes("6.45 / 100 GB</p>"), true);
equal(estimateCard.includes("基线 5.95 GB"), false);
equal(estimateCard.includes("保守截止至"), false);
equal(estimateCard.includes("4.05 / 100 GB"), false);
equal(estimateDetails.includes("6.45%"), true);
equal(estimateDetails.includes("6.45 / 100 GB"), true);
equal(estimateDetails.includes("总流量"), true);
equal(estimateDetails.includes("Agent 月度流量"), false);
equal(estimateDetails.includes("周期流量"), false);
equal(estimateDetails.includes("基线"), false);
equal(estimateDetails.includes("保守截止至"), false);
equal(Math.round(Number(serverSortValue(estimateBase, "traffic", estimateNow) ?? 0) * 10), 65);

const gib = 1024 ** 3;
const binaryServer: ProbeServer = {
  ...estimateBase,
  cfsm_traffic: {
    ...estimateBase.cfsm_traffic!,
    baseline_used_bytes: 6 * gib,
    total_bytes: 100 * gib,
    unit_base: 1024,
    accumulated_rx: 300 * 1024 * 1024,
    accumulated_tx: 200 * 1024 * 1024,
    estimated_used_bytes: 6 * gib + 500 * 1024 * 1024,
  },
};
const binaryCard = renderToStaticMarkup(<ServerCard server={binaryServer} index={0} now={estimateNow} onPing={() => {}} />);
equal(binaryCard.includes("6.49 / 100 GiB</p>"), true);
equal(binaryCard.includes("估算"), false);

const recalServer: ProbeServer = {
  ...estimateBase,
  cfsm_traffic: { ...estimateBase.cfsm_traffic!, status: "recalibrate", reason: "counter_reset" },
};
const recalCard = renderToStaticMarkup(<ServerCard server={recalServer} index={0} now={estimateNow} onPing={() => {}} />);
const recalList = renderToStaticMarkup(<ServerList nodes={[{ server: recalServer, index: 0 }]} now={estimateNow} onPing={() => {}} />);
equal(recalCard.includes("需重校 / 100 GB"), true);
equal(recalCard.includes("累计计数回退或网卡变化"), false);
equal(recalList.includes("需重校"), true);
equal(serverSortValue(recalServer, "traffic", estimateNow), undefined);

const expiredEstimateCard = renderToStaticMarkup(<ServerCard server={estimateBase} index={0} now={Date.parse("2026-12-30T00:05:00+08:00")} onPing={() => {}} />);
equal(expiredEstimateCard.includes("已跨期 / 100 G"), true);
equal(expiredEstimateCard.includes("6.45"), false);
equal(serverSortValue(estimateBase, "traffic", Date.parse("2026-12-30T00:05:00+08:00")), undefined);

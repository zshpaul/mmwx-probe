import { bytes, expiryTime, financeSummary, historyRows, priceCards, ratio, requestRange } from "./emerald-model";

const assert = {
  equal(actual: unknown, expected: unknown) {
    if (actual !== expected) throw new Error(`Expected ${expected}, received ${actual}`);
  },
  deepEqual(actual: unknown, expected: unknown) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`Expected ${JSON.stringify(expected)}, received ${JSON.stringify(actual)}`);
  },
};
const now = Date.parse("2026-11-10T00:00:00Z");
assert.deepEqual(priceCards({ online: true }, now), []);
assert.equal(priceCards({ online: true, renewal_price: 5 }, now).length, 0);
assert.equal(ratio(0, 0), undefined);
assert.equal(ratio(200, 100), 100);
assert.equal(bytes(1024), "1 KB");
assert.equal(bytes(1024 ** 2), "1.0 MB");
assert.equal(bytes(1000 * 1024 ** 3), "1000.0 GB");
const prices = priceCards({ online: true, renewal_price_cny: 365, renewal_cycle: "year", expires_at: "2026-11-20T00:00:00Z" }, now);
assert.deepEqual(prices.map(card => card.value), ["¥365.00", "¥30.00", "10", "¥10.00"]);
assert.equal(priceCards({ online: true, renewal_price_cny: 0, renewal_cycle: "month" }, now)[0].value, "免费");
assert.equal(priceCards({ online: true, renewal_price_cny: 10, renewal_cycle: "permanent" }, now).length, 2);
assert.equal(priceCards({ online: true, expires_at: "invalid" }, now).length, 0);
assert.equal(priceCards({ online: true, expires_at: "2026-01-01" }, now)[0].value, "已到期");
const expiryRule = { cfsm_id: "cfsm-1", cfsm_expiry_rule: "day_after_30_1000_hkt" as const, renewal_price_cny: 2.99, renewal_cycle: "month" as const };
const hk = (s: string) => Date.parse(`${s}+08:00`);
assert.equal(expiryTime(expiryRule, hk("2026-12-02T12:00:00")), hk("2026-12-31T10:00:00"));
assert.equal(expiryTime(expiryRule, hk("2026-04-30T12:00:00")), hk("2026-05-01T10:00:00"));
assert.equal(expiryTime(expiryRule, hk("2026-05-01T09:59:59")), hk("2026-05-01T10:00:00"));
assert.equal(expiryTime(expiryRule, hk("2026-05-01T10:00:00")), hk("2026-05-31T10:00:00"));
assert.equal(expiryTime(expiryRule, hk("2027-01-31T10:00:00")), undefined);
assert.equal(expiryTime(expiryRule, hk("2027-02-10T10:00:00")), undefined);
assert.equal(expiryTime({...expiryRule, cfsm_next_renewal_at:"2027-02-28T10:00:00+08:00"}, hk("2027-02-10T10:00:00")), hk("2027-02-28T10:00:00"));
assert.equal(priceCards(expiryRule, hk("2026-05-01T09:59:59")).find(card => card.label === "剩余时间")?.value, "1");
assert.equal(priceCards(expiryRule, hk("2026-05-01T10:00:00")).find(card => card.label === "剩余时间")?.value, "30");
const cfsmPriceCards = priceCards({ ...expiryRule, cfsm_price_note: "按参考中间价折算" }, hk("2026-12-02T12:00:00"));
assert.equal(cfsmPriceCards.find(card => card.label === "节点价格")?.title, undefined);
assert.equal(cfsmPriceCards.find(card => card.label === "剩余时间")?.title?.startsWith("到期时间（香港时间）："), true);
assert.equal(cfsmPriceCards.find(card => card.label === "剩余时间")?.title?.includes("规则推算"), false);
assert.equal(cfsmPriceCards.find(card => card.label === "剩余价值")?.title?.includes("规则推算"), false);
assert.equal(financeSummary([expiryRule], hk("2026-12-02T12:00:00"))[0].estimated, 1);
assert.equal(financeSummary([expiryRule], hk("2027-02-10T12:00:00"))[0].estimated, 0);
const monthlyFirst = { cfsm_id: "cfsm-2", cfsm_expiry_rule: "monthly_1_1500_hkt" as const, renewal_price_cny: 1.68, renewal_cycle: "month" as const };
assert.equal(expiryTime(monthlyFirst, hk("2026-12-01T14:59:59")), hk("2026-12-01T15:00:00"));
assert.equal(expiryTime(monthlyFirst, hk("2026-12-01T15:00:00")), hk("2027-01-01T15:00:00"));
assert.equal(expiryTime(monthlyFirst, hk("2027-02-28T20:00:00")), hk("2027-03-01T15:00:00"));
assert.equal(financeSummary([expiryRule, monthlyFirst], hk("2026-12-02T12:00:00"))[0].priced, 2);
assert.equal(financeSummary([expiryRule, monthlyFirst], hk("2026-12-02T12:00:00"))[0].monthly, 4.67);
assert.equal(requestRange("12h"), "24h");
const end = 172800;
const rows = historyRows({ generated_at: end, bucket_sec: 1800, buckets: 48, series: {
  cpu_pct: [{ t: end, value: 0 }],
  mem_used: [{ t: end, value: 1.5 * 1024 ** 3 }],
  upload_speed: [{ t: end, value: 3 * 1024 ** 2 }],
  tcp_connections: [{ t: end, value: 0 }],
  disk_used: [{ t: end, value: NaN }],
} }, "12h");
assert.equal(rows.length, 24);
assert.equal(rows[0].time, end - 23 * 1800);
assert.equal(rows.at(-1)?.cpu, 0);
assert.equal(rows.at(-1)?.mem_used, 1.5);
assert.equal(rows.at(-1)?.upload_speed, 3);
assert.equal(rows.at(-1)?.tcp_connections, 0);
assert.equal(rows.at(-1)?.disk_used, null);
assert.equal(rows.at(-2)?.cpu, null);
assert.equal(rows.at(-2)?.mem_used, null);

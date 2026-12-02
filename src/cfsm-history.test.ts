const assert = { equal(actual: unknown, expected: unknown) { if (actual !== expected) throw new Error(`Expected ${expected}, got ${actual}`); } };
import { cfsmPingHistory, cfsmSystemHistory } from "./cfsm-history";
import { historyRows } from "./emerald-model";
import { pingHistoryRows } from "./emerald-ping";

async function run() {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ generated_at: 6000, bucket_sec: 60, samples: [
    { minute: 98, server: { online: false, cpu_pct: 25, ping: [{ key: "ct", current_ms: -1, loss_pct: -1 }, { key: "cu", current_ms: -1, loss_pct: 100 }, { key: "cm", current_ms: 42, loss_pct: 0 }] } },
    { minute: 100, server: { online: false, cpu_pct: 30, ping: [{ key: "node_2_v6", current_ms: -1, loss_pct: 100 }, { key: "node_1_v6", current_ms: 0, loss_pct: 0 }, { key: "ct", current_ms: 15, loss_pct: 0 }, { key: "cu", current_ms: -1, loss_pct: 100 }, { key: "cm", current_ms: 45, loss_pct: 16 }, { key: "node_3_v6", current_ms: -1, loss_pct: -1 }] } },
  ] });
  try {
    const ping = await cfsmPingHistory("cfsm-1", "1h", new AbortController().signal);
    assert.equal(ping.all_series?.length, 6);
    assert.equal(ping.all_series?.[3].key, "node_1_v6");
    const rows = pingHistoryRows(ping, 1);
    assert.equal(rows.at(-3)?.loss0, null); // missing is not failure
    assert.equal(rows.at(-3)?.loss1, 100); // observed failure
    assert.equal(rows.at(-2)?.loss1, null); // missing minute
    assert.equal(rows.at(-1)?.latency2, 45);
    assert.equal(rows.at(-3)?.loss3, null); // old sample predates enrollment
    assert.equal(rows.at(-1)?.latency3, 0); // measured zero
    assert.equal(rows.at(-1)?.loss4, 100);
    assert.equal(rows.at(-1)?.loss5, null);
    const system = await cfsmSystemHistory("cfsm-1", "1h", new AbortController().signal);
    const cpu = historyRows(system, "1h");
    assert.equal(cpu.at(-3)?.cpu, 25);
    assert.equal(cpu.at(-2)?.cpu, null);
    assert.equal(cpu.at(-1)?.cpu, 30);
    globalThis.fetch = async () => Response.json({ generated_at: 6000, bucket_sec: 60, ipv6_nodes: true, samples: [] });
    const empty = await cfsmPingHistory("cfsm-1", "1h", new AbortController().signal);
    assert.equal(empty.all_series?.length, 6);
    assert.equal(pingHistoryRows(empty, 1).at(-1)?.loss3, null);
    globalThis.fetch = async () => Response.json({ generated_at: 6000, bucket_sec: 60, samples: [] });
    assert.equal((await cfsmPingHistory("cfsm-2", "1h", new AbortController().signal)).all_series?.length, 3);
  } finally { globalThis.fetch = previous; }
}
void run();

const assert = { equal(actual: unknown, expected: unknown) { if (actual !== expected) throw new Error(`Expected ${expected}, got ${actual}`); } };
import { cfsmPingHistory, cfsmSystemHistory } from "./cfsm-history";
import { historyRows } from "./emerald-model";
import { pingHistoryRows } from "./emerald-ping";

async function run() {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ generated_at: 6000, bucket_sec: 60, samples: [
    { minute: 98, server: { online: false, cpu_pct: 25, ping: [{ current_ms: -1, loss_pct: -1 }, { current_ms: -1, loss_pct: 100 }, { current_ms: 42, loss_pct: 0 }] } },
    { minute: 100, server: { online: false, cpu_pct: 30, ping: [{ current_ms: 15, loss_pct: 0 }, { current_ms: -1, loss_pct: 100 }, { current_ms: 45, loss_pct: 16 }] } },
  ] });
  try {
    const ping = await cfsmPingHistory("cfsm-1", "1h", new AbortController().signal);
    const rows = pingHistoryRows(ping, 1);
    assert.equal(rows.at(-3)?.loss0, null); // missing is not failure
    assert.equal(rows.at(-3)?.loss1, 100); // observed failure
    assert.equal(rows.at(-2)?.loss1, null); // missing minute
    assert.equal(rows.at(-1)?.latency2, 45);
    const system = await cfsmSystemHistory("cfsm-1", "1h", new AbortController().signal);
    const cpu = historyRows(system, "1h");
    assert.equal(cpu.at(-3)?.cpu, 25);
    assert.equal(cpu.at(-2)?.cpu, null);
    assert.equal(cpu.at(-1)?.cpu, 30);
  } finally { globalThis.fetch = previous; }
}
void run();

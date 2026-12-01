import { detailSelectionIndex, pingSelection, pingSelectionIndex, probeView, serverDetailHref } from "./probe-view";
import type { ProbePayload, ProbeServer } from "./types";

function check(condition: boolean, message: string) { if (!condition) throw new Error(message); }
const cfsm: ProbeServer[] = [{ cfsm_id: "cfsm-1", name: "CFSM", online: true }];
const old: ProbeServer = { name: "Legacy", online: true };
const disabled: ProbePayload = { enabled: false, servers: [old] };
check(probeView(undefined, []).page === "loading", "No source still shows loading");
check(probeView(disabled, []).page === "disabled", "Disabled legacy source without CFSM remains disabled");
for (const legacy of [undefined, disabled]) {
  const result = probeView(legacy, cfsm);
  check(result.page === "ready", "CFSM remains accessible when legacy is unavailable or disabled");
  check(result.servers.length === 1 && result.servers[0].cfsm_id === "cfsm-1", "Unavailable legacy data does not hide CFSM or add stale nodes");
}
const both = probeView({ enabled: true, servers: [old] }, cfsm);
check(both.page === "ready" && both.servers[0] === old && both.servers[1] === cfsm[0], "Legacy and CFSM keep their group order");
const chosen = pingSelection(cfsm[0], 0);
const second: ProbeServer = { cfsm_id: "cfsm-2", name: "Second", online: true };
check(pingSelectionIndex([old, second, cfsm[0]], chosen) === 2, "Open CFSM dialog follows its ID after legacy arrives and CFSM nodes reorder");
check(pingSelectionIndex([old, second], chosen) === undefined, "Removed CFSM does not switch the dialog to another node");
const chosenLegacy = pingSelection(old, 0);
check(pingSelectionIndex([cfsm[0]], chosenLegacy) === undefined, "A legacy selection cannot switch to a CFSM node");
check(detailSelectionIndex([cfsm[0]], 0) === undefined, "Numeric legacy route never selects CFSM when legacy is missing");
check(detailSelectionIndex([old, cfsm[0]], 0) === 0, "Numeric legacy route resolves when legacy arrives");
check(detailSelectionIndex([old, cfsm[0]], 1) === undefined, "Out-of-range legacy route does not select CFSM");
check(detailSelectionIndex([cfsm[0]], "cfsm-1") === 0 && detailSelectionIndex([old, second, cfsm[0]], "cfsm-1") === 2, "CFSM detail follows ID across reordered and late-arriving sources");
check(serverDetailHref(old, 0) === "#server/0" && serverDetailHref(cfsm[0], 1) === "#server/cfsm-1", "Legacy and CFSM links have separate identities");

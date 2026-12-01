import type { ProbePayload, ProbeServer } from "./types";

export function probeView(data: ProbePayload | undefined, cfsmServers: ProbeServer[]) {
  const servers = [...(data?.enabled ? data.servers ?? [] : []), ...cfsmServers];
  const page = data?.enabled || cfsmServers.length ? "ready" : data ? "disabled" : "loading";
  return { page, servers };
}

export type PingSelection = { cfsmId: string } | { legacyIndex: number };

export function serverDetailHref(server: ProbeServer, index: number): string {
  return `#server/${server.cfsm_id || index}`;
}

export function detailSelectionIndex(servers: ProbeServer[], selection?: number | string): number | undefined {
  if (selection === undefined) return undefined;
  if (typeof selection === "string") {
    const index = servers.findIndex(server => server.cfsm_id === selection);
    return index < 0 ? undefined : index;
  }
  const server = servers[selection];
  return Number.isSafeInteger(selection) && selection >= 0 && server && !server.cfsm_id ? selection : undefined;
}

export function pingSelection(server: ProbeServer, index: number): PingSelection {
  return server.cfsm_id ? { cfsmId: server.cfsm_id } : { legacyIndex: index };
}

export function pingSelectionIndex(servers: ProbeServer[], selection?: PingSelection): number | undefined {
  if (!selection) return undefined;
  if ("cfsmId" in selection) {
    const index = servers.findIndex(server => server.cfsm_id === selection.cfsmId);
    return index < 0 ? undefined : index;
  }
  const server = servers[selection.legacyIndex];
  return server && !server.cfsm_id ? selection.legacyIndex : undefined;
}

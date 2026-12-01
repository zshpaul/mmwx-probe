import type { ProbePayload, ProbeServer } from "./types";

export function probeView(data: ProbePayload | undefined, cfsmServers: ProbeServer[]) {
  const servers = [...(data?.enabled ? data.servers ?? [] : []), ...cfsmServers];
  const page = data?.enabled || cfsmServers.length ? "ready" : data ? "disabled" : "loading";
  return { page, servers };
}

import { useEffect, useState } from "react";
import { requestJson } from "./request-json";
import { probePath } from "./probe-path";
import type { ProbeServer } from "./types";

export function useCfsmNodes() {
  const [servers, setServers] = useState<ProbeServer[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    const load = async () => {
      try {
        const result = await requestJson<{ servers: ProbeServer[] }>(probePath("/api/cfsm/nodes"), { cache: "no-store", signal: controller.signal });
        if (!controller.signal.aborted && Array.isArray(result.servers)) {
          setServers(result.servers);
          // With no configuration, check once per page load instead of polling forever.
          if (result.servers.length) timer = window.setTimeout(() => void load(), 30000);
        }
      } catch {
        if (!controller.signal.aborted) {
          setServers(previous => previous.map(server => ({ ...server, online: !!server.last_seen && Date.now() - Date.parse(server.last_seen) <= 180000 })));
          timer = window.setTimeout(() => void load(), 30000);
        }
      }
    };
    void load();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, []);
  return servers;
}

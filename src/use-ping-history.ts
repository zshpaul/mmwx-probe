import { useCallback, useSyncExternalStore } from "react";
import { emptyPingSnapshot, pingCache, pingNodeIdentity } from "./ping-cache";
import type { DetailRange } from "./emerald-model";
import type { ProbeServer } from "./types";

let subscribers = 0;
const visibility = () => pingCache.setVisible(document.visibilityState === "visible");
export const shouldPrefetchPingHistory = (server: ProbeServer, compact: boolean) => !compact && !server.cfsm_id;
export function subscribePingHistory(index: number, range: DetailRange, identity: string, listener: () => void, enabled: boolean, id?: string) {
  if (!enabled) return () => {};
  if (subscribers++ === 0) {
    visibility();
    document.addEventListener("visibilitychange", visibility);
  }
  const unsubscribe = pingCache.subscribe(index, range, listener, identity, id);
  return () => {
    unsubscribe();
    if (--subscribers === 0) document.removeEventListener("visibilitychange", visibility);
  };
}
export function usePingHistory(index: number, server: ProbeServer, range: DetailRange = "1h", enabled = true) {
  const identity = pingNodeIdentity(server);
  const subscribe = useCallback((listener: () => void) => subscribePingHistory(index, range, identity, listener, enabled, server.cfsm_id), [index, range, identity, enabled, server.cfsm_id]);
  const snapshot = useCallback(() => enabled ? pingCache.snapshot(index, range, identity) : emptyPingSnapshot, [index, range, identity, enabled]);
  return useSyncExternalStore(subscribe, snapshot, () => emptyPingSnapshot);
}

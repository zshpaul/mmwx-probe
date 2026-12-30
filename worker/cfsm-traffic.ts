import { authorized } from "./client-latency";

export type TrafficStatus = "active" | "recalibrate" | "expired";

export interface CfsmTrafficStateRow {
  node_id: string;
  baseline_revision: number;
  baseline_used_bytes: number;
  total_bytes: number;
  unit_base: number;
  baseline_at_ms: number;
  valid_until_ms: number;
  baseline_rx: string;
  baseline_tx: string;
  status: TrafficStatus;
  reason: string | null;
  last_received_ms: number;
  last_boot_ms: number | null;
  last_rx: string;
  last_tx: string;
  accumulated_rx: number;
  accumulated_tx: number;
  updated_ms: number;
}

export interface CfsmTrafficView {
  status: TrafficStatus;
  reason?: string;
  baseline_used_bytes: number;
  total_bytes: number;
  unit_base: 1000 | 1024;
  accumulated_rx: number;
  accumulated_tx: number;
  estimated_used_bytes: number;
  baseline_at: string;
  valid_until: string;
  last_synced_at: string;
}

export interface CfsmTrafficEnv {
  CLIENT_LATENCY_DB?: D1Database;
  CFSM_TRAFFIC_TOKEN?: string;
}

type SampleRow = { minute: number; received_ms: number; metrics: string };
type D1RunResult = { meta?: { changes?: number } } | void;

const BOOT_JITTER_TOLERANCE_MS = 30_000;
const DEFAULT_ANCHOR_SKEW_MS = 300_000;
const MAX_ANCHOR_SKEW_MS = 900_000;
const MAX_REPLAY_AGE_MS = 86_400_000;
const MAX_REPLAY_ROWS = 1441;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });

const isMissingTableError = (error: unknown) =>
  error instanceof Error && /no such table:\s*cfsm_traffic_state/i.test(error.message);

/** Validate RFC3339 timestamps with explicit UTC or numeric offset timezone. */
export function validRenewalTime(value: unknown, allowFraction = false): value is string {
  if (typeof value !== "string") return false;
  const pattern = allowFraction
    ? /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/
    : /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/;
  const match = pattern.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return false;
  return !/^[+-]14:(?!00)/.test(match[7]);
}

/** Parse a non-negative integer byte counter from JSON number or decimal string without float coercion. */
export function parseCounter(value: unknown): bigint | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : undefined;
  }
  if (typeof value === "string" && /^\d{1,24}$/.test(value)) {
    return BigInt(value);
  }
  return undefined;
}

function parseBootMs(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === "string" && /^\d{1,16}$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

function freezeState(
  state: CfsmTrafficStateRow,
  status: "recalibrate" | "expired",
  reason: string,
  now: number,
): CfsmTrafficStateRow {
  return { ...state, status, reason, updated_ms: now };
}

/**
 * Advance a node's traffic accumulator from one ordered telemetry sample.
 * Any duplicate, out-of-order, missing, regressed, rebooted, or post-period sample
 * never yields negative deltas or double-counting; unbridgeable gaps freeze accumulation.
 */
export function advanceTrafficState(
  state: CfsmTrafficStateRow,
  metrics: Record<string, unknown>,
  now: number,
): { kind: "noop" } | { kind: "update"; next: CfsmTrafficStateRow } {
  if (state.status !== "active") return { kind: "noop" };
  if (now < state.last_received_ms || now < state.baseline_at_ms) return { kind: "noop" };
  if (now >= state.valid_until_ms) {
    return { kind: "update", next: freezeState(state, "expired", "period_ended", now) };
  }

  const rx = parseCounter(metrics.net_rx);
  const tx = parseCounter(metrics.net_tx);
  if (rx === undefined || tx === undefined) {
    return { kind: "update", next: freezeState(state, "recalibrate", "missing_counters", now) };
  }

  const boot = parseBootMs(metrics.boot_time);
  if (state.last_boot_ms !== null) {
    if (boot === undefined) {
      return { kind: "update", next: freezeState(state, "recalibrate", "missing_boot_time", now) };
    }
    if (Math.abs(boot - state.last_boot_ms) > BOOT_JITTER_TOLERANCE_MS) {
      return { kind: "update", next: freezeState(state, "recalibrate", "reboot", now) };
    }
  }

  const prevRx = BigInt(state.last_rx);
  const prevTx = BigInt(state.last_tx);
  if (now === state.last_received_ms && rx === prevRx && tx === prevTx) {
    return { kind: "noop" };
  }
  if (rx < prevRx || tx < prevTx) {
    return { kind: "update", next: freezeState(state, "recalibrate", "counter_reset", now) };
  }

  const nextAccRx = BigInt(state.accumulated_rx) + (rx - prevRx);
  const nextAccTx = BigInt(state.accumulated_tx) + (tx - prevTx);
  const nextTotal = BigInt(state.baseline_used_bytes) + nextAccRx + nextAccTx;
  if (nextAccRx > MAX_SAFE || nextAccTx > MAX_SAFE || nextTotal > MAX_SAFE) {
    return { kind: "update", next: freezeState(state, "recalibrate", "overflow", now) };
  }

  return {
    kind: "update",
    next: {
      ...state,
      status: "active",
      reason: null,
      last_received_ms: now,
      last_boot_ms: boot ?? state.last_boot_ms,
      last_rx: rx.toString(),
      last_tx: tx.toString(),
      accumulated_rx: Number(nextAccRx),
      accumulated_tx: Number(nextAccTx),
      updated_ms: now,
    },
  };
}

/** Read the current `cfsm_traffic_state` row for a node, returning `undefined` if migration 0007 is not yet applied. */
export async function readTrafficStateRow(
  db: D1Database,
  nodeId: string,
): Promise<CfsmTrafficStateRow | null | undefined> {
  try {
    return (await db.prepare("SELECT * FROM cfsm_traffic_state WHERE node_id = ?").bind(nodeId).first<CfsmTrafficStateRow>()) ?? null;
  } catch (error) {
    if (isMissingTableError(error)) return undefined;
    throw error;
  }
}

async function detectOutOfOrderAnomaly(
  db: D1Database,
  row: CfsmTrafficStateRow,
  metrics: Record<string, unknown>,
  now: number,
): Promise<{ status: "recalibrate" | "expired"; reason: string } | undefined> {
  if (now >= row.valid_until_ms) return { status: "expired", reason: "period_ended" };
  const rx = parseCounter(metrics.net_rx);
  const tx = parseCounter(metrics.net_tx);
  if (rx === undefined || tx === undefined) return { status: "recalibrate", reason: "missing_counters" };
  const boot = parseBootMs(metrics.boot_time);
  if (row.last_boot_ms !== null) {
    if (boot === undefined) return { status: "recalibrate", reason: "missing_boot_time" };
    if (Math.abs(boot - row.last_boot_ms) > BOOT_JITTER_TOLERANCE_MS) {
      return { status: "recalibrate", reason: "reboot" };
    }
  }
  if (rx > BigInt(row.last_rx) || tx > BigInt(row.last_tx) || rx < BigInt(row.baseline_rx) || tx < BigInt(row.baseline_tx)) {
    return { status: "recalibrate", reason: "counter_reset" };
  }
  const minute = Math.floor(now / 60000);
  const prior = await db.prepare(
    "SELECT minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? AND minute <= ? ORDER BY minute DESC LIMIT 2",
  ).bind(row.node_id, minute).all<SampleRow>();
  for (const sample of prior.results) {
    if (sample.received_ms >= now || sample.received_ms < row.baseline_at_ms) continue;
    let parsed: Record<string, unknown>;
    try { parsed = JSON.parse(sample.metrics) as Record<string, unknown>; } catch { continue; }
    const prevRx = parseCounter(parsed.net_rx);
    const prevTx = parseCounter(parsed.net_tx);
    if (prevRx !== undefined && prevTx !== undefined && (rx < prevRx || tx < prevTx)) {
      return { status: "recalibrate", reason: "counter_reset" };
    }
    const prevBoot = parseBootMs(parsed.boot_time);
    if (prevBoot !== undefined && boot !== undefined && Math.abs(boot - prevBoot) > BOOT_JITTER_TOLERANCE_MS) {
      return { status: "recalibrate", reason: "reboot" };
    }
    if (prevRx !== undefined && prevTx !== undefined) break;
  }
  // Per-minute cfsm_samples storage cannot prove no unseen intermediate peak (e.g.
  // 1000 -> 10000 -> 5000 -> 11000) was overwritten in the same minute, so fail closed.
  return { status: "recalibrate", reason: "out_of_order_unverifiable" };
}

// Keep the original local day across short months, using the provider's fixed UTC offset.
export function monthlyTrafficPeriod(firstReset: string, now: number) {
  if (!validRenewalTime(firstReset) || now < Date.parse(firstReset)) return;
  const localAnchor = Date.parse(firstReset.slice(0, 19) + "Z");
  const offset = localAnchor - Date.parse(firstReset);
  const localNow = new Date(now + offset);
  const day = new Date(localAnchor).getUTCDate();
  const boundary = (month: number) => {
    const year = localNow.getUTCFullYear();
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return Date.UTC(year, month, Math.min(day, lastDay)) + localAnchor % 86_400_000 - offset;
  };
  const month = localNow.getUTCMonth();
  const current = boundary(month);
  return now < current
    ? { start: boundary(month - 1), end: current }
    : { start: current, end: boundary(month + 1) };
}

function replaceTrafficState(db: D1Database, existing: CfsmTrafficStateRow, state: CfsmTrafficStateRow) {
  return db.prepare(
    `UPDATE cfsm_traffic_state SET
      baseline_revision=?, baseline_used_bytes=?, total_bytes=?, unit_base=?, baseline_at_ms=?, valid_until_ms=?,
      baseline_rx=?, baseline_tx=?, status=?, reason=?, last_received_ms=?, last_boot_ms=?, last_rx=?, last_tx=?,
      accumulated_rx=?, accumulated_tx=?, updated_ms=?
    WHERE node_id=? AND baseline_revision=? AND last_received_ms=? AND updated_ms=? AND status=?`,
  ).bind(
    state.baseline_revision,
    state.baseline_used_bytes,
    state.total_bytes,
    state.unit_base,
    state.baseline_at_ms,
    state.valid_until_ms,
    state.baseline_rx,
    state.baseline_tx,
    state.status,
    state.reason,
    state.last_received_ms,
    state.last_boot_ms,
    state.last_rx,
    state.last_tx,
    state.accumulated_rx,
    state.accumulated_tx,
    state.updated_ms,
    state.node_id,
    existing.baseline_revision,
    existing.last_received_ms,
    existing.updated_ms,
    existing.status,
  ).run();
}

/** Update `cfsm_traffic_state` for a single report using optimistic CAS on `(baseline_revision, last_received_ms)`. */
export async function updateTrafficOnReport(
  db: D1Database,
  nodeId: string,
  metrics: Record<string, unknown>,
  now: number,
  initialRow?: CfsmTrafficStateRow | null,
  firstReset?: string,
): Promise<void> {
  let pendingAnomaly: { status: "recalibrate" | "expired"; reason: string } | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    let row: CfsmTrafficStateRow | null | undefined;
    if (attempt === 0 && initialRow && initialRow.status === "active") {
      row = initialRow;
    } else {
      row = await readTrafficStateRow(db, nodeId);
      if (row === undefined) return;
    }
    if (!row || now < row.baseline_at_ms) return;
    if (firstReset && now >= row.valid_until_ms && now > row.last_received_ms) {
      const period = monthlyTrafficPeriod(firstReset, now);
      if (period && row.valid_until_ms <= period.start) {
        const rx = parseCounter(metrics.net_rx);
        const tx = parseCounter(metrics.net_tx);
        if (rx === undefined || tx === undefined) return;

        // Anchor at the actual sample. Never charge a delta spanning the reset.
        const result = await replaceTrafficState(db, row, {
          ...row,
          baseline_revision: row.baseline_revision + 1,
          baseline_at_ms: now,
          valid_until_ms: period.end,
          baseline_used_bytes: 0,
          baseline_rx: rx.toString(),
          baseline_tx: tx.toString(),
          last_rx: rx.toString(),
          last_tx: tx.toString(),
          last_boot_ms: parseBootMs(metrics.boot_time) ?? null,
          last_received_ms: now,
          accumulated_rx: 0,
          accumulated_tx: 0,
          status: "active",
          reason: null,
          updated_ms: now,
        }) as D1RunResult;
        if (!result?.meta || result.meta.changes === 1) return;
        pendingAnomaly = undefined;
        continue;
      }
    }
    if (row.status !== "active") return;

    if (now < row.last_received_ms) {
      const anomaly = pendingAnomaly ?? await detectOutOfOrderAnomaly(db, row, metrics, now);
      if (!anomaly) return;
      const freezeResult = await db.prepare(
        `UPDATE cfsm_traffic_state
         SET status = ?, reason = ?, updated_ms = ?
         WHERE node_id = ? AND baseline_revision = ? AND status = 'active'`,
      ).bind(anomaly.status, anomaly.reason, Math.max(now, row.updated_ms), nodeId, row.baseline_revision).run() as D1RunResult;
      if (!freezeResult?.meta || freezeResult.meta.changes === 1) return;
      pendingAnomaly = anomaly;
      continue;
    }

    const step = advanceTrafficState(row, metrics, now);
    if (step.kind === "noop") return;
    const { next } = step;
    if (next.status !== "active" && next.reason) {
      pendingAnomaly = { status: next.status, reason: next.reason };
    }
    const result = await db.prepare(
      `UPDATE cfsm_traffic_state
       SET status = ?, reason = ?, last_received_ms = ?, last_boot_ms = ?, last_rx = ?, last_tx = ?,
           accumulated_rx = ?, accumulated_tx = ?, updated_ms = ?
       WHERE node_id = ? AND baseline_revision = ? AND last_received_ms = ? AND status = 'active'`,
    ).bind(
      next.status,
      next.reason,
      next.last_received_ms,
      next.last_boot_ms,
      next.last_rx,
      next.last_tx,
      next.accumulated_rx,
      next.accumulated_tx,
      next.updated_ms,
      nodeId,
      row.baseline_revision,
      row.last_received_ms,
    ).run() as D1RunResult;
    if (!result?.meta || result.meta.changes === 1) return;
  }
}

function toTrafficView(row: CfsmTrafficStateRow, now: number): CfsmTrafficView {
  const expired = now >= row.valid_until_ms || row.status === "expired";
  const status: TrafficStatus = expired ? "expired" : row.status === "recalibrate" ? "recalibrate" : "active";
  const reason = expired ? (row.reason ?? "period_ended") : (row.reason ?? undefined);
  return {
    status,
    ...(reason ? { reason } : {}),
    baseline_used_bytes: row.baseline_used_bytes,
    total_bytes: row.total_bytes,
    unit_base: row.unit_base === 1024 ? 1024 : 1000,
    accumulated_rx: row.accumulated_rx,
    accumulated_tx: row.accumulated_tx,
    estimated_used_bytes: row.baseline_used_bytes + row.accumulated_rx + row.accumulated_tx,
    baseline_at: new Date(row.baseline_at_ms).toISOString(),
    valid_until: new Date(row.valid_until_ms).toISOString(),
    last_synced_at: new Date(row.last_received_ms).toISOString(),
  };
}

/** Read current traffic baseline states for the given node IDs in a single bounded query. */
export async function readTrafficStates(
  db: D1Database,
  nodeIds: string[],
  now = Date.now(),
): Promise<Map<string, CfsmTrafficView>> {
  const out = new Map<string, CfsmTrafficView>();
  if (!nodeIds.length) return out;
  try {
    const result = await db.prepare(
      "SELECT * FROM cfsm_traffic_state WHERE node_id IN (SELECT value FROM json_each(?))",
    ).bind(JSON.stringify(nodeIds)).all<CfsmTrafficStateRow>();
    for (const row of result.results) out.set(row.node_id, toTrafficView(row, now));
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
  return out;
}

async function readBoundedJson(request: Request, limit: number): Promise<{ ok: true; data: unknown } | { ok: false; status: number }> {
  if (Number(request.headers.get("content-length")) > limit) return { ok: false, status: 413 };
  if (!request.body) return { ok: false, status: 400 };
  try {
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); return { ok: false, status: 413 }; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return { ok: true, data: JSON.parse(new TextDecoder().decode(bytes)) };
  } catch {
    return { ok: false, status: 400 };
  }
}

async function findClosestAnchor(
  db: D1Database,
  nodeId: string,
  observedMs: number,
  maxSkewMs: number,
): Promise<{ ok: true; rx: bigint; tx: bigint; receivedMs: number; bootMs: number | null; minute: number } | { ok: false; nearestAt?: string }> {
  const minute = Math.floor(observedMs / 60000);
  const [beforeRows, afterRows] = await Promise.all([
    db.prepare("SELECT minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? AND minute <= ? ORDER BY minute DESC LIMIT 2").bind(nodeId, minute).all<SampleRow>(),
    db.prepare("SELECT minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? AND minute >= ? ORDER BY minute ASC LIMIT 2").bind(nodeId, minute).all<SampleRow>(),
  ]);
  const seen = new Map<number, SampleRow>();
  for (const row of [...beforeRows.results, ...afterRows.results]) seen.set(row.minute, row);
  let nearestDiff = Infinity;
  let nearestAt: string | undefined;
  let best: { rx: bigint; tx: bigint; receivedMs: number; bootMs: number | null; minute: number; diff: number } | undefined;
  for (const row of seen.values()) {
    const diff = Math.abs(row.received_ms - observedMs);
    if (diff < nearestDiff) {
      nearestDiff = diff;
      nearestAt = new Date(row.received_ms).toISOString();
    }
    if (diff > maxSkewMs) continue;
    let metrics: Record<string, unknown>;
    try { metrics = JSON.parse(row.metrics) as Record<string, unknown>; } catch { continue; }
    const rx = parseCounter(metrics.net_rx);
    const tx = parseCounter(metrics.net_tx);
    if (rx === undefined || tx === undefined) continue;
    if (!best || diff < best.diff || (diff === best.diff && row.received_ms > best.receivedMs)) {
      best = { rx, tx, receivedMs: row.received_ms, bootMs: parseBootMs(metrics.boot_time) ?? null, minute: row.minute, diff };
    }
  }
  return best ? { ok: true, ...best } : { ok: false, nearestAt };
}

const sameSample = (left: SampleRow | null, right: SampleRow | null): boolean =>
  left === right || (!!left && !!right && left.minute === right.minute && left.received_ms === right.received_ms && left.metrics === right.metrics);

async function latestSample(db: D1Database, nodeId: string): Promise<SampleRow | null> {
  return (await db.prepare("SELECT minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? ORDER BY minute DESC LIMIT 1")
    .bind(nodeId).first<SampleRow>()) ?? null;
}

/**
 * Manage per-node CFSM traffic baselines independently of `CFSM_NODES` secrets.
 * Requires `CFSM_TRAFFIC_TOKEN` Bearer auth over HTTPS; anonymous writes are always rejected.
 */
export async function handleTrafficBaseline(
  request: Request,
  env: CfsmTrafficEnv,
  registeredIds: Set<string>,
  now = Date.now(),
): Promise<Response> {
  if (new URL(request.url).protocol !== "https:") return json({ error: "https required" }, 400);
  if (!env.CLIENT_LATENCY_DB || !env.CFSM_TRAFFIC_TOKEN) return json({ error: "not configured" }, 503);
  if (!await authorized(request.headers.get("Authorization"), env.CFSM_TRAFFIC_TOKEN)) {
    return json({ error: "unauthorized" }, 401);
  }
  const db = env.CLIENT_LATENCY_DB;
  const url = new URL(request.url);

  if (request.method === "GET") {
    const nodeId = url.searchParams.get("node_id") || "";
    if (!registeredIds.has(nodeId)) return json({ error: "unknown node" }, 404);
    const row = await db.prepare("SELECT * FROM cfsm_traffic_state WHERE node_id = ?").bind(nodeId).first<CfsmTrafficStateRow>();
    return json({ node_id: nodeId, baseline: row ? { ...toTrafficView(row, now), baseline_revision: row.baseline_revision } : null });
  }

  if (request.method === "DELETE") {
    const nodeId = url.searchParams.get("node_id") || "";
    if (!registeredIds.has(nodeId)) return json({ error: "unknown node" }, 404);
    await db.prepare("DELETE FROM cfsm_traffic_state WHERE node_id = ?").bind(nodeId).run();
    return json({ node_id: nodeId, deleted: true });
  }

  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return json({ error: "content type" }, 415);
  }
  const parsedBody = await readBoundedJson(request, 4096);
  if (!parsedBody.ok) return json({ error: "invalid body" }, parsedBody.status);
  const body = parsedBody.data;
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid body" }, 400);

  const input = body as Record<string, unknown>;
  const allowedKeys = new Set(["node_id", "used_bytes", "total_bytes", "unit_base", "observed_at", "valid_until", "baseline_rx", "baseline_tx", "baseline_boot_ms", "max_skew_ms"]);
  if (Object.keys(input).some(key => !allowedKeys.has(key))) return json({ error: "unknown field" }, 400);

  const nodeId = typeof input.node_id === "string" ? input.node_id : "";
  if (!registeredIds.has(nodeId)) return json({ error: "unknown node" }, 404);

  const usedBytes = input.used_bytes;
  const totalBytes = input.total_bytes;
  const unitBase = input.unit_base === undefined ? 1000 : input.unit_base;
  if (unitBase !== 1000 && unitBase !== 1024) return json({ error: "invalid unit_base" }, 400);
  if (!Number.isSafeInteger(usedBytes) || (usedBytes as number) < 0 || !Number.isSafeInteger(totalBytes) || (totalBytes as number) <= 0) {
    return json({ error: "invalid bytes" }, 400);
  }
  if (!validRenewalTime(input.observed_at, true) || !validRenewalTime(input.valid_until, true)) {
    return json({ error: "invalid timestamp" }, 400);
  }
  const observedMs = Date.parse(input.observed_at);
  const validUntilMs = Date.parse(input.valid_until);
  if (observedMs >= validUntilMs || validUntilMs <= now || observedMs > now + 60_000 || observedMs < now - MAX_REPLAY_AGE_MS) {
    return json({ error: "invalid period window" }, 400);
  }

  const hasRx = input.baseline_rx !== undefined;
  const hasTx = input.baseline_tx !== undefined;
  if (hasRx !== hasTx) return json({ error: "baseline_rx and baseline_tx must be paired" }, 400);

  // Capture both state and latest sample before anchor lookup / replay so any
  // concurrent report (including same-minute overwrites) is detected atomically.
  const [existing, preSample] = await Promise.all([
    db.prepare("SELECT * FROM cfsm_traffic_state WHERE node_id = ?").bind(nodeId).first<CfsmTrafficStateRow>(),
    latestSample(db, nodeId),
  ]);
  const revision = (existing?.baseline_revision ?? 0) + 1;

  let anchorRx: bigint;
  let anchorTx: bigint;
  let anchorReceivedMs: number;
  let anchorBootMs: number | null = null;
  let replayStartMinute: number;

  if (hasRx && hasTx) {
    const rx = parseCounter(input.baseline_rx);
    const tx = parseCounter(input.baseline_tx);
    if (rx === undefined || tx === undefined) return json({ error: "invalid baseline counters" }, 400);
    if (input.baseline_boot_ms !== undefined) {
      const boot = parseBootMs(input.baseline_boot_ms);
      if (boot === undefined) return json({ error: "invalid baseline_boot_ms" }, 400);
      anchorBootMs = boot;
    }
    anchorRx = rx;
    anchorTx = tx;
    anchorReceivedMs = observedMs;
    replayStartMinute = Math.floor(observedMs / 60000);
  } else {
    const maxSkew = input.max_skew_ms === undefined ? DEFAULT_ANCHOR_SKEW_MS : input.max_skew_ms;
    if (!Number.isSafeInteger(maxSkew) || (maxSkew as number) < 0 || (maxSkew as number) > MAX_ANCHOR_SKEW_MS) {
      return json({ error: "invalid max_skew_ms" }, 400);
    }
    const anchor = await findClosestAnchor(db, nodeId, observedMs, maxSkew as number);
    if (!anchor.ok) {
      return json({ error: "no_anchor_sample_near_observed_at", ...(anchor.nearestAt ? { nearest_sample_at: anchor.nearestAt } : {}) }, 409);
    }
    anchorRx = anchor.rx;
    anchorTx = anchor.tx;
    anchorReceivedMs = anchor.receivedMs;
    anchorBootMs = anchor.bootMs;
    replayStartMinute = anchor.minute;
  }

  let state: CfsmTrafficStateRow = {
    node_id: nodeId,
    baseline_revision: revision,
    baseline_used_bytes: usedBytes as number,
    total_bytes: totalBytes as number,
    unit_base: unitBase,
    baseline_at_ms: observedMs,
    valid_until_ms: validUntilMs,
    baseline_rx: anchorRx.toString(),
    baseline_tx: anchorTx.toString(),
    status: "active",
    reason: null,
    last_received_ms: anchorReceivedMs,
    last_boot_ms: anchorBootMs,
    last_rx: anchorRx.toString(),
    last_tx: anchorTx.toString(),
    accumulated_rx: 0,
    accumulated_tx: 0,
    updated_ms: now,
  };

  const endMinute = preSample ? Math.max(Math.floor(now / 60000), preSample.minute) : Math.floor(now / 60000);
  if (endMinute >= replayStartMinute) {
    const later = await db.prepare(
      "SELECT minute, received_ms, metrics FROM cfsm_samples WHERE node_id = ? AND minute >= ? AND minute <= ? ORDER BY minute ASC LIMIT ?",
    ).bind(nodeId, replayStartMinute, endMinute, MAX_REPLAY_ROWS).all<SampleRow>();
    for (const row of later.results) {
      if (row.received_ms <= state.last_received_ms) continue;
      let metrics: Record<string, unknown>;
      try { metrics = JSON.parse(row.metrics) as Record<string, unknown>; } catch {
        return json({ error: "anchor_broken_before_activation", reason: "invalid_sample", at: new Date(row.received_ms).toISOString() }, 409);
      }
      const step = advanceTrafficState(state, metrics, row.received_ms);
      if (step.kind === "update") {
        if (step.next.status !== "active") {
          return json({
            error: "anchor_broken_before_activation",
            reason: step.next.reason,
            at: new Date(row.received_ms).toISOString(),
          }, 409);
        }
        state = step.next;
      }
    }
  }

  const writeResult = existing
    ? await replaceTrafficState(db, existing, state) as D1RunResult
    : await db.prepare(
        `INSERT INTO cfsm_traffic_state (
          node_id, baseline_revision, baseline_used_bytes, total_bytes, unit_base, baseline_at_ms, valid_until_ms,
          baseline_rx, baseline_tx, status, reason, last_received_ms, last_boot_ms, last_rx, last_tx,
          accumulated_rx, accumulated_tx, updated_ms
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(node_id) DO NOTHING`,
      ).bind(
        state.node_id,
        state.baseline_revision,
        state.baseline_used_bytes,
        state.total_bytes,
        state.unit_base,
        state.baseline_at_ms,
        state.valid_until_ms,
        state.baseline_rx,
        state.baseline_tx,
        state.status,
        state.reason,
        state.last_received_ms,
        state.last_boot_ms,
        state.last_rx,
        state.last_tx,
        state.accumulated_rx,
        state.accumulated_tx,
        state.updated_ms,
      ).run() as D1RunResult;

  if (writeResult?.meta && writeResult.meta.changes !== 1) {
    return json({ error: "concurrent_traffic_update" }, 409);
  }

  const postSample = await latestSample(db, nodeId);
  if (!sameSample(preSample, postSample)) {
    // Fence the newly installed revision fail-closed so an intervening report
    // (including a same-minute reset/missing-counter overwrite) is never skipped.
    await db.prepare(
      "UPDATE cfsm_traffic_state SET status = 'recalibrate', reason = 'concurrent_activation', updated_ms = ? WHERE node_id = ? AND baseline_revision = ?",
    ).bind(Date.now(), nodeId, state.baseline_revision).run();
    return json({ error: "concurrent_report_during_activation" }, 409);
  }

  return json({
    node_id: nodeId,
    baseline_revision: state.baseline_revision,
    anchor_received_at: new Date(anchorReceivedMs).toISOString(),
    baseline: toTrafficView(state, now),
  });
}

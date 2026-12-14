import { authorized } from "./client-latency";

export interface QuotaEnv {
  MMWX_ORIGIN: string;
  CLIENT_LATENCY_DB?: D1Database;
  QUOTA_TOKEN?: string;
}

const AGY_MAX_BODY_BYTES = 8192;
export const AGY_STALE_AFTER_MS = 15 * 60_000;
const AGY_REPORT_FUTURE_SKEW_MS = 5 * 60_000;
const AGY_REPORT_MAX_AGE_MS = 24 * 3600_000;

type AgyGroupInput = {
  group_key: string;
  title: string;
  remaining_5h: number | null;
  remaining_7d: number | null;
  reset_5h_at: string | null;
  reset_7d_at: string | null;
};

type AgyReportInput = {
  version: 1;
  source_id: string;
  source_label: string;
  reported_at: string;
  groups: AgyGroupInput[];
};

type StoredAgyRow = {
  source_id: string;
  group_key: string;
  sort_order: number;
  source_label: string;
  title: string;
  remaining_5h: number | null;
  remaining_7d: number | null;
  reset_5h_at: string | null;
  reset_7d_at: string | null;
  reported_at: string;
  synced_at: string;
  synced_ms: number;
};

export function extractQuotaBearer(headers: Headers): string | null {
  const auth = headers.get("Authorization") ?? "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) {
    const token = match[1].trim();
    return token.length > 0 ? token : null;
  }
  const alt = (headers.get("X-Quota-Token") ?? "").trim();
  return alt.length > 0 ? alt : null;
}

function validHttpsOrigin(raw: string): URL | null {
  try {
    const origin = new URL(raw);
    if (
      origin.protocol !== "https:" &&
      origin.hostname !== "127.0.0.1" &&
      origin.hostname !== "localhost"
    ) {
      return null;
    }
    return origin;
  } catch {
    return null;
  }
}

function quotaHeaders(base?: HeadersInit): Headers {
  const headers = new Headers(base);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.delete("set-cookie");
  return headers;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: quotaHeaders({ "Content-Type": "application/json; charset=utf-8" }),
  });
}

const hasControlChars = (value: string) => /[\u0000-\u001f\u007f]/.test(value);
const hasSensitivePattern = (value: string) =>
  /@|bearer\s|ya29\.|sk-|ghp_|eyJ[A-Za-z0-9_-]{10,}|(?:token|secret|password|cookie)\s*[:=]/i.test(value);

function safeLabel(value: unknown, maxLen: number): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return (
    trimmed.length >= 1 &&
    trimmed.length <= maxLen &&
    trimmed === value &&
    !hasControlChars(trimmed) &&
    !hasSensitivePattern(trimmed)
  );
}

const validSourceId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);

const validGroupKey = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9_-]{1,40}$/.test(value);

function utcValid(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) {
    return false;
  }
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

const validPercent = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100);

function parseAgyReport(body: unknown, nowMs: number): AgyReportInput | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const report = body as Record<string, unknown>;
  if (Object.keys(report).sort().join(",") !== "groups,reported_at,source_id,source_label,version") {
    return null;
  }
  if (
    report.version !== 1 ||
    !validSourceId(report.source_id) ||
    !safeLabel(report.source_label, 40) ||
    !utcValid(report.reported_at)
  ) {
    return null;
  }
  const reportedMs = Date.parse(report.reported_at);
  if (reportedMs > nowMs + AGY_REPORT_FUTURE_SKEW_MS || reportedMs < nowMs - AGY_REPORT_MAX_AGE_MS) {
    return null;
  }
  if (!Array.isArray(report.groups) || report.groups.length < 1 || report.groups.length > 4) {
    return null;
  }
  const seenKeys = new Set<string>();
  const groups: AgyGroupInput[] = [];
  for (const item of report.groups) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const g = item as Record<string, unknown>;
    if (
      Object.keys(g).sort().join(",") !==
      "group_key,remaining_5h,remaining_7d,reset_5h_at,reset_7d_at,title"
    ) {
      return null;
    }
    if (
      !validGroupKey(g.group_key) ||
      seenKeys.has(g.group_key) ||
      !safeLabel(g.title, 60) ||
      !validPercent(g.remaining_5h) ||
      !validPercent(g.remaining_7d) ||
      (g.remaining_5h === null && g.remaining_7d === null) ||
      (g.reset_5h_at !== null && !utcValid(g.reset_5h_at)) ||
      (g.reset_7d_at !== null && !utcValid(g.reset_7d_at))
    ) {
      return null;
    }
    seenKeys.add(g.group_key);
    groups.push({
      group_key: g.group_key,
      title: g.title,
      remaining_5h: g.remaining_5h === null ? null : Math.round(g.remaining_5h),
      remaining_7d: g.remaining_7d === null ? null : Math.round(g.remaining_7d),
      reset_5h_at: g.reset_5h_at,
      reset_7d_at: g.reset_7d_at,
    });
  }
  return {
    version: 1,
    source_id: report.source_id,
    source_label: report.source_label,
    reported_at: report.reported_at,
    groups,
  };
}

export function formatResetCountdown(resetAt: string | null, nowMs: number): string {
  if (!resetAt) return "";
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return "";
  const diffSec = Math.floor((target - nowMs) / 1000);
  if (diffSec <= 0) return "待同步";
  if (diffSec < 60) return "<1m";
  const totalMin = Math.floor(diffSec / 60);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days}d${hours}h`;
  if (hours > 0) return `${hours}h${mins}m`;
  return `${mins}m`;
}

export function computeQuotaPace(
  remaining: number | null,
  resetAt: string | null,
  windowSeconds: number,
  nowMs: number,
): number | null {
  if (remaining === null || !resetAt) return null;
  const target = Date.parse(resetAt);
  if (!Number.isFinite(target)) return null;
  const secondsLeft = (target - nowMs) / 1000;
  if (!(secondsLeft > 0 && secondsLeft <= windowSeconds)) return null;
  const used = 100 - remaining;
  return Math.round(100 * (1 - secondsLeft / windowSeconds) - used);
}

function toWidgetAccount(row: StoredAgyRow, nowMs: number) {
  const stale = nowMs - row.synced_ms > AGY_STALE_AFTER_MS;
  return {
    id: `agy:${row.source_id}:${row.group_key}`,
    kind: "agy",
    title: row.title,
    subtitle: stale ? `${row.source_label} · 离线缓存` : row.source_label,
    remaining_5h: row.remaining_5h,
    remaining_7d: row.remaining_7d,
    reset_5h_in: formatResetCountdown(row.reset_5h_at, nowMs),
    reset_7d_in: formatResetCountdown(row.reset_7d_at, nowMs),
    pace_5h: computeQuotaPace(row.remaining_5h, row.reset_5h_at, 5 * 3600, nowMs),
    pace_7d: computeQuotaPace(row.remaining_7d, row.reset_7d_at, 7 * 86400, nowMs),
    flyapi_daily: "",
    flyapi_weekly: "",
    error: stale ? "电脑离线 · 保留上次同步" : "",
    source_id: row.source_id,
    synced_at: row.synced_at,
    reported_at: row.reported_at,
    reset_5h_at: row.reset_5h_at,
    reset_7d_at: row.reset_7d_at,
    stale,
  };
}

async function readJsonBody(request: Request, maxBytes: number): Promise<unknown | Response> {
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return jsonResponse({ error: "content type" }, 415);
  }
  try {
    const reader = request.body?.getReader();
    if (!reader) return jsonResponse({ error: "invalid body" }, 400);
    const parts: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        return jsonResponse({ error: "body too large" }, 413);
      }
      parts.push(value);
    }
    const merged = new Uint8Array(length);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.length;
    }
    return JSON.parse(new TextDecoder().decode(merged));
  } catch {
    return jsonResponse({ error: "invalid body" }, 400);
  }
}

async function verifyAgyUploadAuth(
  token: string,
  env: QuotaEnv,
  fetchImpl: typeof fetch,
): Promise<Response | null> {
  if (env.QUOTA_TOKEN) {
    const ok = await authorized(`Bearer ${token}`, env.QUOTA_TOKEN);
    return ok ? null : jsonResponse({ error: "unauthorized" }, 401);
  }
  const target = validHttpsOrigin(env.MMWX_ORIGIN);
  if (!target) {
    return new Response("Upstream origin is not configured", {
      status: 503,
      headers: quotaHeaders(),
    });
  }
  target.pathname = "/quota-widget.json";
  target.search = "";
  try {
    const authRes = await fetchImpl(target.toString(), {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
    });
    await authRes.body?.cancel();
    if (authRes.status === 401 || authRes.status === 403) {
      return jsonResponse({ error: "unauthorized" }, 401);
    }
    if (!authRes.ok) {
      return jsonResponse({ error: "upstream auth check unavailable" }, 502);
    }
    return null;
  } catch {
    return new Response("Upstream quota service unavailable", {
      status: 502,
      headers: quotaHeaders(),
    });
  }
}

async function handleAgyUpload(
  request: Request,
  token: string,
  env: QuotaEnv,
  fetchImpl: typeof fetch,
  nowMs: number,
): Promise<Response> {
  const authFailure = await verifyAgyUploadAuth(token, env, fetchImpl);
  if (authFailure) return authFailure;

  const db = env.CLIENT_LATENCY_DB;
  if (!db) return jsonResponse({ error: "not configured" }, 503);

  const parsedBody = await readJsonBody(request, AGY_MAX_BODY_BYTES);
  if (parsedBody instanceof Response) return parsedBody;

  const report = parseAgyReport(parsedBody, nowMs);
  if (!report) return jsonResponse({ error: "invalid payload" }, 400);

  const syncedAt = new Date(nowMs).toISOString();
  try {
    const statements = [
      db.prepare("DELETE FROM agy_quota WHERE source_id = ?").bind(report.source_id),
      ...report.groups.map((group, idx) =>
        db
          .prepare(
            `INSERT INTO agy_quota
             (source_id, group_key, sort_order, source_label, title, remaining_5h, remaining_7d, reset_5h_at, reset_7d_at, reported_at, synced_at, synced_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            report.source_id,
            group.group_key,
            idx,
            report.source_label,
            group.title,
            group.remaining_5h,
            group.remaining_7d,
            group.reset_5h_at,
            group.reset_7d_at,
            report.reported_at,
            syncedAt,
            nowMs,
          ),
      ),
    ];
    await db.batch(statements);
    return jsonResponse({
      version: 1,
      source_id: report.source_id,
      synced_at: syncedAt,
      groups_stored: report.groups.length,
    });
  } catch {
    return jsonResponse({ error: "storage unavailable" }, 503);
  }
}

async function loadStoredAgyRows(db: D1Database | undefined): Promise<StoredAgyRow[]> {
  if (!db) return [];
  try {
    const { results } = await db
      .prepare(
        `SELECT source_id, group_key, sort_order, source_label, title,
                remaining_5h, remaining_7d, reset_5h_at, reset_7d_at,
                reported_at, synced_at, synced_ms
         FROM agy_quota
         ORDER BY source_id ASC, sort_order ASC, group_key ASC`,
      )
      .all<StoredAgyRow>();
    return results;
  } catch {
    return [];
  }
}

export async function quotaProxy(
  request: Request,
  incoming: URL,
  env: QuotaEnv,
  fetchImpl: typeof fetch = fetch,
  nowMs: number = Date.now(),
): Promise<Response> {
  const path = incoming.pathname;
  const isJson = path === "/quota/quota-widget.json";
  const isAgy = path === "/quota/agy" || path === "/quota/quota-widget/agy";
  if (!isJson && !isAgy) {
    return new Response("Not found", { status: 404, headers: quotaHeaders() });
  }

  if (isJson && request.method !== "GET") {
    return new Response("Method not allowed", { status: 405, headers: quotaHeaders() });
  }
  if (isAgy && request.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: quotaHeaders() });
  }

  // 严格 fail-closed：绝不从 URL query 读取 ?token=，仅认请求头 Bearer / X-Quota-Token。
  const token = extractQuotaBearer(request.headers);
  if (!token) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }

  if (isAgy) {
    return handleAgyUpload(request, token, env, fetchImpl, nowMs);
  }

  const target = validHttpsOrigin(env.MMWX_ORIGIN);
  if (!target) {
    return new Response("Upstream origin is not configured", {
      status: 503,
      headers: quotaHeaders(),
    });
  }

  target.pathname = "/quota-widget.json";
  target.search = "";
  if (incoming.searchParams.get("refresh") === "1") {
    target.searchParams.set("refresh", "1");
  }

  const upstreamHeaders = new Headers();
  upstreamHeaders.set("Accept", "application/json");
  upstreamHeaders.set("Authorization", `Bearer ${token}`);

  try {
    const upstream = await fetchImpl(target.toString(), {
      method: "GET",
      headers: upstreamHeaders,
    });
    if (!upstream.ok || !env.CLIENT_LATENCY_DB) {
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: quotaHeaders(upstream.headers),
      });
    }

    const agyRows = await loadStoredAgyRows(env.CLIENT_LATENCY_DB);
    if (agyRows.length === 0) {
      return new Response(upstream.body, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: quotaHeaders(upstream.headers),
      });
    }

    const rawText = await upstream.text();
    try {
      const payload = JSON.parse(rawText) as Record<string, unknown>;
      if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Array.isArray(payload.accounts)) {
        return new Response(rawText, {
          status: upstream.status,
          statusText: upstream.statusText,
          headers: quotaHeaders(upstream.headers),
        });
      }
      const agyAccounts = agyRows.map((row) => toWidgetAccount(row, nowMs));
      const agyIds = new Set(agyAccounts.map((acc) => acc.id));
      payload.accounts = [
        ...payload.accounts.filter(
          (item) =>
            !(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string" && agyIds.has((item as { id: string }).id)),
        ),
        ...agyAccounts,
      ];
      const headers = quotaHeaders(upstream.headers);
      headers.delete("content-length");
      headers.delete("etag");
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(JSON.stringify(payload), {
        status: upstream.status,
        statusText: upstream.statusText,
        headers,
      });
    } catch {
      return new Response(rawText, {
        status: upstream.status,
        statusText: upstream.statusText,
        headers: quotaHeaders(upstream.headers),
      });
    }
  } catch {
    return new Response("Upstream quota service unavailable", {
      status: 502,
      headers: quotaHeaders(),
    });
  }
}

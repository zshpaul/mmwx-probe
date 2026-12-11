interface LatencyEnv {
  CLIENT_LATENCY_DB?: D1Database;
  CLIENT_LATENCY_TOKEN?: string;
}

type Sample = {
  id: string;
  group_id: string;
  group_alias: string;
  measured_at: string;
  observed_at: string;
  node: string | null;
  status: "ok" | "failed" | "unknown";
  delay_ms: number | null;
  segment: string;
};

const maxBody = 32_768;
const retentionMs = 30 * 86400_000;
const json = (value: unknown, status = 200) => Response.json(value, {
  status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
});

function validSample(value: unknown, now: number): value is Sample {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  if (Object.keys(s).sort().join(",") !== "delay_ms,group_alias,group_id,id,measured_at,node,observed_at,segment,status") return false;
  if (typeof s.id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(s.id)) return false;
  if (typeof s.group_id !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(s.group_id)) return false;
  if (typeof s.group_alias !== "string" || s.group_alias.length < 1 || s.group_alias.length > 80 || /[\u0000-\u001f\u007f]/.test(s.group_alias)) return false;
  if (typeof s.segment !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(s.segment)) return false;
  if (s.node !== null && (typeof s.node !== "string" || s.node.length < 1 || s.node.length > 80 || /[\u0000-\u001f\u007f]/.test(s.node))) return false;
  const utc = (v: unknown) => {
    if (typeof v !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(v)) return false;
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === v.slice(0, 19);
  };
  if (!utc(s.measured_at) || !utc(s.observed_at)) return false;
  const time = Date.parse(s.measured_at as string);
  const observed = Date.parse(s.observed_at as string);
  if (time < now - retentionMs || time > now + 300_000 || observed > now + 300_000 || observed < time - 300_000) return false;
  if (s.status === "ok") return typeof s.delay_ms === "number" && Number.isFinite(s.delay_ms) && s.delay_ms >= 0 && s.delay_ms <= 120_000;
  return (s.status === "failed" || s.status === "unknown") && s.delay_ms === null;
}

// Hash both values before comparison so secrets are never compared with an early exit.
export async function authorized(header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith("Bearer ") || !secret) return false;
  const encode = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [left, right] = await Promise.all([encode(header.slice(7)), encode(secret)]);
  const a = new Uint8Array(left), b = new Uint8Array(right);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

export async function clientLatency(request: Request, env: LatencyEnv): Promise<Response> {
  const db = env.CLIENT_LATENCY_DB;
  if (request.method === "GET") {
    if (!db) return json({ error: "not configured" }, 503);
    const cutoff = Date.now() - retentionMs;
    const url = new URL(request.url);
    const group = url.searchParams.get("group");
    const rawLimit = url.searchParams.get("limit");
    if (group !== null && !/^[A-Za-z0-9_-]{1,80}$/.test(group)) return json({ error: "invalid group" }, 400);
    if (rawLimit !== null && !/^[1-9]\d{0,4}$/.test(rawLimit)) return json({ error: "invalid limit" }, 400);
    const limit = rawLimit === null ? 10000 : Number(rawLimit);
    if (limit > 10000) return json({ error: "invalid limit" }, 400);
    const after = url.searchParams.get("after");
    if (after !== null) {
      if (group === null || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) return json({ error: "invalid cursor" }, 400);
      // Freeze the upper boundary before reading; writes after it are picked up next time.
      const watermark = Number((await db.prepare("SELECT COALESCE(MAX(rowid), 0) AS value FROM client_latency").all()).results[0]?.value ?? 0);
      // Unary + suppresses client_latency_group_time so SQLite scans only the bounded rowid tail.
      const { results } = await db.prepare(`SELECT rowid AS page_seq, group_id, group_alias, node, measured_at, status, delay_ms, segment
        FROM client_latency
        WHERE rowid > ? AND rowid <= ? AND +group_id = ? AND +measured_ms >= ?
        ORDER BY rowid ASC LIMIT ?`)
        .bind(Number(after), watermark, group, cutoff, limit).all();
      const last = results[results.length - 1] as Record<string, unknown> | undefined;
      const next_after = results.length === limit && last ? Number(last.page_seq) : Math.max(Number(after), watermark);
      const samples = results.map(({ page_seq: _seq, ...sample }) => sample);
      return json({ version: 1, samples, next_after, has_more: results.length === limit });
    }
    if (url.searchParams.get("summary") === "1") {
      const now = Date.now();
      const { results } = await db.prepare(`WITH RECURSIVE groups(group_id) AS (
        SELECT MIN(group_id) FROM client_latency
        UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id)
          FROM groups WHERE group_id IS NOT NULL
      ) SELECT sample.group_id, sample.group_alias, sample.node, sample.measured_at, sample.status, sample.delay_ms, sample.segment
        FROM groups JOIN client_latency AS sample ON sample.rowid IN (
          SELECT rowid FROM client_latency WHERE group_id = groups.group_id AND measured_ms >= ?
          ORDER BY measured_ms DESC, rowid DESC LIMIT 10
        ) ORDER BY sample.measured_ms ASC, sample.rowid ASC`).bind(cutoff).all();
      const groups = ["8a0929c0a3e3ad68ff8be667470b45ca", "f2f12d63d35852638ee68073d60e2028"];
      const endMinute = Math.floor(now / 60000);
      const { results: minuteRows } = await db.prepare(`SELECT group_id, minute, latency_sum, ok_count, failed_count FROM client_latency_minute_summary
        WHERE group_id IN (?, ?) AND minute >= ? AND minute < ? ORDER BY group_id, minute`)
        .bind(...groups, endMinute - 60, endMinute).all<{ group_id: string; minute: number; latency_sum: number; ok_count: number; failed_count: number }>();
      const buckets: Record<string, { start_ms: number; latency_ms: number | null; failure_pct: number | null }[]> = {};
      for (const id of groups) {
        buckets[id] = Array.from({ length: 10 }, (_, slot) => {
          const start = endMinute - 60 + slot * 6;
          const rows = minuteRows.filter(row => row.group_id === id && row.minute >= start && row.minute < start + 6);
          const ok = rows.reduce((n, row) => n + row.ok_count, 0), failed = rows.reduce((n, row) => n + row.failed_count, 0);
          const sum = rows.reduce((n, row) => n + row.latency_sum, 0);
          return { start_ms: start * 60000, latency_ms: ok ? sum / ok : null, failure_pct: ok + failed ? 100 * failed / (ok + failed) : null };
        });
      }
      return json({ version: 1, samples: results, buckets });
    }
    if (url.searchParams.get("paged") === "1") {
      const cursor = url.searchParams.get("cursor");
      const parts = cursor === null ? null : cursor.split(".").map(Number);
      if (parts && (parts.length !== 3 || parts.some(n => !Number.isSafeInteger(n) || n < 0) || !/^\d+\.\d+\.\d+$/.test(cursor!))) return json({ error: "invalid cursor" }, 400);
      const snapshot = parts ? parts[0] : Number((await db.prepare("SELECT COALESCE(MAX(rowid), 0) AS max_rowid FROM client_latency").all()).results[0]?.max_rowid ?? 0);
      const beforeTime = parts ? parts[1] : Number.MAX_SAFE_INTEGER;
      const beforeRow = parts ? parts[2] : Number.MAX_SAFE_INTEGER;
      const { results } = group !== null
        ? await db.prepare(`SELECT rowid AS page_seq, measured_ms AS page_time, group_id, group_alias, node, measured_at, status, delay_ms, segment
            FROM client_latency
            WHERE group_id = ? AND measured_ms >= ? AND measured_ms <= ? AND rowid <= ?
              AND (measured_ms < ? OR (measured_ms = ? AND rowid < ?))
            ORDER BY measured_ms DESC, rowid DESC LIMIT ?`)
            .bind(group, cutoff, beforeTime, snapshot, beforeTime, beforeTime, beforeRow, limit).all()
        : await db.prepare(`WITH RECURSIVE groups(group_id) AS (
              SELECT MIN(group_id) FROM client_latency
              UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id)
                FROM groups WHERE group_id IS NOT NULL
            ) SELECT sample.rowid AS page_seq, sample.measured_ms AS page_time, sample.group_id, sample.group_alias, sample.node, sample.measured_at, sample.status, sample.delay_ms, sample.segment
              FROM groups JOIN client_latency AS sample ON sample.rowid IN (
                SELECT rowid FROM client_latency
                WHERE group_id = groups.group_id AND measured_ms >= ? AND measured_ms <= ? AND rowid <= ?
                  AND (measured_ms < ? OR (measured_ms = ? AND rowid < ?))
                ORDER BY measured_ms DESC, rowid DESC LIMIT ?
              ) ORDER BY sample.measured_ms DESC, sample.rowid DESC LIMIT ?`)
            .bind(cutoff, beforeTime, snapshot, beforeTime, beforeTime, beforeRow, limit, limit).all();
      const last = results[results.length - 1] as Record<string, unknown> | undefined;
      const next_cursor = results.length === limit && last ? `${snapshot}.${last.page_time}.${last.page_seq}` : null;
      const samples = results.map(({ page_seq: _seq, page_time: _time, ...sample }) => sample);
      return json({ version: 1, samples, next_cursor, snapshot });
    }
    const { results } = group !== null
      ? await db.prepare(
          `SELECT group_id, group_alias, node, measured_at, status, delay_ms, segment
           FROM (
             SELECT group_id, group_alias, node, measured_at, status, delay_ms, segment, measured_ms, rowid
             FROM client_latency
             WHERE group_id = ? AND measured_ms >= ?
             ORDER BY measured_ms DESC, rowid DESC LIMIT ?
           ) ORDER BY measured_ms ASC, rowid ASC`,
        ).bind(group, cutoff, limit).all()
      : await db.prepare(
          `WITH RECURSIVE groups(group_id) AS (
             SELECT MIN(group_id) FROM client_latency
             UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id)
               FROM groups WHERE group_id IS NOT NULL
           ) SELECT group_id, group_alias, node, measured_at, status, delay_ms, segment
             FROM (
               SELECT sample.group_id, sample.group_alias, sample.node, sample.measured_at, sample.status, sample.delay_ms, sample.segment, sample.measured_ms, sample.rowid
               FROM groups JOIN client_latency AS sample ON sample.rowid IN (
                 SELECT rowid FROM client_latency
                 WHERE group_id = groups.group_id AND measured_ms >= ?
                 ORDER BY measured_ms DESC, rowid DESC LIMIT ?
               ) ORDER BY sample.measured_ms DESC, sample.rowid DESC LIMIT ?
             ) ORDER BY measured_ms ASC, rowid ASC`,
        ).bind(cutoff, limit, limit).all();
    return json({ version: 1, samples: results });
  }
  if (request.method !== "POST") return json({ error: "method not allowed" }, 405);
  if (!env.CLIENT_LATENCY_TOKEN || !db) return json({ error: "not configured" }, 503);
  if (!await authorized(request.headers.get("Authorization"), env.CLIENT_LATENCY_TOKEN)) return json({ error: "unauthorized" }, 401);
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) return json({ error: "content type" }, 415);
  const length = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(length) && length > maxBody) return json({ error: "body too large" }, 413);
  let body: unknown;
  try {
    // Bound the body even when Content-Length is absent or incorrect.
    const reader = request.body?.getReader();
    if (!reader) return json({ error: "invalid body" }, 400);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBody) { await reader.cancel(); return json({ error: "body too large" }, 413); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return json({ error: "invalid body" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid body" }, 400);
  const payload = body as Record<string, unknown>;
  if (Object.keys(payload).sort().join(",") !== "samples,version" || payload.version !== 1 || !Array.isArray(payload.samples) || !payload.samples.length || payload.samples.length > 100) return json({ error: "invalid batch" }, 400);
  const now = Date.now();
  if (!payload.samples.every(s => validSample(s, now))) return json({ error: "invalid sample" }, 400);
  const samples = payload.samples as Sample[];
  if (new Set(samples.map(s => s.id)).size !== samples.length) return json({ error: "duplicate id in batch" }, 400);
  const statements = samples.map(s => db.prepare(`INSERT INTO client_latency (writer_id, id, group_id, group_alias, measured_at, measured_ms, observed_at, node, status, delay_ms, segment)
      VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(writer_id, id) DO UPDATE SET id = CASE WHEN
        group_id IS excluded.group_id AND group_alias IS excluded.group_alias AND measured_at IS excluded.measured_at
        AND observed_at IS excluded.observed_at AND node IS excluded.node AND status IS excluded.status
        AND delay_ms IS excluded.delay_ms AND segment IS excluded.segment THEN id ELSE NULL END`)
    .bind(s.id, s.group_id, s.group_alias, s.measured_at, Date.parse(s.measured_at), s.observed_at, s.node, s.status, s.delay_ms, s.segment));
  try {
    await db.batch(statements);
  } catch (error) {
    if (String(error).includes("NOT NULL constraint failed")) return json({ error: "sample id conflict" }, 409);
    return json({ error: "storage unavailable" }, 503);
  }
  return json({ version: 1, accepted: samples.map(s => s.id) });
}

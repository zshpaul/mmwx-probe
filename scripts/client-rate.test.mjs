import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const directory = mkdtempSync(join(tmpdir(), "client-rate-test-"));
try {
  const output = join(directory, "client-rate.mjs");
  buildSync({
    entryPoints: ["worker/client-rate.ts"],
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
  const { clientRate } = await import(pathToFileURL(output).href);

  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(resolve("migrations/0003_client_rate.sql"), "utf8"));

  const queries = [];
  const d1 = {
    prepare(sql) {
      let params = [];
      return {
        bind(...args) { params = args; return this; },
        async all() {
          queries.push({ op: "all", sql });
          return { results: db.prepare(sql).all(...params) };
        },
        async run() {
          queries.push({ op: "run", sql });
          const result = db.prepare(sql).run(...params);
          return { meta: { changes: Number(result.changes) } };
        },
      };
    },
  };

  const token = "rate-secret-token";
  const env = { CLIENT_LATENCY_DB: d1, CLIENT_LATENCY_TOKEN: token };
  const post = (body, { auth = `Bearer ${token}`, contentType = "application/json", method = "POST" } = {}) =>
    clientRate(new Request("https://example.test/api/client-rate/v1/snapshot", {
      method,
      headers: {
        ...(auth ? { Authorization: auth } : {}),
        ...(contentType ? { "Content-Type": contentType } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }), env);
  const get = (groupId = "group-a") =>
    clientRate(new Request(`https://example.test/api/client-rate/v1/snapshot?group_id=${encodeURIComponent(groupId)}`), env);

  // Auth, method, content-type, size, and validation checks
  assert.equal((await clientRate(new Request("https://example.test/api/client-rate/v1/snapshot?group_id=group-a"), {})).status, 503);
  assert.equal((await clientRate(new Request("https://example.test/api/client-rate/v1/snapshot", { method: "POST" }), { CLIENT_LATENCY_DB: d1 })).status, 503);
  assert.equal((await post({}, { method: "PUT" })).status, 405);
  assert.equal((await post({}, { auth: "Bearer wrong" })).status, 401);
  assert.equal((await post({}, { auth: "" })).status, 401);
  assert.equal((await post({}, { contentType: "text/plain" })).status, 415);
  assert.equal((await post("x".repeat(4097))).status, 413);
  assert.equal((await post("{bad")).status, 400);
  assert.equal((await post([])).status, 400);
  assert.equal((await get("bad group")).status, 400);
  assert.deepEqual(await (await get("missing-group")).json(), { version: 1, snapshot: null, expires_in_ms: 0 });

  const now = Date.now();
  const base = {
    version: 1,
    group_id: "group-a",
    observed_at: new Date(now - 5_000).toISOString(),
    status: "ok",
    upload_bps: 1200,
    download_bps: 3400,
  };

  for (const bad of [
    { ...base, version: 2 },
    { ...base, extra: 1 },
    { version: 1, group_id: "group-a", observed_at: base.observed_at, status: "ok", upload_bps: 1 },
    { ...base, group_id: "bad/group" },
    { ...base, observed_at: new Date(now - 5_000).toISOString().replace(/\.\d{3}Z$/, "Z") },
    { ...base, observed_at: new Date(now - 91_000).toISOString() },
    { ...base, observed_at: new Date(now + 6_000).toISOString() },
    { ...base, upload_bps: -1 },
    { ...base, download_bps: 1.5 },
    { ...base, status: "unknown", upload_bps: 0, download_bps: null },
  ]) {
    assert.equal((await post(bad)).status, 400);
  }

  // Initial stored insert (including >30s and <90s observed_at) performs 0 SELECT queries
  const within90s = { ...base, observed_at: new Date(now - 45_000).toISOString() };
  queries.length = 0;
  const insertRes = await post(within90s);
  assert.equal(insertRes.status, 200);
  assert.deepEqual(await insertRes.json(), { version: 1, group_id: "group-a", observed_at: within90s.observed_at, disposition: "stored" });
  assert.equal(queries.filter(q => q.op === "all").length, 0);
  assert.equal(queries.filter(q => q.op === "run").length, 1);

  // Newer stored update performs 0 SELECT queries
  const newer = { ...base, observed_at: new Date(now - 2_000).toISOString(), upload_bps: 5600, download_bps: 7800 };
  queries.length = 0;
  const updateRes = await post(newer);
  assert.equal(updateRes.status, 200);
  assert.deepEqual(await updateRes.json(), { version: 1, group_id: "group-a", observed_at: newer.observed_at, disposition: "stored" });
  assert.equal(queries.filter(q => q.op === "all").length, 0);

  // GET returns latest snapshot without leaking received_ms and reflects 90s TTL
  const got = await (await get("group-a")).json();
  assert.equal(got.version, 1);
  assert.deepEqual(got.snapshot, newer);
  assert.equal("received_ms" in got.snapshot, false);
  assert.ok(got.expires_in_ms > 30_000 && got.expires_in_ms <= 90_000);

  // Duplicate, stale, and 409 conflict preserve exact responses via fallback SELECT
  queries.length = 0;
  const dupRes = await post(newer);
  assert.equal(dupRes.status, 200);
  assert.deepEqual(await dupRes.json(), { version: 1, group_id: "group-a", observed_at: newer.observed_at, disposition: "duplicate" });
  assert.equal(queries.filter(q => q.op === "all").length, 1);

  queries.length = 0;
  const staleRes = await post(within90s);
  assert.equal(staleRes.status, 200);
  assert.deepEqual(await staleRes.json(), { version: 1, group_id: "group-a", observed_at: within90s.observed_at, disposition: "stale" });
  assert.equal(queries.filter(q => q.op === "all").length, 1);

  queries.length = 0;
  const conflictRes = await post({ ...newer, upload_bps: 9999 });
  assert.equal(conflictRes.status, 409);
  assert.deepEqual(await conflictRes.json(), { error: "timestamp conflict" });
  assert.equal(queries.filter(q => q.op === "all").length, 1);

  // Unknown status and 0 bps store cleanly without extra SELECT
  const unknown = { version: 1, group_id: "group-a", observed_at: new Date(now - 1_000).toISOString(), status: "unknown", upload_bps: null, download_bps: null };
  queries.length = 0;
  assert.equal((await (await post(unknown)).json()).disposition, "stored");
  assert.equal(queries.filter(q => q.op === "all").length, 0);
  assert.equal((await (await get("group-a")).json()).snapshot.status, "unknown");

  const zero = { version: 1, group_id: "group-a", observed_at: new Date(now).toISOString(), status: "ok", upload_bps: 0, download_bps: 0 };
  queries.length = 0;
  assert.equal((await (await post(zero)).json()).disposition, "stored");
  assert.equal(queries.filter(q => q.op === "all").length, 0);
  assert.equal((await (await get("group-a")).json()).snapshot.upload_bps, 0);

  db.close();
} finally {
  rmSync(directory, { recursive: true, force: true });
}

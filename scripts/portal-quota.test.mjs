import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

// 1. 静态检查首页三服务结构、Android 下载和 /quota 页面不读 URL token。
const portalHtml = readFileSync("portal/index.html", "utf8");
const portalCss = readFileSync("portal/styles.css", "utf8");
assert.ok(portalCss.startsWith("/* BUILT BY HALLMARK"), "Hallmark stamp required on line 1");
assert.ok(portalCss.includes("overflow-x: clip"), "overflow-x clip guard");
assert.ok(portalCss.includes(":focus-visible"), "focus-visible rule required");
assert.ok(portalCss.includes("prefers-reduced-motion: reduce"), "reduced-motion media query required");
assert.ok(!portalCss.includes("transition: all"), "disallow transition: all");
assert.ok(!portalHtml.includes("serviceWorker"), "portal root must never register a Service Worker");
assert.match(portalHtml, /href="\/portal\.webmanifest"/);
assert.match(portalHtml, /rel="apple-touch-icon" href="\/portal-z-180\.png"/);
assert.equal([...portalHtml.matchAll(/<summary\b/g)].length, 1);
const portalManifest = JSON.parse(readFileSync("public/portal.webmanifest", "utf8"));
assert.equal(portalManifest.id, "/portal");
assert.equal(portalManifest.start_url, "/");
assert.equal(portalManifest.display, "standalone");
for (const size of [180, 192, 512]) {
  const png = readFileSync(`public/portal-z-${size}.png`);
  assert.equal(png.readUInt32BE(16), size);
  assert.equal(png.readUInt32BE(20), size);
}
assert.ok(!portalHtml.includes("·"), "avoid middle-dot joined strings in portal UI");
const services = [...portalHtml.matchAll(/<a class="service-panel"[\s\S]*?<\/a>/g)].map(([html]) => html);
assert.deepEqual(services.map(html => [
  html.match(/<span class="service-name">([^<]+)</)?.[1],
  html.match(/href="([^"]+)"/)?.[1] ?? null,
]), [
  ["额度", "/quota/"],
  ["Probe", "/probe/"],
  ["Wallos", "https://wallos.zsh-web.uk/"],
]);
const serviceSettings = portalHtml.match(/<section><h2>服务入口<\/h2>(.*?)<\/section>/s)?.[1];
assert.deepEqual([...serviceSettings.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map(match => match.slice(1)), [
  ["/quota/#settings", "额度"],
  ["/probe/login", "Probe Passkey"],
  ["https://wallos.zsh-web.uk/login.php", "Wallos 登录"],
]);
assert.doesNotMatch(portalHtml, /ora-mobile|papers|monitor\.zsh-web\.uk/);
assert.doesNotMatch(portalHtml, /mmwx|mmw\.zsh-web\.uk|magpie/i);
assert.doesNotMatch(portalHtml, /iPhone 小组件/i);
assert.ok(!portalHtml.includes("/scriptable/"));
for (const section of ["android", "home", "updates"]) {
  assert.ok(portalHtml.includes(`href="/android-guide/#${section}"`));
}

const release = JSON.parse(readFileSync("portal/android/latest.json", "utf8"));
const apkPath = `/android/zsh-${release.versionCode}.apk`;
const apk = readFileSync(`portal${apkPath}`);
assert.equal(release.packageName, "com.mmwx.probe.widget");
assert.equal(release.url, `https://zsh-web.uk${apkPath}`);
assert.equal(release.size, apk.length);
assert.equal(release.sha256, createHash("sha256").update(apk).digest("hex"));
const downloads = readFileSync("portal/android-guide/index.html", "utf8");
assert.doesNotMatch(downloads, /iPhone|Scriptable/i);
for (const section of ["android", "home", "updates"]) {
  assert.ok(downloads.includes(`id="${section}"`));
}
assert.ok(downloads.includes(`href="${apkPath}"`));
for (const version of [27, 28]) {
  assert.ok(downloads.includes(`href="/android/zsh-${version}.apk"`));
  assert.ok(readFileSync(`portal/android/zsh-${version}.apk`).length > 0);
}

const quotaHtml = readFileSync("quota/index.html", "utf8");
const quotaJs = readFileSync("quota/app.js", "utf8");
const quotaCss = readFileSync("quota/styles.css", "utf8");
assert.ok(!quotaJs.includes("innerHTML"), "/quota/ UI must not use innerHTML");
assert.ok(quotaJs.includes("Authorization: `Bearer ${activeToken}`"), "/quota/ must send Authorization header");
assert.ok(quotaJs.includes('searchParams.delete("token")'), "/quota/ must strip stray URL token params");
assert.ok(quotaJs.includes("最后同步："), "/quota/ UI must display last synced time");
assert.ok(quotaJs.includes("电脑离线"), "/quota/ UI must display offline cache notice");
assert.ok(quotaJs.includes("dubiasHasIssue") && quotaJs.includes("card-issue"), "/quota/ UI must highlight dubias issues");
assert.ok(quotaJs.includes("sortAccounts") && quotaJs.includes("恢复默认") && quotaJs.includes("/quota/order/set"), "/quota/ UI must support account sorting synced with Android");
assert.ok(quotaCss.includes("#d92d3a") && quotaCss.includes("#6e0e18") && quotaCss.includes("#FF4500"), "/quota/ CSS must match desktop alert colors");
assert.ok(quotaHtml.includes('/quota/app.js') && quotaHtml.includes('id="sort-btn"') && quotaHtml.includes('id="order-panel"'), "/quota/ uses external script and sort controls");

// 2. 打包 worker/quota.ts 与 worker/index.ts 做路由与 fail-closed 鉴权单测。
const directory = mkdtempSync(join(tmpdir(), "portal-quota-test-"));
try {
  const quotaBundle = join(directory, "quota.mjs");
  buildSync({
    entryPoints: ["worker/quota.ts"],
    outfile: quotaBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
  const { quotaProxy } = await import(pathToFileURL(quotaBundle).href);

  // 未带请求头 token 即使带 ?token=... 也必须 fail-closed 401，绝不转发查询串令牌。
  let upstreamCalled = 0;
  const mockFetch = async (input, init) => {
    upstreamCalled++;
    return new Response(
      JSON.stringify({ url: String(input), auth: new Headers(init?.headers).get("Authorization") }),
      { status: 200, headers: { "Content-Type": "application/json", "Set-Cookie": "leak=1" } },
    );
  };

  const noHeader = await quotaProxy(
    new Request("https://zsh-web.uk/quota/quota-widget.json?token=should-never-work"),
    new URL("https://zsh-web.uk/quota/quota-widget.json?token=should-never-work"),
    { MMWX_ORIGIN: "https://mmw.zsh-web.uk" },
    mockFetch,
  );
  assert.equal(noHeader.status, 401);
  assert.equal(upstreamCalled, 0);

  const wrongMethod = await quotaProxy(
    new Request("https://zsh-web.uk/quota/quota-widget.json", {
      method: "POST",
      headers: { Authorization: "Bearer demo-token" },
    }),
    new URL("https://zsh-web.uk/quota/quota-widget.json"),
    { MMWX_ORIGIN: "https://mmw.zsh-web.uk" },
    mockFetch,
  );
  assert.equal(wrongMethod.status, 405);

  const authedRes = await quotaProxy(
    new Request("https://zsh-web.uk/quota/quota-widget.json?refresh=1&token=leak", {
      headers: { Authorization: "Bearer test-bearer-123", Cookie: "session=secret" },
    }),
    new URL("https://zsh-web.uk/quota/quota-widget.json?refresh=1&token=leak"),
    { MMWX_ORIGIN: "https://mmw.zsh-web.uk" },
    mockFetch,
  );
  assert.equal(authedRes.status, 200);
  assert.equal(authedRes.headers.get("Set-Cookie"), null);
  assert.equal(authedRes.headers.get("Cache-Control"), "no-store");
  const upstreamEcho = await authedRes.json();
  assert.equal(upstreamEcho.url, "https://mmw.zsh-web.uk/quota-widget.json?refresh=1");
  assert.equal(upstreamEcho.auth, "Bearer test-bearer-123");

  const workerBundle = join(directory, "worker.mjs");
  buildSync({
    entryPoints: ["worker/index.ts"],
    outfile: workerBundle,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    logLevel: "silent",
  });
  const { handleFetch } = await import(pathToFileURL(workerBundle).href);

  const assetHits = [];
  const fakeEnv = {
    MMWX_ORIGIN: "https://mmw.zsh-web.uk",
    PROBE_TOKEN: "probe-secret",
    WIDGET_TOKEN: "widget-secret",
    ASSETS: {
      fetch: async (req) => {
        const u = new URL(typeof req === "string" ? req : req.url);
        assetHits.push(u.pathname);
        return new Response(`asset:${u.pathname}`, { status: 200 });
      },
    },
  };

  // 主域根入口返回 portal /index.html；禁止 /sw.js、/manifest.json 与根 /api/*。
  const rootRes = await handleFetch(new Request("https://zsh-web.uk/"), fakeEnv);
  assert.equal(rootRes.status, 200);
  assert.equal(await rootRes.text(), "asset:/index.html");
  assert.equal((await handleFetch(new Request("https://zsh-web.uk/sw.js"), fakeEnv)).status, 404);
  assert.equal((await handleFetch(new Request("https://zsh-web.uk/manifest.json"), fakeEnv)).status, 404);
  assert.equal((await handleFetch(new Request("https://zsh-web.uk/api/widget/v1/summary"), fakeEnv)).status, 404);

  // These routes remain off outside the isolated preview.
  for (const path of ["/papers/", "/wallos/"]) {
    assert.equal((await handleFetch(new Request(`https://zsh-web.uk${path}`), fakeEnv)).status, 404);
  }
  const wallosFrame = await handleFetch(new Request("https://zsh-web.uk/wallos/"), { ...fakeEnv, PREVIEW_WALLOS_FRAME: "1" });
  assert.equal(wallosFrame.status, 200);
  assert.match(await wallosFrame.text(), /<iframe .*src="https:\/\/wallos\.zsh-web\.uk\/"/);
  fakeEnv.PREVIEW_PRIVATE_ENTRIES = "1";
  for (const path of ["/papers", "/papers/", "/papers/login"]) {
    const request = new Request("https://zsh-web.uk" + path);
    assert.equal((await handleFetch(request, { ...fakeEnv, PREVIEW_WALLOS_FRAME: "1" })).status, 404);
  }
  // The portal can navigate to Wallos without returning private app data.
  {
    for (const method of ["GET", "HEAD"]) {
      for (const slash of ["", "/"]) {
        const res = await handleFetch(new Request(`https://zsh-web.uk/wallos${slash}?next=evil&token=test#private`, {
          method, headers: { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document", Cookie: "dummy=1", Authorization: "Basic dummy" },
        }), fakeEnv);
        assert.equal(res.status, 303);
        assert.equal(res.headers.get("Location"), `https://wallos.zsh-web.uk/#`);
        assert.equal(res.headers.get("Referrer-Policy"), "no-referrer");
        assert.equal(res.headers.get("Set-Cookie"), null);
        assert.equal(res.body, null);
      }
    }
    const entry = `https://zsh-web.uk/wallos/`;
    for (const [url, options, expected] of [
      [entry, { method: "POST" }, 405],
      [entry, { headers: { "Sec-Fetch-Dest": "iframe" } }, 403],
      [entry, { headers: { "Sec-Fetch-Mode": "cors" } }, 403],
      [entry + "api/session", {}, 404],
      [`https://probe.zsh-web.uk/wallos/`, {}, 404],
    ]) assert.equal((await handleFetch(new Request(url, options), fakeEnv)).status, expected);
  }
  assert.deepEqual(assetHits, ["/index.html"]);
  const android = "https://zsh-web.uk/android/";
  for (const path of ["latest.json", "zsh-4.apk"]) {
    const res = await handleFetch(new Request(android + path), fakeEnv);
    assert.equal(await res.text(), "asset:/android/" + path);
    assert.match(res.headers.get("Cache-Control"), path.endsWith("apk") ? /immutable/ : /no-store/);
    assert.match(res.headers.get("Content-Type"), path.endsWith("apk") ? /android.package-archive/ : /application\/json/);
    assert.equal((await handleFetch(new Request(android + path, { method: "HEAD" }), fakeEnv)).body, null);
    assert.equal((await handleFetch(new Request(android + path, { method: "POST" }), fakeEnv)).status, 405);
    assert.equal((await handleFetch(new Request(android.replace("//zsh", "//probe.zsh") + path), fakeEnv)).status, 404);
  }
  for (const path of ["latest.json?url=x", "latest.apk", "zsh-4.apk/foo"]) {
    assert.equal((await handleFetch(new Request(android + path), fakeEnv)).status, 404);
  }

  // 主域 /probe 跳转 /probe/，/probe/ 服务 /probe/index.html，/probe/api/widget/v1/summary 可达且仍要求 token (401)。
  const probeRedirect = await handleFetch(new Request("https://zsh-web.uk/probe"), fakeEnv);
  assert.equal(probeRedirect.status, 301);
  assert.equal(probeRedirect.headers.get("Location"), "https://zsh-web.uk/probe/");
  const probePage = await handleFetch(new Request("https://zsh-web.uk/probe/"), fakeEnv);
  assert.equal(await probePage.text(), "asset:/probe/index.html");
  const probeWidgetNoAuth = await handleFetch(new Request("https://zsh-web.uk/probe/api/widget/v1/summary"), fakeEnv);
  assert.equal(probeWidgetNoAuth.status, 401);

  // 主域 /quota 重定向去掉 URL token，/quota/ 返回严格 CSP，/quota/quota-widget.json 无头返回 401。
  const quotaRedirect = await handleFetch(new Request("https://zsh-web.uk/quota?token=bad"), fakeEnv);
  assert.equal(quotaRedirect.status, 301);
  assert.equal(quotaRedirect.headers.get("Location"), "https://zsh-web.uk/quota/");
  const quotaStripToken = await handleFetch(new Request("https://zsh-web.uk/quota/?token=bad"), fakeEnv);
  assert.equal(quotaStripToken.status, 302);
  assert.equal(quotaStripToken.headers.get("Location"), "https://zsh-web.uk/quota/");
  const quotaPage = await handleFetch(new Request("https://zsh-web.uk/quota/"), fakeEnv);
  assert.equal(quotaPage.status, 200);
  assert.ok(quotaPage.headers.get("Content-Security-Policy")?.includes("script-src 'self'"));
  assert.equal(quotaPage.headers.get("X-Frame-Options"), "DENY");
  assert.equal((await handleFetch(new Request("https://zsh-web.uk/quota/quota-widget.json"), fakeEnv)).status, 401);

  // 同源隔离：主域 /probe/api/cfsm/nodes 来自 /quota/ 的 Referer 必须拒绝 (404)。
  const crossSubpathProbe = await handleFetch(
    new Request("https://zsh-web.uk/probe/api/cfsm/nodes", {
      headers: { Origin: "https://zsh-web.uk", Referer: "https://zsh-web.uk/quota/" },
    }),
    fakeEnv,
  );
  assert.equal(crossSubpathProbe.status, 404);

  // 旧域名 probe.zsh-web.uk 保留原根路由与 /api/*，不暴露 /quota/。
  const legacyRoot = await handleFetch(new Request("https://probe.zsh-web.uk/"), fakeEnv);
  assert.equal(await legacyRoot.text(), "asset:/probe/index.html");
  const legacyWidget = await handleFetch(new Request("https://probe.zsh-web.uk/api/widget/v1/summary"), fakeEnv);
  assert.equal(legacyWidget.status, 401);
  const legacyQuota = await handleFetch(new Request("https://probe.zsh-web.uk/quota/"), fakeEnv);
  assert.equal(legacyQuota.status, 404);

  // 3. D1 AGY 脱敏存储、Bearer 鉴权复用、/quota/quota-widget.json 合并与离线缓存保留测试。
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync("migrations/0010_agy_quota.sql", "utf8"));
  const createD1Adapter = () => {
    class Bound {
      constructor(sql, values = []) { this.sql = sql; this.values = values; }
      bind(...values) { return new Bound(this.sql, values); }
      async all() { return { results: sqlite.prepare(this.sql).all(...this.values) }; }
      async run() {
        const res = sqlite.prepare(this.sql).run(...this.values);
        return { meta: { changes: Number(res.changes) } };
      }
    }
    return {
      prepare: (sql) => new Bound(sql),
      async batch(statements) {
        sqlite.exec("BEGIN IMMEDIATE");
        try {
          const out = statements.map((st) => {
            const res = sqlite.prepare(st.sql).run(...st.values);
            return { meta: { changes: Number(res.changes) } };
          });
          sqlite.exec("COMMIT");
          return out;
        } catch (err) {
          sqlite.exec("ROLLBACK");
          throw err;
        }
      },
    };
  };
  const d1 = createD1Adapter();
  const validBearer = "shared-quota-secret";
  const upstreamFetch = async (input, init) => {
    const auth = new Headers(init?.headers).get("Authorization");
    if (auth !== `Bearer ${validBearer}`) {
      return new Response(JSON.stringify({ error: "unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }
    assert.equal(new URL(String(input)).pathname, "/quota-widget.json");
    return new Response(
      JSON.stringify({
        updated_label: "12:30",
        accounts: [
          {
            id: "codex-1",
            kind: "codex",
            title: "Codex",
            subtitle: "team",
            remaining_5h: 82,
            remaining_7d: 64,
            reset_5h_in: "2h10m",
            reset_7d_in: "4d5h",
            pace_5h: 6,
            pace_7d: -4,
            flyapi_daily: "",
            flyapi_weekly: "",
            error: "",
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json", "Content-Length": "999", ETag: '"upstream"' } },
    );
  };

  const t0 = Date.parse("2026-12-13T04:30:00Z");
  const agyPayload = {
    version: 1,
    source_id: "local-agy",
    source_label: "local/agy",
    reported_at: "2026-12-13T04:29:50Z",
    groups: [
      {
        group_key: "gemini-models",
        title: "AGY · Gemini Models",
        remaining_5h: 95,
        remaining_7d: 99,
        reset_5h_at: "2026-12-13T08:30:00Z",
        reset_7d_at: "2026-12-20T04:30:00Z",
      },
      {
        group_key: "claude-gpt-models",
        title: "AGY · Claude & GPT",
        remaining_5h: 100,
        remaining_7d: 100,
        reset_5h_at: null,
        reset_7d_at: null,
      },
    ],
  };

  assert.equal(
    (await quotaProxy(
      new Request("https://zsh-web.uk/quota/agy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(agyPayload),
      }),
      new URL("https://zsh-web.uk/quota/agy"),
      { MMWX_ORIGIN: "https://mmw.zsh-web.uk", CLIENT_LATENCY_DB: d1 },
      upstreamFetch,
      t0,
    )).status,
    401,
  );
  assert.equal(
    (await quotaProxy(
      new Request("https://zsh-web.uk/quota/agy", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token", "Content-Type": "application/json" },
        body: JSON.stringify(agyPayload),
      }),
      new URL("https://zsh-web.uk/quota/agy"),
      { MMWX_ORIGIN: "https://mmw.zsh-web.uk", CLIENT_LATENCY_DB: d1 },
      upstreamFetch,
      t0,
    )).status,
    401,
  );
  assert.equal(
    (await quotaProxy(
      new Request("https://zsh-web.uk/quota/agy", {
        method: "POST",
        headers: { Authorization: `Bearer ${validBearer}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ...agyPayload, source_label: "user@example.com" }),
      }),
      new URL("https://zsh-web.uk/quota/agy"),
      { MMWX_ORIGIN: "https://mmw.zsh-web.uk", CLIENT_LATENCY_DB: d1 },
      upstreamFetch,
      t0,
    )).status,
    400,
  );

  const uploadRes = await quotaProxy(
    new Request("https://zsh-web.uk/quota/agy", {
      method: "POST",
      headers: { Authorization: `Bearer ${validBearer}`, "Content-Type": "application/json" },
      body: JSON.stringify(agyPayload),
    }),
    new URL("https://zsh-web.uk/quota/agy"),
    { MMWX_ORIGIN: "https://mmw.zsh-web.uk", CLIENT_LATENCY_DB: d1 },
    upstreamFetch,
    t0,
  );
  assert.equal(uploadRes.status, 200);
  assert.equal((await uploadRes.json()).groups_stored, 2);

  const freshGet = await quotaProxy(
    new Request("https://zsh-web.uk/quota/quota-widget.json", {
      headers: { Authorization: `Bearer ${validBearer}` },
    }),
    new URL("https://zsh-web.uk/quota/quota-widget.json"),
    { MMWX_ORIGIN: "https://mmw.zsh-web.uk", CLIENT_LATENCY_DB: d1 },
    upstreamFetch,
    t0 + 120_000,
  );
  assert.equal(freshGet.status, 200);
  const freshJson = await freshGet.json();
  assert.equal(freshJson.accounts.length, 3);
  const geminiAcc = freshJson.accounts.find((a) => a.id === "agy:local-agy:gemini-models");
  assert.ok(geminiAcc);
  assert.equal(geminiAcc.kind, "agy");
  assert.equal(geminiAcc.remaining_5h, 95);
  assert.equal(geminiAcc.remaining_7d, 99);
  assert.equal(geminiAcc.reset_5h_in, "3h58m");
  assert.equal(geminiAcc.stale, false);
  assert.equal(geminiAcc.error, "");

  const offlineGet = await quotaProxy(
    new Request("https://zsh-web.uk/quota/quota-widget.json", {
      headers: { Authorization: `Bearer ${validBearer}` },
    }),
    new URL("https://zsh-web.uk/quota/quota-widget.json"),
    { MMWX_ORIGIN: "https://mmw.zsh-web.uk", CLIENT_LATENCY_DB: d1 },
    upstreamFetch,
    t0 + 5 * 3600_000,
  );
  assert.equal(offlineGet.status, 200);
  const offlineJson = await offlineGet.json();
  const offlineGemini = offlineJson.accounts.find((a) => a.id === "agy:local-agy:gemini-models");
  assert.equal(offlineGemini.stale, true);
  assert.equal(offlineGemini.remaining_5h, 95);
  assert.equal(offlineGemini.reset_5h_in, "待同步");
  assert.ok(offlineGemini.error.includes("电脑离线"));

  if (process.platform === "win32") {
    const fixturePath = join(directory, "agy-usage-fixture.json");
    writeFileSync(
      fixturePath,
      JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            description: "secret-email@example.com sk-should-never-upload",
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  { window: "weekly", remaining_fraction: 0.988, reset_time: "2026-12-20T03:15:33Z" },
                  { window: "5h", remaining_fraction: 0.954, reset_time: "2026-12-13T08:53:22Z" },
                ],
              },
              {
                name: "Claude and GPT models",
                buckets: [
                  { window: "weekly", remaining_fraction: 1 },
                  { window: "5h", remaining_fraction: 1 },
                ],
              },
            ],
          },
        },
      }),
      "utf8",
    );
    const ps = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/sync-agy-quota.ps1", "-DryRun", "-InputJsonPath", fixturePath],
      { encoding: "utf8", timeout: 15000, windowsHide: true },
    );
    assert.equal(ps.status, 0, ps.stderr);
    assert.ok(!ps.stdout.includes("secret-email@example.com"));
    const dryPayload = JSON.parse(ps.stdout);
    assert.equal(dryPayload.groups.length, 1);
    assert.equal(dryPayload.groups[0].group_key, "gemini-models");
    assert.equal(dryPayload.groups[0].remaining_5h, 95);
    assert.equal(dryPayload.groups[0].remaining_7d, 99);
  }
} finally {
  rmSync(directory, { recursive: true, force: true });
}

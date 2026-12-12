import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// 1. 静态检查首页 Hallmark Floor 与六服务结构，以及 /quota 页面不读 URL token。
const portalHtml = readFileSync("portal/index.html", "utf8");
const portalCss = readFileSync("portal/styles.css", "utf8");
assert.ok(portalCss.startsWith("/* BUILT BY HALLMARK"), "Hallmark stamp required on line 1");
assert.ok(portalCss.includes("overflow-x: clip"), "overflow-x clip guard");
assert.ok(portalCss.includes(":focus-visible"), "focus-visible rule required");
assert.ok(portalCss.includes("prefers-reduced-motion: reduce"), "reduced-motion media query required");
assert.ok(!portalCss.includes("transition: all"), "disallow transition: all");
assert.ok(!portalHtml.includes("serviceWorker"), "portal root must never register a Service Worker");
assert.ok(!portalHtml.includes("·"), "avoid middle-dot joined strings in portal UI");
for (const entry of [
  'href="/probe/"',
  'href="/quota/"',
  "https://mmw.zsh-web.uk/",
  "https://magpie.zsh-web.uk/",
  "https://admin-magpie.zsh-web.uk/",
  "https://wallos.zsh-web.uk/",
]) {
  assert.ok(portalHtml.includes(entry), `portal missing link: ${entry}`);
}

const quotaHtml = readFileSync("quota/index.html", "utf8");
const quotaJs = readFileSync("quota/app.js", "utf8");
assert.ok(!quotaJs.includes("innerHTML"), "/quota/ UI must not use innerHTML");
assert.ok(quotaJs.includes("Authorization: `Bearer ${activeToken}`"), "/quota/ must send Authorization header");
assert.ok(quotaJs.includes('searchParams.delete("token")'), "/quota/ must strip stray URL token params");
assert.ok(quotaHtml.includes('/quota/app.js'), "/quota/ uses external script for strict CSP");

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
} finally {
  rmSync(directory, { recursive: true, force: true });
}

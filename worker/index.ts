import { serviceFrame } from "./service-frame";
import { cfsmReport, cfsmNodes, cfsmHistory, cfsmTrafficBaseline, type CfsmEnv } from "./cfsm";
import { visitorResponse } from "./visitor";
import { clientLatency } from "./client-latency";
import { clientQuota } from "./client-quota";
import { clientRate } from "./client-rate";
import { widgetSummary } from "./widget";
import { quotaProxy } from "./quota";

export interface Env extends CfsmEnv {
  ASSETS: Fetcher;
  MMWX_ORIGIN: string;
  PROBE_TOKEN: string;
  CLIENT_LATENCY_DB?: D1Database;
  CLIENT_LATENCY_TOKEN?: string;
  WIDGET_TOKEN?: string;
  QUOTA_TOKEN?: string;
  PREVIEW_PRIVATE_ENTRIES?: string;
  PREVIEW_WALLOS_FRAME?: string;
}

const LEGACY_PROBE_HOST = "probe.zsh-web.uk";
const APEX_PORTAL_HOSTS = new Set(["zsh-web.uk", "www.zsh-web.uk"]);

const routes: Record<string, string> = {
  "/api/probe": "/api/public/probe-servers",
  "/api/series": "/api/public/probe-series",
  "/api/stream": "/api/public/probe-ws",
  "/api/forward": "/api/public/probe-forward",
};

// passkey 登录:唯一允许 POST 上游的两条,且**原样透传路径**。
//
// 其余代理一律只读 GET(见下面的 405),这两条是例外 —— WebAuthn 是挑战-响应,必须
// POST 回签名。主控侧把它们放进了 securechan 公开白名单(securechan_allowlist.go),
// 因为本探针是独立构建、没有 securechan 客户端,sc/v2 的 op token 又随主控版本轮换。
//
// 注意不带 PROBE_TOKEN:那是探针只读接口的专用凭据,不该外泄到鉴权端点上。
const authRoutes = new Set([
  "/api/login/passkey/begin",
  "/api/login/passkey/finish",
]);

function isLegacyProbeHost(hostname: string): boolean {
  return hostname === LEGACY_PROBE_HOST;
}

function isPortalStrictHost(hostname: string): boolean {
  return APEX_PORTAL_HOSTS.has(hostname);
}

function resolveProbeApiPath(pathname: string, allowRootApi: boolean): string | null {
  if (pathname.startsWith("/probe/api/")) {
    return pathname.slice("/probe".length);
  }
  if (allowRootApi && pathname.startsWith("/api/")) {
    return pathname;
  }
  return null;
}

function upstreamURL(apiPathname: string, search: string, env: Env): URL | null {
  const path = routes[apiPathname];
  if (!path) return null;

  const origin = new URL(env.MMWX_ORIGIN);
  if (
    origin.protocol !== "https:" &&
    origin.hostname !== "127.0.0.1" &&
    origin.hostname !== "localhost"
  ) {
    throw new Error("MMWX_ORIGIN must use HTTPS");
  }
  origin.pathname = path;
  origin.search = search;
  return origin;
}

async function proxyAuth(
  request: Request,
  incoming: URL,
  apiPathname: string,
  env: Env,
): Promise<Response> {
  if (request.method !== "POST")
    return new Response("Method not allowed", { status: 405 });

  const origin = new URL(env.MMWX_ORIGIN);
  origin.pathname = apiPathname;
  origin.search = incoming.search;

  const headers = new Headers(request.headers);
  headers.delete("cookie");
  // 主控用 X-Forwarded-Host / -Proto 推导 WebAuthn 的 RP 与 origin。少了 Proto,
  // 主控会认为不是 HTTPS,直接判成非 secure context 并拒发 challenge。
  headers.set("X-Forwarded-Host", incoming.host);
  headers.set("X-Forwarded-Proto", "https");

  const upstream = await fetch(
    new Request(origin.toString(), {
      method: "POST",
      headers,
      body: request.body,
    }),
  );
  const responseHeaders = new Headers(upstream.headers);
  responseHeaders.set("Cache-Control", "no-store");
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.delete("set-cookie");

  // 登录成功时才把主控地址交给前端 —— 它要靠这个把登录态带过去。
  // 探针是伪装页,主控地址不能白给所有访客,所以只在 finish 成功的响应里注入:
  // 拿不出有效 passkey 断言的人根本走不到这一步。
  if (apiPathname.endsWith("/finish") && upstream.ok) {
    try {
      const payload = (await upstream.json()) as Record<string, unknown>;
      payload.master_origin = env.MMWX_ORIGIN;
      return new Response(JSON.stringify(payload), {
        status: upstream.status,
        headers: responseHeaders,
      });
    } catch {
      return new Response("Bad upstream response", { status: 502 });
    }
  }

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

// 密钥由本 Worker 代加,主控见密钥即放行,来源只能在这里校验(判据对齐主控 probeSameOriginRequest):
// 别的网站在浏览器里 fetch / 嵌入探针接口一律 404,没有任何来源信息的裸请求同样拒绝。
function fromOwnPage(request: Request, self: string, requiredPrefix?: string): boolean {
  const referer = request.headers.get("Referer");
  if (requiredPrefix && referer) {
    try {
      const refUrl = new URL(referer);
      if (refUrl.origin !== self) return false;
      if (refUrl.pathname !== requiredPrefix && !refUrl.pathname.startsWith(`${requiredPrefix}/`)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  const origin = request.headers.get("Origin");
  if (origin) return origin === self;
  const site = request.headers.get("Sec-Fetch-Site");
  if (site) return site === "same-origin";
  try {
    return new URL(referer ?? "").origin === self;
  } catch {
    return false;
  }
}

async function fetchAssetWithHeaders(
  env: Env,
  assetUrl: string,
  extraHeaders: Record<string, string>,
): Promise<Response> {
  const response = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function redirectWithoutToken(url: URL, targetPath: string): Response {
  const dest = new URL(url.toString());
  dest.pathname = targetPath;
  dest.searchParams.delete("token");
  return Response.redirect(dest.toString(), targetPath === url.pathname ? 302 : 301);
}

export async function handleFetch(request: Request, env: Env): Promise<Response> {
  const incoming = new URL(request.url);
  const legacyProbe = isLegacyProbeHost(incoming.hostname);
  const portalStrict = isPortalStrictHost(incoming.hostname);

  if (incoming.pathname.startsWith("/android/")) {
    const apk = /^\/android\/(zsh-[1-9]\d{0,9}\.apk)$/.exec(incoming.pathname);
    if (incoming.origin !== "https://zsh-web.uk" || incoming.search ||
        (!apk && incoming.pathname !== "/android/latest.json")) return new Response(null, { status: 404 });
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    const asset = await env.ASSETS.fetch(new Request(incoming.href));
    if (asset.status !== 200) return new Response(null, { status: 404 });
    const headers = new Headers(asset.headers);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Type", apk ? "application/vnd.android.package-archive" : "application/json; charset=utf-8");
    headers.set("Cache-Control", apk ? "public, max-age=31536000, immutable" : "no-store");
    if (apk) headers.set("Content-Disposition", `attachment; filename="${apk[1]}"`);
    return new Response(request.method === "HEAD" ? null : asset.body, { headers });
  }

  const frame = env.PREVIEW_WALLOS_FRAME === "1" ? serviceFrame(request) : undefined;
  if (frame) return frame;

  // Keep privileged documents on separate origins. Never fetch upstream here.
  if (env.PREVIEW_PRIVATE_ENTRIES === "1" && incoming.origin === "https://zsh-web.uk") {
    const entry = /^\/(wallos|papers)\/?$/.exec(incoming.pathname);
    if (entry) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      const mode = request.headers.get("Sec-Fetch-Mode");
      const dest = request.headers.get("Sec-Fetch-Dest");
      if ((mode && mode !== "navigate") || (dest && dest !== "document")) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, {
        status: 303,
        headers: {
          // An explicit empty fragment prevents inheritance of a caller's fragment.
          Location: `https://${entry[1]}.zsh-web.uk/#`,
          "Referrer-Policy": "no-referrer",
          "Cache-Control": "no-store",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        },
      });
    }
  }

  // /quota* 路由仅服务于统一主域（含预览域名），旧探针域名不挂载该入口。
  if (!legacyProbe) {
    if (incoming.pathname === "/quota") {
      return redirectWithoutToken(incoming, "/quota/");
    }
    if (incoming.pathname === "/quota/") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return new Response("Method not allowed", { status: 405 });
      }
      if (incoming.searchParams.has("token")) {
        return redirectWithoutToken(incoming, "/quota/");
      }
      return fetchAssetWithHeaders(
        env,
        new URL("/quota/index.html", incoming.origin).toString(),
        {
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "DENY",
          "Referrer-Policy": "no-referrer",
          "Content-Security-Policy":
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
        },
      );
    }
    if (incoming.pathname === "/quota/styles.css" || incoming.pathname === "/quota/app.js") {
      return fetchAssetWithHeaders(env, incoming.toString(), {
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
    }
    if (incoming.pathname.startsWith("/quota/")) {
      return quotaProxy(request, incoming, env);
    }
  }

  // /probe 目录规范化（不含 POST 等非幂等请求）。
  if (incoming.pathname === "/probe" && (request.method === "GET" || request.method === "HEAD")) {
    return Response.redirect(
      new URL(`/probe/${incoming.search}`, incoming.origin).toString(),
      301,
    );
  }

  // 登录跳转：主域仅开放 /probe/login；旧探针域名及兼容性预览仍支持 /login。
  if (
    incoming.pathname === "/probe/login" ||
    (!portalStrict && incoming.pathname === "/login")
  ) {
    return Response.redirect(
      new URL("/login", env.MMWX_ORIGIN).toString(),
      302,
    );
  }

  // Probe API：主域严格限制在 /probe/api/*；旧探针域及本地预览兼容 /api/* 与 /probe/api/*。
  const apiPathname = resolveProbeApiPath(incoming.pathname, !portalStrict);
  const requiredPrefix = incoming.pathname.startsWith("/probe/api/") ? "/probe" : undefined;

  if (apiPathname) {
    if (apiPathname === "/api/client-latency/v1/samples") return clientLatency(request, env);
    if (apiPathname === "/api/client-quota/v1/snapshot") return clientQuota(request, env);
    if (apiPathname === "/api/client-rate/v1/snapshot") return clientRate(request, env);
    if (apiPathname === "/api/widget/v1/summary") return widgetSummary(request, env);
    if (apiPathname === "/api/cfsm/report") return cfsmReport(request, env);
    if (apiPathname === "/api/cfsm/traffic-baseline") return cfsmTrafficBaseline(request, env);
    if (apiPathname === "/api/cfsm/nodes" || apiPathname === "/api/cfsm/history") {
      if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
      if (!fromOwnPage(request, incoming.origin, requiredPrefix)) {
        return new Response("Not found", { status: 404 });
      }
      return apiPathname.endsWith("/nodes") ? cfsmNodes(env) : cfsmHistory(request, env);
    }
    if (apiPathname === "/api/visitor") return visitorResponse(request);
    if (authRoutes.has(apiPathname)) {
      return proxyAuth(request, incoming, apiPathname, env);
    }

    const target = upstreamURL(apiPathname, incoming.search, env);
    if (!target) return new Response("Not found", { status: 404 });
    if (request.method !== "GET")
      return new Response("Method not allowed", { status: 405 });
    if (!fromOwnPage(request, incoming.origin, requiredPrefix))
      return new Response("Not found", { status: 404 });
    if (!env.PROBE_TOKEN) {
      return new Response("Probe access secret is not configured", {
        status: 503,
      });
    }

    const headers = new Headers(request.headers);
    headers.delete("cookie");
    headers.delete("authorization");
    headers.set("X-Forwarded-Host", incoming.host);
    headers.set("X-MMwx-Probe-Token", env.PROBE_TOKEN);

    const upstream = await fetch(
      new Request(target, { method: "GET", headers }),
    );
    // WebSocket 的 101 Response 必须原样返回，不能重新构造 body/headers。
    if (upstream.status === 101 || upstream.webSocket) return upstream;

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    responseHeaders.delete("set-cookie");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  }

  // 主域根路径禁止注册 Service Worker 或根级 manifest，隔离作用域到 /probe/。
  if (!legacyProbe && (incoming.pathname === "/sw.js" || incoming.pathname === "/manifest.json")) {
    return new Response("Not found", { status: 404 });
  }

  if (legacyProbe && (incoming.pathname === "/sw.js" || incoming.pathname === "/manifest.json")) {
    return fetchAssetWithHeaders(
      env,
      new URL(`/probe${incoming.pathname}`, incoming.origin).toString(),
      {
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      },
    );
  }

  if (incoming.pathname === "/probe/sw.js") {
    return fetchAssetWithHeaders(env, incoming.toString(), {
      "Cache-Control": "no-cache",
      "X-Content-Type-Options": "nosniff",
    });
  }

  if (incoming.pathname === "/probe/" || incoming.pathname === "/probe/index.html") {
    return fetchAssetWithHeaders(
      env,
      new URL("/probe/index.html", incoming.origin).toString(),
      {
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
      },
    );
  }

  if (incoming.pathname === "/" || incoming.pathname === "/index.html") {
    if (legacyProbe) {
      return fetchAssetWithHeaders(
        env,
        new URL("/probe/index.html", incoming.origin).toString(),
        {
          "Cache-Control": "no-cache",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "strict-origin-when-cross-origin",
        },
      );
    }
    return fetchAssetWithHeaders(
      env,
      new URL("/index.html", incoming.origin).toString(),
      {
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
      },
    );
  }

  if (
    incoming.pathname === "/styles.css" ||
    incoming.pathname === "/favicon.svg" ||
    incoming.pathname.startsWith("/probe/")
  ) {
    return env.ASSETS.fetch(request);
  }

  return new Response("Not found", { status: 404 });
}

export default {
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    const db = env.CLIENT_LATENCY_DB;
    if (!db) return;
    const now = Date.now();
    await db.prepare(
      `DELETE FROM client_latency
       WHERE group_id IN (
         WITH RECURSIVE groups(group_id) AS (
           SELECT MIN(group_id) FROM client_latency
           UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency WHERE group_id > groups.group_id)
             FROM groups WHERE group_id IS NOT NULL
         )
         SELECT group_id FROM groups WHERE group_id IS NOT NULL
       ) AND measured_ms < ?`,
    ).bind(now - 30 * 86400_000).run();
    const minuteSummaryTable = await db.prepare(
      "SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = 'client_latency_minute_summary'",
    ).first<{ present: number }>();
    if (minuteSummaryTable) {
      await db.prepare(
        `DELETE FROM client_latency_minute_summary
         WHERE group_id IN (
           WITH RECURSIVE summary_groups(group_id) AS (
             SELECT MIN(group_id) FROM client_latency_minute_summary
             UNION ALL SELECT (SELECT MIN(group_id) FROM client_latency_minute_summary WHERE group_id > summary_groups.group_id)
               FROM summary_groups WHERE group_id IS NOT NULL
           )
           SELECT group_id FROM summary_groups WHERE group_id IS NOT NULL
         ) AND minute < ?`,
      ).bind(Math.floor(now / 60000) - 60).run();
    }
    const cfsmTable = await db.prepare(
      "SELECT 1 AS present FROM sqlite_schema WHERE type = 'table' AND name = 'cfsm_samples'",
    ).first<{ present: number }>();
    if (cfsmTable) {
      await db.prepare("DELETE FROM cfsm_samples WHERE received_ms < ?").bind(now - 30 * 86400_000).run();
    }
  },
  fetch: handleFetch,
} satisfies ExportedHandler<Env>;

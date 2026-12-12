export interface QuotaEnv {
  MMWX_ORIGIN: string;
}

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

export async function quotaProxy(
  request: Request,
  incoming: URL,
  env: QuotaEnv,
  fetchImpl: typeof fetch = fetch,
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
    return new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: quotaHeaders({ "Content-Type": "application/json; charset=utf-8" }),
    });
  }

  const target = validHttpsOrigin(env.MMWX_ORIGIN);
  if (!target) {
    return new Response("Upstream origin is not configured", {
      status: 503,
      headers: quotaHeaders(),
    });
  }

  target.pathname = isJson ? "/quota-widget.json" : "/quota-widget/agy";
  target.search = "";
  if (isJson && incoming.searchParams.get("refresh") === "1") {
    target.searchParams.set("refresh", "1");
  }

  const upstreamHeaders = new Headers();
  upstreamHeaders.set("Accept", "application/json");
  upstreamHeaders.set("Authorization", `Bearer ${token}`);
  if (isAgy) {
    const contentType = request.headers.get("Content-Type");
    if (contentType) upstreamHeaders.set("Content-Type", contentType);
  }

  try {
    const upstream = await fetchImpl(target.toString(), {
      method: request.method,
      headers: upstreamHeaders,
      body: isAgy ? request.body : undefined,
    });
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: quotaHeaders(upstream.headers),
    });
  } catch {
    return new Response("Upstream quota service unavailable", {
      status: 502,
      headers: quotaHeaders(),
    });
  }
}

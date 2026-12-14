// Separate test Worker, deliberately NOT imported by the public portal.
// A deployment would need a dedicated origin and an authenticated service binding
// per app. Never mount either application on the portal's origin.
interface Bindings {
  WALLOS: Fetcher;
  PAPERS: Fetcher;
}

function noStore(status: number) {
  return new Response(null, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

// Only synthesize a single byte range from an authenticated, identity-encoded
// full PDF. Ignore unsupported multi-range/If-Range requests (return full 200).
function pdfRange(request: Request, response: Response): Response {
  const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') ?? '');
  const size = Number(response.headers.get('Content-Length'));
  if (response.status !== 200 || !response.body || !match || !(match[1] || match[2]) ||
      request.headers.has('If-Range') || response.headers.has('Content-Encoding') ||
      !response.headers.has('Content-Length') || !Number.isSafeInteger(size) || size < 0 ||
      !/^application\/pdf(?:;|$)/i.test(response.headers.get('Content-Type') ?? '')) return response;

  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  const headers = new Headers(response.headers);
  headers.set('Accept-Ranges', 'bytes');
  headers.delete('Content-Length');
  if (start > end || start >= size) {
    void response.body.cancel();
    headers.set('Content-Range', `bytes */${size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  const reader = response.body.getReader();
  let offset = 0;
  const slice = new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (offset <= end) {
        const { done, value } = await reader.read();
        if (done) throw new Error('Truncated PDF');
        const pos = offset;
        offset += value.length;
        if (offset <= start) continue;
        controller.enqueue(value.subarray(Math.max(0, start - pos), end + 1 - pos));
        if (offset > end) {
          controller.close();
          await reader.cancel();
        }
        return;
      }
    },
    cancel: reason => reader.cancel(reason),
  });
  return new Response(slice, { status: 206, headers });
}

export default {
  async fetch(request: Request, env: Bindings): Promise<Response> {
    const url = new URL(request.url);
    const wallos = url.origin === 'https://wallos.test';
    if (!wallos && url.origin !== 'https://papers.test') return noStore(404);
    const prefix = wallos ? '/wallos' : '/papers';
    const read = request.method === 'GET' || request.method === 'HEAD';
    // Legacy JS uses absolute API and vendor URLs. Redirect only on the
    // isolated reader origin; the browser then applies the prefixed cookie.
    if (read && !wallos && /^\/(?:api\/(?:session|corpus|reading\/(?:reports|(?:note|pdf|pdf-info|pdf-page|report|asset|page-text|page-words)\/[A-Za-z0-9]+))|vendor\/[A-Za-z0-9_./-]+)$/.test(url.pathname)) {
      return new Response(null, { status: 307, headers: {
        Location: prefix + url.pathname + url.search, 'Cache-Control': 'no-store',
      } });
    }
    if (read && url.pathname === prefix) return Response.redirect(`${url.origin}${prefix}/`, 303);
    if (!url.pathname.startsWith(`${prefix}/`) || /%2f|%5c|\/\//i.test(url.pathname)) return noStore(404);
    const path = url.pathname.slice(prefix.length);
    const login = wallos && path === '/login.php' && request.method === 'POST';
    if (!login && request.method !== 'GET' && request.method !== 'HEAD') return noStore(405);
    const origin = request.headers.get('Origin');
    if ((login || origin) && origin !== url.origin) return noStore(403);
    const site = request.headers.get('Sec-Fetch-Site');
    if (site && site !== 'same-origin' && site !== 'none' &&
        !(path === '/' && request.headers.get('Sec-Fetch-Dest') === 'document')) return noStore(403);

    const upstream = new URL(url);
    upstream.pathname = path;
    const headers = new Headers({ 'Accept-Encoding': 'identity' });
    for (const name of ['Accept', 'Cookie', 'Range', 'If-Range', 'Origin', 'Content-Type']) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const auth = request.headers.get('Authorization');
    if (!wallos && auth?.startsWith('Basic ')) headers.set('Authorization', auth);
    const service = wallos ? env.WALLOS : env.PAPERS;
    const result = await service.fetch(upstream, {
      method: request.method, headers, redirect: 'manual', body: login ? request.body : null,
    });
    const out = new Headers(result.headers);
    out.set('Cache-Control', 'private, no-store');
    out.set('X-Content-Type-Options', 'nosniff');
    out.set('Referrer-Policy', 'no-referrer');
    out.set('X-Frame-Options', 'DENY');
    out.delete('Access-Control-Allow-Origin');
    out.delete('Access-Control-Allow-Credentials');
    out.delete('Set-Cookie');
    for (const cookie of result.headers.getSetCookie()) {
      if (/;\s*domain\s*=/i.test(cookie)) return noStore(502);
      const scoped = cookie.replace(/;\s*path=[^;]*/ig, '').replace(/;\s*secure(?=;|$)/ig, '');
      out.append('Set-Cookie', `${scoped}; Path=${prefix}/; Secure`);
    }
    if (out.has('Location')) {
      const target = new URL(out.get('Location')!, upstream);
      if (target.origin !== url.origin || target.username || target.password) return noStore(502);
      out.set('Location', prefix + target.pathname + target.search + target.hash);
    }
    const response = new Response(result.body, { status: result.status, headers: out });
    if (request.method !== 'GET' || result.status !== 200) return response;
    if (!wallos && /^\/api\/reading\/pdf\/[A-Za-z0-9]+$/.test(path)) return pdfRange(request, response);
    if (wallos && path === '/manifest.php' && out.get('Content-Type')?.includes('manifest+json')) {
      const manifest = await response.json<Record<string, unknown>>();
      out.delete('Content-Length');
      out.delete('ETag');
      return new Response(JSON.stringify({ ...manifest, start_url: `${prefix}/`, scope: `${prefix}/` }), { headers: out });
    }
    if (!out.get('Content-Type')?.startsWith('text/html')) return response;
    response.headers.delete('ETag');
    const rewriter = new HTMLRewriter();
    for (const attr of ['src', 'href', 'action']) {
      rewriter.on(`[${attr}]`, { element(el) {
        const value = el.getAttribute(attr);
        if (value?.startsWith('/') && !value.startsWith('//')) el.setAttribute(attr, prefix + value);
      } });
    }
    return rewriter.transform(response);
  },
};

export function serviceFrame(request: Request): Response | undefined {
  const url = new URL(request.url);
  if (url.origin !== 'https://zsh-web.uk') return;
  const entry = /^\/wallos(\/login)?\/?$/.exec(url.pathname);
  if (!entry) return;
  const login = Boolean(entry[1]);
  const origin = 'https://wallos.zsh-web.uk';
  const headers = new Headers({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const head = request.method === 'HEAD';
  if (request.method !== 'GET' && !head) {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }

  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Type', 'text/html; charset=utf-8');
  const upstreamPage = login ? origin + '/login.php' : origin + '/';
  headers.set('Content-Security-Policy', `default-src 'none'; frame-src ${origin}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  return new Response(head ? null : `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Wallos</title>
${!login ? `<link rel="dns-prefetch" href="${origin}"><link rel="preconnect" href="${origin}">` : ''}
<style>body{margin:0;height:100vh;height:100dvh;${!login ? "color-scheme:light dark;background:light-dark(#f0f0fa,#181a2a);" : ""}display:grid;grid-template-rows:${!login ? "1fr" : "auto 1fr"}}nav{padding:.4rem .75rem;font:14px system-ui}iframe{border:0;width:100%;height:100%;min-height:0}</style>
${login ? `<nav><a href="${upstreamPage}" target="_blank" rel="noopener noreferrer">在新窗口打开 Wallos</a> · <a href="/wallos/">打开 Wallos</a></nav>` : ''}
<iframe title="Wallos" src="${upstreamPage}" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups"></iframe>
</html>`, { headers });
}

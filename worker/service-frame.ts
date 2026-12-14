const services = {
  '/wallos': { title: 'Wallos', origin: 'https://wallos.zsh-web.uk' },
  '/papers': { title: 'Papers', origin: 'https://papers.zsh-web.uk' },
} as const;

export function serviceFrame(request: Request): Response | undefined {
  const url = new URL(request.url);
  if (url.origin !== 'https://zsh-web.uk') return;
  const entry = /^\/(wallos|papers)(\/login)?\/?$/.exec(url.pathname);
  if (!entry) return;
  const path = `/${entry[1]}`;
  const login = Boolean(entry[2]);
  if (!Object.hasOwn(services, path)) return;
  const { title, origin } = services[path as keyof typeof services];
  const headers = new Headers({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  const head = request.method === 'HEAD';
  if (request.method !== 'GET' && !head) {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }

  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Type', 'text/html; charset=utf-8');
  const wallosHome = path === '/wallos' && !login;
  const nativeLogin = login && path === '/papers';
  const frameSource = nativeLogin ? "'none'" : origin;
  const upstreamPage = `${origin}${login && path === '/wallos' ? '/login.php' : '/'}`;
  headers.set('Content-Security-Policy', `default-src 'none'; frame-src ${frameSource}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  return new Response(head ? null : `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
${wallosHome ? `<link rel="dns-prefetch" href="${origin}"><link rel="preconnect" href="${origin}">` : ''}
<style>body{margin:0;height:100vh;height:100dvh;${wallosHome ? "color-scheme:light dark;background:light-dark(#f0f0fa,#181a2a);" : ""}display:grid;grid-template-rows:${wallosHome ? "1fr" : "auto 1fr"}}nav{padding:.4rem .75rem;font:14px system-ui}iframe{border:0;width:100%;height:100%;min-height:0}</style>
${wallosHome ? "" : `<nav><a href="${upstreamPage}" target="_blank" rel="noopener noreferrer">${nativeLogin ? '打开原站并登录' : `在新窗口打开 ${title}`}</a>${login ? ` · <a href="${path}/">打开 ${title}</a>` : ''}</nav>`}
${nativeLogin ? '<p>在原站的浏览器登录窗口填写账号和密码。登录后返回此页，再打开 Papers。</p>' : `<iframe title="${title}" src="${upstreamPage}" referrerpolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-popups"></iframe>`}
</html>`, { headers });
}

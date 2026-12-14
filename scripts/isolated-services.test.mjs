import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { Miniflare, Response } from 'miniflare';

// Memory-only service bindings: never forward a request to a real host.
const wallos = 'https://wallos.test/wallos/';
const papers = 'https://papers.test/papers/';
const basic = 'Basic ' + btoa('fixture:local-only');
const pdf = '%PDF-1.7\nsynthetic fixture\n%%EOF';
const pdfPath = 'api/reading/pdf/TEST0000';
let outbound = 0, logins = 0;
const html = text => new Response(text, { headers: { 'Content-Type': 'text/html' } });
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
async function billService(req) {
  const { pathname } = new URL(req.url);
  const loggedIn = req.headers.get('Cookie') === 'PHPSESSID=test-session';
  if (req.headers.has('Authorization')) return new Response(null, { status: 400 });
  if (pathname === '/login.php') {
    if (req.method === 'GET') return html('<link href="styles/login.css"><form action="login.php" method="post"></form>');
    logins++;
    if (await req.text() !== 'user=fixture&password=local-only') return new Response(null, { status: 401 });
    return new Response(null, { status: 302, headers: {
      Location: '/', 'Set-Cookie': 'PHPSESSID=test-session; Path=/; HttpOnly; SameSite=Lax',
    } });
  }
  if (pathname === '/foreign') return new Response(null, { status: 302, headers: { Location: 'https://other.test/login.php' } });
  if (pathname === '/styles/login.css') return new Response('body{}');
  if (pathname === '/manifest.php') return new Response('{"start_url":"/","scope":"/"}', {
    headers: { 'Content-Type': 'application/manifest+json; charset=utf-8' },
  });
  if (pathname === '/api/subscriptions/get_subscriptions.php') return json(loggedIn ? { success: true, items: ['demo'] } : { success: false });
  if (pathname !== '/') return new Response(null, { status: 404 });
  return loggedIn ? html('<a href="/subscriptions.php">Bills</a>') : new Response(null, { status: 302, headers: { Location: 'login.php' } });
}
function readerService(req) {
  if (req.headers.get('Authorization') !== basic) return new Response(null, {
    status: 401, headers: { 'WWW-Authenticate': 'Basic realm="fixture"' },
  });
  const { pathname, search } = new URL(req.url);
  if (pathname === '/') return html('<link href="/app.css"><script src="/app.js"></script>');
  if (pathname === '/app.js') return new Response('fetch("/api/corpus?page=1")');
  if (pathname === '/app.css') return new Response('body{}');
  if (pathname === '/api/corpus' && search === '?page=1') return json({ items: ['TEST0000'] });
  if (pathname === '/api/reading/note/TEST0000') return json({ text: 'Synthetic note' });
  if (pathname === '/' + pdfPath && search === '?partial=1') return new Response(pdf.slice(5, 9), {
    status: 206, headers: { 'Content-Type': 'application/pdf', 'Content-Range': `bytes 5-8/${pdf.length}` },
  });
  // Model the current reader: full 200 even when asked for a byte range.
  if (pathname === '/' + pdfPath) return new Response(pdf, { headers: {
    'Content-Type': 'application/pdf', 'Content-Length': String(pdf.length),
  } });
  return new Response(null, { status: 404 });
}
const script = buildSync({ entryPoints: ['worker/isolated-services.ts'], bundle: true, format: 'esm', write: false }).outputFiles[0].text;
const mf = new Miniflare({
  modules: true, script, host: '127.0.0.1', compatibilityDate: '2026-07-01',
  serviceBindings: { WALLOS: billService, PAPERS: readerService },
  outboundService() { outbound++; return new Response(null, { status: 403 }); },
});
const send = (url, headers = {}, options = {}) => mf.dispatchFetch(url, { redirect: 'manual', headers, ...options });
try {
  const home = await send(wallos);
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('Location'), '/wallos/login.php');
  const loginUrl = new URL(home.headers.get('Location'), wallos);
  const form = await (await send(loginUrl.href)).text();
  assert.match(form, /action="login.php"/);
  const css = new URL(form.match(/href="([^"]+)"/)[1], loginUrl);
  assert.equal(await (await send(css.href)).text(), 'body{}');
  const api = wallos + 'api/subscriptions/get_subscriptions.php';
  assert.deepEqual(await (await send(api)).json(), { success: false });
  const post = { method: 'POST', body: 'user=fixture&password=local-only' };
  assert.equal((await send(loginUrl.href, { Origin: 'https://papers.test' }, post)).status, 403);
  assert.equal(logins, 0);
  const login = await send(loginUrl.href, { Origin: loginUrl.origin, 'Content-Type': 'application/x-www-form-urlencoded' }, post);
  assert.equal(login.status, 302);
  assert.equal(login.headers.get('Location'), '/wallos/');
  const cookie = login.headers.get('Set-Cookie');
  for (const flag of ['Path=/wallos/', 'HttpOnly', 'SameSite=Lax', 'Secure']) assert.ok(cookie.includes(flag));
  const session = { Cookie: cookie.split(';')[0] };
  assert.match(await (await send(wallos, session)).text(), /href="\/wallos\/subscriptions.php"/);
  assert.deepEqual(await (await send(api, session)).json(), { success: true, items: ['demo'] });
  assert.deepEqual(await (await send(wallos + 'manifest.php')).json(), { start_url: '/wallos/', scope: '/wallos/' });

  const auth = { Authorization: basic };
  for (const path of ['', 'app.js', 'api/corpus?page=1', 'api/reading/note/TEST0000', pdfPath]) {
    const denied = await send(papers + path, { Range: 'bytes=0-4' });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('WWW-Authenticate'), /^Basic/);
    assert.equal(denied.headers.get('Content-Range'), null);
  }
  const index = await (await send(papers, auth)).text();
  assert.match(index, /src="\/papers\/app.js"/);
  assert.match(index, /href="\/papers\/app.css"/);
  assert.equal(await (await send(papers + 'app.css', auth)).text(), 'body{}');
  const js = await (await send(papers + 'app.js', auth)).text();
  const catalog = await send(new URL(js.match(/fetch\("([^"]+)"/)[1], papers).href, auth);
  assert.equal(catalog.status, 307);
  assert.equal(catalog.headers.get('Location'), '/papers/api/corpus?page=1');
  const { items } = await (await send(new URL(catalog.headers.get('Location'), papers).href, auth)).json();
  assert.deepEqual(await (await send(papers + 'api/reading/note/' + items[0], auth)).json(), { text: 'Synthetic note' });
  assert.equal(await (await send(papers + pdfPath, auth)).text(), pdf);
  for (const [range, start, end] of [['0-4', 0, 4], ['5-', 5, pdf.length - 1], ['-3', pdf.length - 3, pdf.length - 1], ['2-999', 2, pdf.length - 1]]) {
    const res = await send(papers + pdfPath, { ...auth, Range: 'bytes=' + range });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get('Content-Range'), `bytes ${start}-${end}/${pdf.length}`);
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(res.headers.get('Accept-Ranges'), 'bytes');
    assert.equal(await res.text(), pdf.slice(start, end + 1));
  }
  const invalid = await send(papers + pdfPath, { ...auth, Range: 'bytes=999-' });
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('Content-Range'), `bytes */${pdf.length}`);
  assert.equal((await send(papers + pdfPath, { ...auth, Range: 'bytes=0-4', 'If-Range': '"stale"' })).status, 200);
  const existing206 = await send(papers + pdfPath + '?partial=1', { ...auth, Range: 'bytes=5-8' });
  assert.equal(existing206.status, 206);
  assert.equal(existing206.headers.get('Content-Range'), `bytes 5-8/${pdf.length}`);
  assert.equal(await existing206.text(), pdf.slice(5, 9));
  assert.equal((await send(wallos + 'foreign', session)).status, 502);
  assert.equal((await send(papers + pdfPath, { ...auth, 'Sec-Fetch-Site': 'same-site' })).status, 403);
  assert.equal((await send(papers + 'api/reader/marks', auth, { method: 'POST' })).status, 405);
  assert.equal((await send('https://portal.test/papers/', auth)).status, 404);
  assert.equal((await send('https://wallos.test/papers/', auth)).status, 404);
  assert.equal(outbound, 0);
} finally {
  await mf.dispose();
}

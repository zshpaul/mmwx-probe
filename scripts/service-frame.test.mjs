import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';

const source = buildSync({ entryPoints: ['worker/service-frame.ts'], format: 'esm', write: false }).outputFiles[0].text;
const { serviceFrame } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const request = (url, init) => serviceFrame(new Request(url, init));

for (const path of ['/wallos', '/wallos/']) {
  const url = `https://zsh-web.uk${path}?next=https://untrusted.test/`;
  const page = request(url, { headers: { Cookie: 'portal=fixture', Authorization: 'Basic fixture' } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Location'), null);
  assert.equal(page.headers.get('Set-Cookie'), null);
  assert.match(page.headers.get('Content-Security-Policy'), /frame-src https:\/\/wallos\.zsh-web\.uk;.*frame-ancestors 'none'/);
  const html = await page.text();
  if (path.replace(/\/$/, "") === "/wallos") assert.doesNotMatch(html, /<nav\b|target="_blank"/);
  assert.match(html, /<iframe .*src="https:\/\/wallos\.zsh-web\.uk\/"/);
  assert.doesNotMatch(html, /untrusted\.test|fixture|allow-top-navigation/);
  const head = request(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(request(url, { method: 'POST' }).status, 405);
}
for (const url of ['https://probe.zsh-web.uk/wallos/', 'https://zsh-web.uk/wallos/api', 'https://zsh-web.uk/']) {
  assert.equal(request(url), undefined);
}

for (const path of ['/papers', '/papers/']) {
  const page = request(`https://zsh-web.uk${path}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('Location'), null);
  assert.match(page.headers.get('Content-Security-Policy'), /frame-src https:\/\/papers\.zsh-web\.uk;/);
  assert.match(await page.text(), /<iframe .*src="https:\/\/papers\.zsh-web\.uk\/"/);
}

const wallosLogin = await request('https://zsh-web.uk/wallos/login?next=https://untrusted.test/').text();
const papersLogin = request('https://zsh-web.uk/papers/login');
const papersLoginHtml = await papersLogin.text();
assert.match(wallosLogin, /<iframe .*src="https:\/\/wallos\.zsh-web\.uk\/login\.php"/);
assert.match(papersLogin.headers.get('Content-Security-Policy'), /frame-src 'none'/);
assert.match(papersLoginHtml, /href="https:\/\/papers\.zsh-web\.uk\/" target="_blank" rel="noopener noreferrer"/);
assert.doesNotMatch(papersLoginHtml, /<iframe/);
for (const html of [wallosLogin, papersLoginHtml]) assert.doesNotMatch(html, /<form|<input|untrusted\.test/);

// Memory-only upstreams model the auth handoff using a synthetic account.
const account = 'fixture:local-only';
function authenticate(url, credentials) {
  if (url.href === 'https://wallos.zsh-web.uk/login.php' && credentials === account) {
    return new Response(null, { status: 302, headers: { Location: '/', 'Set-Cookie': 'PHPSESSID=fixture; Path=/; HttpOnly' } });
  }
  if (url.origin === 'https://papers.zsh-web.uk') {
    return credentials === `Basic ${btoa(account)}` ? new Response('Reader') : new Response(null, {
      status: 401, headers: { 'WWW-Authenticate': 'Basic realm="fixture"' },
    });
  }
  return new Response(null, { status: 401 });
}
const wallosForm = new URL(wallosLogin.match(/<iframe .*src="([^"]+)"/)[1]);
const papersTopLevel = new URL(papersLoginHtml.match(/href="([^"]+)"/)[1]);
assert.equal(authenticate(wallosForm, account).status, 302);
assert.equal(authenticate(papersTopLevel).status, 401);
assert.equal(authenticate(papersTopLevel, `Basic ${btoa(account)}`).status, 200);
for (const path of ['/wallos/login', '/papers/login']) {
  const denied = request(`https://zsh-web.uk${path}`, { method: 'POST', body: account });
  assert.equal(denied.status, 405);
  assert.equal(await denied.text(), '');
}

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

for (const path of ['/papers', '/papers/', '/papers/login']) {
  assert.equal(request('https://zsh-web.uk' + path), undefined);
}

const wallosLogin = await request('https://zsh-web.uk/wallos/login?next=https://untrusted.test/').text();
assert.match(wallosLogin, /<iframe .*src="https:\/\/wallos\.zsh-web\.uk\/login\.php"/);
assert.match(wallosLogin, /<a href="\/wallos\/">打开 Wallos<\/a>/);
assert.doesNotMatch(wallosLogin, /<form|<input|untrusted\.test/);
const denied = request('https://zsh-web.uk/wallos/login', { method: 'POST', body: 'fixture:local-only' });
assert.equal(denied.status, 405);
assert.equal(await denied.text(), '');

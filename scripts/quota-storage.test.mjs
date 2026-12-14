import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync('quota/app.js', 'utf8');
const values = new Map();
const storage = {
  getItem: key => values.get(key),
  setItem: (key, value) => values.set(key, value),
  removeItem: key => values.delete(key),
};
function page(origin, status = 200, localStorage = storage) {
  const nodes = new Map();
  const requests = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { addEventListener(event, fn) { this[event] = fn; } });
    return nodes.get(id);
  };
  runInNewContext(source, {
    document: { getElementById: node }, location: { origin, href: origin + '/quota/' },
    window: { location: { href: origin + '/quota/' }, setInterval: () => 1, clearInterval() {} },
    URL, localStorage,
    fetch: async (url, options) => {
      requests.push([url, options.headers.Authorization]);
      return { status, ok: status === 200, json: async () => ({ accounts: [{ title: 'Fixture' }] }) };
    },
  });
  return { node, requests };
}
const settle = () => new Promise(resolve => setImmediate(resolve));
const first = page('https://zsh-web.uk');
first.node('token-input').value = 'fixture';
first.node('auth-form').submit({ preventDefault() {} });
await settle();
assert.equal(values.get('zsh.quota.validated-token'), 'fixture');
const reopened = page('https://zsh-web.uk');
assert.deepEqual(reopened.requests, [['/quota/quota-widget.json', 'Bearer fixture']]);
await settle();
reopened.node('logout-btn').click();
assert.equal(values.size, 0);
values.set('zsh.quota.validated-token', 'expired');
page('https://zsh-web.uk', 401);
await settle();
assert.equal(values.size, 0);
const embedded = page('https://appassets.androidplatform.net', 200, new Proxy({}, { get() { assert.fail('Embedded quota accessed storage'); } }));
assert.deepEqual(embedded.requests, [['/quota/quota-widget.json', undefined]]);

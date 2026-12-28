import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const folder = 'portal/android';
const feed = join(folder, 'latest.json');
const packageName = 'com.mmwx.probe.widget';
const certificate = 'c551dc9f490713cbe207b01a75ffa5c6afb39f2a1cf84d504b83bb565204b5a4';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const stage = process.argv[2];
const name = code => `zsh-${code}.apk`;
const url = code => `https://zsh-web.uk/android/${name(code)}`;
const current = existsSync(feed) ? JSON.parse(readFileSync(feed, 'utf8')) : null;
if (stage) {
  const tools = join(process.env.ANDROID_HOME, 'build-tools', '35.0.0');
  const run = (file, args) => execFileSync(file, args, { encoding: 'utf8' });
  const badging = run(join(tools, 'aapt2'), ['dump', 'badging', stage]);
  const match = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(badging);
  assert.ok(match && match[1] === packageName && !badging.includes('application-debuggable'), 'Require non-debuggable package');
  const versionCode = Number(match[2]);
  assert.ok(Number.isSafeInteger(versionCode) && versionCode >= 4 && versionCode <= 2100000000);
  const certs = run(join(process.env.JAVA_HOME, 'bin', 'java'), ['-jar', join(tools, 'lib', 'apksigner.jar'), 'verify', '--print-certs', stage]);
  assert.deepEqual([...certs.matchAll(/^Signer #\d+ certificate SHA-256 digest: ([a-f0-9]+)/gm)].map(m => m[1]), [certificate]);
  const data = readFileSync(stage);
  assert.ok(data.length > 0 && data.length <= 25 * 1024 * 1024);
  const sha256 = hash(data);
  assert.ok(!current || versionCode > current.versionCode || (versionCode === current.versionCode && current.sha256 === sha256), 'Version rollback or reuse');
  mkdirSync(folder, { recursive: true });
  const output = join(folder, name(versionCode));
  if (existsSync(output)) assert.equal(hash(readFileSync(output)), sha256, 'Immutable APK already exists');
  else writeFileSync(output, data, { flag: 'wx' });
  writeFileSync(feed, JSON.stringify({ packageName, versionCode, versionName: match[3], url: url(versionCode), sha256, size: data.length }, null, 2) + '\n');
} else {
  assert.ok(current, 'Missing Android release. Stage the verified APK before deploying.');
  assert.equal(current.packageName, packageName);
  assert.ok(Number.isSafeInteger(current.versionCode) && current.versionCode >= 4);
  assert.equal(current.url, url(current.versionCode));
  const data = readFileSync(join(folder, name(current.versionCode)));
  assert.equal(data.length, current.size);
  assert.equal(hash(data), current.sha256);
}

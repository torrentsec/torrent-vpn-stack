'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { DEFAULT_PORT, musePort, tokenOk, validToken, buildMuseStatus, buildHealthFeed } = require('../src/core/muse');
const { createMuseApi } = require('../src/main/muse-api');

const TOKEN = 'abcdefghijklmnop'.repeat(2);

const dashboard = {
  mode: 'seedbox', checkedAt: '2026-12-30T17:00:00Z', installDir: 'C:\\secret',
  settings: { seedbox: { password: 'nope' } },
  health: { verdict: 'needs-attention', headline: 'Something needs attention', detail: 'Check: Sonarr.',
    services: [{ id: 'sonarr', plainName: 'Sonarr', state: 'attention', statusText: 'Needs attention' },
               { id: 'radarr', plainName: 'Radarr', state: 'running', statusText: 'Running' }] },
  downloads: { items: [{ title: 'Private Title' }], copyingBytes: 5, errors: ['x'] },
};

test('status is sanitised: no paths, settings or titles', () => {
  const s = buildMuseStatus(dashboard, { version: '1.3.0' });
  const text = JSON.stringify(s);
  assert.equal(s.verdict, 'needs-attention');
  assert.equal(s.downloads.active, 1);
  for (const leak of ['secret', 'nope', 'Private Title', 'installDir']) assert.ok(!text.includes(leak), leak);
  assert.ok(s.actions.some((a) => a.id === 'restart-all' && a.mutates));
});

test('health feed summarises attention', () => {
  const f = buildHealthFeed(buildMuseStatus(dashboard));
  assert.equal(f.ok, false);
  assert.deepEqual(f.needsAttention, ['Sonarr']);
  assert.equal(f.servicesUp, 1);
});

test('token checks', () => {
  assert.equal(validToken('short'), false);
  assert.equal(tokenOk(`Bearer ${TOKEN}`, TOKEN), true);
  assert.equal(tokenOk('Bearer wrongwrongwrong1', TOKEN), false);
  assert.equal(tokenOk(undefined, TOKEN), false);
});

test('api: off without token, 401 without auth, status with auth', async () => {
  assert.equal(createMuseApi({ backend: {}, token: 'short', log: () => {} }), null);
  const backend = { call: async (name, input) => name === 'getDashboard' && input === undefined
    ? { ok: true, data: dashboard } : { ok: true, data: {} } };
  const api = createMuseApi({ backend, token: TOKEN, port: 0, version: '1.3.0' });
  await new Promise((r) => api.server.once('listening', r));
  const base = `http://127.0.0.1:${api.server.address().port}`;
  assert.equal((await fetch(`${base}/muse/v1/status`)).status, 401);
  const ok = await fetch(`${base}/muse/v1/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).headline, 'Something needs attention');
  const act = await fetch(`${base}/muse/v1/actions/restart-all`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(act.status, 200);
  api.close();
});

test('api: backend problem text is surfaced, not masked', async () => {
  const backend = { call: async () => ({ ok: false, error: { title: 'Nothing is set up yet', whatHappened: 'Choose an empty folder instead of /home/me/stack', why: 'It was moved.', technical: 'secret path' } }) };
  const api = createMuseApi({ backend, token: TOKEN, port: 0 });
  await new Promise((r) => api.server.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${api.server.address().port}/muse/v1/status`, { headers: { authorization: `Bearer ${TOKEN}` } });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.match(body.error, /Nothing is set up yet/);
  for (const hidden of ['secret path', '/home/me']) assert.ok(!JSON.stringify(body).includes(hidden), hidden);
  api.close();
});

test('api: short tokens and unusable ports leave it off, with a reason', () => {
  assert.equal(validToken('a'.repeat(31)), false);
  assert.equal(validToken('a'.repeat(32)), true);
  assert.equal(validToken(`${'a'.repeat(32)} b`), false);
  assert.deepEqual([undefined, '', '50000'].map(musePort), [DEFAULT_PORT, DEFAULT_PORT, 50000]);
  for (const bad of ['0', '80', '65536', 'abc', '1e4', '-1', '47831x']) {
    const lines = [];
    assert.equal(musePort(bad), null, bad);
    assert.equal(createMuseApi({ backend: {}, token: TOKEN, port: bad, log: (l) => lines.push(l) }), null, bad);
    assert.match(lines[0], /STACK_SETUP_MUSE_PORT/);
  }
});

test('api: other host names are refused, and guessing is stopped', async (t) => {
  let time = 1e12;
  const api = createMuseApi({ backend: { call: async () => ({ ok: true, data: dashboard }) }, token: TOKEN, port: 0, now: () => time });
  t.after(() => api.close());
  await new Promise((r) => api.server.once('listening', r));
  const { port } = api.server.address();
  const status = (token, host = `127.0.0.1:${port}`) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/muse/v1/status', agent: false, headers: { host, authorization: `Bearer ${token}` } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(await status(TOKEN, 'evil.example.com'), 403);
  assert.equal(await status(TOKEN, `localhost:${port}`), 200);
  for (let i = 0; i < 10; i += 1) assert.equal(await status('wrong'), 401);
  assert.equal(await status('wrong'), 429);
  assert.equal(await status(TOKEN), 429, 'a right guess is not confirmed either');
  time += 61_000;
  assert.equal(await status(TOKEN), 200);
});

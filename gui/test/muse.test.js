'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { tokenOk, validToken, buildMuseStatus, buildHealthFeed } = require('../src/core/muse');
const { createMuseApi } = require('../src/main/muse-api');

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
  assert.equal(tokenOk('Bearer abcdefghijklmnop', 'abcdefghijklmnop'), true);
  assert.equal(tokenOk('Bearer wrongwrongwrong1', 'abcdefghijklmnop'), false);
  assert.equal(tokenOk(undefined, 'abcdefghijklmnop'), false);
});

test('api: off without token, 401 without auth, status with auth', async () => {
  assert.equal(createMuseApi({ backend: {}, token: 'short' }), null);
  const backend = { call: async (name, input) => name === 'getDashboard' && input === undefined
    ? { ok: true, data: dashboard } : { ok: true, data: {} } };
  const api = createMuseApi({ backend, token: 'abcdefghijklmnop', port: 0, version: '1.3.0' });
  await new Promise((r) => api.server.once('listening', r));
  const base = `http://127.0.0.1:${api.server.address().port}`;
  assert.equal((await fetch(`${base}/muse/v1/status`)).status, 401);
  const ok = await fetch(`${base}/muse/v1/status`, { headers: { authorization: 'Bearer abcdefghijklmnop' } });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).headline, 'Something needs attention');
  const act = await fetch(`${base}/muse/v1/actions/restart-all`, { method: 'POST', headers: { authorization: 'Bearer abcdefghijklmnop' } });
  assert.equal(act.status, 200);
  api.close();
});

test('api: backend problem text is surfaced, not masked', async () => {
  const backend = { call: async () => ({ ok: false, error: { title: 'Nothing is set up yet', whatHappened: 'The install folder is missing.', why: 'It was moved.', technical: 'secret path' } }) };
  const api = createMuseApi({ backend, token: 'abcdefghijklmnop', port: 0 });
  await new Promise((r) => api.server.once('listening', r));
  const res = await fetch(`http://127.0.0.1:${api.server.address().port}/muse/v1/status`, { headers: { authorization: 'Bearer abcdefghijklmnop' } });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.match(body.error, /Nothing is set up yet/);
  assert.ok(!JSON.stringify(body).includes('secret path'));
  api.close();
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { createGateway, sha256 } = require('../../media-gateway/server.js');

async function withGateway(fn) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET' });
    const json = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url.includes('/movie/lookup?')) return json([{ tmdbId: 1, title: 'Dune', year: 2021, overview: 'sand' }]);
    if (url.endsWith('/api/v3/movie') && !opts.method) return json([{ tmdbId: 2, title: 'Existing', hasFile: true }]);
    if (url.endsWith('/api/v3/movie')) return json({ title: 'Dune' });
    if (url.includes('lookup/tmdb')) return json({ tmdbId: 1, title: 'Dune' });
    if (url.includes('qualityprofile')) return json([{ id: 7, name: 'HD' }]);
    if (url.includes('rootfolder')) return json([{ path: '/movies' }]);
    if (url.includes('diskspace')) return json([{ freeSpace: 1e12 }]);
    if (url.includes('system/status')) return json({ version: '1' });
    return json({});
  };
  const cfg = {
    port: 0, auditFile: '/nonexistent/requests.jsonl', minFreeBytes: 1,
    tokens: { daniel: { hash: sha256('admin-token'), role: 'admin' }, jieun: { hash: sha256('guest-token'), role: 'requester' } },
    apps: Object.fromEntries(['radarr', 'sonarr', 'prowlarr', 'bazarr', 'plex'].map((a) => [a, { base: `http://${a}`, key: 'k' }])),
  };
  const server = createGateway(cfg, fetchImpl);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = (path, token, opts = {}) => fetch(base + path, { ...opts, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  try { await fn({ req, calls }); } finally { server.close(); }
}

test('gateway: auth, scopes, no delete', async () => {
  await withGateway(async ({ req }) => {
    assert.equal((await req('/v1/health', 'wrong')).status, 401);
    assert.equal((await req('/v1/queue', 'guest-token')).status, 403);
    assert.equal((await req('/v1/requests', 'admin-token', { method: 'DELETE' })).status, 404);
    const health = await (await req('/v1/health', 'guest-token')).json();
    assert.equal(health.apps.radarr, 'up');
  });
});

test('gateway: search sanitised, request idempotent', async () => {
  await withGateway(async ({ req, calls }) => {
    const s = await (await req('/v1/search?type=movie&q=dune', 'guest-token')).json();
    assert.equal(s.results[0].title, 'Dune');
    const dup = await (await req('/v1/requests', 'guest-token', { method: 'POST', body: JSON.stringify({ type: 'movie', id: 2 }) })).json();
    assert.equal(dup.state, 'ready');
    assert.ok(!calls.some((c) => c.method === 'POST'), 'duplicate must not write');
    const added = await (await req('/v1/requests', 'guest-token', { method: 'POST', body: JSON.stringify({ type: 'movie', id: 1 }) })).json();
    assert.equal(added.state, 'requested');
    const mine = await (await req('/v1/requests', 'guest-token')).json();
    assert.equal(mine.requests.length, 1);
    assert.equal(mine.requests[0].user, 'jieun');
  });
});

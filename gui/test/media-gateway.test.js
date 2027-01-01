'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { LIMITS, createGateway, defaultConfig, loadTokens, sha256 } = require('../../media-gateway/server.js');
const { REPO_ROOT, tempDir } = require('./helpers');

const GB = 1e9;

/** A gateway with fake apps behind it. `state` is what those apps know. */
async function gateway(t, more = {}, state = {}) {
  const calls = [];
  const logs = [];
  const movies = [{ id: 5, tmdbId: 2, title: 'Existing', hasFile: true }];
  const series = [];
  Object.assign(state, { free: 1000 * GB, roots: null, disks: [], fail: () => false, profiles: [{ id: 5, name: 'Ultra-HD' }, { id: 7, name: 'Remux + WEB 1080p' }], ...state });
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', redirect: opts.redirect, body: opts.body });
    const json = (data) => ({ ok: true, status: 200, json: async () => data });
    if (state.fail(url, opts)) throw new Error('connect ECONNREFUSED 172.18.0.5');
    const { pathname, searchParams } = new URL(url);
    if (pathname === '/api/v3/movie/lookup') return json([{ tmdbId: 1, title: 'Dune', year: 2021, overview: 'sand' }]);
    if (pathname === '/api/v3/movie/lookup/tmdb') return json({ tmdbId: Number(searchParams.get('tmdbId')), title: `Film ${searchParams.get('tmdbId')}` });
    if (pathname === '/api/v3/series/lookup') return json([{ tvdbId: Number(searchParams.get('term').slice(5)), title: 'Show', seasons: [0, 1, 2, 3].map((seasonNumber) => ({ seasonNumber })) }]);
    for (const [name, list] of [['movie', movies], ['series', series]]) {
      if (pathname !== `/api/v3/${name}`) continue;
      if (opts.method !== 'POST') { await new Promise((r) => { setImmediate(r); }); return json([...list]); }
      list.push(JSON.parse(opts.body));
      return json(JSON.parse(opts.body));
    }
    if (pathname.endsWith('/qualityprofile')) return json(state.profiles);
    if (pathname.endsWith('/rootfolder')) return json(state.roots || [{ path: url.includes('radarr') ? '/data/media/movies' : '/data/media/tv', freeSpace: state.free }]);
    if (pathname.endsWith('/diskspace')) return json(state.disks);
    if (pathname === '/library/sections') return json({ MediaContainer: { Directory: [{ key: '1/../../x?y' }] } });
    return json({ version: '1' });
  };
  const dir = more.dir || tempDir(t);
  const cfg = {
    auditFile: path.join(dir, 'requests.jsonl'), minFreeBytes: 20 * GB, reserveBytes: 10 * GB,
    profiles: { radarr: 'Ultra-HD', sonarr: 'Ultra-HD' },
    tokens: { alex: { hash: sha256('admin-token'), role: 'admin' }, sam: { hash: sha256('guest-token'), role: 'requester' } },
    apps: Object.fromEntries(['radarr', 'sonarr', 'prowlarr', 'bazarr', 'plex'].map((a) => [a, { base: `http://${a}`, key: 'k' }])),
    ...more,
  };
  const server = createGateway(cfg, fetchImpl, { log: (l) => logs.push(l), ...(more.now ? { now: more.now } : {}) });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  const req = async (route, token, { method, body } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, body: body === undefined || typeof body === 'string' ? body : JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, body: await res.json() };
  };
  const ask = (id, token = 'guest-token', extra = {}) => req('/v1/requests', token, { method: 'POST', body: { type: 'movie', id, ...extra } });
  const writes = () => calls.filter((c) => c.method === 'POST' && /\/(movie|series)$/.test(c.url));
  return { ask, calls, dir, logs, port, req, server, state, writes };
}

test('gateway: auth, scopes, no delete', async (t) => {
  const { req } = await gateway(t);
  assert.equal((await req('/v1/health', 'wrong')).status, 401);
  for (const route of ['/v1/queue', '/v1/approvals', '/v1/library/search?q=a']) assert.equal((await req(route, 'guest-token')).status, 403, route);
  assert.equal((await req('/v1/requests', 'admin-token', { method: 'DELETE' })).status, 404);
  assert.equal((await req('/v1/health', 'admin-token')).body.apps.radarr, 'up');
  assert.deepEqual((await req('/v1/health', 'guest-token')).body, { ok: true }, 'a requester does not learn which apps run');
});

test('gateway: search sanitised, request idempotent', async (t) => {
  const { ask, req, writes } = await gateway(t);
  assert.equal((await req('/v1/search?type=movie&q=dune', 'guest-token')).body.results[0].title, 'Dune');
  assert.equal((await ask(2)).body.state, 'ready');
  assert.equal(writes().length, 0, 'duplicate must not write');
  assert.equal((await ask(1)).body.state, 'requested');
  assert.equal((await ask(1)).body.state, 'already-requested');
  const mine = (await req('/v1/requests', 'guest-token')).body;
  assert.deepEqual(mine.requests.map((r) => [r.user, r.id]), [['sam', 1]]);
});

test('gateway: the same film asked for twice at once is added once', async (t) => {
  const { ask, writes } = await gateway(t);
  const states = (await Promise.all([ask(1), ask(1), ask(1)])).map((r) => r.body.state).sort();
  assert.deepEqual(states, ['already-requested', 'already-requested', 'requested']);
  assert.equal(writes().length, 1);
});

test('gateway: a requester has a daily limit that survives a restart, an admin has none', async (t) => {
  let time = Date.now();
  const options = { dir: tempDir(t), dailyLimits: { requester: 2 }, now: () => time };
  const first = await gateway(t, options);
  assert.deepEqual([(await first.ask(11)).status, (await first.ask(12)).status, (await first.ask(13)).status], [200, 200, 429]);
  assert.equal((await first.ask(2)).status, 200, 'asking for something already there costs nothing');
  assert.equal(first.writes().length, 2);
  const again = await gateway(t, options);
  assert.equal((await again.ask(14)).status, 429);
  for (const id of [21, 22, 23]) assert.equal((await again.ask(id, 'admin-token')).status, 200);
  time += 24 * 3600e3 + 1000;
  assert.equal((await again.ask(15)).status, 200);
  assert.equal(createGateway.length > 0 && (await gateway(t)).logs.length, 0);
});

test('gateway: a request refused before anything is written gives its turn back', async (t) => {
  const { ask, state } = await gateway(t, { dailyLimits: { requester: 1 } });
  state.free = 5 * GB;
  assert.equal((await ask(1)).status, 507);
  state.free = 1000 * GB;
  state.fail = (url, opts) => opts.method === 'POST';
  assert.equal((await ask(1)).status, 502);
  state.fail = () => false;
  assert.equal((await ask(1)).status, 429, 'the app may have accepted the one that failed');
});

test('gateway: the disk of the library folder is what counts, for films and TV', async (t) => {
  const { ask, state, writes } = await gateway(t);
  const tv = () => ask(77, 'guest-token', { type: 'tv' });
  state.roots = [{ path: '/data/media/x' }];
  state.disks = [{ path: '/', freeSpace: 900 * GB }, { path: '/data', freeSpace: 5 * GB }, { path: '/data/med', freeSpace: 900 * GB }];
  assert.deepEqual([(await ask(1)).status, (await tv()).status], [507, 507], 'free space on another disk does not help');
  state.disks = [];
  assert.equal((await ask(1)).status, 507, 'not knowing is a refusal');
  state.roots = [{ path: '/data/media/x', freeSpace: 900 * GB, accessible: false }];
  assert.equal((await tv()).status, 507);
  assert.equal(writes().length, 0);
});

test('gateway: space promised to recent requests is not promised twice', async (t) => {
  const { ask, req, state, writes } = await gateway(t);
  state.free = 45 * GB; // 20 stay free, 10 for each film or season
  const answers = await Promise.all([ask(31), ask(32), ask(33)]);
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 200, 507]);
  state.free = 65 * GB;
  assert.equal((await ask(77, 'guest-token', { type: 'tv' })).status, 507, 'three seasons need three times as much');
  assert.equal((await ask(77, 'guest-token', { type: 'tv', seasons: [2] })).status, 200);
  assert.deepEqual(JSON.parse(writes().at(-1).body).seasons.map((s) => s.monitored), [false, false, true, false]);
  assert.ok((await req('/v1/requests', 'admin-token')).body.requests.every((r) => !('reserveBytes' in r)));
});

test('gateway: with approval on, nothing is added until an admin agrees', async (t) => {
  const options = { dir: tempDir(t), requireApproval: true };
  const first = await gateway(t, options);
  assert.equal((await first.ask(1)).body.state, 'waiting-for-approval');
  assert.equal((await first.ask(1)).body.state, 'waiting-for-approval');
  assert.equal((await first.ask(3)).body.state, 'waiting-for-approval');
  assert.equal(first.writes().length, 0);
  assert.equal((await first.ask(4, 'admin-token')).body.state, 'requested', 'admins need no approval');

  const s = await gateway(t, options); // the list survives a restart
  const { waiting } = (await s.req('/v1/approvals', 'admin-token')).body;
  assert.deepEqual(waiting.map((w) => [w.user, w.id, w.title]), [['sam', 1, 'Film 1'], ['sam', 3, 'Film 3']]);
  const decide = (key, approve, token = 'admin-token') => s.req('/v1/approvals', token, { method: 'POST', body: { key, approve } });
  assert.equal((await decide(waiting[0].key, true, 'guest-token')).status, 403);
  assert.equal((await decide('nope', true)).status, 404);
  assert.equal((await decide(waiting[0].key, 'yes')).status, 400);
  assert.equal((await decide(waiting[0].key, true)).body.state, 'requested');
  assert.equal((await decide(waiting[1].key, false)).body.state, 'rejected');
  assert.equal(s.writes().length, 1);
  assert.equal((await s.req('/v1/approvals', 'admin-token')).body.waiting.length, 0);
  assert.deepEqual((await s.req('/v1/requests', 'guest-token')).body.requests.map((r) => [r.id, r.state]), [[1, 'requested'], [3, 'rejected']]);
});

test('gateway: only the quality profile with exactly the configured name is used', async (t) => {
  const { ask, logs, state, writes } = await gateway(t, { dailyLimits: { requester: 2 }, profiles: { radarr: 'Ultra-HD', sonarr: 'Remux + WEB 1080p' } });
  const tv = () => ask(77, 'guest-token', { type: 'tv' });
  const good = state.profiles;
  for (const profiles of [[], null, [good[1]], [{ id: 1, name: 'ultra-hd' }], [{ id: 1, name: 'Ultra-HD ' }], [{ id: 1, name: 'Ultra-HD 2' }], [{ name: 'Ultra-HD' }], [good[0], { ...good[0], id: 9 }]]) {
    state.profiles = profiles;
    const { status, body } = await ask(1);
    assert.equal(status, 502, JSON.stringify(profiles));
    assert.match(body.error, /no quality profile named exactly "Ultra-HD" \(RADARR_PROFILE\); nothing requested$/);
  }
  state.profiles = [good[0]];
  assert.match((await tv()).body.error, /"Remux \+ WEB 1080p" \(SONARR_PROFILE\); nothing requested$/);
  assert.equal(writes().length, 0, 'nothing is added, so nothing is searched for');
  assert.match(logs[2], /RADARR_PROFILE is "Ultra-HD", but radarr has: "Remux \+ WEB 1080p"/);
  state.profiles = good;
  assert.deepEqual([(await ask(1)).status, (await tv()).status], [200, 200], 'refusals cost no turn');
  assert.deepEqual(writes().map((c) => JSON.parse(c.body).qualityProfileId), [5, 7]);
});

test('gateway: without a configured profile nothing is added, approved or not', async (t) => {
  for (const profiles of [undefined, {}, { radarr: '', sonarr: '' }]) {
    const { ask, writes } = await gateway(t, { profiles });
    assert.match((await ask(1)).body.error, /RADARR_PROFILE is not set; nothing requested/);
    assert.match((await ask(77, 'admin-token', { type: 'tv' })).body.error, /SONARR_PROFILE is not set; nothing requested/);
    assert.equal(writes().length, 0);
  }
  const { ask, req, state, writes } = await gateway(t, { requireApproval: true });
  const good = state.profiles;
  await ask(1);
  const waiting = async () => (await req('/v1/approvals', 'admin-token')).body.waiting;
  const [{ key }] = await waiting();
  const approve = () => req('/v1/approvals', 'admin-token', { method: 'POST', body: { key, approve: true } });
  state.profiles = [good[1]];
  assert.equal((await approve()).status, 502);
  assert.deepEqual([writes().length, (await waiting()).length], [0, 1], 'it can be approved again once the name is right');
  state.profiles = good;
  assert.equal((await approve()).body.state, 'requested');
  assert.equal(JSON.parse(writes()[0].body).qualityProfileId, 5);
});

test('gateway: wrong input is refused before any app is asked', async (t) => {
  const { calls, req } = await gateway(t);
  const post = (body) => req('/v1/requests', 'guest-token', { method: 'POST', body });
  for (const body of [{ type: 'movie', id: -1 }, { type: 'movie', id: 0 }, { type: 'movie', id: 1.5 }, { type: 'movie', id: '1' }, { type: 'music', id: 1 }, { id: 1 }, {},
    { type: 'tv', id: 1, seasons: ['1'] }, { type: 'tv', id: 1, seasons: 'all' }, { type: 'movie', id: 1, seasons: [1] }, '[]', 'null', '{']) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  for (const query of ['type=music&q=a', 'type=movie&q=', `type=movie&q=${'a'.repeat(201)}`]) assert.equal((await req(`/v1/search?${query}`, 'guest-token')).status, 400, query);
  assert.equal(calls.length, 0);
});

/** Send bytes fetch would refuse to send. */
const raw = (port, { path: route = '/v1/health', method = 'GET', headers = {}, body }) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path: route, method, headers, agent: false }, (res) => { res.resume(); resolve(res.statusCode); });
  r.on('error', reject);
  if (body) r.write(body);
  if (!body || headers['Content-Length']) r.end();
});

test('gateway: large bodies and odd addresses cannot hurt it', async (t) => {
  const { port, req } = await gateway(t);
  const headers = { Authorization: 'Bearer guest-token' };
  const large = Buffer.alloc(LIMITS.body + 1, 'a');
  assert.equal(await raw(port, { path: '/v1/requests', method: 'POST', headers: { ...headers, 'Content-Length': large.length }, body: large }), 413);
  // Without a length, and never finished: refused as soon as it is too large.
  assert.equal(await raw(port, { path: '/v1/requests', method: 'POST', headers, body: large }), 413);
  assert.equal(await raw(port, { path: '//' }), 401);
  assert.equal(await raw(port, { path: '//', headers }), 400);
  assert.equal((await req('/v1/health', 'guest-token')).status, 200, 'still answering');
});

test('gateway: guessing tokens is stopped, before the token is looked at', async (t) => {
  let time = 1e12;
  const { req } = await gateway(t, { now: () => time });
  for (let i = 0; i < LIMITS.authFailures; i += 1) assert.equal((await req('/v1/health', `guess-${i}`)).status, 401);
  assert.equal((await req('/v1/health', 'guest-token')).status, 429);
  time += 61e3;
  assert.equal((await req('/v1/health', 'guest-token')).status, 200);
});

test('gateway: unusable tokens are left out and reported, and never crash it', async (t) => {
  const { logs, req } = await gateway(t, {
    tokens: {
      short: { hash: 'abc', role: 'admin' }, none: null, odd: { hash: sha256('odd'), role: 'owner' }, bare: { hash: sha256('bare') },
      ok: { hash: sha256('ok').toUpperCase(), role: 'requester' },
    },
  });
  for (const token of ['odd', 'bare', 'abc', '']) assert.equal((await req('/v1/health', token)).status, 401, token);
  assert.equal((await req('/v1/health', 'ok')).status, 200);
  assert.equal(logs.length, 4);
  assert.doesNotMatch(logs.join(), new RegExp(sha256('odd')));
});

test('gateway: a token file that cannot be used is reported', (t) => {
  const dir = tempDir(t);
  const lines = [];
  const load = (file) => loadTokens(path.join(dir, file), (l) => lines.push(l));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{');
  assert.deepEqual([load('missing.json'), load('bad.json')], [{}, {}]);
  assert.match(lines[0], /does not exist/);
  assert.match(lines[1], /not valid JSON/);
});

test('gateway: memory and the request log stay small', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'requests.jsonl');
  const row = { at: '2020-01-01T00:00:00.000Z', user: 'sam', type: 'movie', id: 9, title: 'x'.repeat(100) };
  fs.writeFileSync(file, `not json\n${`${JSON.stringify(row)}\n`.repeat(8000)}`);
  const { ask, calls, req } = await gateway(t, { dir });
  assert.equal((await ask(1)).status, 200);
  assert.ok(fs.existsSync(`${file}.1`));
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1);
  const search = (q) => req(`/v1/search?type=movie&q=${q}`, 'admin-token');
  await search('first');
  for (let i = 0; i < 50; i += 1) await search(`q${i}`);
  const before = calls.length;
  await search('first');
  assert.equal(calls.length, before, 'cached');
  assert.equal(LIMITS.cacheEntries, 100);
});

test('gateway: redirects are refused, Plex keys are encoded, failures stay vague', async (t) => {
  const { calls, req, state } = await gateway(t);
  assert.equal((await req('/v1/library/refresh', 'admin-token', { method: 'POST' })).body.refreshed, 1);
  assert.equal(calls.at(-1).url, 'http://plex/library/sections/1%2F..%2F..%2Fx%3Fy/refresh');
  assert.ok(calls.every((c) => c.redirect === 'error'));
  state.fail = () => true;
  const { status, body } = await req('/v1/search?type=movie&q=a', 'guest-token');
  assert.deepEqual([status, body], [502, { degraded: ['radarr'], error: 'radarr did not answer' }]);
});

test('gateway: safe unless told otherwise', (t) => {
  const names = ['GATEWAY_BIND', 'GATEWAY_REQUESTER_DAILY_LIMIT', 'GATEWAY_REQUIRE_APPROVAL', 'RADARR_PROFILE', 'SONARR_PROFILE'];
  const saved = names.map((n) => process.env[n]);
  t.mock.method(console, 'error', () => {});
  t.after(() => names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; }));
  names.forEach((n) => delete process.env[n]);
  const plain = defaultConfig();
  assert.deepEqual([plain.bind, plain.dailyLimits, plain.requireApproval], ['127.0.0.1', { requester: 10, admin: 0 }, false]);
  assert.deepEqual(plain.profiles, { radarr: '', sonarr: '' }, 'no profile is assumed');
  Object.assign(process.env, { RADARR_PROFILE: 'Ultra-HD', SONARR_PROFILE: 'Remux + WEB 1080p' });
  assert.deepEqual(defaultConfig().profiles, { radarr: 'Ultra-HD', sonarr: 'Remux + WEB 1080p' });
  process.env.GATEWAY_REQUESTER_DAILY_LIMIT = 'lots';
  assert.equal(defaultConfig().dailyLimits.requester, 10, 'a mistake does not lift the limit');

  const yaml = fs.readFileSync(path.join(REPO_ROOT, 'services/media-gateway.yaml'), 'utf8');
  assert.match(yaml, /^    user: \$\{PUID:-1000\}:\$\{PGID:-1000\}$/m);
  assert.match(yaml, /^      - 127\.0\.0\.1:\$\{MEDIA_GATEWAY_PORT:-8770\}:8770$/m);
  for (const app of ['RADARR', 'SONARR']) assert.ok(yaml.includes(`\n      ${app}_PROFILE: \${${app}_PROFILE:-Ultra-HD}\n`), app);
  assert.match(yaml, /^      PLEX_TOKEN: \$\{PLEX_TOKEN:-\}$/m);
});

test('gateway: the healthcheck needs no token, says nothing and opens nothing else', async (t) => {
  const { port, calls } = await gateway(t);
  const get = (route, method) => fetch(`http://127.0.0.1:${port}${route}`, { method });
  for (let i = 0; i < 30; i += 1) assert.deepEqual(await (await get('/healthz')).json(), { ok: true });
  assert.equal(calls.length, 0);
  for (const route of ['/healthz?x', '/healthz/', '/v1/health', '//healthz']) assert.equal((await get(route)).status, 401, route);
  assert.equal((await get('/healthz', 'POST')).status, 401);
});

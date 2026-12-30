// media-gateway: narrow, sanitised API over the stack apps for a personal
// agent. App API keys are full admin, so the restriction lives here in code,
// not in a prompt: there is no delete endpoint, no generic proxy, and no
// upstream JSON passthrough. Binds localhost via compose port mapping.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const crypto = require('node:crypto');

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const cap = (s, n = 120) => String(s ?? '').slice(0, n);

function readKey(envName, configPath) {
  if (process.env[envName]) return process.env[envName];
  try {
    const xml = fs.readFileSync(configPath, 'utf8');
    const m = xml.match(/<ApiKey>([^<]+)<\/ApiKey>/i) || xml.match(/^\s*apikey:\s*(\S+)/im);
    if (m) return m[1].trim();
  } catch { /* app not configured */ }
  return null;
}

function loadTokens() {
  // File of {name: {hash, role}} — hashes only, never plaintext tokens.
  try { return JSON.parse(fs.readFileSync(process.env.GATEWAY_TOKENS_FILE || '/secrets/tokens.json', 'utf8')); }
  catch { return {}; }
}

function defaultConfig() {
  // Apps are reached by container name on the compose network: *arr apps
  // reject non-localhost Host headers via host.docker.internal (400).
  const host = process.env.APP_HOST || null;
  return {
    port: Number(process.env.GATEWAY_PORT || 8770),
    tokens: loadTokens(),
    auditFile: process.env.GATEWAY_AUDIT_FILE || '/data/requests.jsonl',
    minFreeBytes: Number(process.env.GATEWAY_MIN_FREE_GB || 20) * 1e9,
    apps: {
      radarr: { base: process.env.RADARR_URL || `http://${host || 'radarr'}:7878`, key: readKey('RADARR_API_KEY', process.env.RADARR_CONFIG || '/config/radarr/config.xml') },
      sonarr: { base: process.env.SONARR_URL || `http://${host || 'sonarr'}:8989`, key: readKey('SONARR_API_KEY', process.env.SONARR_CONFIG || '/config/sonarr/config.xml') },
      prowlarr: { base: process.env.PROWLARR_URL || `http://${host || 'prowlarr'}:9696`, key: readKey('PROWLARR_API_KEY', process.env.PROWLARR_CONFIG || '/config/prowlarr/config.xml') },
      bazarr: { base: process.env.BAZARR_URL || `http://${host || 'bazarr'}:6767`, key: readKey('BAZARR_API_KEY', process.env.BAZARR_CONFIG || '/config/bazarr/config/config.yaml') },
      plex: { base: process.env.PLEX_URL || `http://${host || 'host.docker.internal'}:32400`, key: process.env.PLEX_TOKEN || (() => { try { return fs.readFileSync(process.env.PLEX_TOKEN_FILE || '/secrets/plex-token.txt', 'utf8').trim() || null; } catch { return null; } })() },
    },
  };
}

function createGateway(cfg, fetchImpl = fetch) {
  const cache = new Map();
  const hits = new Map(); // name -> [timestamps]
  const audit = [];
  try {
    for (const line of fs.readFileSync(cfg.auditFile, 'utf8').trim().split('\n').filter(Boolean)) audit.push(JSON.parse(line));
  } catch { /* first run */ }

  async function call(app, path, opts = {}, cacheMs = 0) {
    const a = cfg.apps[app];
    if (!a || !a.key) throw Object.assign(new Error(`${app} not configured`), { degraded: app });
    const cacheKey = app + path;
    if (cacheMs && cache.has(cacheKey) && Date.now() - cache.get(cacheKey).at < cacheMs) return cache.get(cacheKey).data;
    // *arr apps reject non-localhost Host headers (400 Invalid Hostname)
    // when reached via host.docker.internal, so present as localhost.
    const headers = { Accept: 'application/json', Host: `localhost:${new URL(a.base).port}`, ...(opts.headers || {}) };
    if (app === 'plex') headers['X-Plex-Token'] = a.key;
    else if (app === 'bazarr') headers['X-API-KEY'] = a.key;
    else headers['X-Api-Key'] = a.key;
    const res = await fetchImpl(a.base + path, { ...opts, headers, signal: AbortSignal.timeout(opts.timeoutMs || 8000) });
    if (!res.ok) throw Object.assign(new Error(`${app} ${res.status}`), { degraded: app });
    const data = await res.json().catch(() => ({}));
    if (cacheMs) cache.set(cacheKey, { at: Date.now(), data });
    return data;
  }

  const degraded = (e) => ({ degraded: [e.degraded || 'unknown'], error: cap(e.message) });

  async function search(type, q) {
    if (type === 'movie') {
      const r = await call('radarr', `/api/v3/movie/lookup?term=${encodeURIComponent(q)}`, { timeoutMs: 20000 }, 3600e3);
      return r.slice(0, 10).map((m) => ({ type, id: m.tmdbId, title: cap(m.title), year: m.year, overview: cap(m.overview, 300), inLibrary: !!m.id, hasFile: !!m.hasFile }));
    }
    const r = await call('sonarr', `/api/v3/series/lookup?term=${encodeURIComponent(q)}`, { timeoutMs: 20000 }, 3600e3);
    return r.slice(0, 10).map((s) => ({ type, id: s.tvdbId, title: cap(s.title), year: s.year, overview: cap(s.overview, 300), inLibrary: !!s.id, seasons: (s.seasons || []).length }));
  }

  async function pickProfileRoot(app) {
    const [profiles, roots] = await Promise.all([
      call(app, '/api/v3/qualityprofile'), call(app, '/api/v3/rootfolder'),
    ]);
    const wanted = process.env[`${app.toUpperCase()}_PROFILE`];
    const profile = profiles.find((p) => p.name === wanted) || profiles[profiles.length - 1];
    if (!profile || !roots.length) throw new Error(`${app} has no profile/root folder`);
    return { profileId: profile.id, root: roots[0].path };
  }

  async function request(user, { type, id, seasons }) {
    if (!['movie', 'tv'].includes(type) || !Number.isInteger(id)) throw Object.assign(new Error('bad request'), { status: 400 });
    // Disk guard + idempotency check before any write; never blind-retry.
    if (type === 'movie') {
      const existing = await call('radarr', '/api/v3/movie');
      const found = existing.find((m) => m.tmdbId === id);
      if (found) return { title: cap(found.title), state: found.hasFile ? 'ready' : 'already-requested', eta_text: found.hasFile ? 'Already in the library.' : 'Already requested; no reliable ETA yet.' };
      const disks = await call('radarr', '/api/v3/diskspace').catch(() => []);
      if (disks.length && Math.max(...disks.map((d) => d.freeSpace || 0)) < cfg.minFreeBytes) throw Object.assign(new Error('low disk space'), { status: 507 });
      const lookup = await call('radarr', `/api/v3/movie/lookup/tmdb?tmdbId=${id}`, { timeoutMs: 20000 });
      const { profileId, root } = await pickProfileRoot('radarr');
      const added = await call('radarr', '/api/v3/movie', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...lookup, qualityProfileId: profileId, rootFolderPath: root, monitored: true, addOptions: { searchForMovie: true } }),
      });
      record(user, type, id, added.title);
      return { title: cap(added.title), state: 'requested', eta_text: 'Requested. No reliable ETA yet.' };
    }
    const existing = await call('sonarr', '/api/v3/series');
    const found = existing.find((s) => s.tvdbId === id);
    if (found) return { title: cap(found.title), state: 'already-requested', eta_text: 'Already in the library or requested.' };
    const lookup = await call('sonarr', `/api/v3/series/lookup?term=tvdb:${id}`, { timeoutMs: 20000 });
    const item = Array.isArray(lookup) ? lookup[0] : lookup;
    if (!item) throw Object.assign(new Error('not found'), { status: 404 });
    const { profileId, root } = await pickProfileRoot('sonarr');
    const wantedSeasons = Array.isArray(seasons) && seasons.length ? seasons : null;
    const added = await call('sonarr', '/api/v3/series', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...item, qualityProfileId: profileId, rootFolderPath: root, monitored: true,
        seasons: (item.seasons || []).map((s) => ({ ...s, monitored: wantedSeasons ? wantedSeasons.includes(s.seasonNumber) : s.seasonNumber > 0 })),
        addOptions: { searchForMissingEpisodes: true },
      }),
    });
    record(user, type, id, added.title);
    return { title: cap(added.title), state: 'requested', eta_text: 'Requested. No reliable ETA yet.' };
  }

  function record(user, type, id, title) {
    const row = { at: new Date().toISOString(), user, type, id, title: cap(title) };
    audit.push(row);
    try { fs.appendFileSync(cfg.auditFile, JSON.stringify(row) + '\n'); } catch { /* audit best-effort */ }
  }

  async function queue() {
    const out = { items: [], degraded: [] };
    for (const [app, type] of [['radarr', 'movie'], ['sonarr', 'tv']]) {
      try {
        const q = await call(app, '/api/v3/queue?pageSize=50', {}, 30e3);
        for (const r of q.records || []) out.items.push({
          type, title: cap(r.title), status: cap(r.status, 40),
          progress: r.size ? Math.round(100 * (1 - (r.sizeleft || 0) / r.size)) : null,
          eta: r.timeleft || null,
        });
      } catch (e) { out.degraded.push(e.degraded || app); }
    }
    return out;
  }

  const routes = [
    ['GET', /^\/v1\/health$/, 'any', async () => {
      const apps = {};
      for (const app of ['radarr', 'sonarr', 'prowlarr', 'bazarr']) {
        try { await call(app, { bazarr: '/api/system/status', prowlarr: '/api/v1/system/status' }[app] || '/api/v3/system/status', {}, 30e3); apps[app] = 'up'; }
        catch { apps[app] = cfg.apps[app].key ? 'down' : 'unconfigured'; }
      }
      apps.plex = cfg.apps.plex.key ? 'configured' : 'unconfigured';
      return { ok: Object.values(apps).every((v) => v === 'up' || v === 'configured' || v === 'unconfigured'), apps };
    }],
    ['GET', /^\/v1\/search$/, 'any', async (u) => ({ results: await search(u.searchParams.get('type') || 'movie', u.searchParams.get('q') || '') })],
    ['POST', /^\/v1\/requests$/, 'any', async (u, body, user) => request(user.name, body || {})],
    ['GET', /^\/v1\/requests$/, 'any', async (u, body, user) => ({
      requests: audit.filter((r) => user.role === 'admin' || r.user === user.name).slice(-50),
    })],
    ['GET', /^\/v1\/queue$/, 'admin', queue],
    ['GET', /^\/v1\/library\/search$/, 'admin', async (u) => {
      const q = (u.searchParams.get('q') || '').toLowerCase();
      const [movies, series] = await Promise.all([
        call('radarr', '/api/v3/movie', {}, 300e3).catch(() => []),
        call('sonarr', '/api/v3/series', {}, 300e3).catch(() => []),
      ]);
      return { results: [
        ...movies.filter((m) => m.title.toLowerCase().includes(q)).map((m) => ({ type: 'movie', title: cap(m.title), year: m.year, hasFile: !!m.hasFile })),
        ...series.filter((s) => s.title.toLowerCase().includes(q)).map((s) => ({ type: 'tv', title: cap(s.title), year: s.year, episodes: s.statistics?.episodeFileCount ?? null })),
      ].slice(0, 25) };
    }],
    ['GET', /^\/v1\/now-playing$/, 'admin', async () => {
      const s = await call('plex', '/status/sessions', {}, 10e3);
      return { sessions: (s.MediaContainer?.Metadata || []).map((m) => ({ title: cap(m.grandparentTitle ? `${m.grandparentTitle} — ${m.title}` : m.title), user: cap(m.User?.title, 40), state: cap(m.Player?.state, 20) })) };
    }],
    ['GET', /^\/v1\/subtitles\/missing$/, 'admin', async () => {
      const [movies, episodes] = await Promise.all([
        call('bazarr', '/api/movies/wanted?start=0&length=25', {}, 300e3).catch((e) => degraded(e)),
        call('bazarr', '/api/episodes/wanted?start=0&length=25', {}, 300e3).catch((e) => degraded(e)),
      ]);
      const list = (x) => (x.data || []).map((i) => ({ title: cap(i.title || i.seriesTitle), missing: (i.missing_subtitles || []).map((m) => cap(m.code2 || m, 10)) }));
      return { movies: list(movies), episodes: list(episodes) };
    }],
    ['POST', /^\/v1\/subtitles\/search$/, 'admin', async () => {
      await call('bazarr', '/api/system/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskid: 'wanted_search_missing_subtitles_movies' }) }).catch(() => null);
      return { started: true };
    }],
    ['GET', /^\/v1\/indexers$/, 'admin', async () => {
      const [indexers, health] = await Promise.all([
        call('prowlarr', '/api/v1/indexer', {}, 300e3),
        call('prowlarr', '/api/v1/health', {}, 300e3).catch(() => []),
      ]);
      return { indexers: indexers.map((i) => ({ name: cap(i.name, 60), enabled: !!i.enable })), warnings: health.map((h) => cap(h.message, 200)) };
    }],
    ['POST', /^\/v1\/library\/refresh$/, 'admin', async () => {
      const sections = await call('plex', '/library/sections');
      for (const d of sections.MediaContainer?.Directory || []) {
        await call('plex', `/library/sections/${d.key}/refresh`).catch(() => null);
      }
      return { refreshed: (sections.MediaContainer?.Directory || []).length };
    }],
  ];

  return http.createServer(async (req, res) => {
    const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const url = new URL(req.url, 'http://localhost');
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const user = Object.entries(cfg.tokens).find(([, v]) => token && crypto.timingSafeEqual(Buffer.from(sha256(token)), Buffer.from(v.hash)));
    if (!user) return send(401, { error: 'unauthorised' });
    const [name, { role }] = user;
    const now = Date.now();
    const recent = (hits.get(name) || []).filter((t) => now - t < 60e3);
    if (recent.length >= 60) return send(429, { error: 'rate limited' });
    recent.push(now); hits.set(name, recent);

    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) return send(404, { error: 'not found' }); // includes every DELETE
    if (route[2] === 'admin' && role !== 'admin') return send(403, { error: 'forbidden' });
    let body = null;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return send(400, { error: 'bad json' }); }
    }
    try { send(200, await route[3](url, body, { name, role })); }
    catch (e) { send(e.status || 502, degraded(e)); }
  });
}

if (require.main === module) {
  const cfg = defaultConfig();
  createGateway(cfg).listen(cfg.port, '0.0.0.0', () => console.log(`media-gateway on ${cfg.port}`));
}
module.exports = { createGateway, sha256 };

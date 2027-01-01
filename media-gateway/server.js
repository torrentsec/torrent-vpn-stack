// media-gateway: narrow, sanitised API over the stack apps for a personal
// agent. App API keys are full admin, so the restriction lives here in code,
// not in a prompt: there is no delete endpoint, no generic proxy, and no
// upstream JSON passthrough. Plain HTTP with bearer tokens, so it must only
// ever be reachable from this computer: it listens on 127.0.0.1 unless
// GATEWAY_BIND says otherwise. The compose service sets that to 0.0.0.0
// inside the container and publishes the port on the host's 127.0.0.1 only.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DAY = 24 * 3600e3;
const GB = 1e9;
const ROLES = Object.freeze(['admin', 'requester']);
const EVERYONE = ROLES;
const ADMIN = Object.freeze(['admin']);
const LIMITS = Object.freeze({
  body: 16 * 1024,
  cacheEntries: 100,
  auditBytes: 1024 * 1024, // per file; one older file is kept
  auditRows: 2000,
  pending: 50, // requests waiting for approval
  waiting: 5, // requests queued behind the one being added
  perMinute: 60, // per token
  authFailures: 20, // per address per minute
  addresses: 1000,
  reserveMs: 6 * 3600e3, // how long a request counts as space not yet used
});

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const cap = (s, n = 120) => String(s ?? '').slice(0, n);
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

function readKey(envName, configPath) {
  if (process.env[envName]) return process.env[envName];
  try {
    const xml = fs.readFileSync(configPath, 'utf8');
    const m = xml.match(/<ApiKey>([^<]+)<\/ApiKey>/i) || xml.match(/^\s*apikey:\s*(\S+)/im);
    if (m) return m[1].trim();
  } catch { /* app not configured */ }
  return null;
}

/** File of {name: {hash, role}} — hashes only, never plaintext tokens. */
function loadTokens(file, log = console.error) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    const why = e instanceof SyntaxError ? 'is not valid JSON'
      : { ENOENT: 'does not exist', EACCES: 'cannot be read by this user (it must belong to PUID)' }[e.code] || `could not be read (${e.code})`;
    log(`media-gateway: the token file ${file} ${why}. Every request will be refused.`);
    return {};
  }
}

/** Keep only entries that can be used safely; an unknown role gets nothing. */
function usableTokens(tokens, log = console.error) {
  const usable = [];
  const entries = tokens && typeof tokens === 'object' && !Array.isArray(tokens) ? Object.entries(tokens) : [];
  for (const [name, entry] of entries) {
    const hash = entry?.hash;
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/i.test(hash)) log(`media-gateway: ignoring token "${cap(name, 40)}": its hash is not 64 hex characters (sha256).`);
    else if (!ROLES.includes(entry.role)) log(`media-gateway: ignoring token "${cap(name, 40)}": its role must be ${ROLES.join(' or ')}.`);
    else usable.push({ name, role: entry.role, hash: Buffer.from(hash, 'hex') });
  }
  if (!usable.length) log('media-gateway: no usable tokens. Every request will be refused.');
  return usable;
}

/** A number from the environment. A mistake gets the safe default, and is logged. */
function envNumber(name, fallback, log = console.error) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  if (/^\d+(\.\d+)?$/.test(raw.trim())) return Number(raw);
  log(`media-gateway: ${name} is not a number; using ${fallback}.`);
  return fallback;
}

function defaultConfig() {
  // Apps are reached by container name on the compose network: *arr apps
  // reject non-localhost Host headers via host.docker.internal (400).
  const host = process.env.APP_HOST || null;
  return {
    port: envNumber('GATEWAY_PORT', 8770),
    bind: process.env.GATEWAY_BIND || '127.0.0.1',
    tokens: loadTokens(process.env.GATEWAY_TOKENS_FILE || '/secrets/tokens.json'),
    auditFile: process.env.GATEWAY_AUDIT_FILE || '/data/requests.jsonl',
    minFreeBytes: envNumber('GATEWAY_MIN_FREE_GB', 20) * GB,
    reserveBytes: envNumber('GATEWAY_RESERVE_GB', 10) * GB,
    // Requests per token in any 24 hours, by role. 0 = no limit.
    dailyLimits: { requester: envNumber('GATEWAY_REQUESTER_DAILY_LIMIT', 10), admin: envNumber('GATEWAY_ADMIN_DAILY_LIMIT', 0) },
    requireApproval: /^(on|true|1|yes)$/i.test(process.env.GATEWAY_REQUIRE_APPROVAL || ''),
    // Exact names of quality profiles. Without one, that app gets no requests.
    profiles: { radarr: process.env.RADARR_PROFILE || '', sonarr: process.env.SONARR_PROFILE || '' },
    apps: {
      radarr: { base: process.env.RADARR_URL || `http://${host || 'radarr'}:7878`, key: readKey('RADARR_API_KEY', process.env.RADARR_CONFIG || '/config/radarr/config.xml') },
      sonarr: { base: process.env.SONARR_URL || `http://${host || 'sonarr'}:8989`, key: readKey('SONARR_API_KEY', process.env.SONARR_CONFIG || '/config/sonarr/config.xml') },
      prowlarr: { base: process.env.PROWLARR_URL || `http://${host || 'prowlarr'}:9696`, key: readKey('PROWLARR_API_KEY', process.env.PROWLARR_CONFIG || '/config/prowlarr/config.xml') },
      bazarr: { base: process.env.BAZARR_URL || `http://${host || 'bazarr'}:6767`, key: readKey('BAZARR_API_KEY', process.env.BAZARR_CONFIG || '/config/bazarr/config/config.yaml') },
      plex: { base: process.env.PLEX_URL || `http://${host || 'host.docker.internal'}:32400`, key: process.env.PLEX_TOKEN || (() => { try { return fs.readFileSync(process.env.PLEX_TOKEN_FILE || '/secrets/plex-token.txt', 'utf8').trim() || null; } catch { return null; } })() },
    },
  };
}

/** Rows from a JSON-lines file: at most the last part of it, bad lines skipped. */
function readRows(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, 2 * LIMITS.auditBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString('utf8').split('\n').flatMap((line) => {
      try {
        const row = JSON.parse(line);
        return row && typeof row.user === 'string' && Number.isFinite(Date.parse(row.at)) ? [row] : [];
      } catch { return []; }
    });
  } catch { return []; /* first run */ } finally { if (fd !== undefined) fs.closeSync(fd); }
}

/** True when `folder` is on the disk mounted at `mount`. */
const within = (folder, mount) => {
  const tidy = (p) => `${String(p).replace(/\\/g, '/').replace(/\/+$/, '')}/`;
  return tidy(folder).startsWith(tidy(mount));
};

function createGateway(cfg, fetchImpl = fetch, { log = console.error, now = Date.now } = {}) {
  const tokens = usableTokens(cfg.tokens, log);
  const dailyLimits = { requester: 10, admin: 0, ...cfg.dailyLimits };
  const reserveBytes = cfg.reserveBytes ?? 10 * GB;
  const cache = new Map();
  const hits = new Map(); // name -> [timestamps]
  const authFailures = new Map(); // address -> [timestamps]
  const pendingFile = path.join(path.dirname(cfg.auditFile), 'approvals.json');
  const audit = [...readRows(`${cfg.auditFile}.1`), ...readRows(cfg.auditFile)].slice(-LIMITS.auditRows);
  let pending = [];
  try {
    const saved = JSON.parse(fs.readFileSync(pendingFile, 'utf8'));
    pending = saved.filter((p) => typeof p?.key === 'string' && typeof p.user === 'string' && ['movie', 'tv'].includes(p.type) && Number.isInteger(p.id)).slice(0, LIMITS.pending);
  } catch { /* none waiting */ }

  // What each person asked for in the last 24 hours. Kept apart from the audit
  // rows, so that trimming those can never hand anyone a fresh allowance.
  const used = new Map();
  const addUse = (user, at) => used.set(user, [...(used.get(user) || []), at]);
  for (const row of [...audit, ...pending]) addUse(row.user, Date.parse(row.requestedAt || row.at));
  // Space promised to recent requests that have not been downloaded yet.
  let reserved = audit.filter((r) => r.reserveBytes > 0).map((r) => ({ at: Date.parse(r.at), bytes: r.reserveBytes }));

  function takeUse({ name, role }) {
    const limit = dailyLimits[role];
    const recent = (used.get(name) || []).filter((t) => now() - t < DAY);
    used.set(name, recent);
    if (limit > 0 && recent.length >= limit) throw fail(429, `daily request limit reached (${limit} in 24 hours)`);
    const at = now();
    recent.push(at);
    return () => { const i = recent.indexOf(at); if (i !== -1) recent.splice(i, 1); };
  }

  function remember(key, data) {
    cache.delete(key);
    while (cache.size >= LIMITS.cacheEntries) cache.delete(cache.keys().next().value);
    cache.set(key, { at: now(), data });
  }
  const recall = (key, ms) => (cache.has(key) && now() - cache.get(key).at < ms ? cache.get(key).data : undefined);

  async function call(app, route, opts = {}, cacheMs = 0) {
    const a = cfg.apps[app];
    if (!a || !a.key) throw fail(502, `${app} not configured`, { degraded: app });
    const cacheKey = app + route;
    const known = cacheMs ? recall(cacheKey, cacheMs) : undefined;
    if (known !== undefined) return known;
    // *arr apps reject non-localhost Host headers (400 Invalid Hostname)
    // when reached via host.docker.internal, so present as localhost.
    const headers = { Accept: 'application/json', Host: `localhost:${new URL(a.base).port}`, ...(opts.headers || {}) };
    if (app === 'plex') headers['X-Plex-Token'] = a.key;
    else if (app === 'bazarr') headers['X-API-KEY'] = a.key;
    else headers['X-Api-Key'] = a.key;
    let res;
    try {
      // Never follow a redirect: it would carry the API key somewhere else.
      res = await fetchImpl(a.base + route, { method: opts.method, body: opts.body, headers, redirect: 'error', signal: AbortSignal.timeout(opts.timeoutMs || 8000) });
    } catch { throw fail(502, `${app} did not answer`, { degraded: app }); }
    if (!res.ok) throw fail(502, `${app} ${res.status}`, { degraded: app });
    const data = await res.json().catch(() => ({}));
    if (cacheMs) remember(cacheKey, data);
    return data;
  }

  const list = (x) => (Array.isArray(x) ? x : []);
  const degraded = (e) => ({ degraded: [e.degraded || 'unknown'], error: cap(e.message) });

  function assertType(type) {
    if (!['movie', 'tv'].includes(type)) throw fail(400, 'type must be movie or tv');
  }

  async function search(type, q) {
    assertType(type);
    if (!q.trim() || q.length > 200) throw fail(400, 'q must be 1 to 200 characters');
    const key = `search:${type}:${q}`;
    const known = recall(key, 3600e3);
    if (known) return known;
    const app = type === 'movie' ? 'radarr' : 'sonarr';
    const route = type === 'movie' ? '/api/v3/movie/lookup' : '/api/v3/series/lookup';
    const found = list(await call(app, `${route}?term=${encodeURIComponent(q)}`, { timeoutMs: 20000 })).slice(0, 10);
    // Only the short sanitised list is kept, not the app's full answer.
    const results = found.map((x) => (type === 'movie'
      ? { type, id: x.tmdbId, title: cap(x.title), year: x.year, overview: cap(x.overview, 300), inLibrary: !!x.id, hasFile: !!x.hasFile }
      : { type, id: x.tvdbId, title: cap(x.title), year: x.year, overview: cap(x.overview, 300), inLibrary: !!x.id, seasons: list(x.seasons).length }));
    remember(key, results);
    return results;
  }

  async function pickProfileRoot(app) {
    const [profiles, roots] = await Promise.all([
      call(app, '/api/v3/qualityprofile'), call(app, '/api/v3/rootfolder'),
    ]);
    // Exactly the configured profile or nothing. Adding starts a search at once,
    // and a grab in the wrong quality cannot be undone on a private tracker.
    const wanted = cfg.profiles?.[app];
    const setting = `${app.toUpperCase()}_PROFILE`;
    if (!wanted) throw fail(502, `${setting} is not set; nothing requested`, { degraded: app });
    const matches = list(profiles).filter((p) => p?.name === wanted);
    if (matches.length !== 1 || !Number.isInteger(matches[0].id)) {
      log(`media-gateway: ${setting} is "${cap(wanted, 60)}", but ${app} has: ${list(profiles).map((p) => `"${cap(p?.name, 60)}"`).join(', ') || 'no profiles'}. Nothing was requested.`);
      throw fail(502, `${app} has no quality profile named exactly "${cap(wanted, 40)}" (${setting}); nothing requested`, { degraded: app });
    }
    if (!list(roots).length) throw fail(502, `${app} has no root folder`, { degraded: app });
    return { profileId: matches[0].id, root: roots[0] };
  }

  /**
   * Refuse when the disk that holds this library folder would run low, counting
   * recent requests that are still to be downloaded. Not knowing is a refusal.
   */
  async function assertSpace(app, root, bytes) {
    let free = Number.isFinite(root.freeSpace) ? root.freeSpace : null;
    if (free === null) {
      const disks = list(await call(app, '/api/v3/diskspace').catch(() => []))
        .filter((d) => d.path && Number.isFinite(d.freeSpace) && within(root.path, d.path))
        .sort((a, b) => b.path.length - a.path.length);
      free = disks.length ? disks[0].freeSpace : null;
    }
    if (root.accessible === false || free === null) throw fail(507, 'free disk space could not be checked');
    reserved = reserved.filter((r) => now() - r.at < LIMITS.reserveMs);
    const promised = reserved.reduce((sum, r) => sum + r.bytes, 0);
    if (free - promised - bytes < cfg.minFreeBytes) throw fail(507, 'low disk space');
  }

  function parseRequest(body) {
    const { type, id, seasons } = body;
    assertType(type);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw fail(400, 'id must be a positive whole number');
    if (seasons !== undefined && seasons !== null) {
      if (type !== 'tv' || !Array.isArray(seasons) || seasons.length > 100 || !seasons.every((s) => Number.isInteger(s) && s >= 0 && s <= 1000)) throw fail(400, 'seasons must be a list of season numbers, for tv only');
    }
    return { type, id, seasons: seasons?.length ? [...new Set(seasons)] : null };
  }

  async function inLibrary({ type, id }) {
    if (type === 'movie') {
      const found = list(await call('radarr', '/api/v3/movie')).find((m) => m.tmdbId === id);
      return found && { title: cap(found.title), state: found.hasFile ? 'ready' : 'already-requested', eta_text: found.hasFile ? 'Already in the library.' : 'Already requested; no reliable ETA yet.' };
    }
    const found = list(await call('sonarr', '/api/v3/series')).find((s) => s.tvdbId === id);
    return found && { title: cap(found.title), state: 'already-requested', eta_text: 'Already in the library or requested.' };
  }

  async function lookUp({ type, id }) {
    const found = type === 'movie'
      ? await call('radarr', `/api/v3/movie/lookup/tmdb?tmdbId=${id}`, { timeoutMs: 20000 })
      : await call('sonarr', `/api/v3/series/lookup?term=tvdb:${id}`, { timeoutMs: 20000 });
    const item = Array.isArray(found) ? found[0] : found;
    if (!item?.title) throw fail(404, 'not found');
    return item;
  }

  /** Check the disk, then write once. Never blindly retried. */
  async function add({ type, id, seasons }, row) {
    const app = type === 'movie' ? 'radarr' : 'sonarr';
    const item = await lookUp({ type, id });
    const { profileId, root } = await pickProfileRoot(app);
    const body = { ...item, qualityProfileId: profileId, rootFolderPath: root.path, monitored: true };
    let parts = 1;
    if (type === 'movie') body.addOptions = { searchForMovie: true };
    else {
      body.seasons = list(item.seasons).map((s) => ({ ...s, monitored: seasons ? seasons.includes(s.seasonNumber) : s.seasonNumber > 0 }));
      body.addOptions = { searchForMissingEpisodes: true };
      parts = body.seasons.filter((s) => s.monitored).length;
      if (seasons && !parts) throw fail(400, 'none of those seasons exist');
    }
    const bytes = reserveBytes * Math.max(1, parts);
    await assertSpace(app, root, bytes);
    const promise = { at: now(), bytes };
    reserved.push(promise);
    // If this fails or times out the app may still have accepted it, so the
    // space and the daily allowance stay taken.
    row.sent = true;
    const added = await call(app, type === 'movie' ? '/api/v3/movie' : '/api/v3/series', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const title = cap(added.title || item.title);
    record({ user: row.user, type, id, title, state: 'requested', reserveBytes: bytes, ...(row.approvedBy ? { approvedBy: row.approvedBy, requestedAt: row.requestedAt } : {}) });
    return { title, state: 'requested', eta_text: 'Requested. No reliable ETA yet.' };
  }

  // One at a time: checking and then adding must not interleave, or two
  // requests could both pass the same disk check or both add the same film.
  let last = Promise.resolve();
  let waiting = 0;
  function inTurn(work) {
    if (waiting > LIMITS.waiting) throw fail(429, 'too many requests at once');
    waiting += 1;
    const run = last.then(work);
    last = run.catch(() => {}).then(() => { waiting -= 1; });
    return run;
  }

  const request = (user, body) => {
    const wanted = parseRequest(body);
    return inTurn(async () => {
      const existing = await inLibrary(wanted);
      if (existing) return existing;
      const needsApproval = cfg.requireApproval && user.role !== 'admin';
      const twin = pending.find((p) => p.type === wanted.type && p.id === wanted.id);
      if (needsApproval && twin) return { title: cap(twin.title), state: 'waiting-for-approval', eta_text: 'Already waiting for approval.' };
      const giveBack = takeUse(user);
      const row = { user: user.name, sent: false };
      try {
        if (!needsApproval) return await add(wanted, row);
        if (pending.length >= LIMITS.pending) throw fail(429, 'too many requests are waiting for approval');
        const { title } = await lookUp(wanted);
        savePending([...pending, { key: crypto.randomBytes(8).toString('hex'), user: user.name, ...wanted, title: cap(title), at: new Date(now()).toISOString() }]);
        row.sent = true;
        return { title: cap(title), state: 'waiting-for-approval', eta_text: 'An admin has to approve this first.' };
      } catch (e) {
        if (!row.sent) giveBack();
        throw e;
      }
    });
  };

  const decide = (admin, body) => {
    if (typeof body.key !== 'string' || typeof body.approve !== 'boolean') throw fail(400, 'key and approve (true or false) are needed');
    return inTurn(async () => {
      const item = pending.find((p) => p.key === body.key);
      if (!item) throw fail(404, 'not found');
      const without = () => savePending(pending.filter((p) => p !== item));
      if (!body.approve) {
        without();
        record({ user: item.user, type: item.type, id: item.id, title: item.title, state: 'rejected', requestedAt: item.at });
        return { title: cap(item.title), state: 'rejected' };
      }
      const existing = await inLibrary(item);
      // If adding fails it stays on the list, so it can be approved again.
      const result = existing || await add(item, { user: item.user, approvedBy: admin.name, requestedAt: item.at });
      without();
      return result;
    });
  };

  function savePending(next) {
    try {
      fs.writeFileSync(`${pendingFile}.tmp`, JSON.stringify(next), { mode: 0o600 });
      fs.renameSync(`${pendingFile}.tmp`, pendingFile);
    } catch (e) {
      log(`media-gateway: could not save the approval list (${e.code}).`);
      throw fail(503, 'the approval list could not be saved');
    }
    pending = next;
  }

  function record(entry) {
    const row = { at: new Date(now()).toISOString(), ...entry };
    audit.push(row);
    if (audit.length > LIMITS.auditRows) audit.splice(0, audit.length - LIMITS.auditRows);
    try {
      const size = fs.statSync(cfg.auditFile, { throwIfNoEntry: false })?.size ?? 0;
      if (size > LIMITS.auditBytes) fs.renameSync(cfg.auditFile, `${cfg.auditFile}.1`);
      fs.appendFileSync(cfg.auditFile, `${JSON.stringify(row)}\n`, { mode: 0o600 });
    } catch (e) {
      log(`media-gateway: could not write the request log (${e.code}). Daily limits will start again after a restart.`);
    }
  }

  async function queue() {
    const out = { items: [], degraded: [] };
    for (const [app, type] of [['radarr', 'movie'], ['sonarr', 'tv']]) {
      try {
        const q = await call(app, '/api/v3/queue?pageSize=50', {}, 30e3);
        for (const r of list(q.records)) out.items.push({
          type, title: cap(r.title), status: cap(r.status, 40),
          progress: r.size ? Math.round(100 * (1 - (r.sizeleft || 0) / r.size)) : null,
          eta: r.timeleft || null,
        });
      } catch (e) { out.degraded.push(e.degraded || app); }
    }
    return out;
  }

  const has = (title, q) => String(title ?? '').toLowerCase().includes(q);
  const shownRow = (r) => ({ at: r.at, user: r.user, type: r.type, id: r.id, title: cap(r.title), state: r.state || 'requested' });

  const routes = [
    ['GET', /^\/v1\/health$/, EVERYONE, async (u, body, user) => {
      const apps = {};
      for (const app of ['radarr', 'sonarr', 'prowlarr', 'bazarr']) {
        try { await call(app, { bazarr: '/api/system/status', prowlarr: '/api/v1/system/status' }[app] || '/api/v3/system/status', {}, 30e3); apps[app] = 'up'; }
        catch { apps[app] = cfg.apps[app].key ? 'down' : 'unconfigured'; }
      }
      apps.plex = cfg.apps.plex.key ? 'configured' : 'unconfigured';
      const ok = Object.values(apps).every((v) => v !== 'down');
      return user.role === 'admin' ? { ok, apps } : { ok }; // which apps run is not a requester's business
    }],
    ['GET', /^\/v1\/search$/, EVERYONE, async (u) => ({ results: await search(u.searchParams.get('type') || 'movie', u.searchParams.get('q') || '') })],
    ['POST', /^\/v1\/requests$/, EVERYONE, async (u, body, user) => request(user, body)],
    ['GET', /^\/v1\/requests$/, EVERYONE, async (u, body, user) => {
      const mine = (r) => user.role === 'admin' || r.user === user.name;
      return {
        requests: audit.filter(mine).slice(-50).map(shownRow),
        waiting: pending.filter(mine).map((p) => ({ ...shownRow({ ...p, state: 'waiting-for-approval' }) })),
      };
    }],
    ['GET', /^\/v1\/approvals$/, ADMIN, async () => ({ waiting: pending.map((p) => ({ key: p.key, ...shownRow({ ...p, state: 'waiting-for-approval' }), seasons: p.seasons || null })) })],
    ['POST', /^\/v1\/approvals$/, ADMIN, async (u, body, user) => decide(user, body)],
    ['GET', /^\/v1\/queue$/, ADMIN, queue],
    ['GET', /^\/v1\/library\/search$/, ADMIN, async (u) => {
      const q = (u.searchParams.get('q') || '').toLowerCase();
      const [movies, series] = await Promise.all([
        call('radarr', '/api/v3/movie', {}, 300e3).catch(() => []),
        call('sonarr', '/api/v3/series', {}, 300e3).catch(() => []),
      ]);
      return { results: [
        ...list(movies).filter((m) => has(m.title, q)).map((m) => ({ type: 'movie', title: cap(m.title), year: m.year, hasFile: !!m.hasFile })),
        ...list(series).filter((s) => has(s.title, q)).map((s) => ({ type: 'tv', title: cap(s.title), year: s.year, episodes: s.statistics?.episodeFileCount ?? null })),
      ].slice(0, 25) };
    }],
    ['GET', /^\/v1\/now-playing$/, ADMIN, async () => {
      const s = await call('plex', '/status/sessions', {}, 10e3);
      return { sessions: list(s.MediaContainer?.Metadata).map((m) => ({ title: cap(m.grandparentTitle ? `${m.grandparentTitle} — ${m.title}` : m.title), user: cap(m.User?.title, 40), state: cap(m.Player?.state, 20) })) };
    }],
    ['GET', /^\/v1\/subtitles\/missing$/, ADMIN, async () => {
      const [movies, episodes] = await Promise.all([
        call('bazarr', '/api/movies/wanted?start=0&length=25', {}, 300e3).catch((e) => degraded(e)),
        call('bazarr', '/api/episodes/wanted?start=0&length=25', {}, 300e3).catch((e) => degraded(e)),
      ]);
      const missing = (x) => list(x.data).map((i) => ({ title: cap(i.title || i.seriesTitle), missing: list(i.missing_subtitles).map((m) => cap(m.code2 || m, 10)) }));
      return { movies: missing(movies), episodes: missing(episodes) };
    }],
    ['POST', /^\/v1\/subtitles\/search$/, ADMIN, async () => {
      await call('bazarr', '/api/system/tasks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ taskid: 'wanted_search_missing_subtitles_movies' }) }).catch(() => null);
      return { started: true };
    }],
    ['GET', /^\/v1\/indexers$/, ADMIN, async () => {
      const [indexers, health] = await Promise.all([
        call('prowlarr', '/api/v1/indexer', {}, 300e3),
        call('prowlarr', '/api/v1/health', {}, 300e3).catch(() => []),
      ]);
      return { indexers: list(indexers).map((i) => ({ name: cap(i.name, 60), enabled: !!i.enable })), warnings: list(health).map((h) => cap(h.message, 200)) };
    }],
    ['POST', /^\/v1\/library\/refresh$/, ADMIN, async () => {
      const sections = list((await call('plex', '/library/sections')).MediaContainer?.Directory);
      for (const d of sections) {
        await call('plex', `/library/sections/${encodeURIComponent(String(d.key))}/refresh`).catch(() => null);
      }
      return { refreshed: sections.length };
    }],
  ];

  const lastMinute = (map, key) => (map.get(key) || []).filter((t) => now() - t < 60e3);

  function authenticate(req) {
    const address = req.socket.remoteAddress || '';
    const failures = lastMinute(authFailures, address);
    // Refused before the token is looked at, so guessing cannot continue.
    if (failures.length >= LIMITS.authFailures) throw fail(429, 'too many failed sign-ins');
    const match = /^Bearer (\S{1,512})$/.exec(req.headers.authorization || '');
    const given = Buffer.from(sha256(match ? match[1] : ''), 'hex');
    let user = null;
    for (const t of tokens) if (crypto.timingSafeEqual(given, t.hash) && match) user = t;
    if (!user) {
      failures.push(now());
      authFailures.delete(address);
      while (authFailures.size >= LIMITS.addresses) authFailures.delete(authFailures.keys().next().value);
      authFailures.set(address, failures);
      throw fail(401, 'unauthorised');
    }
    const recent = lastMinute(hits, user.name);
    if (recent.length >= LIMITS.perMinute) throw fail(429, 'rate limited');
    recent.push(now());
    hits.set(user.name, recent);
    return { name: user.name, role: user.role };
  }

  async function readBody(req) {
    if (Number(req.headers['content-length']) > LIMITS.body) throw fail(413, 'request too large');
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > LIMITS.body) throw fail(413, 'request too large');
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { throw fail(400, 'bad json'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw fail(400, 'bad json');
    return body;
  }

  async function answer(req) {
    // For the container's healthcheck. Says nothing about the apps or tokens.
    if (req.method === 'GET' && req.url === '/healthz') return { ok: true };
    const user = authenticate(req);
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { throw fail(400, 'bad address'); }
    const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
    if (!route) throw fail(404, 'not found'); // includes every DELETE
    if (!route[2].includes(user.role)) throw fail(403, 'forbidden');
    const body = req.method === 'POST' ? await readBody(req) : null;
    return route[3](url, body, user);
  }

  const server = http.createServer({ maxHeaderSize: 8192 }, async (req, res) => {
    const send = (status, obj) => {
      if (res.headersSent || res.destroyed) return;
      // Whatever is left of a refused upload is not read.
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(req.complete ? {} : { Connection: 'close' }) });
      res.end(JSON.stringify(obj));
    };
    req.on('error', () => {});
    try { send(200, await answer(req)); }
    catch (e) {
      if (!e.status) {
        log(`media-gateway: unexpected error: ${cap(e.message, 300)}`);
        send(500, { error: 'internal error' });
      } else send(e.status, e.degraded ? degraded(e) : { error: cap(e.message) });
    }
  });
  server.headersTimeout = 10e3;
  server.requestTimeout = 15e3; // time to receive a request, not to answer it
  server.keepAliveTimeout = 5e3;
  server.maxConnections = 50;
  return server;
}

if (require.main === module) {
  const cfg = defaultConfig();
  createGateway(cfg).listen(cfg.port, cfg.bind, () => console.log(`media-gateway on ${cfg.bind}:${cfg.port}`));
}
module.exports = { LIMITS, createGateway, defaultConfig, loadTokens, sha256 };

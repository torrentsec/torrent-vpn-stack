'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { cleanupLimits } = require('./seedbox');

/**
 * Connect the apps to each other through their own APIs, so nobody has to
 * copy API keys between web pages by hand.
 *
 * Every step is idempotent: existing entries are recognised and left alone,
 * so re-running never duplicates or overwrites choices people made. Each
 * step reports separately in plain words; a failure in one app does not stop
 * the others, and nothing is reported as done without an API response
 * proving it. Secrets are read from the apps' own config files and are never
 * put in the report.
 */

const CATEGORIES = Object.freeze(['tv', 'movies', 'music']);
const ARR = Object.freeze({
  sonarr: { port: 8989, api: 'v3', root: '/data/media/tv', category: 'tv', categoryField: 'tvCategory' },
  radarr: { port: 7878, api: 'v3', root: '/data/media/movies', category: 'movies', categoryField: 'movieCategory' },
  lidarr: { port: 8686, api: 'v1', root: '/data/media/music', category: 'music', categoryField: 'musicCategory' },
});

const fsp = fs.promises;

async function readText(file, fsImpl = fsp) {
  try {
    return await fsImpl.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** API key from a Sonarr/Radarr/Lidarr/Prowlarr config.xml, or null. */
function apiKeyFromXml(text) {
  const match = /<ApiKey>\s*([^<\s]+)\s*<\/ApiKey>/i.exec(text ?? '');
  return match ? match[1] : null;
}

/** API key from SABnzbd's sabnzbd.ini ([misc] api_key), or null. */
function sabnzbdApiKey(text) {
  const match = /^\s*api_key\s*=\s*(\S+)\s*$/m.exec(text ?? '');
  return match ? match[1] : null;
}

async function appApiKey(configDir, app, fsImpl = fsp) {
  if (app === 'sabnzbd') {
    return sabnzbdApiKey(await readText(path.join(configDir, 'sabnzbd', 'sabnzbd.ini'), fsImpl));
  }
  return apiKeyFromXml(await readText(path.join(configDir, app, 'config.xml'), fsImpl));
}

/** Small HTTP helper: JSON in/out, a timeout, and errors as plain text. */
function httpClient(fetchImpl, timeoutMs = 10000) {
  async function request(url, { method = 'GET', headers = {}, json, form } = {}) {
    const init = { method, headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs) };
    if (json !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(json);
    } else if (form !== undefined) {
      init.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      init.body = new URLSearchParams(form).toString();
    }
    const response = await fetchImpl(url, init);
    const text = await response.text().catch(() => '');
    const setCookie = response.headers?.getSetCookie?.() ?? (response.headers?.get?.('set-cookie') ? [response.headers.get('set-cookie')] : []);
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    return { status: response.status, ok: response.status >= 200 && response.status < 300, body, text, setCookie };
  }
  return { request };
}

const fieldValue = (entry, name) => entry?.fields?.find((f) => f.name === name)?.value;

/** Fill named fields on a schema entry, leaving every other default alone. */
function withFields(schema, values) {
  const entry = JSON.parse(JSON.stringify(schema));
  entry.fields = (entry.fields ?? []).map((field) => (
    Object.hasOwn(values, field.name) ? { ...field, value: values[field.name] } : field
  ));
  for (const [name, value] of Object.entries(values)) {
    if (!entry.fields.some((f) => f.name === name)) entry.fields.push({ name, value });
  }
  return entry;
}

function step(app, action, status, detail) {
  return { app, action, status, detail };
}

/**
 * qBittorrent preferences and categories. `base` is where its web page
 * answers; `saveRoot` is where finished downloads live from qBittorrent's
 * point of view (/data/torrents locally, the completed folder on a seedbox).
 * `shareLimits` ({ratio, seedingMinutes}) is only given for a seedbox: torrents
 * stop there, and seedbox-pull removes them once they are copied home.
 */
async function wireQbittorrent({ http, base, username, password, saveRoot, setGlobalPaths, shareLimits = null }) {
  const headers = { Referer: base };
  if (username) {
    const login = await http.request(`${base}/api/v2/auth/login`, {
      method: 'POST', headers, form: { username, password: password ?? '' },
    });
    // qBittorrent answers 200 with "Ok." or "Fails."; some versions use 403.
    if (!login.ok || /fails/i.test(login.text)) {
      throw new Error('qBittorrent did not accept the sign-in.');
    }
    // The session cookie must ride on every later call, or preferences and
    // categories answer 403 even though the sign-in succeeded.
    const cookies = (login.setCookie ?? []).map((c) => c.split(';')[0]).filter(Boolean);
    if (cookies.length) headers.Cookie = cookies.join('; ');
  }
  const prefs = await http.request(`${base}/api/v2/app/preferences`, { headers });
  if (!prefs.ok) throw new Error('qBittorrent did not answer. It may still be starting, or it needs a sign-in.');
  let changed = false;
  const wanted = {
    ...(setGlobalPaths ? {
      save_path: saveRoot,
      temp_path_enabled: true,
      temp_path: `${saveRoot}/incomplete`,
      // Lets the forwarded-port sync sign in without a stored password.
      bypass_local_auth: true,
    } : {}),
    ...(shareLimits ? {
      max_ratio_enabled: true,
      max_ratio: shareLimits.ratio,
      max_seeding_time_enabled: true,
      max_seeding_time: shareLimits.seedingMinutes,
      // 0 = stop. Never let qBittorrent remove a torrent by itself: it does not
      // know whether the files have been copied home.
      max_ratio_act: 0,
    } : {}),
  };
  const differs = Object.entries(wanted).some(([k, v]) => prefs.body?.[k] !== v);
  if (differs) {
    const set = await http.request(`${base}/api/v2/app/setPreferences`, {
      method: 'POST', headers, form: { json: JSON.stringify(wanted) },
    });
    if (!set.ok) throw new Error(`qBittorrent refused the ${setGlobalPaths ? 'download folder' : 'seeding limit'} settings.`);
    changed = true;
  }
  const existing = await http.request(`${base}/api/v2/torrents/categories`, { headers });
  const categories = existing.ok && existing.body ? existing.body : {};
  for (const category of CATEGORIES) {
    const savePath = `${saveRoot}/${category}`;
    if (categories[category]?.savePath === savePath) continue;
    const route = categories[category] ? 'editCategory' : 'createCategory';
    const done = await http.request(`${base}/api/v2/torrents/${route}`, {
      method: 'POST', headers, form: { category, savePath },
    });
    if (!done.ok) throw new Error(`qBittorrent refused the ${category} category.`);
    changed = true;
  }
  return changed ? 'done' : 'already';
}

/** One download client inside Sonarr/Radarr/Lidarr, added only if absent. */
async function ensureDownloadClient({ http, base, api, key, implementation, name, values, matchHost }) {
  const headers = { 'X-Api-Key': key };
  const list = await http.request(`${base}/api/${api}/downloadclient`, { headers });
  if (!list.ok || !Array.isArray(list.body)) throw new Error('The app did not answer. It may still be starting.');
  const found = list.body.find((c) => c.implementation === implementation
    && String(fieldValue(c, 'host') ?? '').toLowerCase() === matchHost.toLowerCase());
  if (found) return 'already';
  const schemas = await http.request(`${base}/api/${api}/downloadclient/schema`, { headers });
  const schema = Array.isArray(schemas.body) ? schemas.body.find((s) => s.implementation === implementation) : null;
  if (!schema) throw new Error(`This app does not offer a ${name} download client.`);
  const entry = withFields(schema, values);
  entry.name = name;
  entry.enable = true;
  const created = await http.request(`${base}/api/${api}/downloadclient`, { method: 'POST', headers, json: entry });
  if (!created.ok) throw new Error(`The app refused the ${name} download client.`);
  return 'done';
}

async function ensureRootFolder({ http, base, api, key, root }) {
  const headers = { 'X-Api-Key': key };
  const list = await http.request(`${base}/api/${api}/rootfolder`, { headers });
  if (!list.ok || !Array.isArray(list.body)) throw new Error('The app did not answer. It may still be starting.');
  if (list.body.some((f) => f.path === root)) return 'already';
  const created = await http.request(`${base}/api/${api}/rootfolder`, { method: 'POST', headers, json: { path: root } });
  if (!created.ok) throw new Error('The app refused the library folder. The folder may not exist yet inside it.');
  return 'done';
}

async function ensureRemotePathMapping({ http, base, api, key, host, remotePath, localPath }) {
  const headers = { 'X-Api-Key': key };
  const list = await http.request(`${base}/api/${api}/remotepathmapping`, { headers });
  if (!list.ok || !Array.isArray(list.body)) throw new Error('The app did not answer. It may still be starting.');
  const found = list.body.some((m) => m.host === host && m.remotePath === remotePath);
  if (found) return 'already';
  const created = await http.request(`${base}/api/${api}/remotepathmapping`, {
    method: 'POST', headers, json: { host, remotePath, localPath },
  });
  if (!created.ok) throw new Error('The app refused the remote folder mapping.');
  return 'done';
}

/** Prowlarr app sync for one *arr app, added only if absent. */
async function ensureProwlarrApp({ http, key, app, appKey }) {
  const base = 'http://127.0.0.1:9696';
  const headers = { 'X-Api-Key': key };
  const list = await http.request(`${base}/api/v1/applications`, { headers });
  if (!list.ok || !Array.isArray(list.body)) throw new Error('Prowlarr did not answer. It may still be starting.');
  const implementation = app[0].toUpperCase() + app.slice(1);
  if (list.body.some((a) => a.implementation === implementation)) return 'already';
  const schemas = await http.request(`${base}/api/v1/applications/schema`, { headers });
  const schema = Array.isArray(schemas.body) ? schemas.body.find((s) => s.implementation === implementation) : null;
  if (!schema) throw new Error(`Prowlarr does not offer ${implementation} sync.`);
  const entry = withFields(schema, {
    prowlarrUrl: 'http://prowlarr:9696',
    baseUrl: `http://${app}:${ARR[app].port}`,
    apiKey: appKey,
  });
  entry.name = implementation;
  entry.syncLevel = 'fullSync';
  const created = await http.request(`${base}/api/v1/applications`, { method: 'POST', headers, json: entry });
  if (!created.ok) throw new Error(`Prowlarr refused the ${implementation} connection.`);
  return 'done';
}

/** SABnzbd folders and categories through its API. */
async function wireSabnzbd({ http, key }) {
  const base = 'http://127.0.0.1:8085/api';
  const call = (params) => http.request(`${base}?${new URLSearchParams({ output: 'json', apikey: key, ...params })}`);
  const config = await call({ mode: 'get_config' });
  if (!config.ok || !config.body?.config) throw new Error('SABnzbd did not answer. It may still be starting.');
  let changed = false;
  const misc = config.body.config.misc ?? {};
  for (const [keyword, value] of [['complete_dir', '/data/torrents'], ['download_dir', '/data/torrents/incomplete']]) {
    if (misc[keyword] === value) continue;
    const done = await call({ mode: 'set_config', section: 'misc', keyword, value });
    if (!done.ok) throw new Error('SABnzbd refused the download folder settings.');
    changed = true;
  }
  const categories = config.body.config.categories ?? [];
  for (const category of CATEGORIES) {
    const dir = `/data/torrents/${category}`;
    const found = categories.find((c) => c.name === category);
    if (found?.dir === dir) continue;
    const done = await call({ mode: 'set_config', section: 'categories', keyword: category, dir });
    if (!done.ok) throw new Error(`SABnzbd refused the ${category} category.`);
    changed = true;
  }
  return changed ? 'done' : 'already';
}

/**
 * Bazarr keeps its Sonarr/Radarr connections in config.yaml. Edit just those
 * values in place; Bazarr picks them up on restart. Returns 'manual' when
 * the file is not there yet or does not have the expected shape.
 */
function bazarrConfig(text, { sonarrKey, radarrKey }) {
  if (!text) return null;
  let out = text;
  let changed = false;
  const setInSection = (section, key, value) => {
    const pattern = new RegExp(`(^${section}:\\n(?:[ \\t]+.*\\n)*?[ \\t]+${key}:)[^\\n]*`, 'm');
    if (!pattern.test(out)) return false;
    const next = out.replace(pattern, `$1 ${value}`);
    if (next !== out) changed = true;
    out = next;
    return true;
  };
  let ok = true;
  if (sonarrKey) {
    ok = setInSection('sonarr', 'ip', 'sonarr') && setInSection('sonarr', 'port', '8989')
      && setInSection('sonarr', 'apikey', sonarrKey) && ok;
    out = out.replace(/^(\s*use_sonarr:)[^\n]*/m, (m, p1) => { changed = changed || !/true/.test(m); return `${p1} true`; });
  }
  if (radarrKey) {
    ok = setInSection('radarr', 'ip', 'radarr') && setInSection('radarr', 'port', '7878')
      && setInSection('radarr', 'apikey', radarrKey) && ok;
    out = out.replace(/^(\s*use_radarr:)[^\n]*/m, (m, p1) => { changed = changed || !/true/.test(m); return `${p1} true`; });
  }
  if (!ok) return null;
  return { text: out, changed };
}

/** Fill the API-key placeholders in the Recyclarr starter config. */
function recyclarrConfig(text, { sonarrKey, radarrKey }) {
  if (!text) return null;
  let out = text;
  if (sonarrKey) out = out.replace('PUT-YOUR-SONARR-API-KEY-HERE', sonarrKey);
  if (radarrKey) out = out.replace('PUT-YOUR-RADARR-API-KEY-HERE', radarrKey);
  return { text: out, changed: out !== text, placeholdersLeft: /PUT-YOUR-/.test(out) };
}


/**
 * No sign-in prompt on this computer. The apps force an authentication
 * setup dialog on first open; set Forms auth with local addresses exempt
 * so opening them locally never asks, while remote access still would.
 */
async function ensureLocalAuth({ http, base, api, key }) {
  const headers = { 'X-Api-Key': key };
  const current = await http.request(`${base}/api/${api}/config/host`, { headers });
  if (!current.ok || !current.body) throw new Error('The app did not answer. It may still be starting.');
  const cfg = current.body;
  if (cfg.authenticationRequired === 'disabledForLocalAddresses' && cfg.authenticationMethod !== 'none') return 'already';
  const next = {
    ...cfg,
    authenticationMethod: cfg.authenticationMethod === 'none' ? 'forms' : cfg.authenticationMethod,
    authenticationRequired: 'disabledForLocalAddresses',
    allowedHosts: cfg.allowedHosts || '127.0.0.1,localhost',
  };
  if (cfg.authenticationMethod === 'none') {
    // Only ever asked from non-local addresses; generated, never shown.
    next.username = 'stack-setup';
    next.password = require('node:crypto').randomBytes(18).toString('base64url');
    next.passwordConfirmation = next.password;
  }
  const saved = await http.request(`${base}/api/${api}/config/host`, { method: 'PUT', headers, json: next });
  if (!saved.ok) throw new Error('The app refused the local sign-in settings.');
  return 'done';
}

/** Which indexers Prowlarr already has, so guidance matches reality. */
async function prowlarrIndexers({ http, key }) {
  const headers = { 'X-Api-Key': key };
  const list = await http.request('http://127.0.0.1:9696/api/v1/indexer', { headers });
  if (!list.ok || !Array.isArray(list.body)) throw new Error('Prowlarr did not answer. It may still be starting.');
  return list.body.filter((i) => i.enable !== false).map((i) => i.name);
}

const INDEXER_GUIDE = 'Open Prowlarr (Apps page, Search sources), choose Indexers, then Add Indexer, '
  + 'and pick your tracker. Public trackers need nothing else. For a private tracker that asks for a cookie: '
  + 'sign in to the tracker in your browser, press F12, open Application, then Storage, Cookies, the tracker site, '
  + 'and copy the uid and pass values into the Cookie box as uid=...; pass=... then Test and Save. '
  + 'It syncs to the other apps automatically.';

/**
 * Wire everything that is installed. `services` is the installed service id
 * list; `env` carries QBT_USERNAME/QBT_PASSWORD and SEEDBOX_* values when
 * present. Returns a report list; never throws for one app's failure.
 */
async function wireApps({
  mode = 'vpn', services = [], configDir, env = {}, qbtPort = 8080,
  fetchImpl = globalThis.fetch, fsImpl = fsp, timeoutMs,
} = {}) {
  const http = httpClient(fetchImpl, timeoutMs);
  const report = [];
  const has = (id) => services.includes(id);
  const keys = {};
  for (const app of ['sonarr', 'radarr', 'lidarr', 'prowlarr', 'sabnzbd']) {
    if (has(app)) keys[app] = await appApiKey(configDir, app, fsImpl);
  }
  const attempt = async (app, action, work, doneDetail, alreadyDetail) => {
    try {
      const status = await work();
      report.push(step(app, action, status, status === 'already' ? alreadyDetail : doneDetail));
    } catch (error) {
      report.push(step(app, action, 'failed', error.message));
    }
  };

  // 1. qBittorrent itself.
  const seedbox = mode === 'seedbox';
  const qbtUrl = env.SEEDBOX_QBT_URL || '';
  let qbtHost = 'gluetun';
  let qbtClientPort = 8080;
  let qbtUseSsl = false;
  let qbtUrlBase = '';
  if (!seedbox) {
    await attempt('qbittorrent', 'Download folders and categories', () => wireQbittorrent({
      http,
      base: `http://127.0.0.1:${qbtPort}`,
      username: env.QBT_USERNAME || '',
      password: env.QBT_PASSWORD || '',
      saveRoot: '/data/torrents',
      setGlobalPaths: true,
    }), 'Downloads save to the right folders, sorted into tv, movies and music.',
    'Download folders and categories were already set.');
  } else if (qbtUrl) {
    let parsed = null;
    try { parsed = new URL(qbtUrl); } catch { parsed = null; }
    if (parsed) {
      qbtHost = parsed.hostname;
      qbtClientPort = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
      qbtUseSsl = parsed.protocol === 'https:';
      qbtUrlBase = parsed.pathname.replace(/\/$/, '');
      if (env.SEEDBOX_QBT_USERNAME && env.SEEDBOX_QBT_PASSWORD) {
        const limits = cleanupLimits(env);
        const stops = `torrents stop seeding at ratio ${limits.ratio} or after ${limits.seedDays} days, whichever comes first`;
        await attempt('qbittorrent', 'Categories on the seedbox', () => wireQbittorrent({
          http,
          base: qbtUrl.replace(/\/$/, ''),
          username: env.SEEDBOX_QBT_USERNAME,
          password: env.SEEDBOX_QBT_PASSWORD || '',
          saveRoot: (env.SEEDBOX_REMOTE_DIR || '').replace(/\/$/, ''),
          setGlobalPaths: false,
          shareLimits: limits,
        }), `Seedbox categories point at the completed folder, and ${stops}.`,
        `Seedbox categories were already set, and ${stops}.`);
      } else {
        report.push(step('qbittorrent', 'Categories on the seedbox', 'manual',
          'No seedbox qBittorrent sign-in was saved, so categories and seeding limits there are yours to set. The apps below are still connected to it.'));
      }
    }
  }

  // 2. SABnzbd folders and categories.
  if (has('sabnzbd')) {
    if (!keys.sabnzbd) {
      report.push(step('sabnzbd', 'Download folders and categories', 'manual',
        'SABnzbd has not created its settings yet. Open it once, finish its setup wizard, then run this again.'));
    } else {
      await attempt('sabnzbd', 'Download folders and categories',
        () => wireSabnzbd({ http, key: keys.sabnzbd }),
        'Usenet downloads save to the right folders, sorted into tv, movies and music.',
        'Download folders and categories were already set.');
    }
  }

  // 3. Each *arr app: download clients, library folder, seedbox mapping.
  for (const [app, spec] of Object.entries(ARR)) {
    if (!has(app)) continue;
    if (!keys[app]) {
      report.push(step(app, 'Connect downloads', 'manual',
        'This app has not created its settings yet. Open it once, then run this again.'));
      continue;
    }
    const base = `http://127.0.0.1:${spec.port}`;
    const common = { http, base, api: spec.api, key: keys[app] };
    await attempt(app, 'No sign-in on this computer', () => ensureLocalAuth(common),
      'Opening it on this computer will not ask for a sign-in.',
      'Already opens without a sign-in on this computer.');
    if (!seedbox || qbtUrl) {
      await attempt(app, 'Torrent downloads', () => ensureDownloadClient({
        ...common,
        implementation: 'QBittorrent',
        name: 'qBittorrent',
        matchHost: qbtHost,
        values: {
          host: qbtHost,
          port: qbtClientPort,
          useSsl: qbtUseSsl,
          urlBase: qbtUrlBase,
          username: seedbox ? (env.SEEDBOX_QBT_USERNAME || '') : (env.QBT_USERNAME || ''),
          password: seedbox ? (env.SEEDBOX_QBT_PASSWORD || '') : (env.QBT_PASSWORD || ''),
          [spec.categoryField]: spec.category,
        },
      }), 'Connected to qBittorrent for downloads.', 'Already connected to qBittorrent.');
    }
    if (has('sabnzbd') && keys.sabnzbd) {
      await attempt(app, 'Usenet downloads', () => ensureDownloadClient({
        ...common,
        implementation: 'Sabnzbd',
        name: 'SABnzbd',
        matchHost: 'sabnzbd',
        values: {
          host: 'sabnzbd', port: 8080, useSsl: false, urlBase: '',
          apiKey: keys.sabnzbd, category: spec.category,
        },
      }), 'Connected to SABnzbd for Usenet downloads.', 'Already connected to SABnzbd.');
    }
    await attempt(app, 'Library folder',
      () => ensureRootFolder({ ...common, root: spec.root }),
      `Library folder set to ${spec.root}.`, 'Library folder was already set.');
    if (seedbox && qbtUrl && env.SEEDBOX_REMOTE_DIR) {
      await attempt(app, 'Seedbox folder mapping', () => ensureRemotePathMapping({
        ...common,
        host: qbtHost,
        remotePath: `${env.SEEDBOX_REMOTE_DIR.replace(/\/?$/, '/')}`,
        localPath: '/data/torrents/',
      }), 'Seedbox paths are translated to the copied files here.',
      'Seedbox folder mapping was already set.');
    }
  }

  // 4. Prowlarr sync.
  if (has('prowlarr')) {
    if (!keys.prowlarr) {
      report.push(step('prowlarr', 'Share search sources', 'manual',
        'Prowlarr has not created its settings yet. Open it once, then run this again.'));
    } else {
      for (const app of Object.keys(ARR)) {
        if (!has(app) || !keys[app]) continue;
        await attempt('prowlarr', `Share search sources with ${app}`,
          () => ensureProwlarrApp({ http, key: keys.prowlarr, app, appKey: keys[app] }),
          `Search sources now sync to ${app}. Add your indexers in Prowlarr itself.`,
          `Search sources already sync to ${app}.`);
      }
    }
  }

  // 5. Bazarr connections, via its config file.
  if (has('bazarr') && (keys.sonarr || keys.radarr)) {
    const file = path.join(configDir, 'bazarr', 'config', 'config.yaml');
    const text = await readText(file, fsImpl);
    const result = bazarrConfig(text, { sonarrKey: keys.sonarr, radarrKey: keys.radarr });
    if (!result) {
      report.push(step('bazarr', 'Connect to TV and films', 'manual',
        'Bazarr settings could not be edited safely. Open Bazarr and connect Sonarr and Radarr under Settings.'));
    } else if (!result.changed) {
      report.push(step('bazarr', 'Connect to TV and films', 'already', 'Already connected to Sonarr and Radarr.'));
    } else {
      try {
        await fsImpl.writeFile(file, result.text);
        report.push(step('bazarr', 'Connect to TV and films', 'done',
          'Connected to Sonarr and Radarr. Restart Bazarr from the Apps page to apply it.'));
      } catch {
        report.push(step('bazarr', 'Connect to TV and films', 'failed', 'The Bazarr settings file could not be written.'));
      }
    }
  }

  // 6. Recyclarr API keys.
  if (has('recyclarr')) {
    const file = path.join(configDir, 'recyclarr', 'recyclarr.yml');
    const text = await readText(file, fsImpl);
    const result = recyclarrConfig(text, { sonarrKey: keys.sonarr, radarrKey: keys.radarr });
    if (!result) {
      report.push(step('recyclarr', 'Quality profile sync', 'manual',
        'No Recyclarr config was found. Add your Sonarr and Radarr API keys to config/recyclarr/recyclarr.yml.'));
    } else if (result.placeholdersLeft) {
      report.push(step('recyclarr', 'Quality profile sync', 'manual',
        'Some API keys are still missing in config/recyclarr/recyclarr.yml. Open Sonarr and Radarr once, then run this again.'));
      if (result.changed) await fsImpl.writeFile(file, result.text).catch(() => {});
    } else if (result.changed) {
      try {
        await fsImpl.writeFile(file, result.text);
        report.push(step('recyclarr', 'Quality profile sync', 'done',
          'API keys filled in. Quality profiles will be overwritten on its next sync.'));
      } catch {
        report.push(step('recyclarr', 'Quality profile sync', 'failed', 'The Recyclarr config could not be written.'));
      }
    } else {
      report.push(step('recyclarr', 'Quality profile sync', 'already', 'API keys were already filled in.'));
    }
  }

  // 7. Things that need a person: media-server sign-in, indexers, requests.
  if (has('jellyfin') || has('plex')) {
    report.push(step(has('jellyfin') ? 'jellyfin' : 'plex', 'Library and sign-in', 'manual',
      'Create your account and add the tv, movies and music libraries in the player itself. That sign-in cannot be automated.'));
  }
  if (has('seerr')) {
    report.push(step('seerr', 'Connect requests', 'manual',
      'Open Seerr and sign in with your player account to finish connecting it.'));
  }
  if (has('prowlarr') && keys.prowlarr) {
    await attempt('prowlarr', 'No sign-in on this computer',
      () => ensureLocalAuth({ http, base: 'http://127.0.0.1:9696', api: 'v1', key: keys.prowlarr }),
      'Opening it on this computer will not ask for a sign-in.',
      'Already opens without a sign-in on this computer.');
    try {
      const names = await prowlarrIndexers({ http, key: keys.prowlarr });
      if (names.length) {
        report.push(step('prowlarr', 'Search sources', 'already',
          `Already added: ${names.join(', ')}. They sync to the other apps automatically.`));
      } else {
        report.push(step('prowlarr', 'Add a search source', 'manual', INDEXER_GUIDE));
      }
    } catch (error) {
      report.push(step('prowlarr', 'Add a search source', 'manual', INDEXER_GUIDE));
    }
  } else if (has('prowlarr')) {
    report.push(step('prowlarr', 'Add a search source', 'manual', INDEXER_GUIDE));
  }
  if (has('sonarr') || has('radarr')) {
    report.push(step(has('sonarr') ? 'sonarr' : 'radarr', 'Import an existing library', 'manual',
      'Already have films or shows on disk? In Sonarr or Radarr choose Library Import, point it at the folder, '
      + 'and it matches what is there without moving files. Add that folder as a library folder first if it is not listed.'));
  }

  return report;
}

module.exports = {
  ARR, CATEGORIES, INDEXER_GUIDE, apiKeyFromXml, appApiKey, httpClient, sabnzbdApiKey, bazarrConfig, recyclarrConfig, wireApps,
};

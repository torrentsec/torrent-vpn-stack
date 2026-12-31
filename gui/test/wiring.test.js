'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { apiKeyFromXml, sabnzbdApiKey, bazarrConfig, recyclarrConfig, wireApps } = require('../src/core/wiring');

function tempConfig(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiring-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

const xml = (key) => `<Config><ApiKey>${key}</ApiKey></Config>`;

/** A fake of every app API, recording requests. State persists across calls. */
function fakeApps() {
  const state = {
    qbtPrefs: { save_path: '/downloads', temp_path_enabled: false, temp_path: '', bypass_local_auth: false },
    qbtCategories: {},
    clients: { 8989: [], 7878: [], 8686: [] },
    roots: { 8989: [], 7878: [], 8686: [] },
    mappings: [],
    prowlarrApps: [],
    sabConfig: { misc: { complete_dir: '/x', download_dir: '/y' }, categories: [{ name: 'tv', dir: '/wrong' }] },
    requests: [],
    // Whether a connection works, as the app itself would find out.
    works: () => true,
    hostConfig: {},
    indexers: [],
  };
  const json = (body, status = 200) => ({
    status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    state.requests.push({ url: String(url), method, body: init.body ?? '', headers: init.headers ?? {} });
    if (u.pathname.endsWith('/test')) return state.works(JSON.parse(init.body)) ? json({}) : json([{ errorMessage: 'no' }], 400);
    const id = Number(u.pathname.split('/').at(-1));
    if (method === 'PUT' && Number.isInteger(id)) {
      const entries = u.port === '9696' ? state.prowlarrApps : u.pathname.includes('remotepath') ? state.mappings : state.clients[u.port];
      const at = entries.findIndex((e) => e.id === id);
      entries[at] = JSON.parse(init.body);
      return json(entries[at]);
    }
    if (u.pathname.startsWith('/api/v2/')) {
      if (u.pathname.endsWith('/auth/login')) {
        return { status: 200, text: async () => 'Ok.',
          headers: { getSetCookie: () => ['SID=session-cookie; path=/'], get: () => null } };
      }
      if (init.headers?.Cookie !== 'SID=session-cookie') return json('Forbidden', 403);
      if (u.pathname.endsWith('/app/preferences')) return json(state.qbtPrefs);
      if (u.pathname.endsWith('/app/setPreferences')) {
        Object.assign(state.qbtPrefs, JSON.parse(new URLSearchParams(init.body).get('json')));
        return json('');
      }
      if (u.pathname.endsWith('/torrents/categories')) return json(state.qbtCategories);
      if (u.pathname.endsWith('Category')) {
        const form = new URLSearchParams(init.body);
        state.qbtCategories[form.get('category')] = { savePath: form.get('savePath') };
        return json('');
      }
    }
    if (u.port === '8085') {
      const params = u.searchParams;
      if (params.get('mode') === 'get_config') return json({ config: state.sabConfig });
      if (params.get('section') === 'misc') state.sabConfig.misc[params.get('keyword')] = params.get('value');
      if (params.get('section') === 'categories') {
        const found = state.sabConfig.categories.find((c) => c.name === params.get('keyword'));
        if (found) found.dir = params.get('dir');
        else state.sabConfig.categories.push({ name: params.get('keyword'), dir: params.get('dir') });
      }
      return json({ status: true });
    }
    if (u.port === '9696') {
      if (u.pathname.endsWith('/indexer')) return json(state.indexers);
      if (u.pathname.endsWith('/config/host')) {
        if (method === 'PUT') { state.hostConfig['9696'] = JSON.parse(init.body); return json(state.hostConfig['9696']); }
        return json(state.hostConfig['9696'] ?? { authenticationMethod: 'none', authenticationRequired: 'enabled', allowedHosts: '' });
      }
      if (u.pathname.endsWith('/applications/schema')) {
        return json(['Sonarr', 'Radarr', 'Lidarr'].map((implementation) => ({
          implementation,
          fields: [{ name: 'prowlarrUrl' }, { name: 'baseUrl' }, { name: 'apiKey' }],
        })));
      }
      if (method === 'POST') { state.prowlarrApps.push(JSON.parse(init.body)); return json({}, 201); }
      return json(state.prowlarrApps);
    }
    const port = u.port;
    if (u.pathname.endsWith('/config/host')) {
      if (method === 'PUT') { state.hostConfig[port] = JSON.parse(init.body); return json(state.hostConfig[port]); }
      return json(state.hostConfig[port] ?? { authenticationMethod: 'none', authenticationRequired: 'enabled', allowedHosts: '' });
    }
    if (u.pathname.endsWith('/downloadclient/schema')) {
      return json(['QBittorrent', 'Sabnzbd'].map((implementation) => ({
        implementation,
        fields: ['host', 'port', 'useSsl', 'urlBase', 'username', 'password', 'apiKey', 'tvCategory', 'movieCategory', 'musicCategory']
          .map((name) => ({ name })),
      })));
    }
    if (u.pathname.endsWith('/downloadclient')) {
      if (method === 'POST') { state.clients[port].push(JSON.parse(init.body)); return json({}, 201); }
      return json(state.clients[port]);
    }
    if (u.pathname.endsWith('/rootfolder')) {
      if (method === 'POST') { state.roots[port].push(JSON.parse(init.body)); return json({}, 201); }
      return json(state.roots[port]);
    }
    if (u.pathname.endsWith('/remotepathmapping')) {
      if (method === 'POST') { state.mappings.push(JSON.parse(init.body)); return json({}, 201); }
      return json(state.mappings);
    }
    return json({ error: 'not found' }, 404);
  };
  return { state, fetchImpl };
}

test('api keys are read from app config files', () => {
  assert.equal(apiKeyFromXml(xml('abc123')), 'abc123');
  assert.equal(apiKeyFromXml('<Config></Config>'), null);
  assert.equal(sabnzbdApiKey('[misc]\napi_key = deadbeef\n'), 'deadbeef');
  assert.equal(sabnzbdApiKey('[misc]\n'), null);
});

test('wiring connects everything once, then reports already set', async (t) => {
  const configDir = tempConfig(t, {
    'sonarr/config.xml': xml('sonarr-key'),
    'radarr/config.xml': xml('radarr-key'),
    'prowlarr/config.xml': xml('prowlarr-key'),
    'sabnzbd/sabnzbd.ini': '[misc]\napi_key = sab-key\n',
    'bazarr/config/config.yaml': [
      'general:', '  use_sonarr: false', '  use_radarr: false',
      'sonarr:', '  apikey: ', '  ip: 127.0.0.1', '  port: 8989',
      'radarr:', '  apikey: ', '  ip: 127.0.0.1', '  port: 7878', '',
    ].join('\n'),
    'recyclarr/recyclarr.yml': 'sonarr:\n  api_key: PUT-YOUR-SONARR-API-KEY-HERE\nradarr:\n  api_key: PUT-YOUR-RADARR-API-KEY-HERE\n',
  });
  const { state, fetchImpl } = fakeApps();
  const options = {
    mode: 'vpn',
    services: ['qbittorrent', 'gluetun', 'sonarr', 'radarr', 'prowlarr', 'bazarr', 'sabnzbd', 'recyclarr', 'jellyfin', 'seerr'],
    configDir,
    env: { QBT_USERNAME: 'admin', QBT_PASSWORD: 'secret-pw' },
    fetchImpl,
  };
  const first = await wireApps(options);
  assert.ok(first.every((r) => r.status !== 'failed'), JSON.stringify(first, null, 1));
  assert.equal(state.qbtPrefs.save_path, '/data/torrents');
  assert.equal(state.qbtPrefs.bypass_local_auth, false, 'not needed with a saved sign-in');
  assert.deepEqual(Object.keys(state.qbtCategories).sort(), ['movies', 'music', 'tv']);
  assert.equal(state.clients['8989'].length, 2); // qBittorrent + SABnzbd
  assert.equal(state.clients['8989'][0].fields.find((f) => f.name === 'host').value, 'gluetun');
  assert.equal(state.clients['8989'][0].fields.find((f) => f.name === 'tvCategory').value, 'tv');
  assert.equal(state.roots['7878'][0].path, '/data/media/movies');
  assert.equal(state.prowlarrApps.length, 2);
  assert.equal(state.sabConfig.misc.complete_dir, '/data/torrents');
  assert.match(fs.readFileSync(path.join(configDir, 'bazarr/config/config.yaml'), 'utf8'), /apikey: sonarr-key/);
  assert.doesNotMatch(fs.readFileSync(path.join(configDir, 'recyclarr/recyclarr.yml'), 'utf8'), /PUT-YOUR/);
  // Secrets never appear in the report.
  assert.doesNotMatch(JSON.stringify(first), /secret-pw|sonarr-key|sab-key/);
  // Manual steps are labelled, not claimed.
  assert.ok(first.some((r) => r.app === 'jellyfin' && r.status === 'manual'));
  assert.ok(first.some((r) => r.app === 'prowlarr' && r.status === 'manual' && /uid=/.test(r.detail)));
  assert.equal(state.hostConfig['8989'].authenticationRequired, 'disabledForLocalAddresses');
  assert.equal(state.hostConfig['9696'].allowedHosts, '127.0.0.1,localhost');

  // Seeding limits are for a seedbox, never for the local qBittorrent.
  assert.deepEqual(Object.keys(state.qbtPrefs).filter((k) => k.startsWith('max_')), []);

  const requestsBefore = state.requests.filter((r) => r.method === 'POST' && !r.url.endsWith('/test')).length;
  const second = await wireApps(options);
  assert.ok(second.every((r) => r.status !== 'failed'), JSON.stringify(second, null, 1));
  assert.ok(second.filter((r) => r.status === 'done').length === 0, JSON.stringify(second, null, 1));
  assert.equal(state.clients['8989'].length, 2);
  assert.equal(state.prowlarrApps.length, 2);
  assert.ok(state.requests.filter((r) => r.method === 'POST' && !r.url.endsWith('/test')).length <= requestsBefore + 1); // login only
});

test('one app failing does not stop the others', async (t) => {
  const configDir = tempConfig(t, {
    'sonarr/config.xml': xml('k1'),
    'radarr/config.xml': xml('k2'),
  });
  const { fetchImpl } = fakeApps();
  const broken = async (url, init) => {
    if (String(url).includes(':8989')) throw new Error('connect ECONNREFUSED');
    return fetchImpl(url, init);
  };
  const report = await wireApps({
    mode: 'vpn', services: ['qbittorrent', 'sonarr', 'radarr'], configDir, env: {}, fetchImpl: broken,
  });
  assert.ok(report.some((r) => r.app === 'sonarr' && r.status === 'failed'));
  assert.ok(report.some((r) => r.app === 'radarr' && r.status === 'done'));
});

test('apps without settings yet are manual, not failed', async (t) => {
  const configDir = tempConfig(t);
  const { fetchImpl } = fakeApps();
  const report = await wireApps({
    mode: 'vpn', services: ['qbittorrent', 'sonarr', 'sabnzbd'], configDir, env: {}, fetchImpl,
  });
  assert.ok(report.some((r) => r.app === 'sonarr' && r.status === 'manual'));
  assert.ok(report.some((r) => r.app === 'sabnzbd' && r.status === 'manual'));
});

test('seedbox wiring maps remote paths and needs the password for categories', async (t) => {
  const configDir = tempConfig(t, { 'sonarr/config.xml': xml('k1') });
  const { state, fetchImpl } = fakeApps();
  const report = await wireApps({
    mode: 'seedbox',
    services: ['seedbox-pull', 'sonarr'],
    configDir,
    env: {
      SEEDBOX_QBT_URL: 'https://seedbox.example.com:8443/me/qbittorrent/',
      SEEDBOX_QBT_USERNAME: 'me',
      SEEDBOX_REMOTE_DIR: '/downloads/completed',
    },
    fetchImpl,
  });
  assert.ok(report.some((r) => r.app === 'qbittorrent' && r.status === 'manual'));
  const client = state.clients['8989'][0];
  assert.equal(client.fields.find((f) => f.name === 'host').value, 'seedbox.example.com');
  assert.equal(client.fields.find((f) => f.name === 'port').value, 8443);
  assert.equal(client.fields.find((f) => f.name === 'useSsl').value, true);
  assert.equal(client.fields.find((f) => f.name === 'urlBase').value, '/me/qbittorrent');
  assert.deepEqual(state.mappings, [{
    host: 'seedbox.example.com', remotePath: '/downloads/completed/', localPath: '/data/torrents/',
  }]);
});

test('seedbox wiring makes torrents stop at the cleanup limits, once', async (t) => {
  const { state, fetchImpl } = fakeApps();
  // The fake serves qBittorrent at the root of its address.
  const options = {
    mode: 'seedbox',
    services: ['seedbox-pull'],
    configDir: tempConfig(t),
    env: {
      SEEDBOX_QBT_URL: 'https://seedbox.example.com/',
      SEEDBOX_QBT_USERNAME: 'me',
      SEEDBOX_QBT_PASSWORD: 'secret-pw',
      SEEDBOX_REMOTE_DIR: '/downloads/completed',
    },
    fetchImpl,
  };
  const saves = () => state.requests.filter((r) => r.url.endsWith('/setPreferences')).length;
  const run = async (more = {}) => (await wireApps({ ...options, env: { ...options.env, ...more } })).find((r) => r.app === 'qbittorrent');

  const first = await run();
  assert.equal(first.status, 'done', first.detail);
  assert.match(first.detail, /stop seeding at ratio 1\.5 or after 3\.5 days/);
  assert.deepEqual(state.qbtPrefs, {
    // Folders and sign-in on the seedbox are not ours to change.
    save_path: '/downloads', temp_path_enabled: false, temp_path: '', bypass_local_auth: false,
    max_ratio_enabled: true, max_ratio: 1.5, max_seeding_time_enabled: true, max_seeding_time: 5040, max_ratio_act: 0,
  });
  assert.equal(state.qbtCategories.tv.savePath, '/downloads/completed/tv');

  assert.equal((await run()).status, 'already');
  assert.equal(saves(), 1);

  state.qbtPrefs.max_ratio_act = 3; // remove with files: must be put back to stop
  assert.equal((await run({ SEEDBOX_CLEANUP_RATIO: '2', SEEDBOX_CLEANUP_SEED_DAYS: '7' })).status, 'done');
  assert.deepEqual([state.qbtPrefs.max_ratio, state.qbtPrefs.max_seeding_time, state.qbtPrefs.max_ratio_act], [2, 10080, 0]);
});

test('bazarr and recyclarr config edits are careful', () => {
  assert.equal(bazarrConfig(null, { sonarrKey: 'k' }), null);
  assert.equal(bazarrConfig('general:\n  x: 1\n', { sonarrKey: 'k' }), null);
  const text = 'sonarr:\n  apikey: old\n  ip: 127.0.0.1\n  port: 8989\n';
  const once = bazarrConfig(text, { sonarrKey: 'new' });
  assert.match(once.text, /apikey: new/);
  assert.equal(bazarrConfig(once.text, { sonarrKey: 'new' }).changed, false);
  const rec = recyclarrConfig('api_key: PUT-YOUR-SONARR-API-KEY-HERE\n', { sonarrKey: 'k' });
  assert.equal(rec.changed, true);
  assert.equal(rec.placeholdersLeft, false);
});

test('existing prowlarr indexers are reported, not re-asked', async (t) => {
  const configDir = tempConfig(t, { 'prowlarr/config.xml': xml('k') });
  const { state, fetchImpl } = fakeApps();
  state.indexers = [{ name: 'TorrentDay', enable: true }];
  const report = await wireApps({ mode: 'seedbox', services: ['prowlarr'], configDir, env: {}, fetchImpl });
  assert.ok(report.some((r) => r.action === 'Search sources' && r.status === 'already' && /TorrentDay/.test(r.detail)));
});

const field = (entry, name) => entry.fields.find((f) => f.name === name)?.value;
const sonarrOnly = (t) => tempConfig(t, { 'sonarr/config.xml': xml('k1'), 'prowlarr/config.xml': xml('k2') });
const SIGN_IN = { QBT_USERNAME: 'admin', QBT_PASSWORD: 'secret-pw' };

test('the apps are pointed at the port qBittorrent really uses', async (t) => {
  const { state, fetchImpl } = fakeApps();
  await wireApps({ services: ['qbittorrent', 'sonarr'], configDir: sonarrOnly(t), env: SIGN_IN, qbtPort: 9091, fetchImpl });
  assert.equal(field(state.clients['8989'][0], 'port'), 9091);
  assert.ok(state.requests.some((r) => r.url.startsWith('http://127.0.0.1:9091/api/v2/')));
});

test('a sign-in somebody requires is never relaxed', async (t) => {
  for (const BIND_ADDRESS of ['127.0.0.1', '0.0.0.0']) {
    const { state, fetchImpl } = fakeApps();
    const mine = { authenticationMethod: 'forms', authenticationRequired: 'enabled', username: 'me', password: 'hash' };
    state.hostConfig = { 8989: { ...mine }, 9696: { ...mine } };
    const report = await wireApps({
      services: ['sonarr', 'prowlarr'], configDir: sonarrOnly(t), env: { ...SIGN_IN, BIND_ADDRESS, APPS_USERNAME: 'stack-setup', APPS_PASSWORD: 'shared-pw' }, fetchImpl,
    });
    assert.deepEqual(state.hostConfig, { 8989: mine, 9696: mine }, BIND_ADDRESS);
    assert.ok(report.filter((r) => /sign-in/i.test(r.action)).every((r) => r.status === 'already'));
  }
});

test('when other devices can get in, everyone has to sign in', async (t) => {
  const { state, fetchImpl } = fakeApps();
  state.qbtPrefs.bypass_local_auth = true;
  // As this app set them up earlier, for this computer only.
  state.hostConfig['8989'] = { authenticationMethod: 'forms', authenticationRequired: 'disabledForLocalAddresses', username: 'stack-setup', password: 'unknown' };
  // Somebody's own user, but not asked for on the home network.
  state.hostConfig['9696'] = { authenticationMethod: 'forms', authenticationRequired: 'disabledForLocalAddresses', username: 'me', password: 'hash' };
  const options = {
    services: ['qbittorrent', 'sonarr', 'prowlarr', 'jellyfin', 'seerr'], configDir: sonarrOnly(t),
    env: { ...SIGN_IN, BIND_ADDRESS: '0.0.0.0', APPS_USERNAME: 'stack-setup', APPS_PASSWORD: 'shared-pw' }, fetchImpl,
  };
  const report = await wireApps(options);
  assert.equal(state.qbtPrefs.bypass_local_auth, false);
  const [sonarr, prowlarr] = [state.hostConfig['8989'], state.hostConfig['9696']];
  assert.deepEqual([sonarr.authenticationRequired, sonarr.username, sonarr.password, sonarr.passwordConfirmation], ['enabled', 'stack-setup', 'shared-pw', 'shared-pw']);
  assert.deepEqual([prowlarr.authenticationRequired, prowlarr.username, prowlarr.password], ['enabled', 'me', 'hash']);
  assert.deepEqual(report.filter((r) => r.action === 'Set a password now').map((r) => r.app), ['jellyfin', 'seerr']);
  assert.doesNotMatch(JSON.stringify(report), /shared-pw|secret-pw/);

  // Without a password to set, it says so rather than leaving the door open quietly.
  const bare = fakeApps();
  const failed = await wireApps({ ...options, env: { BIND_ADDRESS: '192.168.1.5' }, fetchImpl: bare.fetchImpl });
  assert.ok(failed.some((r) => r.app === 'sonarr' && r.action === 'Sign-in for everyone' && r.status === 'failed'));
});

test('the qBittorrent bypass goes when exposed, also without a saved sign-in', async (t) => {
  for (const [BIND_ADDRESS, left] of [['127.0.0.1', true], ['0.0.0.0', false]]) {
    const { state, fetchImpl } = fakeApps();
    state.qbtPrefs.bypass_local_auth = true;
    const open = async (url, init = {}) => fetchImpl(url, { ...init, headers: { ...init.headers, Cookie: 'SID=session-cookie' } });
    const report = await wireApps({ services: ['qbittorrent'], configDir: tempConfig(t), env: { BIND_ADDRESS }, fetchImpl: open });
    assert.equal(state.qbtPrefs.bypass_local_auth, left);
    assert.equal(report.some((r) => r.action === 'Sign-in for everyone' && r.status === 'manual'), !left);
  }
});

test('a connection that stopped working is repaired, tested first, and only then', async (t) => {
  const { state, fetchImpl } = fakeApps();
  const configDir = sonarrOnly(t);
  const run = async (password) => (await wireApps({ services: ['qbittorrent', 'sonarr', 'prowlarr'], configDir, env: { QBT_USERNAME: 'admin', QBT_PASSWORD: password }, fetchImpl }));
  const torrents = (report) => report.find((r) => r.app === 'sonarr' && r.action === 'Torrent downloads');
  await run('old-pw');
  state.clients['8989'][0].id = 4;
  state.clients['8989'][0].fields.push({ name: 'priority', value: 'mine' });
  state.prowlarrApps[0].id = 9;
  assert.equal(torrents(await run('new-pw')).status, 'already', 'one that works is left alone');
  assert.equal(field(state.clients['8989'][0], 'password'), 'old-pw');

  state.works = (e) => (e.implementation === 'Sonarr' ? field(e, 'apiKey') === 'k9' : field(e, 'password') === 'new-pw');
  assert.equal(torrents(await run('wrong-pw')).status, 'failed');
  assert.equal(field(state.clients['8989'][0], 'password'), 'old-pw', 'details that do not work are not saved');
  fs.writeFileSync(path.join(configDir, 'sonarr/config.xml'), xml('k9'));
  const report = await run('new-pw');
  assert.equal(torrents(report).status, 'done');
  assert.deepEqual(['password', 'host', 'priority'].map((n) => field(state.clients['8989'][0], n)), ['new-pw', 'gluetun', 'mine']);
  assert.equal(field(state.prowlarrApps[0], 'apiKey'), 'k9', 'a new app key reaches Prowlarr');
  assert.equal(state.clients['8989'].length, 1);

  state.works = () => false;
  assert.equal(torrents(await run('')).status, 'failed');
  assert.equal(field(state.clients['8989'][0], 'password'), 'new-pw', 'a blank never replaces a password');
  state.clients['8989'] = [];
  assert.equal(torrents(await run('')).status, 'manual', 'nothing is added without a sign-in');
});

test('a changed seedbox address and folder mapping are repaired', async (t) => {
  const { state, fetchImpl } = fakeApps();
  const env = { SEEDBOX_QBT_URL: 'https://new.example.com/qbittorrent', SEEDBOX_QBT_USERNAME: 'me', SEEDBOX_QBT_PASSWORD: 'pw-1234', SEEDBOX_REMOTE_DIR: '/done' };
  state.clients['8989'] = [{ id: 1, name: 'qBittorrent', implementation: 'QBittorrent', fields: [{ name: 'host', value: 'old.example.com' }, { name: 'password', value: '********' }] }];
  state.mappings = [{ id: 2, host: 'new.example.com', remotePath: '/done/', localPath: '/old/' }];
  state.works = (e) => field(e, 'host') === 'new.example.com' && field(e, 'password') === 'pw-1234';
  await wireApps({ mode: 'seedbox', services: ['sonarr'], configDir: sonarrOnly(t), env, fetchImpl });
  assert.equal(state.clients['8989'].length, 1);
  assert.equal(field(state.clients['8989'][0], 'host'), 'new.example.com');
  assert.deepEqual(state.mappings, [{ id: 2, host: 'new.example.com', remotePath: '/done/', localPath: '/data/torrents/' }]);
});

test('a stale Recyclarr key is replaced only for our own apps', () => {
  const [old, now] = ['a'.repeat(32), 'b'.repeat(32)];
  const text = `sonarr:\n  tv:\n    base_url: http://sonarr:8989\n    api_key: ${old}\n  other:\n    base_url: http://nas:8989\n    api_key: ${old}\n`;
  const { text: out, changed } = recyclarrConfig(text, { sonarrKey: now });
  assert.equal(changed, true);
  assert.equal(out, text.replace(old, now));
  assert.equal(recyclarrConfig(out, { sonarrKey: now }).changed, false);
});

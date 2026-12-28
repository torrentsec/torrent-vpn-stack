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
  assert.equal(state.qbtPrefs.bypass_local_auth, true);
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

  const requestsBefore = state.requests.filter((r) => r.method === 'POST').length;
  const second = await wireApps(options);
  assert.ok(second.every((r) => r.status !== 'failed'), JSON.stringify(second, null, 1));
  assert.ok(second.filter((r) => r.status === 'done').length === 0, JSON.stringify(second, null, 1));
  assert.equal(state.clients['8989'].length, 2);
  assert.equal(state.prowlarrApps.length, 2);
  assert.ok(state.requests.filter((r) => r.method === 'POST').length <= requestsBefore + 1); // login only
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

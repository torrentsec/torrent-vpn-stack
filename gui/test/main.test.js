'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBackend, dockerRows } = require('../src/main/backend');
const { isAllowedExternal } = require('../src/main/links');
const { translateError } = require('../src/core/errors');
const { PROVIDERS, getProvider } = require('../src/core/providers');
const {
  describeVpn, incomingWords, portAdvice, portExpiry, providersForWindow, vpnProblems,
} = require('../src/main/vpn');
const { assessProtection } = require('../src/main/protection');
const { createSettings } = require('../src/main/settings');
const { VALIDATORS } = require('../src/main/validate');
const { SERVICES, serviceUrl } = require('../src/core/config');
const { parseEnv } = require('../src/core/env');
const { REPO_ROOT, sampleKey, tempDir } = require('./helpers');

const source = (name) => fs.readFileSync(path.join(__dirname, '../src/main', name), 'utf8');
const PASSWORD = 'TempPass99';
const READY = {
  installed: true, version: '29.0.0', composeVersion: '2.40.0', composeOk: true, running: true, error: null,
};

const vpnOf = (provider, fields = {}, more = {}) => ({ provider, fields, portType: null, noPortAccepted: false, ...more });
const NOW = new Date(2027, 0, 1, 12);
const wireguard = () => ({ wireguardPrivateKey: sampleKey(), wireguardAddresses: '10.64.0.2/32' });
/** Complete details for each provider. */
const DETAILS = {
  protonvpn: () => vpnOf('protonvpn', { wireguardPrivateKey: sampleKey() }),
  mullvad: () => vpnOf('mullvad', wireguard(), { noPortAccepted: true }),
  ivpn: () => vpnOf('ivpn', wireguard(), { noPortAccepted: true }),
  airvpn: () => vpnOf('airvpn', { ...wireguard(), wireguardPresharedKey: sampleKey(), forwardedPort: '51820' }),
  pia: () => vpnOf('pia', { openvpnUser: 'p1234567', openvpnPassword: ' pia secret 1' }),
  windscribe: () => vpnOf('windscribe', { ...wireguard(), forwardedPort: '40123', forwardedPortExpires: '2027-01-07' }, { portType: 'ephemeral' }),
};

/** Docker stand-in that records commands and tracks what is running. */
function fakeDocker({ fail = {}, hang = [] } = {}) {
  const calls = [];
  const on = new Set();
  return {
    calls,
    fail,
    commands: () => calls.map((c) => c.join(' ')),
    checkDocker: async () => READY,
    async compose(dir, args, { onLine, signal } = {}) {
      calls.push(args);
      if (hang.includes(args[0])) {
        await new Promise((resolve, reject) => { signal.addEventListener('abort', () => reject(new Error('The operation was aborted'))); });
      }
      if (fail[args[0]]) return { ok: false, code: 1, stdout: '', stderr: fail[args[0]] };
      const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
      const auto = env.VPN_PORT_FORWARDING === 'on';
      const all = ['gluetun', 'qbittorrent', ...env.COMPOSE_PROFILES.split(',').filter(Boolean)];
      const named = args.slice(1).filter((a) => !a.startsWith('-') && a !== 'json');
      let stdout = '';
      if (args[0] === 'up') (named.length ? named : all).forEach((id) => on.add(id));
      if (args[0] === 'down') (named.length ? named : [...on]).forEach((id) => on.delete(id));
      if (args[0] === 'pull') all.forEach((id) => onLine?.(` ${id} Pulled `, 'stderr'));
      if (args[0] === 'ps') stdout = JSON.stringify([...on].map((Service) => ({ Service, State: 'running', Health: Service === 'gluetun' ? 'healthy' : '' })));
      if (args[0] === 'logs' && args.includes('gluetun')) stdout = `${auto ? '[port forwarding] port forwarded is 51234' : ''}\nWIREGUARD_PRIVATE_KEY=${env.WIREGUARD_PRIVATE_KEY}\nkey ${env.WIREGUARD_PRIVATE_KEY} seen\n`;
      if (args[0] === 'logs' && args.includes('qbittorrent')) stdout = `A temporary password is provided for this session: ${PASSWORD}\n`;
      return { ok: true, code: 0, stdout, stderr: '' };
    },
  };
}

function setUp(t, options = {}) {
  const homedir = tempDir(t);
  const events = [];
  const opened = [];
  const asked = [];
  const docker = options.docker ?? fakeDocker(options);
  const backend = createBackend({
    templateDir: REPO_ROOT,
    settings: createSettings(path.join(homedir, 'app/settings.json')),
    docker,
    homedir,
    emit: (channel, data) => events.push([channel, data]),
    portFree: async () => true,
    fetchImpl: async () => ({ status: options.pageStatus ?? 200 }),
    sleepImpl: async () => {},
    verifyAttempts: 1,
    demoDelayMs: 0,
    ui: { openUrl: async (url) => opened.push(url), copyText: async () => {}, pickFolder: async () => options.picked ?? null, openDocker: async () => false, confirm: async (q) => { asked.push(q); return options.confirm ?? true; } },
    sshScan: async () => '',
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    ...options.backend,
  });
  const key = sampleKey();
  const installDir = path.join(homedir, 'stack-setup');
  const choices = (more = {}) => ({
    vpn: vpnOf('protonvpn', { wireguardPrivateKey: key, serverCountries: 'Netherlands, Sweden' }), services: ['sonarr', 'radarr'], installDir, dataDir: path.join(installDir, 'data'), qbtPort: 8080, allowNetwork: false, ...more,
  });
  const env = () => parseEnv(fs.readFileSync(path.join(installDir, '.env'), 'utf8'));
  return { homedir, events, opened, asked, docker, backend, key, installDir, choices, env, call: backend.call };
}

const ok = (result) => {
  assert.ok(result.ok, JSON.stringify(result.error));
  return result.data;
};

test('only known https sites open in the browser', () => {
  for (const url of ['https://account.proton.me/u/0/vpn/WireGuard', 'https://docs.docker.com/engine/install/', 'https://www.docker.com/', 'https://github.com/torrentsec/x', 'https://github.com/torrentsec']) assert.ok(isAllowedExternal(url), url);
  for (const url of ['http://account.proton.me/', 'https://evil.example/', 'https://account.proton.me.evil.example/', 'https://a@account.proton.me/', 'https://account.proton.me:8443/', 'https://github.com/other', 'https://github.com/torrentsecx', 'https://github.com/torrentsec/../other', 'file:///etc/passwd', 'javascript:alert(1)', '', null]) assert.equal(isAllowedExternal(url), false, String(url));
});

test('the window is locked down and preload matches the handlers', () => {
  const main = source('main.js');
  for (const setting of ['contextIsolation: true', 'nodeIntegration: false', 'sandbox: true', 'requestSingleInstanceLock', 'setWindowOpenHandler', 'will-navigate']) assert.ok(main.includes(setting), setting);
  const preload = source('preload.js');
  const methods = [.../const METHODS = \[([\s\S]*?)\]/.exec(preload)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(methods.sort(), Object.keys(VALIDATORS).sort());
  assert.deepEqual([...preload.matchAll(/require\('([^']+)'\)/g)].map((m) => m[1]), ['electron']);
});

test('requests with the wrong shape are refused', async (t) => {
  const { call, choices, docker, backend } = setUp(t);
  const bad = [
    ['nope'], ['constructor'], ['getState', {}], ['setDemo', { on: 'yes' }], ['install', null], ['install', []],
    ['install', { ...choices(), extra: 1 }], ['install', choices({ services: ['sonarr; rm -rf /'] })], ['install', choices({ services: 'sonarr' })],
    ['install', choices({ installDir: 'relative' })], ['install', choices({ qbtPort: '8080' })], ['install', choices({ qbtPort: 80 })], ['install', choices({ qbtPort: 8000 })],
    ['install', choices({ vpn: vpnOf('protonvpn', { serverCountries: 'A\nB=1' }) })], ['install', choices({ vpn: vpnOf('protonvpn', { serverCities: '$(x)' }) })],
    ['install', choices({ vpn: null })], ['install', choices({ vpn: vpnOf('nordvpn') })], ['install', choices({ vpn: vpnOf('constructor') })], ['install', choices({ vpn: vpnOf(['pia']) })],
    ['install', choices({ vpn: vpnOf('protonvpn', { openvpnPassword: 'x' }) })], ['install', choices({ vpn: vpnOf('pia', { VPN_TYPE: 'x' }) })],
    ['changeProvider', { vpn: vpnOf('windscribe') }], ['changePort', { vpn: vpnOf('windscribe', {}, { portType: 'free' }) }], ['checkVpn', { vpn: vpnOf('pia'), mode: 'all', qbtPort: 8080 }],
    ['serviceAction', { action: 'exec', service: 'all' }], ['serviceAction', { action: 'stop', service: '--volumes' }],
    ['getLogs', { service: '../x' }], ['openApp', { service: 'gluetun' }], ['openApp', { service: 'http://x' }],
    ['uninstall', { keepData: false, confirm: 'uninstall-confirmed' }], ['copyText', { text: 5 }],
  ];
  for (const [name, request] of bad) {
    const result = await call(name, request);
    assert.equal(result.ok, false, `${name} ${JSON.stringify(request)}`);
    for (const field of ['title', 'whatHappened', 'why', 'fixLabel']) assert.ok(result.error[field], field);
  }
  assert.equal(docker.calls.length, 0);
  assert.equal(backend.isBusy(), false);
});

test('connect my apps accepts the exact renderer payload with remember ticked', () => {
  // Regression: renderer sends rememberSeedboxQbtPassword; the validator
  // allowlist omitted it, so every Connect submit failed "Unexpected request".
  assert.deepEqual(
    VALIDATORS.wireApps({ seedboxQbtPassword: 'secret', rememberSeedboxQbtPassword: true }),
    { seedboxQbtPassword: 'secret', rememberSeedboxQbtPassword: true, seedboxHttpUsername: '', seedboxHttpPassword: '', seedboxTorrentCleanup: null },
  );
  assert.deepEqual(
    VALIDATORS.wireApps({ seedboxQbtPassword: '', rememberSeedboxQbtPassword: false, seedboxHttpUsername: ' files ', seedboxHttpPassword: ' pw ' }),
    { seedboxQbtPassword: '', rememberSeedboxQbtPassword: false, seedboxHttpUsername: 'files', seedboxHttpPassword: ' pw ', seedboxTorrentCleanup: null },
  );
  assert.throws(() => VALIDATORS.wireApps({ seedboxHttpPassword: 'a\nB=1' }));
  assert.throws(() => VALIDATORS.wireApps({ seedboxQbtPassword: 'x', rememberSeedboxQbtPassword: 'yes' }));
});

test('install writes settings, starts the apps and reports each stage', async (t) => {
  const s = setUp(t);
  const data = ok(await s.call('install', s.choices()));
  assert.equal(data.protection.confirmed, true);
  assert.equal(data.temporaryPassword, PASSWORD);
  assert.equal(data.isDemo, false);
  assert.equal(s.env().SERVER_COUNTRIES, 'Netherlands,Sweden');
  assert.equal(s.env().DATA_DIR, './data');
  assert.deepEqual(s.docker.commands().slice(0, 2), ['pull', 'up -d --remove-orphans']);
  const progress = s.events.filter(([c]) => c === 'install:progress').map(([, e]) => e);
  assert.deepEqual(progress.filter((e) => e.status === 'done').map((e) => e.stage), ['check', 'files', 'folders', 'download', 'start', 'verify', 'connect']);
  assert.ok(progress.some((e) => e.stage === 'download' && e.percent === 100));
  assert.ok(!JSON.stringify(s.events).includes(s.key));

  const saved = JSON.parse(fs.readFileSync(path.join(s.homedir, 'app/settings.json'), 'utf8'));
  assert.deepEqual(saved, { installDir: s.installDir, provider: 'protonvpn' });
  const state = ok(await s.call('getState'));
  assert.equal(state.install.installDir, s.installDir);
  assert.ok(!JSON.stringify(state).includes(s.key) && !JSON.stringify(state).includes(PASSWORD));
});

test('protection is only claimed when the downloads page also opens', async (t) => {
  const s = setUp(t, { pageStatus: 502 });
  const { verification, protection } = ok(await s.call('install', s.choices()));
  assert.equal(verification.verdict, 'protected');
  assert.equal(protection.confirmed, false);
  assert.match(protection.headline, /could not be confirmed yet/);
  assert.equal(protection.nextSteps.length, 1);
  assert.equal(assessProtection({ verdict: 'protected', checks: [{ id: 'qbittorrent-web', ok: true }] }, { demo: true }).confirmed, false);
});

test('a failed start is explained, hides secrets and can be retried', async (t) => {
  const s = setUp(t);
  s.docker.fail.up = `dependency failed to start: container gluetun is unhealthy ${s.key}`;
  const result = await s.call('install', s.choices());
  assert.equal(result.error.title, 'The VPN is not connecting');
  assert.equal(result.error.fixAction, 'open-vpn-settings');
  assert.match(result.error.technical, /unhealthy \[hidden\]/);
  assert.ok(!JSON.stringify([result, s.events]).includes(s.key));
  const last = s.events.filter(([c]) => c === 'install:progress').at(-1)[1];
  assert.deepEqual([last.stage, last.status], ['start', 'failed']);
  delete s.docker.fail.up;
  ok(await s.call('install', s.choices()));
});

test('install can be cancelled while downloading or starting, and runs one at a time', async (t) => {
  for (const step of ['pull', 'up']) {
    const s = setUp(t, { hang: [step] });
    assert.equal(ok(await s.call('cancelInstall')).cancelled, false);
    const pending = s.call('install', s.choices());
    const deadline = Date.now() + 5000;
    while (!s.docker.calls.length || s.docker.calls.at(-1)[0] !== step) {
      assert.ok(Date.now() < deadline, `never reached ${step}`);
      await new Promise((r) => { setImmediate(r); });
    }
    assert.equal((await s.call('update', { allowIncompleteBackup: false })).error.id, 'busy');
    assert.equal(ok(await s.call('cancelInstall')).cancelled, true);
    assert.equal((await pending).error.id, 'cancelled');
    assert.equal(s.docker.commands().includes('down'), step === 'up', 'a cancelled start leaves nothing running');
    assert.equal(s.backend.isBusy(), false);
  }
});

test('install protects folders that hold other files', async (t) => {
  const s = setUp(t);
  fs.mkdirSync(path.join(s.installDir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(s.installDir, 'data/photo.jpg'), 'x');
  const result = await s.call('install', s.choices());
  assert.equal(result.error.id, 'folder-not-empty');
  assert.equal(result.error.field, 'installDir');
  assert.ok(!fs.existsSync(path.join(s.installDir, '.env')));
  const elsewhere = path.join(s.homedir, 'new');
  assert.equal((await s.call('install', s.choices({ installDir: elsewhere, dataDir: elsewhere }))).error.field, 'dataDir');

  const picking = setUp(t, { picked: s.installDir });
  assert.equal(ok(await picking.call('pickFolder', { kind: 'install', current: s.homedir })).path, path.join(s.installDir, 'stack-setup'));
});

test('separate download folders are optional and checked like the data folder', async (t) => {
  const s = setUp(t);
  const media = path.join(s.homedir, 'media');
  const drive = path.join(s.homedir, 'drive');
  assert.equal((await s.call('install', s.choices({ moviesDataDir: path.join(s.installDir, 'config', 'x') }))).error.field, 'moviesDataDir');
  assert.equal((await s.call('install', s.choices({ tvDataDir: 'relative' }))).error.field, 'tvDataDir');
  // Choosing the data folder again is the same as leaving it blank.
  ok(await s.call('install', s.choices({ dataDir: media, moviesDataDir: drive, tvDataDir: media })));
  assert.equal(s.env().MOVIES_DATA_DIR, drive);
  assert.equal(s.env().TV_DATA_DIR, '');
  assert.ok(fs.existsSync(path.join(drive, 'torrents', 'movies')));
  const picking = setUp(t, { picked: drive });
  assert.equal(ok(await picking.call('pickFolder', { kind: 'movies', current: picking.homedir })).path, drive);
});

test('a busy port is explained before anything is written', async (t) => {
  const s = setUp(t, { backend: { portFree: async (port) => port !== 8989 } });
  const { error } = await s.call('install', s.choices());
  assert.match(error.whatHappened, /8989.*TV shows/);
  assert.equal(error.fixAction, 'change-services');
  assert.ok(!fs.existsSync(s.installDir));
});

test('dashboard, single-app actions and logs', async (t) => {
  const s = setUp(t);
  assert.equal((await s.call('getDashboard')).error.id, 'not-installed');
  ok(await s.call('install', s.choices()));
  const data = ok(await s.call('getDashboard'));
  assert.equal(data.health.verdict, 'running');
  assert.equal(data.services.find((x) => x.id === 'sonarr').hasPage, true);
  assert.equal(data.services.find((x) => x.id === 'gluetun').hasPage, false);

  s.docker.calls.length = 0;
  for (const [action, service] of [['stop', 'sonarr'], ['start', 'sonarr'], ['stop', 'gluetun'], ['restart', 'all'], ['stop', 'all'], ['start', 'all']]) ok(await s.call('serviceAction', { action, service }));
  assert.deepEqual(s.docker.commands(), ['down sonarr', 'up -d --remove-orphans sonarr', 'down gluetun qbittorrent', 'restart', 'down', 'up -d --remove-orphans']);
  assert.equal((await s.call('serviceAction', { action: 'start', service: 'jellyfin' })).ok, false);

  for (const service of ['gluetun', 'qbittorrent']) {
    const log = JSON.stringify(ok(await s.call('getLogs', { service })));
    assert.match(log, /\[hidden\]/);
    assert.ok(!log.includes(s.key) && !log.includes(PASSWORD));
  }
  ok(await s.call('openApp', { service: 'qbittorrent' }));
  assert.deepEqual(s.opened, ['http://127.0.0.1:8080']);

  s.docker.fail.ps = 'Cannot connect to the Docker daemon';
  assert.equal((await s.call('getDashboard')).error.id, 'docker-not-running');
});

test('later changes keep the key and run in a safe order', async (t) => {
  const s = setUp(t);
  ok(await s.call('install', s.choices()));
  s.docker.calls.length = 0;
  ok(await s.call('changeServices', { services: ['radarr', 'jellyfin'] }));
  assert.deepEqual(s.docker.commands().slice(0, 3), ['down sonarr', 'pull', 'up -d --remove-orphans']);
  assert.equal(s.env().COMPOSE_PROFILES, 'radarr,jellyfin');

  s.docker.calls.length = 0;
  ok(await s.call('changeVpn', { vpn: vpnOf('protonvpn', { wireguardPrivateKey: '', serverCountries: 'Iceland' }) }));
  assert.equal(s.docker.commands()[0], 'up -d --remove-orphans --force-recreate gluetun qbittorrent');
  assert.equal(s.env().WIREGUARD_PRIVATE_KEY, s.key);
  assert.equal(s.env().SERVER_COUNTRIES, 'Iceland');
  assert.equal(s.env().COMPOSE_PROFILES, 'radarr,jellyfin');
  assert.equal((await s.call('changeVpn', { vpn: vpnOf('protonvpn', { wireguardPrivateKey: 'bad' }) })).ok, false);

  ok(await s.call('changeLogin', { username: 'admin', password: 'my password 1' }));
  assert.equal(s.env().QBT_PASSWORD, 'my password 1');
  assert.ok(!JSON.stringify(s.events).includes('my password 1'));

  s.docker.calls.length = 0;
  const { backupPath } = ok(await s.call('update', { allowIncompleteBackup: false }));
  assert.ok(fs.existsSync(path.join(backupPath, '.env')));
  assert.deepEqual(s.docker.commands().slice(0, 2), ['pull', 'up -d --remove-orphans']);
});

test('uninstall stops the apps first and deletes nothing if that fails', async (t) => {
  const s = setUp(t);
  const request = (keepData) => ({ keepData });
  ok(await s.call('install', s.choices()));
  s.docker.fail.down = 'Cannot connect to the Docker daemon';
  assert.equal((await s.call('uninstall', request(false))).ok, false);
  assert.ok(fs.existsSync(path.join(s.installDir, 'config')) && fs.existsSync(path.join(s.installDir, 'compose.yaml')));

  delete s.docker.fail.down;
  s.docker.calls.length = 0;
  ok(await s.call('uninstall', request(true)));
  assert.deepEqual(s.docker.commands(), ['down --remove-orphans']);
  assert.ok(fs.existsSync(path.join(s.installDir, 'data')) && !fs.existsSync(path.join(s.installDir, 'compose.yaml')));
  assert.equal(ok(await s.call('getState')).install, null);

  ok(await s.call('install', s.choices()));
  s.docker.calls.length = 0;
  ok(await s.call('uninstall', request(false)));
  assert.deepEqual(s.docker.commands(), ['down --remove-orphans --volumes']);
  assert.ok(!fs.existsSync(path.join(s.installDir, 'data')));
});

test('computer check blocks until Docker is ready', () => {
  const status = (docker) => dockerRows({ ...READY, ...docker }).map((r) => r.status);
  assert.deepEqual(status({}), ['ok', 'ok', 'ok']);
  assert.deepEqual(status({ installed: false, running: false, composeOk: false, error: 'docker: command not found' }), ['problem', 'waiting', 'waiting']);
  assert.deepEqual(status({ running: false, error: 'Cannot connect to the Docker daemon' }), ['ok', 'problem', 'ok']);
  const [, , old] = dockerRows({ ...READY, composeOk: false, composeVersion: '2.1.0', error: 'Docker Compose version 2.1.0 is too old' });
  assert.equal(old.fix.fixAction, 'update-docker');
});

test('demo mode touches neither Docker nor the disk', async (t) => {
  const s = setUp(t, { backend: { forcedDemo: true, settings: createSettings(null) } });
  const requests = [
    ['getState'], ['checkComputer', { services: [], qbtPort: 8080, dataDir: s.homedir }], ['checkVpn', { vpn: vpnOf('pia'), mode: 'new', qbtPort: 8080 }],
    ['install', s.choices({ vpn: vpnOf('airvpn') })], ['getDashboard'], ['serviceAction', { action: 'stop', service: 'sonarr' }], ['getDashboard'],
    ['update', { allowIncompleteBackup: false }], ['changeServices', { services: ['jellyfin'] }],
    ['changeVpn', { vpn: vpnOf('airvpn') }], ['changePort', { vpn: vpnOf('airvpn', { forwardedPort: '40000' }) }],
    ['changeProvider', { vpn: vpnOf('mullvad', {}, { noPortAccepted: true }) }], ['getDashboard'], ['changeLogin', { username: 'a', password: 'b' }],
    ['getTemporaryPassword'], ['getLogs', { service: 'gluetun' }], ['openApp', { service: 'jellyfin' }], ['openDocker'], ['getCleanup'], ['backup'],
    ['cancelInstall'], ['uninstall', { keepData: false }], ['setDemo', { on: false }], ['getState'],
  ];
  for (const [name, request] of requests) {
    const result = await s.call(name, request);
    assert.equal(ok(result).isDemo, true, name);
    assert.ok(!result.data.protection?.confirmed, name);
    if (name === 'getDashboard') assert.match(result.data.health.headline, /^Demo: /);
  }
  assert.equal(s.docker.calls.length, 0);
  assert.deepEqual(s.opened, []);
  assert.deepEqual(fs.readdirSync(s.homedir), []);
});

test('the clean-up list protects the folders in use', async (t) => {
  let asked;
  const s = setUp(t, {
    backend: {
      findCleanup: async (options) => {
        asked = options;
        return { supported: true, label: 'Stack Setup 1.0.3', remove: [], move: [], left: [] };
      },
    },
  });
  assert.match(ok(await s.call('getCleanup')).lines[0], /^Nothing to clean up/);
  assert.ok(asked.protectedDirs.includes(s.installDir), 'the usual folder counts before anything is set up');
  const dataDir = path.join(s.homedir, 'media');
  ok(await s.call('install', s.choices({ dataDir })));
  assert.match(ok(await s.call('getCleanup')).kept, /\.env/);
  for (const dir of [s.installDir, path.join(s.installDir, 'config'), dataDir]) assert.ok(asked.protectedDirs.includes(dir), dir);
});

test('settings survive damage and never hold anything else', (t) => {
  const file = path.join(tempDir(t), 'settings.json');
  fs.writeFileSync(file, '{broken');
  const settings = createSettings(file);
  assert.deepEqual(settings.get(), { installDir: null, provider: null });
  settings.update({ installDir: os.tmpdir(), key: 'secret', demo: true, provider: 'nordvpn' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { installDir: os.tmpdir(), provider: null });
});

test('every provider can be installed, and only claims what was checked', async (t) => {
  const expected = {
    protonvpn: ['confirmed', /ProtonVPN opened a port/], pia: ['confirmed', /Private Internet Access opened a port/],
    airvpn: ['confirmed', /has not been tested/], windscribe: ['confirmed', /has not been tested/],
    mullvad: ['limited', /does not offer incoming connections/], ivpn: ['limited', /does not offer incoming connections/],
  };
  for (const { id, gluetunName, credentialFields, pfType } of PROVIDERS) {
    const s = setUp(t, { backend: { clock: () => NOW } });
    const vpn = DETAILS[id]();
    const data = ok(await s.call('install', s.choices({ vpn })));
    const [state, words] = expected[id];
    assert.equal(data.protection[state], true, id);
    assert.equal(data.protection.confirmed && data.protection.limited, false, id);
    assert.match(data.protection.detail, words, id);
    if (pfType !== 'auto') assert.doesNotMatch(data.protection.detail, /opened a port/, id);
    assert.equal(s.env().VPN_PROVIDER, gluetunName);
    for (const f of credentialFields) assert.equal(s.env()[f.envKey], vpn.fields[f.choice] ?? '', `${id} ${f.envKey}`);
    const dashboard = ok(await s.call('getDashboard'));
    assert.deepEqual([dashboard.vpn.id, dashboard.vpn.connected], [id, true]);
    const shown = JSON.stringify([data, dashboard, ok(await s.call('getState')), s.events]) + fs.readFileSync(path.join(s.homedir, 'app/settings.json'), 'utf8');
    for (const f of credentialFields.filter((x) => x.secret && vpn.fields[x.choice])) assert.ok(!shown.includes(vpn.fields[f.choice]), `${id} leaks ${f.choice}`);
    assert.equal(JSON.parse(fs.readFileSync(path.join(s.homedir, 'app/settings.json'), 'utf8')).provider, id);
  }
});

test('providers without incoming connections need an acknowledgement', async (t) => {
  for (const id of ['mullvad', 'ivpn']) {
    const vpn = { ...DETAILS[id](), noPortAccepted: false };
    assert.deepEqual(vpnProblems(vpn).map((p) => p.field), ['noPortAccepted']);
    assert.deepEqual(vpnProblems({ ...vpn, noPortAccepted: true }), []);
    const s = setUp(t);
    assert.equal((await s.call('install', s.choices({ vpn }))).error.field, 'noPortAccepted');
    assert.ok(!fs.existsSync(s.installDir));
  }
  const demo = setUp(t, { backend: { forcedDemo: true, settings: createSettings(null) } });
  assert.equal((await demo.call('install', demo.choices({ vpn: vpnOf('mullvad') }))).error.field, 'noPortAccepted');
});

test('VPN details are checked per provider, in the words of each label', () => {
  const problems = (vpn, options) => vpnProblems(vpn, { now: NOW, qbtPort: 8080, ...options });
  for (const { id, credentialFields } of PROVIDERS) {
    assert.deepEqual(problems(DETAILS[id]()), [], id);
    const blank = problems(vpnOf(id, {}, { portType: 'later', noPortAccepted: true }));
    assert.deepEqual(blank.map((p) => p.field), credentialFields.filter((f) => f.required).map((f) => f.choice), id);
    for (const { field, message } of blank) assert.ok(message.startsWith(`${credentialFields.find((f) => f.choice === field).label}: `), message);
    assert.deepEqual(problems(vpnOf(id, {}, { portType: 'later' }), { mode: 'edit' }), [], `${id}: blank keeps everything`);
  }
  const windscribe = (fields, portType) => problems(vpnOf('windscribe', { ...wireguard(), ...fields }, { portType })).map((p) => p.field);
  assert.deepEqual(windscribe({}, 'later'), []);
  assert.deepEqual(windscribe({}, 'ephemeral'), ['forwardedPort', 'forwardedPortExpires']);
  assert.deepEqual(windscribe({ forwardedPort: '40000' }, 'static'), []);
  assert.deepEqual(windscribe({ forwardedPort: '40000', forwardedPortExpires: '2026-12-31' }, 'ephemeral'), ['forwardedPortExpires']);
  for (const port of ['8080', '8000', '80', 'x']) assert.deepEqual(windscribe({ forwardedPort: port }, 'static'), ['forwardedPort'], port);
  assert.deepEqual(problems(vpnOf('airvpn', { wireguardPrivateKey: sampleKey() }), { mode: 'edit' }).map((p) => p.field), ['wireguardPresharedKey', 'wireguardAddresses']);
  assert.deepEqual(problems({ ...DETAILS.pia(), fields: { ...DETAILS.pia().fields, serverRegions: '$(x)' } }).map((p) => p.field), ['serverRegions']);
});

test('switching provider backs up first and refusals change nothing', async (t) => {
  const s = setUp(t, { backend: { clock: () => NOW } });
  ok(await s.call('install', s.choices()));
  const before = fs.readFileSync(path.join(s.installDir, '.env'), 'utf8');
  const backups = path.join(s.installDir, 'backups');
  const unchanged = () => {
    assert.equal(fs.readFileSync(path.join(s.installDir, '.env'), 'utf8'), before);
    assert.equal(fs.existsSync(backups), false);
    assert.deepEqual(s.docker.calls, []);
  };
  s.docker.calls.length = 0;
  const airvpn = DETAILS.airvpn();
  assert.equal((await s.call('changeProvider', { vpn: { ...airvpn, fields: { ...airvpn.fields, forwardedPort: '8080' } } })).error.field, 'forwardedPort');
  unchanged();
  assert.equal((await s.call('changePort', { vpn: airvpn })).ok, false, 'not the provider in use');
  unchanged();
  const { checkDocker } = s.docker;
  s.docker.checkDocker = async () => ({ ...READY, running: false, error: 'Cannot connect to the Docker daemon' });
  assert.equal((await s.call('changeProvider', { vpn: airvpn })).error.id, 'docker-not-running');
  unchanged();
  s.docker.checkDocker = checkDocker;

  const data = ok(await s.call('changeProvider', { vpn: airvpn }));
  assert.equal(path.dirname(data.backupPath), backups);
  assert.equal(fs.readFileSync(data.backupPath, 'utf8'), before);
  if (process.platform !== 'win32') assert.equal(fs.statSync(data.backupPath).mode & 0o777, 0o600);
  assert.equal(s.docker.commands()[0], 'up -d --remove-orphans --force-recreate gluetun qbittorrent');
  assert.deepEqual([s.env().VPN_PROVIDER, s.env().SERVER_COUNTRIES, s.env().FORWARDED_PORT], ['airvpn', '', '51820']);
  assert.equal(s.env().COMPOSE_PROFILES, 'sonarr,radarr');
  assert.match(data.portAdvice.text, /51820/);

  // A second switch in the same second must not replace the first copy.
  s.docker.fail.up = 'dependency failed to start: container gluetun is unhealthy';
  assert.equal((await s.call('changeProvider', { vpn: DETAILS.pia() })).ok, false);
  assert.equal(fs.readdirSync(backups).length, 2);
  assert.equal(s.env().WIREGUARD_PRIVATE_KEY, '');
  assert.equal(ok(await s.call('getState')).install.settings.provider, 'pia');
});

test('a forwarded port can be replaced without touching the sign-in', async (t) => {
  let now = NOW;
  const s = setUp(t, { backend: { clock: () => now } });
  const vpn = DETAILS.windscribe();
  ok(await s.call('install', s.choices({ vpn })));
  assert.equal(ok(await s.call('getDashboard')).vpn.alert, null);
  now = new Date(2027, 0, 9);
  const late = ok(await s.call('getDashboard'));
  assert.equal(late.vpn.port.status, 'expired');
  assert.equal(late.protection.confirmed, false);
  assert.match(late.protection.headline, /port needs attention/);
  const port = (fields, portType) => ({ vpn: vpnOf('windscribe', fields, { portType }) });
  assert.equal((await s.call('changePort', port({ forwardedPort: '41000', forwardedPortExpires: '2027-01-08' }, 'ephemeral'))).ok, false);
  ok(await s.call('changePort', port({ forwardedPort: '41000', forwardedPortExpires: '2027-01-15' }, 'ephemeral')));
  assert.deepEqual([s.env().FORWARDED_PORT, s.env().FORWARDED_PORT_EXPIRES, s.env().WIREGUARD_PRIVATE_KEY], ['41000', '2027-01-15', vpn.fields.wireguardPrivateKey]);
  assert.equal(ok(await s.call('getDashboard')).protection.confirmed, true);
  ok(await s.call('changePort', port({ forwardedPort: '42000' }, 'static')));
  assert.equal(s.env().FORWARDED_PORT_EXPIRES, '');
});

test('the days left on a port and its warning', () => {
  const state = (date) => portExpiry(date, NOW);
  assert.deepEqual(['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'].map((d) => [state(d).state, state(d).daysLeft]), [['expired', -1], ['soon', 0], ['soon', 1], ['soon', 2], ['ok', 3]]);
  assert.match(state('2027-01-02').text, /^1 day left/);
  assert.equal(state(''), null);
  const view = (provider, settings) => describeVpn({ settings: { provider, qbtPort: 8080, ...settings }, now: NOW });
  assert.match(view('windscribe', { forwardedPort: '40000', forwardedPortExpires: '2027-01-03' }).alert.title, /soon/);
  assert.match(view('windscribe', { forwardedPort: '40000', forwardedPortExpires: '2026-12-30' }).alert.title, /run out/);
  assert.equal(view('windscribe', { forwardedPort: '40000' }).port.status, 'entered');
  assert.equal(view('airvpn', {}).port.status, 'limited');
  assert.equal(view('mullvad', {}).canUpdatePort, false);
  assert.equal(view(null, {}).name, 'Unknown VPN provider');
  assert.equal(portAdvice(getProvider('airvpn'), '51820').task, true);
  assert.equal(portAdvice(getProvider('pia'), '').task, false);
  assert.match(portAdvice(getProvider('ivpn'), '').text, /no port to set/);
  assert.match(incomingWords(vpnOf('windscribe', {}, { portType: 'later' })), /No port yet/);
});

test('settings kept from an earlier setup are recognised for each kind of sign-in', async (t) => {
  for (const id of ['pia', 'mullvad']) {
    const s = setUp(t);
    ok(await s.call('install', s.choices({ vpn: DETAILS[id]() })));
    ok(await s.call('uninstall', { keepData: true }));
    assert.equal(ok(await s.call('getState')).lastProvider, id);
    ok(await s.call('install', s.choices({ vpn: DETAILS[id]() })));
  }
});

test('errors and logs give advice for the provider in use', async (t) => {
  const s = setUp(t);
  ok(await s.call('install', s.choices({ vpn: DETAILS.pia() })));
  s.docker.fail.up = 'port forwarding failed: timed out';
  const { error } = await s.call('changeVpn', { vpn: vpnOf('pia') });
  assert.match(error.whatHappened, /^Private Internet Access did not open a port/);
  assert.equal(translateError('forwarded port expired').fixAction, 'update-forwarded-port');
  const compose = s.docker.compose;
  s.docker.compose = async (dir, args, options) => (args[0] === 'logs' ? { ok: true, code: 0, stdout: 'gluetun | AUTH_FAILED\nno forwarded port', stderr: '' } : compose(dir, args, options));
  const { problems } = ok(await s.call('getLogs', { service: 'gluetun' }));
  assert.deepEqual(problems.map((p) => p.id), ['vpn-credentials', 'no-forwarded-port']);
  assert.match(problems[1].whatHappened, /Private Internet Access/);
});

test('every catalogue link opens, and the window gets providers best first', () => {
  const { list } = providersForWindow();
  assert.deepEqual(list.map((p) => p.torrentingFit), [1, 2, 3, 4, 5, 6]);
  for (const step of list.flatMap((p) => p.setupSteps).filter((x) => x.url)) {
    assert.ok(isAllowedExternal(step.url), step.url);
    assert.ok(step.linkLabel, step.url);
  }
  for (const url of ['http://mullvad.net/', 'https://mullvad.net.evil.example/', 'https://evil.windscribe.com/']) assert.equal(isAllowedExternal(url), false, url);
});

test('the demo shows a provider other than ProtonVPN and follows the choice', async (t) => {
  const s = setUp(t, { backend: { forcedDemo: true, settings: createSettings(null) } });
  const first = ok(await s.call('getDashboard'));
  assert.deepEqual([first.vpn.id, first.vpn.pfType, first.isDemo], ['airvpn', 'static', true]);
  const checked = ok(await s.call('checkVpn', { vpn: vpnOf('airvpn'), mode: 'new', qbtPort: 8080 }));
  assert.deepEqual(checked.problems, []);
  assert.match(checked.incoming, /^Sample: /);
  ok(await s.call('changeProvider', { vpn: vpnOf('windscribe', {}, { portType: 'ephemeral' }) }));
  const next = ok(await s.call('getDashboard'));
  assert.equal(next.vpn.id, 'windscribe');
  assert.equal(next.protection.confirmed, false);
});

test('Plex can be added, opened, restarted and read like other apps', async (t) => {
  const s = setUp(t);
  ok(await s.call('install', s.choices({ services: ['plex'] })));
  assert.equal(s.env().COMPOSE_PROFILES, 'plex');
  assert.ok(fs.existsSync(path.join(s.installDir, 'config/plex')));
  const row = ok(await s.call('getDashboard')).services.find((x) => x.id === 'plex');
  assert.deepEqual([row.state, row.hasPage, row.appName], ['running', true, 'Plex']);
  s.docker.calls.length = 0;
  ok(await s.call('serviceAction', { action: 'restart', service: 'plex' }));
  assert.deepEqual(s.docker.commands(), ['restart plex']);
  assert.equal(ok(await s.call('getLogs', { service: 'plex' })).service, 'plex');
  ok(await s.call('openApp', { service: 'plex' }));
  assert.deepEqual(s.opened, ['http://127.0.0.1:32400/web']);
});

test('the desktop part may open every app page and no other address', () => {
  const pattern = new RegExp(/openUrl\(url\) \{\s*if \(!\/(.+)\/\.test\(url\)\)/.exec(source('main.js'))[1]);
  for (const { id, port } of SERVICES) if (port) assert.match(serviceUrl(id), pattern, id);
  for (const url of ['http://127.0.0.1:32400/web/../x', 'http://127.0.0.1:32400/other', 'http://example.com:32400/web', 'https://127.0.0.1:32400/web']) assert.doesNotMatch(url, pattern);
});

const seedboxDetails = (more = {}) => ({
  provider: 'ultra', host: 'seedbox.example.com', port: 22, user: 'alex',
  remoteDir: '/downloads/completed', qbtUrl: 'https://alex.server.usbx.me/qbittorrent',
  qbtUsername: 'alex', keySource: 'generated', keyPath: '', ...more,
});

function seedboxDocker() {
  const calls = [];
  const on = new Set();
  return {
    calls,
    commands: () => calls.map((c) => c.join(' ')),
    checkDocker: async () => READY,
    async compose(dir, args, { onLine } = {}) {
      calls.push(args);
      const env = parseEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
      const all = ['seedbox-pull', ...env.COMPOSE_PROFILES.split(',').filter(Boolean)];
      const named = args.slice(1).filter((a) => !a.startsWith('-') && a !== 'json');
      if (args[0] === 'up') {
        (named.length ? named : all).forEach((id) => on.add(id));
        const status = path.join(dir, 'config/seedbox-pull/status');
        fs.mkdirSync(path.dirname(status), { recursive: true });
        fs.writeFileSync(status, `last_run=${new Date().toISOString()}\nresult=ok\nfiles_pulled=2\ntotal_pulled=42\nlast_error=\n`);
      }
      if (args[0] === 'down') (named.length ? named : [...on]).forEach((id) => on.delete(id));
      if (args[0] === 'pull') all.forEach((id) => onLine?.(` ${id} Pulled `, 'stderr'));
      const stdout = args[0] === 'ps'
        ? JSON.stringify([...on].map((Service) => ({ Service, State: 'running', Health: '' })))
        : args[0] === 'logs' ? '[seedbox-pull] copied 2 files\n' : '';
      return { ok: true, code: 0, stdout, stderr: '' };
    },
  };
}

function sshFake(result = {}) {
  const calls = [];
  const exec = async (args) => {
    calls.push(args);
    const knownHosts = args.find((a) => a.startsWith('UserKnownHostsFile=')).slice('UserKnownHostsFile='.length);
    const host = args.at(-2).split('@')[1];
    fs.writeFileSync(knownHosts, `${host} ssh-ed25519 ${Buffer.alloc(32, 9).toString('base64')}\n`);
    return { code: 0, stdout: 'STACK_SETUP_OK\n', stderr: '', spawnError: null, ...result };
  };
  exec.calls = calls;
  return exec;
}

test('seedbox connection test reports each honest state', async (t) => {
  const cases = [
    [{}, true, 'ok'],
    [{ code: 255, stdout: '', stderr: 'Permission denied (publickey).' }, false, 'key-not-accepted'],
    [{ code: 255, stdout: '', stderr: 'ssh: Could not resolve hostname seedbox.example.com' }, false, 'unreachable'],
    [{ code: 255, stdout: '', stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED' }, false, 'host-key-changed'],
    [{ code: 1, stdout: '', stderr: '' }, false, 'folder-missing'],
    [{ code: 'ENOENT', stdout: '', stderr: '', spawnError: 'ENOENT' }, false, 'ssh-not-found'],
  ];
  for (const [result, expectedOk, reason] of cases) {
    const sshExec = sshFake(result);
    const s = setUp(t, { backend: { sshExec, fetchImpl: async () => ({ status: 401 }) } });
    const generated = ok(await s.call('generateSeedboxKey'));
    assert.match(generated.publicKey, /^ssh-ed25519 /);
    assert.ok(!JSON.stringify(generated).includes('PRIVATE KEY'));
    const tested = ok(await s.call('testSeedbox', { seedbox: seedboxDetails() }));
    assert.deepEqual([tested.ok, tested.reason], [expectedOk, reason], reason);
    if (reason === 'host-key-changed') assert.deepEqual(s.backend.isBusy(), false);
    else assert.match(tested.fingerprints[0].fingerprint, /^SHA256:/);
    assert.deepEqual(tested.api, { reachable: true, status: 401 });
    const args = sshExec.calls[0];
    assert.ok(args.includes('BatchMode=yes') && args.includes('StrictHostKeyChecking=accept-new'));
    assert.equal(args[args.indexOf('--') + 1], 'alex@seedbox.example.com', 'nothing in the address can be read as an option');
  }

  const offline = setUp(t, {
    backend: { sshExec: sshFake(), fetchImpl: async () => { throw new Error('offline'); } },
  });
  ok(await offline.call('generateSeedboxKey'));
  const tested = ok(await offline.call('testSeedbox', { seedbox: seedboxDetails() }));
  assert.equal(tested.ok, true, 'SSH can pass while the qBittorrent address does not answer');
  assert.deepEqual(tested.api, { reachable: false, status: null });
});

test('seedbox install, dashboard and changes stay in seedbox mode', async (t) => {
  const sshExec = sshFake();
  const s = setUp(t, { docker: seedboxDocker(), backend: { sshExec } });
  const choices = (seedbox = seedboxDetails()) => ({
    mode: 'seedbox', vpn: null, seedbox, services: ['sonarr', 'plex'],
    installDir: s.installDir, dataDir: path.join(s.installDir, 'data'), qbtPort: 8080, allowNetwork: false,
  });

  assert.equal((await s.call('install', choices())).ok, false, 'install before a connection test is refused');
  assert.ok(!fs.existsSync(s.installDir));
  ok(await s.call('generateSeedboxKey'));
  assert.equal(ok(await s.call('testSeedbox', { seedbox: seedboxDetails() })).ok, true);
  assert.equal((await s.call('install', choices(seedboxDetails({ host: 'other.example.com' })))).ok, false,
    'changing the host after the test requires a new test');

  const data = ok(await s.call('install', choices()));
  assert.equal(data.mode, 'seedbox');
  assert.equal(data.verification.verdict, 'seedbox-running');
  assert.equal(data.temporaryPassword, null);
  assert.deepEqual([data.seedbox.api.host, data.seedbox.api.port, data.seedbox.api.urlBase], [
    'alex.server.usbx.me', 443, '/qbittorrent',
  ]);
  assert.doesNotMatch(`${data.protection.headline} ${data.protection.detail}`, /protected|VPN protection/i);
  assert.deepEqual([s.env().DOWNLOAD_MODE, s.env().COMPOSE_FILE, s.env().COMPOSE_PROFILES], [
    'seedbox', 'compose.seedbox.yaml', 'sonarr,plex',
  ]);
  assert.ok(fs.existsSync(path.join(s.installDir, 'config/seedbox-pull/id_ed25519')));
  assert.ok(fs.existsSync(path.join(s.installDir, 'config/seedbox-pull/known_hosts')));
  const verifyProgress = s.events.filter(([c]) => c === 'install:progress').map(([, e]) => e)
    .find((e) => e.stage === 'verify' && e.status === 'done');
  assert.equal(verifyProgress.detail, 'Copying from your seedbox works.');

  const dashboard = ok(await s.call('getDashboard'));
  assert.equal(dashboard.mode, 'seedbox');
  assert.equal(dashboard.vpn, null);
  assert.equal(dashboard.pullStatus.totalPulled, 42);
  assert.equal(dashboard.services.find((x) => x.id === 'seedbox-pull').state, 'running');
  assert.equal(dashboard.portAdvice.task, false);

  for (const [name, request] of [
    ['changeVpn', { vpn: DETAILS.protonvpn() }],
    ['changeProvider', { vpn: DETAILS.mullvad() }],
    ['changeLogin', { username: 'a', password: 'b' }],
    ['getTemporaryPassword'],
  ]) assert.equal((await s.call(name, request)).ok, false, name);
  assert.equal(s.env().DOWNLOAD_MODE, 'seedbox');

  ok(await s.call('changeServices', { services: ['radarr', 'plex'] }));
  assert.deepEqual([s.env().DOWNLOAD_MODE, s.env().COMPOSE_FILE, s.env().SEEDBOX_HOST, s.env().COMPOSE_PROFILES], [
    'seedbox', 'compose.seedbox.yaml', 'seedbox.example.com', 'radarr,plex',
  ]);

  // Only the qBittorrent username changes, so the existing key needs no new test.
  ok(await s.call('changeSeedbox', { seedbox: seedboxDetails({ keySource: 'keep', qbtUsername: 'other-user' }) }));
  assert.equal(s.env().SEEDBOX_QBT_USERNAME, 'other-user');
  assert.ok(s.docker.commands().includes('up -d --remove-orphans --force-recreate seedbox-pull'));

  const moved = seedboxDetails({ keySource: 'keep', host: 'new-seedbox.example.com', qbtUsername: 'other-user' });
  assert.equal((await s.call('changeSeedbox', { seedbox: moved })).ok, false, 'a new host must be tested first');
  assert.equal(ok(await s.call('testSeedbox', { seedbox: moved })).ok, true);
  const keyArg = sshExec.calls.at(-1)[sshExec.calls.at(-1).indexOf('-i') + 1];
  assert.ok(keyArg.endsWith(path.join('config', 'seedbox-pull', 'id_ed25519')), keyArg);
  ok(await s.call('changeSeedbox', { seedbox: moved }));
  assert.equal(s.env().SEEDBOX_HOST, 'new-seedbox.example.com');
});


/** A Seedhost-style seedbox install whose qBittorrent accepts any password. */
async function seedhostInstall(t) {
  const fetchImpl = async (url) => {
    const reply = (text, headers = {}) => ({
      status: 200, text: async () => text,
      headers: { get: (n) => headers[n.toLowerCase()] ?? null, getSetCookie: () => headers['set-cookie'] ? [headers['set-cookie']] : [] },
    });
    if (String(url).includes('/api/v2/auth/login')) return reply('Ok.', { 'set-cookie': 'SID=abc; path=/' });
    if (String(url).includes('/api/v2/app/preferences')) return reply('{}');
    if (String(url).includes('/api/v2/torrents/categories')) return reply('{}');
    if (String(url).includes('/api/v2/torrents/')) return reply('');
    return reply('{}');
  };
  const s = setUp(t, { docker: seedboxDocker(), backend: { sshExec: sshFake(), fetchImpl } });
  const details = seedboxDetails({
    host: 'seedbox.example.com', user: 'exampleuser', remoteDir: '/home1/exampleuser/downloads',
    qbtUrl: 'https://seedbox.example.com/exampleuser/qbittorrent/', qbtUsername: 'exampleuser',
  });
  ok(await s.call('generateSeedboxKey'));
  assert.equal(ok(await s.call('testSeedbox', { seedbox: details })).ok, true);
  ok(await s.call('install', {
    mode: 'seedbox', vpn: null, seedbox: details, services: ['sonarr'],
    installDir: s.installDir, dataDir: path.join(s.installDir, 'data'), qbtPort: 8080, allowNetwork: false,
  }));
  return s;
}

test('connect with remember ticked saves password and HTTPS settings, preserving local overrides', async (t) => {
  // Regression v0.3.6: deriveHttpBase was used in backend.js but never
  // imported, so Remember threw ReferenceError, swallowed as a single
  // generic "Did not finish" row and nothing was saved to .env.
  const s = await seedhostInstall(t);
  // Local overrides, added by hand after install.
  const envFile = path.join(s.installDir, '.env');
  fs.appendFileSync(envFile, '');
  let text = fs.readFileSync(envFile, 'utf8')
    .replace(/^COMPOSE_FILE=.*$/m, 'COMPOSE_FILE=compose.seedbox.yaml;compose.override.yaml')
    .replace(/^DATA_DIR=.*$/m, 'DATA_DIR=E:/stack-data');
  fs.writeFileSync(envFile, text);

  const data = ok(await s.call('wireApps', { seedboxQbtPassword: 'fake-password-123', rememberSeedboxQbtPassword: true }));
  assert.ok(data.wiring.length > 1, JSON.stringify(data.wiring));
  assert.ok(!data.wiring.some((r) => /did not finish/i.test(r.detail)), JSON.stringify(data.wiring));
  const env = s.env();
  assert.equal(env.SEEDBOX_QBT_PASSWORD, 'fake-password-123');
  assert.equal(env.SEEDBOX_HTTP_BASE, 'https://seedbox.example.com/exampleuser/downloads');
  assert.equal(env.SEEDBOX_HTTP_USER, 'exampleuser');
  assert.equal(env.SEEDBOX_HTTP_PASSWORD, 'fake-password-123');
  assert.equal(env.SEEDBOX_HTTP_STREAMS, '16');
  assert.equal(env.COMPOSE_FILE, 'compose.seedbox.yaml;compose.override.yaml', 'override preserved');
  assert.equal(env.DATA_DIR, 'E:/stack-data', 'override preserved');
  assert.ok(!JSON.stringify(data).includes('fake-password-123'), 'password not in report');
});

/** Run Connect my apps and check that no password reaches the window or the log. */
async function connectSeedhost(s, request) {
  const data = ok(await s.call('wireApps', { seedboxQbtPassword: '', rememberSeedboxQbtPassword: true, ...request }));
  const shown = JSON.stringify([data, s.events, ok(await s.call('getDashboard'))]);
  for (const secret of [request.seedboxQbtPassword, request.seedboxHttpPassword, s.env().SEEDBOX_HTTP_PASSWORD]) {
    if (secret) assert.ok(!shown.includes(secret), 'password not shown or logged');
  }
  return data;
}

test('a separate downloads password is saved, and kept when left blank later', async (t) => {
  const s = await seedhostInstall(t);
  const http = () => ['BASE', 'USER', 'PASSWORD', 'STREAMS'].map((key) => s.env()[`SEEDBOX_HTTP_${key}`]);
  const base = 'https://seedbox.example.com/exampleuser/downloads';

  const saved = await connectSeedhost(s, { seedboxQbtPassword: 'qbt-pass-1', seedboxHttpPassword: 'files-pass-1' });
  assert.equal(s.env().SEEDBOX_QBT_PASSWORD, 'qbt-pass-1');
  assert.deepEqual(http(), [base, 'exampleuser', 'files-pass-1', '16']);
  assert.equal(saved.seedbox.httpPasswordSeparate, true);

  await connectSeedhost(s, { seedboxQbtPassword: 'qbt-pass-2' });
  assert.equal(s.env().SEEDBOX_QBT_PASSWORD, 'qbt-pass-2');
  assert.deepEqual(http(), [base, 'exampleuser', 'files-pass-1', '16'], 'blank keeps the separate password');

  await connectSeedhost(s, { seedboxHttpUsername: 'files-user', seedboxHttpPassword: 'files-pass-2' });
  assert.equal(s.env().SEEDBOX_QBT_PASSWORD, 'qbt-pass-2', 'the qBittorrent password can be left blank');
  assert.deepEqual(http(), [base, 'files-user', 'files-pass-2', '16']);

  await connectSeedhost(s, { seedboxHttpUsername: 'files-user-2' });
  assert.deepEqual(http(), [base, 'files-user-2', 'files-pass-2', '16'], 'the username can change on its own');
});

test('a blank downloads password follows the qBittorrent one', async (t) => {
  const s = await seedhostInstall(t);
  for (const password of ['qbt-pass-1', 'qbt-pass-2']) {
    const data = await connectSeedhost(s, { seedboxQbtPassword: password });
    assert.deepEqual([s.env().SEEDBOX_HTTP_USER, s.env().SEEDBOX_HTTP_PASSWORD], ['exampleuser', password]);
    assert.equal(data.seedbox.httpPasswordSeparate, false);
  }
  await connectSeedhost(s, { seedboxQbtPassword: 'qbt-pass-2', seedboxHttpUsername: 'files-user' });
  assert.deepEqual([s.env().SEEDBOX_HTTP_USER, s.env().SEEDBOX_HTTP_PASSWORD], ['files-user', 'qbt-pass-2']);
});

test('without remember neither seedbox password is saved', async (t) => {
  const s = await seedhostInstall(t);
  const before = fs.readFileSync(path.join(s.installDir, '.env'), 'utf8');
  await connectSeedhost(s, {
    seedboxQbtPassword: 'qbt-pass-1', rememberSeedboxQbtPassword: false, seedboxHttpUsername: 'files-user', seedboxHttpPassword: 'files-pass-1',
  });
  assert.equal(fs.readFileSync(path.join(s.installDir, '.env'), 'utf8'), before);
});

test('a downloads password needs a username, and an https address to be used', async (t) => {
  const s = await seedhostInstall(t);
  const envFile = path.join(s.installDir, '.env');
  const edit = (pattern, line) => fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8').replace(pattern, line));
  edit(/^SEEDBOX_QBT_URL=.*$/m, 'SEEDBOX_QBT_URL=http://seedbox.example.com/exampleuser/qbittorrent');
  const data = await connectSeedhost(s, { seedboxHttpPassword: 'files-pass-1' });
  assert.equal(s.env().SEEDBOX_HTTP_PASSWORD, 'files-pass-1');
  assert.ok(data.wiring.some((r) => r.status === 'failed' && /must start with https/.test(r.detail)), JSON.stringify(data.wiring));
  assert.ok(data.wiring.some((r) => r.status === 'manual' && /could not be worked out/.test(r.detail)), JSON.stringify(data.wiring));

  edit(/^SEEDBOX_QBT_USERNAME=.*$/m, 'SEEDBOX_QBT_USERNAME=');
  edit(/^SEEDBOX_USER=.*$/m, 'SEEDBOX_USER=');
  const before = fs.readFileSync(envFile, 'utf8');
  const refused = await s.call('wireApps', { seedboxHttpPassword: 'files-pass-2', rememberSeedboxQbtPassword: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.error.field, 'seedboxHttpUsername');
  assert.match(refused.error.whatHappened, /Enter the downloads username/);
  assert.equal(fs.readFileSync(envFile, 'utf8'), before, 'nothing saved');
  await connectSeedhost(s, { seedboxHttpUsername: 'files-user', seedboxHttpPassword: 'files-pass-2' });
  assert.equal(s.env().SEEDBOX_HTTP_USER, 'files-user');
});

test('demo seedbox mode is labelled sample data and never claims protection', async (t) => {
  const s = setUp(t, { backend: { forcedDemo: true, settings: createSettings(null) } });
  assert.deepEqual(ok(await s.call('checkSeedbox', { seedbox: seedboxDetails() })).problems, []);
  assert.match(ok(await s.call('generateSeedboxKey')).publicKey, /stack-setup-demo$/);
  const tested = ok(await s.call('testSeedbox', { seedbox: seedboxDetails() }));
  assert.match(tested.detail, /^Sample result:/);
  const installed = ok(await s.call('install', {
    mode: 'seedbox', vpn: null, seedbox: seedboxDetails(), services: ['sonarr', 'plex'],
    installDir: s.installDir, dataDir: path.join(s.installDir, 'data'), qbtPort: 8080, allowNetwork: false,
  }));
  assert.equal(installed.mode, 'seedbox');
  assert.equal(installed.protection.confirmed, false);
  assert.match(installed.protection.headline, /^Demo:/);
  const dashboard = ok(await s.call('getDashboard'));
  assert.equal(dashboard.mode, 'seedbox');
  assert.equal(dashboard.vpn, null);
  assert.equal(dashboard.pullStatus.totalPulled, 42);
  assert.equal(dashboard.services.find((x) => x.id === 'seedbox-pull').state, 'running');
  assert.ok(!dashboard.services.some((x) => x.id === 'gluetun' || x.id === 'qbittorrent'));
  ok(await s.call('changeSeedbox', { seedbox: seedboxDetails({ keySource: 'keep', host: 'demo.example.com' }) }));
  assert.equal((await s.call('changeVpn', { vpn: DETAILS.protonvpn() })).ok, false);
  assert.equal(s.docker.calls.length, 0);
  assert.deepEqual(fs.readdirSync(s.homedir), []);
});

test('torrents are deleted from the seedbox only after a choice of its own', async (t) => {
  const s = await seedhostInstall(t);
  const envFile = path.join(s.installDir, '.env');
  const cleanup = () => s.env().SEEDBOX_TORRENT_CLEANUP;
  const connect = async (more) => ok(await s.call('wireApps', { seedboxQbtPassword: '', rememberSeedboxQbtPassword: false, ...more }));
  assert.equal(cleanup(), 'off');
  if (process.platform !== 'win32') fs.chmodSync(envFile, 0o644);
  await connect({ seedboxQbtPassword: 'qbt-pass-1', rememberSeedboxQbtPassword: true });
  assert.equal(cleanup(), 'off', 'remembering the password is not consent');
  if (process.platform !== 'win32') assert.equal(fs.statSync(envFile).mode & 0o777, 0o600, 'an older .env becomes private');

  const ups = () => s.docker.commands().filter((c) => c === 'up -d --remove-orphans seedbox-pull').length;
  const on = await connect({ seedboxTorrentCleanup: true });
  assert.equal(cleanup(), 'on');
  assert.equal(on.seedbox.torrentCleanup, true);
  assert.equal(ups(), 1, 'the copy service gets the new setting');
  await connect({ seedboxTorrentCleanup: true });
  await connect({});
  assert.deepEqual([cleanup(), ups()], ['on', 1], 'left alone when unchanged or not mentioned');
  await connect({ seedboxTorrentCleanup: false });
  assert.deepEqual([cleanup(), ups()], ['off', 2]);
});

test('torrent cleanup is refused without a saved password', async (t) => {
  const s = await seedhostInstall(t);
  const before = fs.readFileSync(path.join(s.installDir, '.env'), 'utf8');
  for (const more of [{}, { seedboxQbtPassword: 'used once' }]) {
    const refused = await s.call('wireApps', { rememberSeedboxQbtPassword: false, ...more, seedboxTorrentCleanup: true });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.field, 'seedboxTorrentCleanup');
  }
  assert.equal(fs.readFileSync(path.join(s.installDir, '.env'), 'utf8'), before);
  assert.throws(() => VALIDATORS.wireApps({ seedboxTorrentCleanup: 'yes' }));
});

test('every start removes containers left from another mode', async (t) => {
  assert.equal(fs.readFileSync(path.join(REPO_ROOT, 'gui/src/main/backend.js'), 'utf8').match(/'up'/g).length, 1, 'one place builds the command');
  const s = setUp(t);
  ok(await s.call('install', s.choices()));
  ok(await s.call('changeLogin', { username: 'me', password: 'long enough' }));
  ok(await s.call('serviceAction', { action: 'start', service: 'sonarr' }));
  const ups = s.docker.commands().filter((c) => c.startsWith('up'));
  assert.ok(ups.length >= 3);
  for (const command of ups) assert.match(command, /^up -d --remove-orphans/);
});

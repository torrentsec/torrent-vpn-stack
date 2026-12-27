'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createBackend, dockerRows } = require('../src/main/backend');
const { isAllowedExternal } = require('../src/main/links');
const { assessProtection } = require('../src/main/protection');
const { createSettings } = require('../src/main/settings');
const { VALIDATORS } = require('../src/main/validate');
const { parseEnv } = require('../src/core/env');
const { REPO_ROOT, sampleKey, tempDir } = require('./helpers');

const source = (name) => fs.readFileSync(path.join(__dirname, '../src/main', name), 'utf8');
const PASSWORD = 'TempPass99';
const READY = {
  installed: true, version: '29.0.0', composeVersion: '2.40.0', composeOk: true, running: true, error: null,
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
      const all = ['gluetun', 'qbittorrent', ...env.COMPOSE_PROFILES.split(',').filter(Boolean)];
      const named = args.slice(1).filter((a) => !a.startsWith('-') && a !== 'json');
      let stdout = '';
      if (args[0] === 'up') (named.length ? named : all).forEach((id) => on.add(id));
      if (args[0] === 'down') (named.length ? named : [...on]).forEach((id) => on.delete(id));
      if (args[0] === 'pull') all.forEach((id) => onLine?.(` ${id} Pulled `, 'stderr'));
      if (args[0] === 'ps') stdout = JSON.stringify([...on].map((Service) => ({ Service, State: 'running', Health: Service === 'gluetun' ? 'healthy' : '' })));
      if (args[0] === 'logs' && args.includes('gluetun')) stdout = `[port forwarding] port forwarded is 51234\nWIREGUARD_PRIVATE_KEY=${env.WIREGUARD_PRIVATE_KEY}\nkey ${env.WIREGUARD_PRIVATE_KEY} seen\n`;
      if (args[0] === 'logs' && args.includes('qbittorrent')) stdout = `A temporary password is provided for this session: ${PASSWORD}\n`;
      return { ok: true, code: 0, stdout, stderr: '' };
    },
  };
}

function setUp(t, options = {}) {
  const homedir = tempDir(t);
  const events = [];
  const opened = [];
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
    ui: { openUrl: async (url) => opened.push(url), copyText: async () => {}, pickFolder: async () => options.picked ?? null, openDocker: async () => false },
    ...options.backend,
  });
  const key = sampleKey();
  const installDir = path.join(homedir, 'stack-setup');
  const choices = (more = {}) => ({
    wireguardPrivateKey: key, serverCountries: 'Netherlands, Sweden', serverCities: '', services: ['sonarr', 'radarr'], installDir, dataDir: path.join(installDir, 'data'), qbtPort: 8080, allowNetwork: false, ...more,
  });
  const env = () => parseEnv(fs.readFileSync(path.join(installDir, '.env'), 'utf8'));
  return { homedir, events, opened, docker, backend, key, installDir, choices, env, call: backend.call };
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
    ['install', choices({ serverCountries: 'A\nB=1' })], ['install', choices({ serverCities: '$(x)' })],
    ['serviceAction', { action: 'exec', service: 'all' }], ['serviceAction', { action: 'stop', service: '--volumes' }],
    ['getLogs', { service: '../x' }], ['openApp', { service: 'gluetun' }], ['openApp', { service: 'http://x' }],
    ['uninstall', { keepData: false }], ['uninstall', { keepData: false, confirm: true }], ['copyText', { text: 5 }],
  ];
  for (const [name, request] of bad) {
    const result = await call(name, request);
    assert.equal(result.ok, false, `${name} ${JSON.stringify(request)}`);
    for (const field of ['title', 'whatHappened', 'why', 'fixLabel']) assert.ok(result.error[field], field);
  }
  assert.equal(docker.calls.length, 0);
  assert.equal(backend.isBusy(), false);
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
  assert.deepEqual(progress.filter((e) => e.status === 'done').map((e) => e.stage), ['check', 'files', 'folders', 'download', 'start', 'verify']);
  assert.ok(progress.some((e) => e.stage === 'download' && e.percent === 100));
  assert.ok(!JSON.stringify(s.events).includes(s.key));

  const saved = JSON.parse(fs.readFileSync(path.join(s.homedir, 'app/settings.json'), 'utf8'));
  assert.deepEqual(saved, { installDir: s.installDir, demo: false });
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
    while (!s.docker.calls.length || s.docker.calls.at(-1)[0] !== step) await new Promise((r) => { setImmediate(r); });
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
  assert.deepEqual(s.docker.commands(), ['down sonarr', 'up -d sonarr', 'down gluetun qbittorrent', 'restart', 'down', 'up -d']);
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
  ok(await s.call('changeVpn', { wireguardPrivateKey: '', serverCountries: 'Iceland', serverCities: '' }));
  assert.equal(s.docker.commands()[0], 'up -d --force-recreate gluetun qbittorrent');
  assert.equal(s.env().WIREGUARD_PRIVATE_KEY, s.key);
  assert.equal(s.env().SERVER_COUNTRIES, 'Iceland');
  assert.equal(s.env().COMPOSE_PROFILES, 'radarr,jellyfin');
  assert.equal((await s.call('changeVpn', { wireguardPrivateKey: 'bad', serverCountries: '', serverCities: '' })).ok, false);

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
  const request = (keepData) => ({ keepData, confirm: 'uninstall-confirmed' });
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
    ['getState'], ['checkComputer', { services: [], qbtPort: 8080, dataDir: s.homedir }], ['validateKey', { key: '' }],
    ['install', s.choices({ wireguardPrivateKey: '' })], ['getDashboard'], ['serviceAction', { action: 'stop', service: 'sonarr' }], ['getDashboard'],
    ['update', { allowIncompleteBackup: false }], ['changeServices', { services: ['jellyfin'] }],
    ['changeVpn', { wireguardPrivateKey: '', serverCountries: '', serverCities: '' }], ['changeLogin', { username: 'a', password: 'b' }],
    ['getTemporaryPassword'], ['getLogs', { service: 'gluetun' }], ['openApp', { service: 'jellyfin' }], ['openDocker'], ['backup'],
    ['cancelInstall'], ['uninstall', { keepData: false, confirm: 'uninstall-confirmed' }], ['setDemo', { on: false }], ['getState'],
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

test('settings survive damage and never hold anything else', (t) => {
  const file = path.join(tempDir(t), 'settings.json');
  fs.writeFileSync(file, '{broken');
  const settings = createSettings(file);
  assert.deepEqual(settings.get(), { installDir: null, demo: false });
  settings.update({ installDir: os.tmpdir(), key: 'secret' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { installDir: os.tmpdir(), demo: false });
});

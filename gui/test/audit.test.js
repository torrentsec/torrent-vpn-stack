'use strict';

// Regression tests for the December 2026 audit that span several modules.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createBackend } = require('../src/main/backend');
const { createSettings } = require('../src/main/settings');
const { redactSecrets, parseEnv } = require('../src/core/env');
const { isLoopback } = require('../src/core/config');
const install = require('../src/core/install');
const { hostKeys, isPublicAddress, validateSeedbox } = require('../src/core/seedbox');
const { REPO_ROOT, sampleKey, tempDir } = require('./helpers');

const read = (...parts) => fs.readFileSync(path.join(REPO_ROOT, ...parts), 'utf8');
const ok = (result) => { assert.ok(result.ok, JSON.stringify(result.error)); return result.data; };

function setUp(t, { confirm = true, backend = {}, bindAddress, services = ['sonarr'], qbt = null } = {}) {
  const homedir = tempDir(t);
  const installDir = path.join(homedir, 'stack-setup');
  const commands = [];
  const asked = [];
  const answers = { confirm };
  const docker = {
    checkDocker: async () => ({ installed: true, running: true, composeOk: true }),
    async compose(_dir, args) {
      commands.push(args.join(' '));
      const stdout = args[0] === 'logs' ? 'A temporary password is provided for this session: TempPass99\n' : '';
      return { ok: true, code: 0, stdout, stderr: '' };
    },
  };
  const settings = createSettings(path.join(homedir, 'app/settings.json'));
  const b = createBackend({
    templateDir: REPO_ROOT, settings, docker, homedir, verifyAttempts: 1, sleepImpl: async () => {}, demoDelayMs: 0,
    fetchImpl: qbt ?? (async () => { throw new Error('offline'); }),
    ui: { confirm: async (q) => { asked.push(q); return answers.confirm; }, pickFolder: async () => answers.folder, installerFolders: () => [path.join(homedir, 'Downloads')] },
    sshScan: async () => '', lookupImpl: async () => [{ address: '93.184.216.34' }], ...backend,
  });
  const env = () => parseEnv(fs.readFileSync(path.join(installDir, '.env'), 'utf8'));
  const write = (choices = { wireguardPrivateKey: sampleKey(), services, bindAddress }) => install.writeInstall({ installDir, templateDir: REPO_ROOT, homedir, choices });
  return { answers, asked, backend: b, call: b.call, commands, env, homedir, installDir, settings, write };
}

test('every file a service mounts from the repository is shipped with the app', async (t) => {
  const { extraResources } = JSON.parse(read('gui/package.json')).build;
  const mounted = new Set();
  for (const file of fs.readdirSync(path.join(REPO_ROOT, 'services'))) {
    for (const [, source] of read('services', file).matchAll(/^\s+(?:- |source: )\.\/([^:\s]+)/gm)) mounted.add(source);
  }
  assert.deepEqual([...mounted].sort(), ['media-gateway', 'scripts/leak-probe.sh', 'scripts/seedbox-pull.sh', 'scripts/staging-cleanup.sh']);
  const s = setUp(t);
  await s.write();
  for (const source of mounted) {
    const files = install.TEMPLATE_FILES.filter((f) => f === source || f.startsWith(`${source}/`));
    assert.ok(files.length, `${source} is copied into the install folder`);
    const tracked = fs.statSync(path.join(REPO_ROOT, source)).isDirectory() ? fs.readdirSync(path.join(REPO_ROOT, source)).map((f) => `${source}/${f}`) : [source];
    assert.deepEqual(files, tracked);
    for (const f of files) {
      assert.ok(fs.statSync(path.join(s.installDir, f)).isFile(), f);
      assert.ok(extraResources.some((r) => r.from === `../${f}` && r.to === `stack/${f}`), `${f} is in the installer`);
    }
  }
  assert.ok(fs.statSync(path.join(s.installDir, 'config/media-gateway/data')).isDirectory());
});

test('new apps ask everyone for a sign-in when the network can reach them', async (t) => {
  for (const [bindAddress, required] of [['127.0.0.1', 'DisabledForLocalAddresses'], ['0.0.0.0', 'Enabled'], ['192.168.1.5', 'Enabled']]) {
    const s = setUp(t, { bindAddress, services: ['sonarr', 'jellyfin'] });
    const { warnings } = await s.write();
    assert.match(fs.readFileSync(path.join(s.installDir, 'config/sonarr/config.xml'), 'utf8'), new RegExp(`<AuthenticationRequired>${required}<`));
    assert.equal(warnings.some((w) => /first-time setup of Jellyfin/.test(w)), required === 'Enabled');
  }
  for (const local of [undefined, '', '127.0.0.1', '127.0.1.1', '::1', 'localhost']) assert.equal(isLoopback(local), true, local);
  for (const other of ['0.0.0.0', '::', '192.168.1.5', '127.0.0.1.example.com', '1270.0.0.1']) assert.equal(isLoopback(other), false, other);
});

/** qBittorrent alone: signs in, and takes a new password. */
function fakeQbt({ refuse = false } = {}) {
  const state = { password: 'TempPass99', prefs: {}, logins: [] };
  const reply = (text, status = 200) => ({ status, text: async () => text, headers: { getSetCookie: () => ['SID=x'], get: () => null } });
  state.fetchImpl = async (url, init = {}) => {
    const form = new URLSearchParams(init.body ?? '');
    if (String(url).endsWith('/auth/login')) {
      state.logins.push(form.get('password'));
      return reply(form.get('password') === state.password ? 'Ok.' : 'Fails.');
    }
    if (String(url).endsWith('/setPreferences')) {
      if (refuse) return reply('', 500);
      const next = JSON.parse(form.get('json'));
      if (next.web_ui_password) state.password = next.web_ui_password;
      Object.assign(state.prefs, next);
      return reply('');
    }
    if (String(url).includes(':8080')) return reply('{}');
    throw new Error('offline');
  };
  return state;
}

test('a permanent qBittorrent password is saved and set before the apps are connected', async (t) => {
  const qbt = fakeQbt();
  const s = setUp(t, { qbt: qbt.fetchImpl, bindAddress: '0.0.0.0' });
  await s.write();
  const data = ok(await s.call('wireApps', {}));
  const { QBT_USERNAME, QBT_PASSWORD, APPS_USERNAME, APPS_PASSWORD } = s.env();
  assert.equal(QBT_USERNAME, 'admin');
  assert.ok(QBT_PASSWORD.length >= 20 && QBT_PASSWORD === qbt.password);
  assert.equal(qbt.prefs.bypass_local_auth, false);
  assert.deepEqual(qbt.logins, ['TempPass99', QBT_PASSWORD]);
  assert.ok(s.commands.includes('up -d --remove-orphans qbittorrent'), 'the port sync gets the new sign-in');
  assert.deepEqual(data.logins, [
    { app: 'qBittorrent', username: 'admin', password: QBT_PASSWORD },
    { app: 'Sonarr, Radarr, Lidarr and Prowlarr', username: APPS_USERNAME, password: APPS_PASSWORD },
  ]);
  assert.ok(!JSON.stringify(data.wiring).includes(QBT_PASSWORD) && !JSON.stringify(data.wiring).includes(APPS_PASSWORD));
  // Running it again keeps both.
  const again = ok(await s.call('wireApps', {}));
  assert.deepEqual([s.env().QBT_PASSWORD, s.env().APPS_PASSWORD], [QBT_PASSWORD, APPS_PASSWORD]);
  assert.deepEqual(again.logins.map((l) => l.app), ['Sonarr, Radarr, Lidarr and Prowlarr']);
});

test('a password qBittorrent refuses is not left in the settings', async (t) => {
  for (const qbt of [fakeQbt({ refuse: true }), Object.assign(fakeQbt(), { password: 'changed-by-hand' })]) {
    const s = setUp(t, { qbt: qbt.fetchImpl });
    await s.write();
    const before = fs.readFileSync(path.join(s.installDir, '.env'), 'utf8');
    ok(await s.call('wireApps', {}));
    assert.equal(fs.readFileSync(path.join(s.installDir, '.env'), 'utf8'), before);
    assert.ok(!s.commands.some((c) => c.startsWith('up')));
  }
});

test('looking at the dashboard writes nothing; starting the app refreshes its files', async (t) => {
  const s = setUp(t, { backend: { docker: undefined } });
  const s2 = setUp(t);
  await s2.write();
  const file = path.join(s2.installDir, 'compose.yaml');
  fs.writeFileSync(file, 'old');
  await s2.call('getDashboard');
  assert.equal(fs.readFileSync(file, 'utf8'), 'old');
  ok(await s2.call('getState'));
  assert.equal(fs.readFileSync(file, 'utf8'), read('compose.yaml'));
  assert.equal(s.backend.isBusy(), false);
});

test('nothing changes files or keys while something else is running', async (t) => {
  const s = setUp(t);
  await s.write();
  let release;
  s.answers.confirm = true;
  const slow = setUp(t, { backend: { docker: { compose: () => new Promise((r) => { release = () => r({ ok: true, stdout: '', stderr: '' }); }) } } });
  await slow.write();
  const running = slow.call('serviceAction', { action: 'stop', service: 'all' });
  while (!release) await new Promise((r) => { setImmediate(r); });
  fs.writeFileSync(path.join(slow.installDir, 'compose.yaml'), 'old');
  ok(await slow.call('getState'));
  assert.equal(fs.readFileSync(path.join(slow.installDir, 'compose.yaml'), 'utf8'), 'old');
  const seedbox = { provider: 'other', host: 'seedbox.example.com', port: 22, user: 'me', remoteDir: '/done', qbtUrl: '', qbtUsername: '', keySource: 'generated', keyPath: '' };
  for (const [name, request] of [['generateSeedboxKey'], ['testSeedbox', { seedbox }], ['uninstall', { keepData: true }], ['cleanAccumulation']]) {
    const result = await slow.call(name, request);
    if (name === 'cleanAccumulation' && result.ok) continue; // nothing to remove, so nothing to refuse
    assert.equal(result.error?.id, 'busy', name);
  }
  assert.deepEqual(slow.asked, [], 'no question is asked that cannot be acted on');
  release();
  ok(await running);
});

test('uninstall, restore and updates need a yes in a dialog of the system', async (t) => {
  const s = setUp(t, { confirm: false });
  await s.write();
  s.answers.folder = path.join(s.homedir, 'backup');
  fs.mkdirSync(path.join(s.answers.folder, 'config'), { recursive: true });
  fs.writeFileSync(path.join(s.answers.folder, '.env'), 'A=1');
  const requests = [['uninstall', { keepData: false }], ['restoreBackup'], ['update', { allowIncompleteBackup: false }], ['installAppUpdate']];
  for (const [name, request] of requests) assert.equal(ok(await s.call(name, request)).cancelled, true, name);
  assert.equal(s.asked.length, 4);
  assert.match(s.asked[0].detail, /deleted for good/);
  assert.deepEqual(s.commands, []);
  assert.ok(fs.existsSync(path.join(s.installDir, 'compose.yaml')));

  const silent = setUp(t, { backend: { ui: {} } });
  await silent.write();
  assert.equal(ok(await silent.call('uninstall', { keepData: true })).cancelled, true, 'no way to ask means no');
  for (const file of ['main/validate.js', 'renderer/app.js']) assert.doesNotMatch(read('gui/src', file), /uninstall-confirmed/);
});

test('clean-up keeps the running app and anything not clearly older', async (t) => {
  const s = setUp(t);
  const downloads = path.join(s.homedir, 'Downloads');
  const running = path.join(downloads, 'Stack-Setup-1.1.0-x86_64.AppImage');
  const b = setUp(t, { backend: { appVersion: '1.3.0', runningFile: running, ui: { confirm: async (q) => { s.asked.push(q); return s.answers.confirm; }, installerFolders: () => [downloads] } } });
  await b.write();
  fs.mkdirSync(downloads);
  const old = ['Stack-Setup-1.2.9-x64.exe', 'Stack-Setup-1.0.0-x64 (1).exe'];
  const keep = ['Stack-Setup-1.1.0-x86_64.AppImage', 'Stack-Setup-1.3.0-x64.exe', 'Stack-Setup-1.4.0-arm64.dmg', 'Stack-Setup-notes.exe', 'Stack-Setup-latest-x64.exe'];
  for (const name of [...old, ...keep]) fs.writeFileSync(path.join(downloads, name), 'x');
  s.answers.confirm = false;
  assert.equal(ok(await b.call('cleanAccumulation')).cancelled, true);
  assert.equal(fs.readdirSync(downloads).length, 7);
  for (const name of old) assert.ok(s.asked[0].detail.includes(name), name);
  s.answers.confirm = true;
  assert.equal(ok(await b.call('cleanAccumulation')).removed.length, 2);
  assert.deepEqual(fs.readdirSync(downloads).sort(), keep.sort());
});

const HOST = 'seedbox.example.com';
const line = (type, fill, host = HOST) => `${host} ${type} ${Buffer.alloc(32, fill).toString('base64')}\n`;
const details = (more = {}) => ({ provider: 'other', host: HOST, port: 22, user: 'me', remoteDir: '/done', qbtUrl: '', qbtUsername: '', keySource: 'keep', keyPath: '', ...more });

/** An ssh that behaves like the real one towards known_hosts. */
function fakeSsh(server) {
  return async (args) => {
    server.args = args;
    const file = args.find((a) => a.startsWith('UserKnownHostsFile=')).split('=')[1];
    const known = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    if (known && !known.includes(line('ssh-ed25519', server.key))) return { code: 255, stdout: '', stderr: 'Host key verification failed.', spawnError: null };
    if (!known) fs.writeFileSync(file, line('ssh-ed25519', server.key));
    return { code: 0, stdout: 'STACK_SETUP_OK\n', stderr: '', spawnError: null };
  };
}

test('the seedbox identity is remembered after a restart and replaced only on request', async (t) => {
  const server = { key: 1 };
  const options = { backend: { sshExec: fakeSsh(server), sshScan: async () => line('ssh-ed25519', server.key) + line('ssh-rsa', server.key + 100) } };
  const s = setUp(t, options);
  await s.write({ mode: 'seedbox', seedbox: details(), seedboxKeyPrivate: 'k', knownHosts: line('ssh-ed25519', 1), services: [] });
  const test1 = (more = {}) => s.call('testSeedbox', { seedbox: details(), ...more });
  assert.equal(ok(await test1()).ok, true);
  assert.ok(server.args.includes('StrictHostKeyChecking=yes'), 'the saved identity is insisted on');

  server.key = 2;
  const changed = ok(await test1());
  assert.deepEqual([changed.ok, changed.reason], [false, 'host-key-changed']);
  assert.equal(changed.fingerprints.length, 1);
  assert.deepEqual(changed.newFingerprints.map((f) => f.type), ['ssh-ed25519', 'ssh-rsa']);
  assert.equal(ok(await test1()).ok, false, 'asking again does not wear it down');

  s.answers.confirm = false;
  assert.equal(ok(await test1({ replaceHostKey: true })).cancelled, true);
  s.answers.confirm = true;
  const replaced = ok(await test1({ replaceHostKey: true }));
  assert.deepEqual([replaced.ok, replaced.fingerprints.map((f) => f.type)], [true, ['ssh-ed25519', 'ssh-rsa']], 'every key is shown');
  assert.equal(ok(await test1()).ok, true);
});

test('a scan that disagrees with ssh is not recorded', async (t) => {
  const s = setUp(t, { backend: { sshExec: fakeSsh({ key: 1 }), sshScan: async () => line('ssh-ed25519', 7) + line('ssh-rsa', 7) } });
  ok(await s.call('generateSeedboxKey'));
  const result = ok(await s.call('testSeedbox', { seedbox: details({ keySource: 'generated' }) }));
  assert.deepEqual([result.ok, result.reason], [false, 'host-key-changed']);
});

test('host keys are matched by name and port, and user names cannot be options', () => {
  const text = `# note\n${line('ssh-ed25519', 1)}${line('ssh-rsa', 2, `[${HOST}]:2222`)}${line('ssh-rsa', 3, 'other.example.com')}`;
  assert.deepEqual(hostKeys(text, { host: HOST, port: 22 }).map((k) => k.type), ['ssh-ed25519']);
  assert.deepEqual(hostKeys(text, { host: HOST, port: 2222 }).map((k) => k.type), ['ssh-rsa']);
  for (const user of ['-Fconfig', '-oProxyCommand=x', '-']) assert.ok(validateSeedbox(details({ user })).some((e) => e.field === 'user'), user);
  assert.ok(!validateSeedbox(details({ user: 'a-b.c_d' })).some((e) => e.field === 'user'));
});

test('the seedbox test never asks a private address', async (t) => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:192.168.1.1', 'not-an-ip']) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['93.184.216.34', '172.32.0.1', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  let fetched = 0;
  for (const [addresses, api] of [[['93.184.216.34', '10.0.0.1'], { reachable: false, status: null, notPublic: true }], [['93.184.216.34'], { reachable: true, status: 401 }]]) {
    const s = setUp(t, {
      backend: { sshExec: fakeSsh({ key: 1 }), lookupImpl: async () => addresses.map((a) => ({ address: a })), fetchImpl: async () => { fetched += 1; return { status: 401 }; } },
    });
    ok(await s.call('generateSeedboxKey'));
    const seedbox = details({ keySource: 'generated', qbtUrl: 'https://box.example.com/qbittorrent', qbtUsername: 'me' });
    assert.deepEqual(ok(await s.call('testSeedbox', { seedbox })).api, api);
  }
  assert.equal(fetched, 1);
});

test('demo mode ends with the app, and installed copies ignore the developer switches', async (t) => {
  const s = setUp(t);
  ok(await s.call('setDemo', { on: true }));
  assert.equal(ok(await s.call('getState')).demo, true);
  assert.ok(!('demo' in s.settings.get()));
  assert.equal(ok(await setUp(t, { backend: { settings: s.settings } }).call('getState')).demo, false);
  const main = read('gui/src/main/main.js');
  assert.match(main, /const screenshotDir = app\.isPackaged \? '' :/);
  assert.match(main, /const forcedDemo = !app\.isPackaged &&/);
  const { electronFuses } = JSON.parse(read('gui/package.json')).build;
  assert.deepEqual([electronFuses.runAsNode, electronFuses.enableNodeOptionsEnvironmentVariable, electronFuses.enableNodeCliInspectArguments, electronFuses.onlyLoadAppFromAsar], [false, false, false, true]);
});

test('keys the apps print are hidden from logs', async (t) => {
  const keys = { sonarr: 'a1b2c3d4e5f60718', bazarr: 'ffeeddccbbaa0099' };
  const s = setUp(t, { backend: { docker: { compose: async () => ({ ok: true, stdout: `started with ${keys.sonarr}\nusing ${keys.bazarr}\n`, stderr: '' }) } } });
  await s.write();
  fs.writeFileSync(path.join(s.installDir, 'config/sonarr/config.xml'), `<Config><ApiKey>${keys.sonarr}</ApiKey></Config>`);
  fs.mkdirSync(path.join(s.installDir, 'config/bazarr/config'), { recursive: true });
  fs.writeFileSync(path.join(s.installDir, 'config/bazarr/config/config.yaml'), `auth:\n  apikey: ${keys.bazarr}\n`);
  const { lines } = ok(await s.call('getLogs', { service: 'sonarr' }));
  assert.deepEqual(lines, ['started with [hidden]', 'using [hidden]']);
  for (const text of ['<ApiKey>hunter2222</ApiKey>', 'sent Bearer hunter2222', 'pwd=hunter2222']) assert.doesNotMatch(redactSecrets(text), /hunter2222/, text);
});

test('the documentation does not promise what the app does not do', () => {
  const gui = read('gui/README.md');
  assert.doesNotMatch(gui, /which never updates itself|never asked for or\s+stored/);
  assert.doesNotMatch(read('README.md'), /with rollback if the update/);
  assert.doesNotMatch(read('gui/src/core/config.js') + read('gui/src/renderer/index.html'), /Updates? (?:your|my) apps every night/);
  for (const file of ['CHANGELOG.md', 'README.md', 'gui/README.md']) assert.doesNotMatch(read(file), /\b(?:Claude|Gemini|ChatGPT)\b/, file);
});

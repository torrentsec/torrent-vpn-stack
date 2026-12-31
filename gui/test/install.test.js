'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const install = require('../src/core/install');
const { parseEnv } = require('../src/core/env');
const { REPO_ROOT, SEEDBOX_SERVICE, sampleKey, tempDir } = require('./helpers');

const posix = process.platform !== 'win32';
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const exists = (...parts) => fs.existsSync(path.join(...parts));

async function setUp(t, choices = {}) {
  const root = tempDir(t);
  const installDir = path.join(root, 'stack');
  const key = sampleKey();
  const write = (more = {}) => install.writeInstall({ installDir, templateDir: REPO_ROOT, choices: more });
  const result = await write({ wireguardPrivateKey: key, services: ['sonarr'], ...choices });
  return { root, installDir, key, write, result };
}

test('planInstall is pure and reports problems', () => {
  const choices = Object.freeze({ services: Object.freeze(['sonarr', 'watchtower']), bindAddress: '0.0.0.0' });
  const plan = install.planInstall(choices);
  assert.deepEqual(plan.services, ['qbittorrent', 'gluetun', 'sonarr', 'watchtower']);
  assert.deepEqual(plan.ports, [8080, 8989]);
  assert.equal(plan.warnings.length, 2);
  assert.ok(plan.valid);
  assert.equal(install.planInstall({ wireguardPrivateKey: 'nope' }).errors[0].field, 'wireguardPrivateKey');
  assert.equal(install.planInstall({ qbtPort: 8989, services: ['sonarr'] }).valid, false);
  assert.equal(install.planInstall({ qbtPort: 'abc' }).valid, false);
  for (const qbtPort of [8000, 9999]) assert.equal(install.planInstall({ qbtPort }).valid, false, 'used by the VPN itself');
  assert.deepEqual(install.planInstall({ services: ['plex', 'jellyfin'] }).ports, [8080, 8096, 32400]);
  assert.equal(install.planInstall({ qbtPort: 32400, services: ['plex'] }).valid, false);
  assert.equal(install.planInstall({ qbtPort: 32400, services: ['jellyfin'] }).valid, true);
});

test('writeInstall creates the marker, templates, .env and folders', async (t) => {
  const { installDir, key } = await setUp(t);
  const marker = JSON.parse(read(installDir, '.stack-setup.json'));
  assert.equal(marker.app, 'Stack Setup');
  assert.equal(marker.version, require('../package.json').version);
  assert.ok(Date.parse(marker.createdAt));
  assert.deepEqual(marker.services, ['qbittorrent', 'gluetun', 'sonarr']);
  assert.ok(!read(installDir, '.stack-setup.json').includes(key));

  assert.equal(read(installDir, 'compose.yaml'), read(REPO_ROOT, 'compose.yaml'));
  const services = fs.readdirSync(path.join(REPO_ROOT, 'services'));
  assert.deepEqual(fs.readdirSync(path.join(installDir, 'services')), services);

  const env = parseEnv(read(installDir, '.env'));
  assert.equal(env.WIREGUARD_PRIVATE_KEY, key);
  assert.equal(env.COMPOSE_PROFILES, 'sonarr');
  assert.match(env.GSP_GTN_API_KEY, /^\w{32}$/);
  if (posix) assert.equal(fs.statSync(path.join(installDir, '.env')).mode & 0o777, 0o600);

  for (const f of ['qbittorrent', 'prowlarr', 'sonarr', 'radarr', 'lidarr', 'bazarr', 'jellyfin', 'plex', 'seerr', 'seedbox-pull']) assert.ok(exists(installDir, 'config', f), f);
  for (const f of ['incomplete', 'tv', 'movies', 'music']) assert.ok(exists(installDir, 'data/torrents', f), f);
  for (const f of ['tv', 'movies', 'music']) assert.ok(exists(installDir, 'data/media', f), f);
});

test('running again keeps secrets, additions and the creation date', async (t) => {
  const { installDir, key, write } = await setUp(t);
  const envFile = path.join(installDir, '.env');
  const before = parseEnv(read(envFile));
  const { createdAt } = JSON.parse(read(installDir, '.stack-setup.json'));
  fs.appendFileSync(envFile, '# my note\nMY_KEY=1\n');
  fs.chmodSync(envFile, 0o644);
  await write({ services: ['radarr'], wireguardPrivateKey: '' });
  const after = parseEnv(read(envFile));
  assert.equal(after.WIREGUARD_PRIVATE_KEY, key);
  assert.equal(after.GSP_GTN_API_KEY, before.GSP_GTN_API_KEY);
  assert.equal(after.COMPOSE_PROFILES, 'radarr');
  assert.equal(after.MY_KEY, '1');
  assert.match(read(envFile), /# my note/);
  if (posix) assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
  assert.equal(JSON.parse(read(installDir, '.stack-setup.json')).createdAt, createdAt);

  const replacement = sampleKey();
  await write({ wireguardPrivateKey: replacement });
  assert.equal(parseEnv(read(envFile)).WIREGUARD_PRIVATE_KEY, replacement);
});

test('a leftover flaresolverr profile and service file from an older version are harmless', async (t) => {
  const { installDir, write } = await setUp(t);
  const envFile = path.join(installDir, '.env');
  fs.writeFileSync(envFile, read(envFile).replace(/^COMPOSE_PROFILES=.*$/m, 'COMPOSE_PROFILES=prowlarr,flaresolverr,sonarr'));
  fs.writeFileSync(path.join(installDir, 'services/flaresolverr.yaml'), 'services: {}\n');
  assert.equal(parseEnv(read(envFile)).COMPOSE_PROFILES, 'prowlarr,flaresolverr,sonarr');

  const expected = ['qbittorrent', 'gluetun', 'prowlarr', 'sonarr'];
  assert.deepEqual((await install.readInstall(installDir)).services, expected);
  // Changing another setting still works, and so does choosing the replacement.
  assert.deepEqual((await write({ qbtPort: 9090 })).marker.services, expected);
  await write({ services: ['prowlarr', 'byparr', 'sonarr'] });
  assert.equal(parseEnv(read(envFile)).COMPOSE_PROFILES, 'prowlarr,byparr,sonarr');

  await install.uninstall({ installDir, deleteData: false });
  assert.ok(!exists(installDir, 'services'));
});

test('writeInstall refuses bad keys, unsafe folders and other projects', async (t) => {
  const dir = tempDir(t);
  const attempt = (installDir, choices, homedir) => install.writeInstall({ installDir, templateDir: REPO_ROOT, choices, homedir });
  const choices = { wireguardPrivateKey: sampleKey() };
  await assert.rejects(attempt(path.join(dir, 'a'), {}), { code: 'INVALID_WIREGUARD_KEY' });
  await assert.rejects(attempt(path.join(dir, 'a'), { wireguardPrivateKey: 'x' }), { code: 'INVALID_CHOICES' });
  assert.ok(!exists(dir, 'a'));
  await assert.rejects(attempt(dir, choices, dir), { code: 'UNSAFE_PATH' });
  await assert.rejects(attempt('relative', choices), { code: 'UNSAFE_PATH' });
  fs.writeFileSync(path.join(dir, 'compose.yaml'), 'services: {}\n');
  await assert.rejects(attempt(dir, choices), { code: 'FOLDER_IN_USE' });
  assert.equal(read(dir, 'compose.yaml'), 'services: {}\n');
});

test('readInstall never returns secrets', async (t) => {
  const { root, installDir, key } = await setUp(t, { qbtUsername: 'me', qbtPassword: 'hunter22' });
  const result = await install.readInstall(installDir);
  assert.equal(result.hasWireGuardKey, true);
  assert.equal(result.hasApiKey, true);
  assert.equal(result.hasQbtLogin, true);
  assert.deepEqual(result.services, ['qbittorrent', 'gluetun', 'sonarr']);
  const text = JSON.stringify(result);
  for (const secret of [key, 'hunter22', parseEnv(read(installDir, '.env')).GSP_GTN_API_KEY]) assert.ok(!text.includes(secret));
  assert.equal(await install.readInstall(root), null);
});

const FORWARDED = 'INFO [port forwarding] port forwarded is 51234\n';

function fakeDocker({ gluetun = 'healthy', qbittorrent = 'running', logs = FORWARDED, extra = [] } = {}) {
  const rows = [
    { Service: 'gluetun', State: 'running', Health: gluetun },
    { Service: 'qbittorrent', State: qbittorrent, Health: '' },
    { Service: 'sonarr', State: 'running', Health: 'healthy' },
    ...extra,
  ];
  return { compose: async (dir, args) => ({ ok: true, code: 0, stderr: '', stdout: args[0] === 'ps' ? JSON.stringify(rows) : logs }) };
}

test('verifyInstall verdicts', async (t) => {
  const { installDir } = await setUp(t, { qbtPort: 9090 });
  let url;
  const verify = (docker, options = {}) => install.verifyInstall({
    docker, installDir, attempts: 1, fetchImpl: async (u) => { url = u; return { status: 401 }; }, ...options,
  });
  const good = await verify(fakeDocker());
  assert.equal(good.verdict, 'protected');
  assert.ok(good.checks.every((c) => c.ok && c.label && c.detail));
  assert.equal(url, 'http://127.0.0.1:9090');

  assert.equal((await verify(fakeDocker({ logs: 'nothing' }))).verdict, 'running-unverified');
  assert.equal((await verify(fakeDocker({ gluetun: 'starting' }))).verdict, 'running-unverified');
  assert.equal((await verify(fakeDocker({ gluetun: '' }))).verdict, 'running-unverified');
  assert.equal((await verify(fakeDocker({ gluetun: 'unhealthy' }))).verdict, 'running-unverified');
  assert.equal((await verify(fakeDocker({ qbittorrent: 'exited' }))).verdict, 'not-running');
  assert.equal((await verify({ compose: async () => { throw new Error('no docker'); } })).verdict, 'not-running');

  const web = (r) => r.checks.find((c) => c.id === 'qbittorrent-web').ok;
  assert.equal(web(await verify(fakeDocker(), { fetchImpl: async () => ({ status: 502 }) })), false);
  assert.equal(web(await verify(fakeDocker(), { fetchImpl: async () => { throw new Error('refused'); } })), false);
});

test('verifyInstall retries until everything is ready, then stops', async (t) => {
  const { installDir } = await setUp(t);
  let sleeps = 0;
  const run = (readyAfter, attempts) => install.verifyInstall({
    installDir,
    attempts,
    docker: { compose: (...args) => fakeDocker({ gluetun: sleeps >= readyAfter ? 'healthy' : 'starting' }).compose(...args) },
    fetchImpl: async () => ({ status: 200 }),
    sleepImpl: async () => { sleeps += 1; },
  });
  assert.equal((await run(2, 10)).verdict, 'protected');
  assert.equal(sleeps, 2);
  sleeps = 0;
  assert.equal((await run(99, 3)).verdict, 'running-unverified');
  assert.equal(sleeps, 2);
});

const ADDRESS = { wireguardAddresses: '10.64.0.2/32' };

/** Install with a provider, then check it against a stand-in for Docker. */
async function verifyWith(t, choices, docker = {}, options = {}) {
  const s = await setUp(t, choices);
  const calls = [];
  let sleeps = 0;
  const fake = fakeDocker(docker);
  const result = await install.verifyInstall({
    installDir: s.installDir,
    attempts: 3,
    docker: { compose: (dir, args) => { calls.push(args[0]); return fake.compose(dir, args); } },
    fetchImpl: async () => ({ status: 200 }),
    sleepImpl: async () => { sleeps += 1; },
    ...options,
  });
  return { ...s, result, calls, sleeps, incoming: result.checks[2] };
}

test('verifyInstall: no port forwarding is never "protected"', async (t) => {
  for (const provider of ['mullvad', 'ivpn']) {
    // Even a port in the logs does not count.
    const { result, sleeps, incoming } = await verifyWith(t, { provider, ...ADDRESS });
    assert.equal(result.verdict, 'running-no-port-forwarding');
    assert.match(result.headline, /protected by the VPN.*seeding is limited/);
    assert.equal(incoming.ok, false);
    assert.equal(sleeps, 0, 'nothing to wait for');
  }
  assert.equal((await verifyWith(t, { provider: 'mullvad', ...ADDRESS }, { gluetun: 'unhealthy' })).result.verdict, 'running-unverified');
  assert.equal((await verifyWith(t, { provider: 'mullvad', ...ADDRESS }, { qbittorrent: 'exited' })).result.verdict, 'not-running');
});

test('verifyInstall: an entered port is named but not claimed as tested', async (t) => {
  const airvpn = { provider: 'airvpn', ...ADDRESS, wireguardPresharedKey: sampleKey(), forwardedPort: '45678' };
  const { result, calls, incoming } = await verifyWith(t, airvpn, { logs: '' });
  assert.equal(result.verdict, 'protected');
  assert.equal(result.pfType, 'static');
  assert.match(incoming.detail, /45678, which you entered. It has not been tested/);
  assert.match(result.detail, /45678.*not been tested/);
  assert.doesNotMatch(incoming.detail, /opened|Proton/);
  assert.ok(!calls.includes('logs'));
  assert.equal((await verifyWith(t, airvpn, { gluetun: 'starting' })).result.verdict, 'running-unverified');
});

test('verifyInstall: a missing or expired Windscribe port is not "protected"', async (t) => {
  const windscribe = { provider: 'windscribe', ...ADDRESS };
  const missing = await verifyWith(t, windscribe);
  assert.equal(missing.result.verdict, 'running-unverified');
  assert.match(missing.incoming.detail, /not set/);
  const dated = { ...windscribe, forwardedPort: '40000', forwardedPortExpires: '2099-01-03' };
  const current = await verifyWith(t, dated, {}, { now: new Date(2099, 0, 3, 23) });
  assert.equal(current.result.verdict, 'protected');
  assert.match(current.incoming.detail, /runs out on 2099-01-03/);
  const expired = await verifyWith(t, dated, {}, { now: new Date(2099, 0, 4) });
  assert.equal(expired.result.verdict, 'running-unverified');
  assert.match(expired.incoming.detail, /expired on 2099-01-03/);
});

test('verifyInstall: PIA needs evidence of a port, like ProtonVPN', async (t) => {
  const pia = { provider: 'pia', wireguardPrivateKey: '', openvpnUser: 'p1', openvpnPassword: 'secret99' };
  const { result, incoming, installDir } = await verifyWith(t, pia);
  assert.equal(result.verdict, 'protected');
  assert.equal(incoming.detail, 'Private Internet Access opened port 51234 for you.');
  assert.equal((await verifyWith(t, pia, { logs: '' })).result.verdict, 'running-unverified');
  const summary = await install.readInstall(installDir);
  assert.equal(summary.settings.provider, 'pia');
  assert.equal(summary.hasVpnCredentials, true);
  assert.equal(summary.hasWireGuardKey, false);
  assert.ok(!JSON.stringify(summary).includes('secret99'));
});

test('an install from before other providers were supported still works', async (t) => {
  const { installDir, key, write } = await setUp(t);
  const old = `WIREGUARD_PRIVATE_KEY=${key}\nGSP_GTN_API_KEY=abc\nCOMPOSE_PROFILES=\n`;
  fs.writeFileSync(path.join(installDir, '.env'), old);
  const summary = await install.readInstall(installDir);
  assert.equal(summary.settings.provider, 'protonvpn');
  assert.equal(summary.hasVpnCredentials, true);
  const result = await install.verifyInstall({ installDir, docker: fakeDocker(), attempts: 1, fetchImpl: async () => ({ status: 200 }) });
  assert.equal(result.verdict, 'protected');
  await write({ services: ['sonarr'] });
  const env = parseEnv(read(installDir, '.env'));
  assert.equal(env.WIREGUARD_PRIVATE_KEY, key);
  assert.equal(env.GSP_GTN_API_KEY, 'abc');
  assert.equal(env.VPN_PROVIDER, 'protonvpn');
});

test('writeInstall names the setting a provider still needs', async (t) => {
  const { installDir, write } = await setUp(t);
  const before = read(installDir, '.env');
  await assert.rejects(write({ provider: 'mullvad', wireguardPrivateKey: sampleKey() }), { code: 'INVALID_CHOICES', field: 'wireguardAddresses' });
  await assert.rejects(write({ provider: 'mullvad', ...ADDRESS }), { code: 'INVALID_CHOICES', field: 'wireguardPrivateKey' });
  await assert.rejects(write({ provider: 'nope' }), { code: 'INVALID_CHOICES' });
  assert.equal(read(installDir, '.env'), before);
});

test('findForwardedPort uses only current evidence', () => {
  const find = install.findForwardedPort;
  assert.equal(find(FORWARDED), 51234);
  assert.equal(find('ports forwarded are 40000 and 40001'), 40000);
  assert.equal(find(`${FORWARDED}port forwarded is 40000`), 40000);
  assert.equal(find(`${FORWARDED}INFO [port forwarding] stopping`), null);
  assert.equal(find(`${FORWARDED}ERROR [vpn] starting port forwarding service: refused`), null);
  assert.equal(find('port forwarded is 99999'), null);
  assert.equal(find(undefined), null);
});

test('extractQbtTempPassword returns the latest password', () => {
  const line = (p) => `qbittorrent  | The WebUI administrator password was not set. A temporary password is provided for this session: ${p}\n`;
  assert.equal(install.extractQbtTempPassword(line('AbC123xyz') + line('NewPass99')), 'NewPass99');
  assert.equal(install.extractQbtTempPassword('nothing here'), null);
});

test('backupConfig copies settings and does not follow links', async (t) => {
  const { root, installDir } = await setUp(t);
  fs.writeFileSync(path.join(installDir, 'config/sonarr/app.db'), 'db');
  fs.writeFileSync(path.join(root, 'outside.txt'), 'private');
  if (posix) fs.symlinkSync(path.join(root, 'outside.txt'), path.join(installDir, 'config/link'));
  const options = { installDir, destDir: path.join(root, 'backups'), now: new Date('2026-01-02T03:04:05Z') };
  const result = await install.backupConfig(options);
  assert.equal(path.basename(result.path), 'stack-setup-backup-20260102-030405');
  assert.equal(result.fileCount, 7); // .env, sonarr db, recyclarr.yml, 4 seeded config.xml
  assert.equal(result.complete, true);
  assert.equal(read(result.path, 'config/sonarr/app.db'), 'db');
  assert.equal(read(result.path, '.env'), read(installDir, '.env'));
  assert.ok(!exists(result.path, 'config/link'));
  assert.ok(!exists(result.path, 'data'));
  if (posix) {
    assert.equal(result.skipped.length, 1);
    assert.equal(fs.statSync(result.path).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(result.path, '.env')).mode & 0o777, 0o600);
  }
  assert.notEqual((await install.backupConfig(options)).path, result.path);
  await assert.rejects(install.backupConfig({ installDir, destDir: path.join(installDir, 'config/b') }), { code: 'UNSAFE_PATH' });
  await assert.rejects(install.backupConfig({ installDir: tempDir(t), destDir: root }), { code: 'NOTHING_TO_BACK_UP' });
});

test('uninstall refuses folders it does not manage', async (t) => {
  const { root, installDir } = await setUp(t);
  const refuse = (dir, code, homedir) => assert.rejects(install.uninstall({ installDir: dir, deleteData: true, homedir }), { code });
  await refuse(installDir, 'UNSAFE_PATH', installDir);
  await refuse(installDir, 'UNSAFE_PATH', path.join(installDir, 'config'));
  await refuse(os.homedir(), 'UNSAFE_PATH');
  await refuse(path.parse(root).root, 'UNSAFE_PATH');
  await refuse('stack', 'UNSAFE_PATH');
  await refuse(root, 'NOT_MANAGED');
  if (posix) {
    fs.symlinkSync(installDir, path.join(root, 'alias'));
    await refuse(path.join(root, 'alias'), 'UNSAFE_PATH', installDir);
  }
  fs.writeFileSync(path.join(installDir, '.stack-setup.json'), '{"app":"Other"}');
  await refuse(installDir, 'NOT_MANAGED');
  fs.rmSync(path.join(installDir, '.stack-setup.json'));
  await refuse(installDir, 'NOT_MANAGED');
  assert.ok(exists(installDir, 'config') && exists(installDir, '.env') && exists(installDir, 'compose.yaml'));
});

test('uninstall keeping data allows a later install to resume', async (t) => {
  const { installDir, key, write } = await setUp(t);
  fs.writeFileSync(path.join(installDir, 'data/media/tv/show.mkv'), 'x');
  const { removed } = await install.uninstall({ installDir, deleteData: false });
  assert.deepEqual(fs.readdirSync(installDir).sort(), ['.env', 'config', 'data']);
  assert.ok(removed.includes(path.join(installDir, 'compose.yaml')));
  await write({});
  assert.equal(parseEnv(read(installDir, '.env')).WIREGUARD_PRIVATE_KEY, key);
  assert.ok(exists(installDir, 'data/media/tv/show.mkv'));
});

test('uninstall deleting data leaves files it did not create', async (t) => {
  const { installDir } = await setUp(t);
  fs.writeFileSync(path.join(installDir, 'notes.txt'), 'mine');
  fs.writeFileSync(path.join(installDir, 'services/custom.yaml'), 'mine');
  const plan = await install.uninstallPlan({ installDir, deleteData: true });
  assert.ok(exists(installDir, 'config'), 'planning removes nothing');
  const { removed } = await install.uninstall({ installDir, deleteData: true });
  // The emptied folders go too; the plan lists files, not empty folders.
  assert.deepEqual(removed, [...plan.remove, path.join(installDir, 'scripts'), path.join(installDir, 'media-gateway')]);
  assert.deepEqual(fs.readdirSync(installDir).sort(), ['notes.txt', 'services']);
  assert.deepEqual(fs.readdirSync(path.join(installDir, 'services')), ['custom.yaml']);
});

test('uninstall never deletes outside the install folder', async (t) => {
  const { root, installDir, write } = await setUp(t);
  const media = path.join(root, 'media');
  await write({ dataDir: media });
  fs.writeFileSync(path.join(media, 'film.mkv'), 'x');
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'sub/keep.txt'), 'x');
  if (posix) {
    fs.symlinkSync(outside, path.join(installDir, 'config/link'));
    fs.symlinkSync(outside, path.join(installDir, 'jump'));
  }
  const { removed, kept } = await install.uninstall({ installDir, deleteData: true });
  assert.ok(kept.includes(media));
  assert.ok(exists(media, 'film.mkv'));
  assert.ok(exists(outside, 'sub/keep.txt'));
  assert.ok(removed.every((p) => p.startsWith(installDir + path.sep)));
});

test('separate download folders are created, watched and never deleted', async (t) => {
  const { fetchDownloads } = require('../src/core/downloads');
  const { root, installDir, write } = await setUp(t);
  assert.deepEqual((await install.readInstall(installDir)).settings.stagingDirs, []);
  const drive = path.join(root, 'drive');
  await write({ moviesDataDir: drive });
  const staging = path.join(drive, 'torrents', 'movies');
  assert.ok(exists(staging));
  assert.ok(!exists(drive, 'torrents/tv'), 'TV stays in the data folder');
  fs.writeFileSync(path.join(staging, '.seedbox-pull.partial-1'), 'abc');
  const { configDir, dataDir, stagingDirs } = (await install.readInstall(installDir)).settings;
  assert.deepEqual(stagingDirs, [staging]);
  assert.equal((await install.livePullStatus(configDir, dataDir, stagingDirs)).copyingBytes, 3);
  assert.equal((await fetchDownloads({ configDir, dataDir, stagingDirs, mode: 'seedbox' })).copyingBytes, 3);
  // A folder already covered by the data folder is not counted twice.
  const covered = path.join(dataDir, 'torrents', 'movies');
  fs.writeFileSync(path.join(covered, '.seedbox-pull.partial-2'), 'abcd');
  assert.equal((await install.livePullStatus(configDir, dataDir, [covered])).partialCount, 1);
  const { kept } = await install.uninstall({ installDir, deleteData: true });
  assert.ok(kept.includes(staging));
  assert.ok(exists(staging, '.seedbox-pull.partial-1'));
});

test('uninstall does not go through a linked parent folder', { skip: !posix }, async (t) => {
  const { root, installDir } = await setUp(t);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(path.join(outside, 'sub'), { recursive: true });
  fs.symlinkSync(outside, path.join(installDir, 'jump'));
  fs.appendFileSync(path.join(installDir, '.env'), 'CONFIG_DIR=./jump/sub\nDATA_DIR=.\n');
  const { kept } = await install.uninstall({ installDir, deleteData: true });
  assert.ok(exists(outside, 'sub'));
  assert.ok(exists(installDir), 'a data folder equal to the install folder is not removed');
  assert.ok(kept.includes(path.join(installDir, 'jump/sub')));
});

test('the setup script creates the same settings folders', () => {
  const [, list] = /"\$config_dir"\/\{([a-z,-]+)\}/.exec(read(REPO_ROOT, 'scripts/setup.sh'));
  assert.deepEqual(list.split(','), [...install.CONFIG_FOLDERS]);
});

test('restoreBackup puts settings back and keeps a safety copy', async (t) => {
  const { root, installDir } = await setUp(t);
  fs.writeFileSync(path.join(installDir, 'config/sonarr/app.db'), 'original');
  const backup = await install.backupConfig({ installDir, destDir: path.join(root, 'backups') });
  fs.writeFileSync(path.join(installDir, 'config/sonarr/app.db'), 'changed');
  fs.appendFileSync(path.join(installDir, '.env'), 'MY_KEY=changed\n');
  const result = await install.restoreBackup({ installDir, backupDir: backup.path });
  assert.equal(read(installDir, 'config/sonarr/app.db'), 'original');
  assert.doesNotMatch(read(installDir, '.env'), /MY_KEY=changed/);
  assert.ok(exists(result.safetyBackup, '.env'));
  assert.equal(read(result.safetyBackup, 'config/sonarr/app.db'), 'changed');
  if (posix) assert.equal(fs.statSync(path.join(installDir, '.env')).mode & 0o777, 0o600);
  await assert.rejects(
    install.restoreBackup({ installDir, backupDir: root }),
    { code: 'NOT_A_BACKUP' },
  );
  await assert.rejects(
    install.restorePlan({ installDir, backupDir: path.join(installDir, 'config') }),
    { code: 'UNSAFE_PATH' },
  );
});

test('hardware transcoding writes and removes the compose override', async (t) => {
  const { installDir, write } = await setUp(t, { services: ['jellyfin'] });
  assert.ok(!exists(installDir, 'compose.transcoding.yaml'));
  await write({ services: ['jellyfin'], hwTranscoding: true });
  const override = read(installDir, 'compose.transcoding.yaml');
  assert.match(override, /jellyfin:/);
  assert.match(override, /\/dev\/dri:\/dev\/dri/);
  assert.doesNotMatch(override, /plex:/);
  let env = parseEnv(read(installDir, '.env'));
  assert.equal(env.HW_TRANSCODING, 'on');
  assert.equal(env.COMPOSE_FILE, 'compose.yaml:compose.transcoding.yaml');
  assert.equal((await install.readInstall(installDir)).settings.hwTranscoding, true);
  // Kept when later choices do not mention it, removed when turned off.
  await write({ services: ['jellyfin', 'plex'] });
  assert.match(read(installDir, 'compose.transcoding.yaml'), /plex:/);
  await write({ services: ['jellyfin'], hwTranscoding: false });
  assert.ok(!exists(installDir, 'compose.transcoding.yaml'));
  env = parseEnv(read(installDir, '.env'));
  assert.equal(env.COMPOSE_FILE, '');
});

test('live pull status reflects partials and ledger over a stale status file', async (t) => {
  const { livePullStatus } = require('../src/core/install');
  const dir = tempDir(t);
  const configDir = path.join(dir, 'config');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(path.join(configDir, 'seedbox-pull'), { recursive: true });
  fs.mkdirSync(path.join(dataDir, 'torrents', 'tv', 'Show'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'seedbox-pull', 'ledger.tsv'), 'tv/a.mkv\t1\t1\ntv/b.mkv\t2\t2\n');
  fs.writeFileSync(path.join(dataDir, 'torrents', 'tv', 'Show', '.seedbox-pull.partial-1'), Buffer.alloc(4321));
  const live = await livePullStatus(configDir, dataDir);
  assert.deepEqual(live, { copying: true, copyingBytes: 4321, partialCount: 1, ledgerFiles: 2 });
});

test('a partial file left behind does not count as copying', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'data/torrents/tv/.seedbox-pull.hold/Show/S01/.seedbox-pull.partial-1-1');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'abc');
  const copying = async () => (await install.livePullStatus(path.join(dir, 'config'), path.join(dir, 'data'))).copying;
  assert.equal(await copying(), true);
  const old = new Date(Date.now() - 3600e3);
  fs.utimesSync(file, old, old);
  assert.equal(await copying(), false);
});

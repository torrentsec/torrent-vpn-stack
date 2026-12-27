'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const install = require('../src/core/install');
const { parseEnv } = require('../src/core/env');
const { REPO_ROOT, sampleKey, tempDir } = require('./helpers');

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
});

test('writeInstall creates the marker, templates, .env and folders', async (t) => {
  const { installDir, key } = await setUp(t);
  const marker = JSON.parse(read(installDir, '.stack-setup.json'));
  assert.equal(marker.app, 'Stack Setup');
  assert.equal(marker.version, '0.1.0');
  assert.ok(Date.parse(marker.createdAt));
  assert.deepEqual(marker.services, ['qbittorrent', 'gluetun', 'sonarr']);
  assert.ok(!read(installDir, '.stack-setup.json').includes(key));

  assert.equal(read(installDir, 'compose.yaml'), read(REPO_ROOT, 'compose.yaml'));
  assert.deepEqual(fs.readdirSync(path.join(installDir, 'services')), fs.readdirSync(path.join(REPO_ROOT, 'services')));

  const env = parseEnv(read(installDir, '.env'));
  assert.equal(env.WIREGUARD_PRIVATE_KEY, key);
  assert.equal(env.COMPOSE_PROFILES, 'sonarr');
  assert.match(env.GSP_GTN_API_KEY, /^\w{32}$/);
  if (posix) assert.equal(fs.statSync(path.join(installDir, '.env')).mode & 0o777, 0o600);

  for (const f of ['qbittorrent', 'prowlarr', 'sonarr', 'radarr', 'lidarr', 'bazarr', 'jellyfin', 'seerr']) assert.ok(exists(installDir, 'config', f), f);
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
  assert.equal(result.fileCount, 2);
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
  assert.deepEqual(removed, plan.remove);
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

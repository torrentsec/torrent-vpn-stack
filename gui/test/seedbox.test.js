'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const env = require('../src/core/env');
const install = require('../src/core/install');
const {
  SEEDBOX_PROVIDERS, cleanupLimits, deriveHttpBase, describePull, generateSeedboxKey, parsePullStatus, parseQbtUrl, validateSeedbox,
} = require('../src/core/seedbox');
const { assessProtection } = require('../src/main/protection');
const { REPO_ROOT, tempDir } = require('./helpers');

const details = (more = {}) => ({
  provider: 'ultra', host: 'seedbox.example.com', port: 22, user: 'alex',
  remoteDir: '/downloads/completed', qbtUrl: 'https://alex.server.usbx.me/qbittorrent',
  qbtUsername: 'alex', keySource: 'generated', keyPath: '', ...more,
});

test('seedbox providers are ranked by fit and state incompatibilities plainly', () => {
  assert.deepEqual(SEEDBOX_PROVIDERS.map((p) => p.id), [
    'ultra', 'seedhost', 'pulsed-media', 'whatbox', 'feral', 'rapidseedbox', 'other',
  ]);
  for (const provider of SEEDBOX_PROVIDERS) {
    for (const field of ['displayName', 'price', 'storage', 'traffic', 'apiHint', 'drawback']) {
      assert.ok(provider[field], `${provider.id} ${field}`);
    }
  }
  assert.match(SEEDBOX_PROVIDERS.find((p) => p.id === 'seedhost').drawback, /HD1.*no SSH.*cannot be used/);
  assert.match(SEEDBOX_PROVIDERS.find((p) => p.id === 'rapidseedbox').drawback, /Lean plans have no SSH shell/);
  assert.match(SEEDBOX_PROVIDERS.find((p) => p.id === 'pulsed-media').apiHint, /Confirm.*before paying/);
});

test('seedbox details and qBittorrent addresses are checked', () => {
  assert.deepEqual(validateSeedbox(details()), []);
  const fields = (more) => validateSeedbox(details(more)).map((e) => e.field);
  assert.deepEqual(fields({ host: 'not a host' }), ['host']);
  assert.deepEqual(fields({ port: 0 }), ['port']);
  assert.deepEqual(fields({ user: 'two words' }), ['user']);
  assert.deepEqual(fields({ remoteDir: 'downloads/completed' }), ['remoteDir']);
  assert.deepEqual(fields({ remoteDir: '/' }), ['remoteDir']);
  assert.deepEqual(fields({ qbtUrl: 'http://seedbox.example.com/qbittorrent' }), ['qbtUrl']);
  assert.deepEqual(fields({ qbtUsername: '' }), ['qbtUsername']);
  assert.deepEqual(parseQbtUrl('https://ds12345.seedhost.eu/alex/qbittorrent/'), {
    protocol: 'https:', host: 'ds12345.seedhost.eu', port: 443, urlBase: '/alex/qbittorrent', ssl: true,
  });
  assert.deepEqual(parseQbtUrl('https://seedbox.example.com:8443'), {
    protocol: 'https:', host: 'seedbox.example.com', port: 8443, urlBase: '', ssl: true,
  });
  assert.equal(parseQbtUrl('seedbox.example.com'), null);
});

test('seedbox cleanup limits are optional, positive and bounded', () => {
  const fields = (more) => validateSeedbox(details(more)).map((e) => e.field);
  for (const value of [undefined, null, '', 1.5, '1.5', 100]) assert.deepEqual(fields({ cleanupRatio: value }), [], String(value));
  for (const value of [0, -1, 100.1, 'abc', '1,5', NaN]) assert.deepEqual(fields({ cleanupRatio: value }), ['cleanupRatio'], String(value));
  for (const value of [undefined, 0.5, '3.5', 3650]) assert.deepEqual(fields({ cleanupSeedDays: value }), [], String(value));
  for (const value of [0, -2, 3651, 'soon', Infinity]) assert.deepEqual(fields({ cleanupSeedDays: value }), ['cleanupSeedDays'], String(value));
});

test('cleanupLimits reads .env values and falls back to the defaults', () => {
  const limits = (ratio, days) => cleanupLimits({ SEEDBOX_CLEANUP_RATIO: ratio, SEEDBOX_CLEANUP_SEED_DAYS: days });
  const defaults = { ratio: 1.5, seedDays: 3.5, seedingMinutes: 5040 };
  assert.deepEqual(cleanupLimits(), defaults);
  for (const bad of ['', '0', '0.0', '-1', 'abc', '1.2.3', '.', '1e3']) assert.deepEqual(limits(bad, bad), defaults, bad);
  assert.deepEqual(limits('2', '10'), { ratio: 2, seedDays: 10, seedingMinutes: 14400 });
  assert.equal(limits('2', '0.0001').seedingMinutes, 1, 'never zero minutes');
  assert.equal(limits('2', '3.3').seedingMinutes, 4752, 'no floating-point noise');
});

test('seedbox cleanup limits are saved and read back', async (t) => {
  const installDir = path.join(tempDir(t), 'stack');
  const write = (more) => install.writeInstall({
    installDir, templateDir: REPO_ROOT, choices: { mode: 'seedbox', seedbox: details(more), seedboxKeyPrivate: 'key' },
  });
  const read = async () => {
    const { cleanupRatio, cleanupSeedDays } = (await install.readInstall(installDir)).settings.seedbox;
    return [cleanupRatio, cleanupSeedDays];
  };
  await write();
  assert.deepEqual(await read(), [1.5, 3.5]);
  await write({ cleanupRatio: 2, cleanupSeedDays: 7 });
  assert.deepEqual(await read(), [2, 7]);
  await write();
  assert.deepEqual(await read(), [2, 7], 'other changes keep the limits');
  const envFile = path.join(installDir, '.env');
  fs.writeFileSync(envFile, fs.readFileSync(envFile, 'utf8')
    .replace(/^SEEDBOX_CLEANUP_RATIO=.*/m, 'SEEDBOX_CLEANUP_RATIO=lots').replace(/^SEEDBOX_CLEANUP_SEED_DAYS=.*\n/m, ''));
  assert.deepEqual(await read(), [1.5, 3.5]);
});

test('generated seedbox keys are a matching ed25519 pair', () => {
  const { privateKey, publicKey } = generateSeedboxKey();
  assert.match(privateKey, /^-----BEGIN OPENSSH PRIVATE KEY-----/);
  const match = /^ssh-ed25519 ([A-Za-z0-9+/=]+) stack-setup$/.exec(publicKey);
  assert.ok(match, publicKey);
  const wire = Buffer.from(match[1], 'base64');
  const readString = (offset) => {
    const length = wire.readUInt32BE(offset);
    return [wire.subarray(offset + 4, offset + 4 + length), offset + 4 + length];
  };
  const [algorithm, next] = readString(0);
  const [raw, end] = readString(next);
  assert.equal(algorithm.toString(), 'ssh-ed25519');
  assert.equal(raw.length, 32);
  assert.equal(end, wire.length);
  // Node cannot parse OpenSSH private keys, so unwrap the seed by hand and
  // check it signs for the public half. ssh-keygen acceptance was verified
  // outside the test suite; the format is the unencrypted openssh-key-v1 one.
  const body = Buffer.from(privateKey.split('\n').slice(1, -2).join(''), 'base64');
  assert.equal(body.subarray(0, 15).toString(), 'openssh-key-v1\0');
  let offset = 15;
  const readBodyString = () => {
    const length = body.readUInt32BE(offset);
    const value = body.subarray(offset + 4, offset + 4 + length);
    offset += 4 + length;
    return value;
  };
  assert.equal(readBodyString().toString(), 'none'); // cipher
  assert.equal(readBodyString().toString(), 'none'); // kdf
  assert.equal(readBodyString().length, 0); // kdf options
  assert.equal(body.readUInt32BE(offset), 1); offset += 4;
  assert.ok(readBodyString().equals(wire)); // public blob
  const section = readBodyString();
  assert.ok(section.subarray(0, 4).equals(section.subarray(4, 8)), 'checkints match');
  let at = 8;
  const readSectionString = () => {
    const length = section.readUInt32BE(at);
    const value = section.subarray(at + 4, at + 4 + length);
    at += 4 + length;
    return value;
  };
  assert.equal(readSectionString().toString(), 'ssh-ed25519');
  assert.ok(readSectionString().equals(raw));
  const privateBytes = readSectionString();
  assert.equal(privateBytes.length, 64);
  assert.ok(privateBytes.subarray(32).equals(raw));
  assert.equal(readSectionString().toString(), 'stack-setup');
  const seed = privateBytes.subarray(0, 32);
  const privateObject = crypto.createPrivateKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url'), d: seed.toString('base64url') },
    format: 'jwk',
  });
  const publicObject = crypto.createPublicKey({
    key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk',
  });
  const signature = crypto.sign(null, Buffer.from('seedbox'), privateObject);
  assert.ok(crypto.verify(null, Buffer.from('seedbox'), publicObject, signature));
});

test('pull status is parsed without inventing a result', () => {
  assert.deepEqual(parsePullStatus([
    'last_run=2026-12-27T18:00:00Z', 'result=ok', 'files_pulled=2', 'total_pulled=42', 'last_error=',
  ].join('\n')), {
    lastRun: '2026-12-27T18:00:00Z', lastSuccess: '2026-12-27T18:00:00Z', interval: 300, result: 'ok', filesPulled: 2, totalPulled: 42, lastError: '',
  });
  assert.equal(parsePullStatus('result=ok\n'), null);
  assert.equal(parsePullStatus('not a status file'), null);
});

test('environment values select seedbox mode and clear it for VPN mode', () => {
  const seedbox = env.buildEnvValues({
    mode: 'seedbox', seedboxHost: 'seedbox.example.com', seedboxPort: 2222, seedboxUser: 'alex',
    seedboxRemoteDir: '/downloads/completed', seedboxQbtUrl: 'https://seedbox.example.com/qbittorrent',
    seedboxQbtUsername: 'alex', services: ['sonarr', 'plex'],
  });
  assert.equal(seedbox.DOWNLOAD_MODE, 'seedbox');
  assert.equal(seedbox.COMPOSE_FILE, 'compose.seedbox.yaml');
  assert.equal(seedbox.SEEDBOX_HOST, 'seedbox.example.com');
  assert.equal(seedbox.SEEDBOX_PORT, '2222');
  assert.equal(seedbox.SEEDBOX_KEY_FILE, './config/seedbox-pull/id_ed25519');
  assert.equal(seedbox.COMPOSE_PROFILES, 'sonarr,plex');

  const vpn = env.buildEnvValues({ mode: 'vpn' }, seedbox);
  assert.equal(vpn.DOWNLOAD_MODE, 'vpn');
  assert.equal(vpn.COMPOSE_FILE, '');
  assert.equal(vpn.SEEDBOX_HOST, 'seedbox.example.com', 'switching back does not erase the note of the seedbox');
});

test('seedbox install writes templates, key and identity, and never claims VPN protection', async (t) => {
  const root = tempDir(t);
  const installDir = path.join(root, 'stack');
  const plan = install.planInstall({ mode: 'seedbox', seedbox: details(), services: ['sonarr', 'plex'] });
  assert.deepEqual(plan.services, ['seedbox-pull', 'sonarr', 'plex']);
  assert.deepEqual(plan.ports, [8989, 32400]);
  assert.ok(plan.valid);

  const key = generateSeedboxKey();
  const knownHosts = `seedbox.example.com ssh-ed25519 ${Buffer.alloc(32, 7).toString('base64')}\n`;
  await install.writeInstall({
    installDir,
    templateDir: REPO_ROOT,
    choices: {
      mode: 'seedbox', seedbox: details(), services: ['sonarr', 'plex'],
      seedboxKeyPrivate: key.privateKey, knownHosts,
    },
  });
  const saved = env.parseEnv(fs.readFileSync(path.join(installDir, '.env'), 'utf8'));
  assert.deepEqual([saved.DOWNLOAD_MODE, saved.COMPOSE_FILE, saved.SEEDBOX_HOST], [
    'seedbox', 'compose.seedbox.yaml', 'seedbox.example.com',
  ]);
  for (const file of ['compose.seedbox.yaml', 'services/seedbox-pull.yaml', 'scripts/seedbox-pull.sh']) {
    assert.equal(fs.readFileSync(path.join(installDir, file), 'utf8'), fs.readFileSync(path.join(REPO_ROOT, file), 'utf8'), file);
  }
  const keyFile = path.join(installDir, 'config/seedbox-pull/id_ed25519');
  assert.equal(fs.readFileSync(keyFile, 'utf8'), key.privateKey);
  if (process.platform !== 'win32') assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(installDir, 'config/seedbox-pull/known_hosts'), 'utf8'), knownHosts);
  const marker = JSON.parse(fs.readFileSync(path.join(installDir, '.stack-setup.json'), 'utf8'));
  assert.deepEqual([marker.mode, marker.services], ['seedbox', ['seedbox-pull', 'sonarr', 'plex']]);

  const summary = await install.readInstall(installDir);
  assert.equal(summary.mode, 'seedbox');
  assert.deepEqual(summary.services, ['seedbox-pull', 'sonarr', 'plex']);
  assert.equal(summary.settings.seedbox.host, 'seedbox.example.com');
  assert.ok(!JSON.stringify(summary).includes(key.privateKey));

  const docker = {
    compose: async () => ({
      ok: true, code: 0, stderr: '',
      stdout: JSON.stringify(['seedbox-pull', 'sonarr', 'plex'].map((Service) => ({ Service, State: 'running', Health: '' }))),
    }),
  };
  let verification = await install.verifyInstall({ docker, installDir, attempts: 1, sleepImpl: async () => {} });
  assert.equal(verification.verdict, 'seedbox-unverified');
  fs.writeFileSync(path.join(installDir, 'config/seedbox-pull/status'), [
    `last_run=${new Date().toISOString()}`, 'result=ok', 'files_pulled=1', 'total_pulled=3', 'last_error=', '',
  ].join('\n'));
  verification = await install.verifyInstall({ docker, installDir, attempts: 1, sleepImpl: async () => {} });
  assert.equal(verification.verdict, 'seedbox-running');
  const protection = assessProtection(verification);
  assert.match(protection.headline, /downloads happen on your seedbox/);
  // Files copied before do not hide that it is broken now.
  fs.writeFileSync(path.join(installDir, 'config/seedbox-pull/ledger.tsv'), 'tv/a.mkv\t1\t1\n');
  fs.writeFileSync(path.join(installDir, 'config/seedbox-pull/status'), [
    `last_run=${new Date().toISOString()}`, 'result=error', 'files_pulled=0', 'total_pulled=1', 'last_error=key refused', '',
  ].join('\n'));
  verification = await install.verifyInstall({ docker, installDir, attempts: 1, sleepImpl: async () => {} });
  assert.equal(verification.verdict, 'seedbox-unverified');
  assert.match(verification.checks.find((c) => c.id === 'seedbox-pull').detail, /key refused/);
  // Status file stale/error mid-copy, but a partial file proves copying.
  fs.writeFileSync(path.join(installDir, 'config/seedbox-pull/status'), [
    'last_run=2026-12-27T18:00:00Z', 'result=error', 'files_pulled=0', 'total_pulled=0', 'last_error=EOF', '',
  ].join('\n'));
  const partialDir = path.join(installDir, 'data/torrents/tv/Show S01E01');
  fs.mkdirSync(partialDir, { recursive: true });
  fs.writeFileSync(path.join(partialDir, '.seedbox-pull.partial-1'), Buffer.alloc(1024));
  verification = await install.verifyInstall({ docker, installDir, attempts: 1, sleepImpl: async () => {} });
  assert.equal(verification.verdict, 'seedbox-running');
  assert.match(verification.checks.find((c) => c.id === 'seedbox-pull').detail, /Copying home/);
  assert.doesNotMatch(`${protection.headline} ${protection.detail}`, /protected|VPN protection/i);
});

test('an existing seedbox key is copied into the install folder', async (t) => {
  const root = tempDir(t);
  const source = path.join(root, 'my-key');
  fs.writeFileSync(source, 'private key text');
  const installDir = path.join(root, 'stack');
  await install.writeInstall({
    installDir, templateDir: REPO_ROOT,
    choices: { mode: 'seedbox', seedbox: details({ keySource: 'existing', keyPath: source }), seedboxKeyPath: source },
  });
  assert.equal(fs.readFileSync(path.join(installDir, 'config/seedbox-pull/id_ed25519'), 'utf8'), 'private key text');
});

test('the installer bundles every seedbox template the app copies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'gui/package.json'), 'utf8'));
  assert.deepEqual(pkg.build.extraResources, [
    { from: '../compose.yaml', to: 'stack/compose.yaml' },
    { from: '../compose.seedbox.yaml', to: 'stack/compose.seedbox.yaml' },
    { from: '../services', to: 'stack/services' },
    { from: '../scripts/leak-probe.sh', to: 'stack/scripts/leak-probe.sh' },
    { from: '../scripts/seedbox-pull.sh', to: 'stack/scripts/seedbox-pull.sh' },
    { from: '../scripts/staging-cleanup.sh', to: 'stack/scripts/staging-cleanup.sh' },
    { from: '../media-gateway/server.js', to: 'stack/media-gateway/server.js' },
    { from: '../config-templates', to: 'stack/config-templates' },
  ]);
});

test('seedbox screens offer an explicit mode choice and honest wiring guidance', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'gui/src/renderer/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(REPO_ROOT, 'gui/src/renderer/app.js'), 'utf8');
  for (const view of ['mode', 'seedbox-providers', 'seedbox']) assert.match(html, new RegExp(`data-view="${view}"`));
  assert.doesNotMatch(html, /id="mode-(?:vpn|seedbox)"[^>]*checked/);
  assert.match(html, /Choose this if/);
  assert.match(html, /provider can see your torrent traffic and files/);
  assert.match(html, /stores it only if you tick Remember/);
  assert.match(html, /Remote Path Mapping/);
  assert.match(app, /seedboxProviders\.map/);
  assert.match(app, /Change seedbox details|seedbox-change/);
  assert.doesNotMatch(html.match(/<section data-view="seedbox"[\s\S]*?<\/section>/)[0], /protected/i);
});

test('seedbox: HTTPS copy base is derived from the qBittorrent address', () => {
  assert.equal(
    deriveHttpBase('https://seedbox.example.com/exampleuser/qbittorrent/', 'exampleuser'),
    'https://seedbox.example.com/exampleuser/downloads',
  );
  assert.equal(deriveHttpBase('http://seedbox.example.com/exampleuser/qbittorrent', 'exampleuser'), '', 'never plain http');
  assert.equal(deriveHttpBase('https://seedbox.example.com/exampleuser/qbittorrent', ''), '');
  assert.equal(deriveHttpBase('https://seedbox.example.com/exampleuser/qbittorrent', '../etc'), '');
  assert.equal(deriveHttpBase('not a url', 'exampleuser'), '');
  assert.equal(deriveHttpBase('', 'exampleuser'), '');
});

test('only a copy that is moving outweighs a failed check, and old results are not success', () => {
  const now = Date.parse('2026-12-31T12:00:00Z');
  const status = (more = {}) => ({
    lastRun: '2026-12-31T11:58:00Z', lastSuccess: '2026-12-31T11:58:00Z', interval: 300, result: 'ok', totalPulled: 3, lastError: '', ...more,
  });
  const live = { copying: false, ledgerFiles: 3 };
  assert.deepEqual([describePull(status(), live, now).state, describePull(null, live, now).state], ['ok', 'none']);

  const broken = status({ result: 'error', lastError: 'The key was refused', lastSuccess: '2026-12-28T11:00:00Z' });
  const failed = describePull(broken, live, now);
  assert.deepEqual([failed.state, failed.ok], ['failed', false]);
  assert.match(failed.detail, /The key was refused\. Last success: 3 days ago\. 3 files/);
  assert.equal(describePull(broken, { ...live, copying: true }, now).state, 'copying');
  assert.match(describePull({ ...broken, lastSuccess: '' }, live, now).detail, /No check has succeeded yet/);

  const old = { lastRun: '2026-12-31T10:00:00Z', lastSuccess: '2026-12-31T10:00:00Z' };
  assert.deepEqual([describePull(status(old), live, now).state, describePull(status(old), live, now).ok], ['stale', false]);
  assert.match(describePull(status(old), live, now).detail, /Last success: 2 hours ago/);
  assert.equal(describePull(status({ ...old, interval: 7200 }), live, now).state, 'ok', 'a long interval is allowed for');
});

test('deleting torrents has a checkbox of its own that says what it does', () => {
  const html = fs.readFileSync(path.join(REPO_ROOT, 'gui/src/renderer/index.html'), 'utf8');
  const box = /<input type="checkbox" id="wiring-torrent-cleanup"[^>]*>/.exec(html)[0];
  assert.doesNotMatch(box, /checked/);
  assert.match(/id="wiring-torrent-cleanup-hint">(.*?)<\/p>/.exec(html)[1], /permanently deleted .*together with its files/);
  assert.match(/id="wiring-qbt-remember-hint">(.*?)<\/p>/.exec(html)[1], /does not delete anything/);
});

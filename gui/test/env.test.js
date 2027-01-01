'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const env = require('../src/core/env');
const { REPO_ROOT, sampleKey } = require('./helpers');

test('parseEnv: last wins, quotes stripped, comments ignored', () => {
  assert.deepEqual(env.parseEnv([
    '# A=comment', 'A=1', 'A=2', 'B="two words" # note', "C='it''", 'D=plain # note', 'E=a#b', 'export F=x', 'G=', 'junk', 'H=k=',
  ].join('\r\n')), { A: '2', B: 'two words', C: 'it', D: 'plain', E: 'a#b', F: 'x', G: '', H: 'k=' });
});

test('known keys match .env.example', () => {
  const example = env.parseEnv(fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8'));
  // COMPOSE_FILE is commented out in .env.example, so it does not parse.
  const keys = [...Object.keys(example), 'COMPOSE_FILE'];
  assert.deepEqual(env.ENV_KEYS.map((k) => k.key).sort(), keys.sort());
});

test('serializeEnv round-trips awkward values', () => {
  const values = {
    QBT_PASSWORD: 'p$a ss"#\\x', QBT_USERNAME: "o'brien $HOME \"q\"", DATA_DIR: 'C:\\My Files\\', TZ: 'Europe/London', CUSTOM: 'kept',
  };
  assert.deepEqual(env.parseEnv(env.serializeEnv(values)), values);
  assert.match(env.serializeEnv({ QBT_PASSWORD: 'a$b' }), /^QBT_PASSWORD='a\$b'$/m);
});

test('every secret round-trips special characters', () => {
  const awkward = [
    'pa$word', 'pa#word', 'pa #word', '#start', '$start', 'end$', 'pa$word#x', 'a$$b', '$$',
    'a${HOME}b', '${', "it's", "'", 'say "hi"', 'both \' and "', ' leading', 'trailing ',
    'two words', 'a\\b', 'a\\$b', 'end\\', "a\\'b", 'a=b', '=start',
  ];
  for (const key of env.SECRET_KEYS) {
    for (const value of awkward) {
      const label = `${key}: ${value}`;
      assert.equal(env.parseEnv(env.serializeEnv({ [key]: value }))[key], value, label);
      const text = env.serializeEnv({ [key]: value }, `# mine\n${key}=old\nTZ=Etc/UTC\n`);
      assert.deepEqual(env.parseEnv(text), { [key]: value, TZ: 'Etc/UTC' }, label);
      assert.equal(env.serializeEnv({ [key]: value }, text), text, `${label}: saving again changes nothing`);
    }
  }
});

test('an unsafe secret line is quoted even when its value is unchanged', () => {
  for (const key of env.SECRET_KEYS) {
    const existing = `# mine\nCUSTOM=$HOME/x # note\n${key}=pa$word#x\n\nTZ=Etc/UTC\n`;
    const expected = `# mine\nCUSTOM=$HOME/x # note\n${key}='pa$word#x'\n\nTZ=Etc/UTC\n`;
    assert.equal(env.serializeEnv({ [key]: 'pa$word#x' }, existing), expected);
    assert.equal(env.serializeEnv({ TZ: 'Etc/UTC' }, existing), expected, 'also when another setting is saved');
  }
  assert.equal(
    env.serializeEnv({}, 'QBT_PASSWORD="a$b"\nDATA_DIR=${HOME}/data\n'),
    "QBT_PASSWORD='a$b'\nDATA_DIR=${HOME}/data\n",
  );
});

test('serializeEnv refuses values that would add lines', () => {
  assert.throws(() => env.serializeEnv({ TZ: 'UTC\nBIND_ADDRESS=0.0.0.0' }), /line break/);
});

test('serializeEnv changes only what changed in an existing file', () => {
  const existing = '# mine\nCUSTOM="a b" # note\nTZ=Etc/UTC\n\nPUID=1000\n';
  const text = env.serializeEnv({ CUSTOM: 'a b', TZ: 'Europe/Paris', PUID: '1000', PGID: '1000' }, existing);
  assert.equal(text, '# mine\nCUSTOM="a b" # note\nTZ=Europe/Paris\n\nPUID=1000\nPGID=1000\n');
});

test('serializeEnv updates the assignment that takes effect', () => {
  assert.equal(env.parseEnv(env.serializeEnv({ A: '3' }, 'A=1\nA=2\n')).A, '3');
});

test('validateWireGuardKey', () => {
  const key = sampleKey();
  assert.equal(key.length, 44);
  assert.deepEqual(env.validateWireGuardKey(key), { valid: true, reason: null });
  assert.ok(env.validateWireGuardKey(` ${key}\n`).valid);
  const bad = ['', undefined, key.slice(1), `${key}=`, `!${key.slice(1)}`, `${key.slice(0, 43)}A`, `${key.slice(0, 42)}==`, `-${key.slice(1)}`];
  for (const value of bad) {
    const result = env.validateWireGuardKey(value);
    assert.equal(result.valid, false, String(value));
    assert.ok(result.reason);
  }
});

test('generateApiKey', () => {
  assert.match(env.generateApiKey(), /^[A-Za-z0-9]{32}$/);
  assert.notEqual(env.generateApiKey(), env.generateApiKey());
});

test('defaultsForPlatform', () => {
  const linux = env.defaultsForPlatform({ platform: 'linux', uid: 1001, gid: 1002, timeZone: 'Europe/London' });
  assert.equal(linux.PUID, '1001');
  assert.equal(linux.PGID, '1002');
  assert.equal(linux.TZ, 'Europe/London');
  assert.equal(linux.BIND_ADDRESS, '127.0.0.1');
  assert.equal(linux.QBT_WEBUI_PORT, '8080');
  assert.equal(linux.CONFIG_DIR, './config');
  assert.equal(linux.DATA_DIR, './data');
  assert.equal(linux.MOVIES_DATA_DIR, '');
  assert.equal(linux.TV_DATA_DIR, '');
  assert.equal(env.defaultsForPlatform({ platform: 'win32', uid: -1, gid: -1 }).PUID, '1000');
  assert.equal(env.defaultsForPlatform({ platform: 'linux', uid: 0, gid: 0 }).PUID, '1000');
  assert.ok(env.defaultsForPlatform().TZ);
});

test('separate download folders round-trip, are kept, and can be cleared', () => {
  const chosen = env.buildEnvValues({ moviesDataDir: 'D:/stack-data', tvDataDir: 'F:\\My TV' }, {});
  const saved = env.parseEnv(env.serializeEnv(chosen));
  assert.equal(saved.MOVIES_DATA_DIR, 'D:/stack-data');
  assert.equal(saved.TV_DATA_DIR, 'F:\\My TV');
  assert.equal(env.buildEnvValues({ services: [] }, saved).MOVIES_DATA_DIR, 'D:/stack-data');
  assert.equal(env.buildEnvValues({ moviesDataDir: '' }, saved).MOVIES_DATA_DIR, '');
  assert.equal(env.buildEnvValues({}, { DATA_DIR: '/x' }).TV_DATA_DIR, '');
});

test('buildEnvValues keeps existing secrets unless replaced', () => {
  const existing = { WIREGUARD_PRIVATE_KEY: 'old', GSP_GTN_API_KEY: 'api', QBT_PASSWORD: 'pw', TZ: 'Asia/Tokyo', CUSTOM: 'x' };
  const kept = env.buildEnvValues({ wireguardPrivateKey: '', qbtPassword: '', services: ['radarr', 'sonarr'] }, existing);
  assert.equal(kept.WIREGUARD_PRIVATE_KEY, 'old');
  assert.equal(kept.GSP_GTN_API_KEY, 'api');
  assert.equal(kept.QBT_PASSWORD, 'pw');
  assert.equal(kept.TZ, 'Asia/Tokyo');
  assert.equal(kept.CUSTOM, 'x');
  assert.equal(kept.COMPOSE_PROFILES, 'sonarr,radarr');
  assert.equal(env.buildEnvValues({ wireguardPrivateKey: 'new' }, existing).WIREGUARD_PRIVATE_KEY, 'new');
  assert.match(env.buildEnvValues().GSP_GTN_API_KEY, /^\w{32}$/);
});

test('buildEnvValues makes a Recyclarr key, and replaces only one that is too short', () => {
  const key = (existing) => env.buildEnvValues({}, existing).RECYCLARR_API_KEY;
  for (const existing of [{}, { RECYCLARR_API_KEY: '' }, { RECYCLARR_API_KEY: 'x'.repeat(31) }]) assert.match(key(existing), /^[A-Za-z0-9]{32}$/);
  assert.equal(key({ RECYCLARR_API_KEY: 'x'.repeat(32) }), 'x'.repeat(32));
  const fresh = env.buildEnvValues();
  assert.notEqual(fresh.RECYCLARR_API_KEY, fresh.GSP_GTN_API_KEY);
  assert.ok(env.SECRET_KEYS.includes('RECYCLARR_API_KEY'), 'hidden in logs');
});

test('buildEnvValues handles services and optional fields', () => {
  assert.equal(env.buildEnvValues({}, { COMPOSE_PROFILES: 'all' }).COMPOSE_PROFILES, 'all');
  assert.equal(env.buildEnvValues({ services: [] }, { COMPOSE_PROFILES: 'all' }).COMPOSE_PROFILES, '');
  assert.equal(env.buildEnvValues({ serverCountries: '' }, { SERVER_COUNTRIES: 'Spain' }).SERVER_COUNTRIES, '');
  assert.equal(env.buildEnvValues({ serverCountries: ['Spain', 'France'] }).SERVER_COUNTRIES, 'Spain,France');
});

test('media gateway profiles default to Ultra-HD, and a chosen one is kept', () => {
  const profiles = (values) => [values.RADARR_PROFILE, values.SONARR_PROFILE];
  const example = env.parseEnv(fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8'));
  assert.deepEqual(profiles(example), ['Ultra-HD', 'Ultra-HD']);
  assert.deepEqual(profiles(env.buildEnvValues()), ['Ultra-HD', 'Ultra-HD']);
  const text = "RADARR_PROFILE='Remux + WEB 1080p'\n";
  const saved = env.serializeEnv(env.buildEnvValues({ services: ['radarr'] }, env.parseEnv(text)), text);
  assert.ok(saved.startsWith(text), 'the line is left as it was');
  assert.deepEqual(profiles(env.parseEnv(saved)), ['Remux + WEB 1080p', 'Ultra-HD']);
});

test('seedbox cleanup limits have defaults and follow the choices', () => {
  const limits = (values) => [values.SEEDBOX_CLEANUP_RATIO, values.SEEDBOX_CLEANUP_SEED_DAYS];
  assert.deepEqual(limits(env.defaultsForPlatform()), ['1.5', '3.5']);
  assert.deepEqual(limits(env.buildEnvValues()), ['1.5', '3.5']);
  assert.deepEqual(limits(env.buildEnvValues({ seedboxCleanupRatio: 2, seedboxCleanupSeedDays: 7.5 })), ['2', '7.5']);
  assert.deepEqual(limits(env.buildEnvValues({}, { SEEDBOX_CLEANUP_RATIO: '3', SEEDBOX_CLEANUP_SEED_DAYS: '10' })), ['3', '10']);
});

test('redactSecrets hides values and assignments', () => {
  const key = sampleKey();
  const text = [
    `using ${key} now`,
    'WIREGUARD_PRIVATE_KEY=abc',
    'GSP_GTN_API_KEY: "with space" tail',
    'GSP_QBT_PASSWORD=my pass word',
    '{"QBT_PASSWORD": "a\\"b", "TZ": "UTC"}',
    `HTTP_CONTROL_SERVER_AUTH_DEFAULT_ROLE: '{"auth":"apikey","apikey":"zzz"}'`,
    'TZ=Etc/UTC',
  ].join('\n');
  const result = env.redactSecrets(text, [key, '', undefined]);
  for (const secret of [key, '=abc', 'with space', 'pass word', 'a\\"b', 'zzz']) assert.ok(!result.includes(secret), secret);
  assert.match(result, /"TZ": "UTC"/);
  assert.match(result, /TZ=Etc\/UTC/);
});

test('redactSecrets covers every provider secret', () => {
  const text = 'OPENVPN_PASSWORD=pa ss\nWIREGUARD_PRESHARED_KEY: abc=\nOPENVPN_USER=p123';
  assert.equal(env.redactSecrets(text), 'OPENVPN_PASSWORD=[hidden]\nWIREGUARD_PRESHARED_KEY: [hidden]\nOPENVPN_USER=p123');
  const psk = sampleKey();
  assert.equal(env.redactSecrets(`key ${psk}`, [psk]), 'key [hidden]');
});

test('redactSecrets handles overlapping values and leaves plain messages alone', () => {
  assert.equal(env.redactSecrets('x secret-long y', ['secret', 'secret-long']), 'x [hidden] y');
  const message = 'required variable WIREGUARD_PRIVATE_KEY is missing a value\nQBT_PASSWORD=\nnext';
  assert.equal(env.redactSecrets(message), message);
});

test('a Plex claim token is optional, kept and hidden', () => {
  assert.equal(env.buildEnvValues().PLEX_CLAIM, '');
  assert.equal(env.buildEnvValues({ services: ['plex'] }, { PLEX_CLAIM: 'claim-sample' }).PLEX_CLAIM, 'claim-sample');
  assert.ok(!env.redactSecrets('PLEX_CLAIM=claim-sample').includes('claim-sample'));
});

test('redactSecrets hides sign-in details other programs print', () => {
  const text = [
    'GET /x?user=me&password=hunter22&page=2', '{"username":"me","password":"hunter22","ok":true}', 'token: hunter22',
    'Authorization: Basic aHVudGVyMjI=', '"Authorization":"Bearer hunter22","next":1', 'Set-Cookie: SID=hunter22; path=/',
    'headers = Authorization,Basic aHVudGVyMjI=', 'https://me:hunter22@seedbox.example.com/x',
  ].join('\n');
  const result = env.redactSecrets(text);
  assert.doesNotMatch(result, /hunter22|aHVudGVyMjI/);
  for (const kept of ['page=2', '"ok":true', '"next":1', '@seedbox.example.com/x']) assert.ok(result.includes(kept), kept);
  const plain = 'The password was refused. Authorization is needed at https://seedbox.example.com:443/x';
  assert.equal(env.redactSecrets(plain), plain);
});

test('everything that deletes from the seedbox is off by default', () => {
  const values = env.buildEnvValues({ mode: 'seedbox' }, { SEEDBOX_QBT_PASSWORD: 'saved' });
  assert.deepEqual([values.SEEDBOX_TORRENT_CLEANUP, values.SEEDBOX_REMOTE_CLEANUP_DAYS, values.SEEDBOX_STAGING_CLEANUP_DAYS], ['off', '', '']);
  assert.equal(values.SEEDBOX_CLEANUP_GRACE_HOURS, '48');
  const yaml = fs.readFileSync(path.join(REPO_ROOT, 'services/seedbox-pull.yaml'), 'utf8');
  assert.match(yaml, /SEEDBOX_TORRENT_CLEANUP: \$\{SEEDBOX_TORRENT_CLEANUP:-off\}/);
  assert.doesNotMatch(yaml, /^\s+dns:/m, 'this computer\'s own DNS is used unless SEEDBOX_DNS is set');
});

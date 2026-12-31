'use strict';

// Tests for scripts/setup.sh, run on a copy of what it needs.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('../src/core/env');
const { PORT_SYNC_MOD } = require('../src/core/providers');
const { REPO_ROOT, tempDir } = require('./helpers');

const options = { skip: process.platform === 'win32' };

function setUp(t) {
  const root = tempDir(t);
  const at = (...parts) => path.join(root, ...parts);
  fs.mkdirSync(at('scripts'));
  for (const file of ['.env.example', 'scripts/setup.sh']) fs.copyFileSync(path.join(REPO_ROOT, file), at(file));
  return {
    at,
    run(env = {}) {
      const result = spawnSync('bash', ['-c', 'umask 022; bash scripts/setup.sh'], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    },
    mode: (...parts) => fs.statSync(at(...parts)).mode & 0o777,
    env: () => parseEnv(fs.readFileSync(at('.env'), 'utf8')),
    envFiles: () => fs.readdirSync(root).filter((name) => name.startsWith('.env')).sort(),
  };
}

test('setup.sh makes .env private and leaves no copy of it', options, (t) => {
  const s = setUp(t);
  s.run();
  assert.equal(s.mode('.env'), 0o600);
  assert.match(s.env().GSP_GTN_API_KEY, /^[A-Za-z0-9]{32}$/);
  assert.deepEqual(s.envFiles(), ['.env', '.env.example']);
  assert.equal(s.mode('data'), 0o755, 'data folders keep the usual permissions');
});

test('setup.sh repairs an older .env and keeps its values', options, (t) => {
  const s = setUp(t);
  const text = "# mine\nWIREGUARD_PRIVATE_KEY='a\\b$c&d'\nTZ=Etc/UTC\n";
  fs.writeFileSync(s.at('.env'), text, { mode: 0o644 });
  fs.writeFileSync(s.at('.env.bak'), text, { mode: 0o644 });
  s.run();
  assert.deepEqual([s.mode('.env'), s.mode('.env.bak')], [0o600, 0o600]);
  const saved = fs.readFileSync(s.at('.env'), 'utf8');
  assert.ok(saved.startsWith(text), saved);
  assert.match(s.env().GSP_GTN_API_KEY, /^[A-Za-z0-9]{32}$/, 'added when the line was missing');
  s.run();
  assert.equal(fs.readFileSync(s.at('.env'), 'utf8'), saved, 'running it again changes nothing');
});

test('setup.sh makes a Recyclarr key, and replaces only one that is too short', options, (t) => {
  const s = setUp(t);
  s.run();
  assert.match(s.env().RECYCLARR_API_KEY, /^[A-Za-z0-9]{32}$/);
  assert.notEqual(s.env().RECYCLARR_API_KEY, s.env().GSP_GTN_API_KEY);
  fs.writeFileSync(s.at('.env'), 'A=1\nRECYCLARR_API_KEY=short\nGSP_GTN_API_KEY=abc\n');
  assert.match(s.run(), /Generated RECYCLARR_API_KEY/);
  assert.match(fs.readFileSync(s.at('.env'), 'utf8'), /^A=1\nRECYCLARR_API_KEY=[A-Za-z0-9]{32}\nGSP_GTN_API_KEY=abc\n$/);
  const own = 'x'.repeat(40);
  fs.writeFileSync(s.at('.env'), `RECYCLARR_API_KEY='${own}'\n`);
  assert.doesNotMatch(s.run(), /Generated RECYCLARR/);
  assert.equal(s.env().RECYCLARR_API_KEY, own);
});

test('setup.sh points out a Recyclarr config with include templates, and leaves it alone', options, (t) => {
  const s = setUp(t);
  fs.mkdirSync(s.at('config/recyclarr'), { recursive: true });
  const file = s.at('config/recyclarr/recyclarr.yml');
  const old = 'sonarr:\n  tv:\n    include:\n      - template: sonarr-remux-web-1080p\n';
  fs.writeFileSync(file, old);
  assert.match(s.run(), /uses include templates/);
  assert.equal(fs.readFileSync(file, 'utf8'), old);
  fs.writeFileSync(file, 'sonarr:\n  tv:\n    # - template: x\n');
  assert.doesNotMatch(s.run(), /include templates/);
});

const OLD_MOD ='PORT_SYNC_MOD=ghcr.io/t-anc/gsp-qbittorent-gluetun-sync-port-mod:main';

test('setup.sh pins the add-on in an older .env, and leaves a choice alone', options, (t) => {
  const s = setUp(t);
  fs.writeFileSync(s.at('.env'), `A=1\n${OLD_MOD}\nB=2\n`);
  assert.match(s.run(), /Pinned PORT_SYNC_MOD/);
  const text = fs.readFileSync(s.at('.env'), 'utf8');
  assert.ok(text.startsWith(`A=1\nPORT_SYNC_MOD=${PORT_SYNC_MOD}\nB=2\n`), text);
  assert.equal(s.mode('.env'), 0o600);
  for (const own of ['', 'ghcr.io/someone/else:v1']) {
    fs.writeFileSync(s.at('.env'), `PORT_SYNC_MOD=${own}\n`);
    assert.doesNotMatch(s.run(), /Pinned/);
    assert.equal(s.env().PORT_SYNC_MOD, own);
  }
});

test('setup.sh points out ports that clash', options, (t) => {
  const s = setUp(t);
  const problems = (values) => {
    fs.writeFileSync(s.at('.env'), Object.entries({ VPN_PROVIDER: 'windscribe', ...values }).map(([k, v]) => `${k}=${v}\n`).join(''));
    return s.run();
  };
  assert.match(problems({ FORWARDED_PORT: '8080' }), /FORWARDED_PORT must differ from QBT_WEBUI_PORT/);
  for (const port of ['8000', '9999']) {
    assert.match(problems({ FORWARDED_PORT: port }), new RegExp(`FORWARDED_PORT cannot be ${port}`));
    assert.match(problems({ QBT_WEBUI_PORT: port }), new RegExp(`QBT_WEBUI_PORT cannot be ${port}`));
  }
  for (const port of ['80', '70000']) assert.match(problems({ FORWARDED_PORT: port }), /FORWARDED_PORT should be between/);
  for (const port of ['abc', '123456', '-1']) assert.match(problems({ FORWARDED_PORT: port }), /not a port number/);
  for (const port of ['8989', '8770']) assert.match(problems({ QBT_WEBUI_PORT: port }), /another app/);
  assert.match(problems({ QBT_WEBUI_PORT: '9001', MEDIA_GATEWAY_PORT: '9001' }), /another app/);
  assert.doesNotMatch(problems({ FORWARDED_PORT: '51234', QBT_WEBUI_PORT: '8081' }), /_PORT (?:is|cannot|should|must differ)/);
});

test('setup.sh starts everything without leftovers, and names apps that are off but running', options, (t) => {
  const s = setUp(t);
  const bin = s.at('bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/bash
case "$*" in
  *"--profile * config"*) printf 'gluetun\\nsonarr\\nwatchtower\\n' ;;
  *config*) printf 'gluetun\\n' ;;
  *ps*) printf 'gluetun\\nwatchtower\\nqbittorrent\\n' ;;
esac
`, { mode: 0o755 });
  const out = s.run({ PATH: `${bin}:${process.env.PATH}` });
  assert.match(out, /not in COMPOSE_PROFILES: watchtower\n/, 'what --remove-orphans removes by itself is not named');
  assert.match(out, /rm --stop --force watchtower/);
  for (const line of fs.readFileSync(path.join(REPO_ROOT, 'scripts/setup.sh'), 'utf8').split('\n')) {
    if (line.includes('compose up')) assert.match(line, /up -d --remove-orphans/);
  }
});

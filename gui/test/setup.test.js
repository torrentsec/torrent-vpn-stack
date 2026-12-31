'use strict';

// Tests for scripts/setup.sh, run on a copy of what it needs.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('../src/core/env');
const { REPO_ROOT, tempDir } = require('./helpers');

const options = { skip: process.platform === 'win32' };

function setUp(t) {
  const root = tempDir(t);
  const at = (...parts) => path.join(root, ...parts);
  fs.mkdirSync(at('scripts'));
  for (const file of ['.env.example', 'scripts/setup.sh']) fs.copyFileSync(path.join(REPO_ROOT, file), at(file));
  return {
    at,
    run() {
      const result = spawnSync('bash', ['-c', 'umask 022; bash scripts/setup.sh'], { cwd: root, encoding: 'utf8' });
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

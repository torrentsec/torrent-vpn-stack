'use strict';

// The leak test: the script inside the container, the one run by hand, and what
// the app makes of the answer.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createDockerClient } = require('../src/core/docker');
const install = require('../src/core/install');
const { LEAK_PROBE_ARGS, leakCheck } = require('../src/core/leak');
const { assessProtection } = require('../src/main/protection');
const { REPO_ROOT, sampleKey, tempDir } = require('./helpers');

const SAFE = 'tunnel=ok\naddress=198.51.100.7\nbypass4=blocked\nbypass6=blocked\ndns=local\n';
const posix = { skip: process.platform === 'win32' };

/** Programs in a folder of their own, put first on PATH. */
function programs(t, files) {
  const dir = tempDir(t);
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), `#!/bin/bash\n${text}\n`, { mode: 0o755 });
  return { dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}` } };
}

test('leakCheck reports leaks, and never takes silence for an answer', () => {
  assert.equal(leakCheck(SAFE).ok, true);
  assert.equal(leakCheck(SAFE.replaceAll('\n', '\r\n')).ok, true);
  for (const [safe, leak, words] of [
    ['bypass4=blocked', 'bypass4=leak', /IPv4/], ['bypass6=blocked', 'bypass6=leak', /IPv6/], ['dns=local', 'dns=other', /name lookups/],
  ]) {
    const check = leakCheck(SAFE.replace(safe, leak));
    assert.deepEqual([check.ok, check.expected], [false, undefined]);
    assert.match(check.detail, words);
  }
  for (const text of ['', undefined, SAFE.replace('tunnel=ok', 'tunnel=fail'), SAFE.replace(/bypass6.*\n/, '')]) {
    assert.deepEqual([leakCheck(text).ok, leakCheck(text).expected], [false, true]);
  }
});

test('the app may run only the leak probe inside a container', async () => {
  const started = [];
  const client = createDockerClient({ spawnImpl: (_file, args) => { started.push(args); throw new Error('started'); } });
  await assert.rejects(client.compose('/d', [...LEAK_PROBE_ARGS]), /started/);
  assert.deepEqual(started, [['compose', ...LEAK_PROBE_ARGS]]);
  for (const args of [LEAK_PROBE_ARGS.slice(0, -1), [...LEAK_PROBE_ARGS, 'x'], ['exec', '-T', 'qbittorrent', 'sh', '-c']]) {
    await assert.rejects(client.compose('/d', args), /not allowed/);
  }
  assert.equal(started.length, 1);
});

test('a leak is never called protected, and is only looked for when asked', async (t) => {
  const root = tempDir(t);
  const installDir = path.join(root, 'stack');
  await install.writeInstall({ installDir, templateDir: REPO_ROOT, homedir: root, choices: { wireguardPrivateKey: sampleKey(), services: [] } });
  let probes = 0;
  const rows = JSON.stringify([{ Service: 'gluetun', State: 'running', Health: 'healthy' }, { Service: 'qbittorrent', State: 'running' }]);
  const verify = (answer, leakTest = true) => install.verifyInstall({
    installDir,
    leakTest,
    attempts: 1,
    fetchImpl: async () => ({ status: 200 }),
    docker: {
      async compose(_dir, [command]) {
        if (command === 'exec') probes += 1;
        return { ok: true, stdout: { exec: answer, ps: rows, logs: 'port forwarded is 51234' }[command] };
      },
    },
  });
  const good = await verify(SAFE);
  assert.equal(good.verdict, 'protected');
  assert.equal(good.checks.find((c) => c.id === 'leak-test').ok, true);

  const bad = await verify(SAFE.replace('bypass6=blocked', 'bypass6=leak'));
  assert.equal(bad.verdict, 'running-unverified');
  const shown = assessProtection(bad);
  assert.equal(shown.confirmed, false);
  assert.match(shown.headline, /past the VPN/);
  assert.match(shown.nextSteps.join(' '), /Stop downloads/);

  const unknown = await verify('');
  assert.equal(unknown.verdict, 'protected');
  assert.match(unknown.checks.find((c) => c.id === 'leak-test').detail, /could not be tested/);

  assert.equal(probes, 3);
  assert.equal((await verify(SAFE, false)).checks.some((c) => c.id === 'leak-test'), false);
  assert.equal(probes, 3);
});

test('leak-probe.sh tries each network card but the tunnel', posix, (t) => {
  // Stands in for curl. With --interface it prints curl's num_connects.
  const curl = `echo "$*" >> "$LOG"
case "$*" in
  *--interface*) if [ -n "$LEAK" ] && [[ " $* " == *" $LEAK "* ]]; then printf 1; else printf 0; exit 7; fi ;;
  *) printf 'fl=1\\nip=198.51.100.7\\n' ;;
esac`;
  const probe = (leak, resolver) => {
    const { dir, env } = programs(t, { curl });
    const at = (name) => path.join(dir, name);
    fs.writeFileSync(at('dev'), 'Inter-|   Receive\n face |bytes\n    lo: 1 0\n  eth0: 1 0\n  tun0: 1 0\n');
    fs.writeFileSync(at('resolv'), resolver);
    const { stdout } = spawnSync('sh', [path.join(REPO_ROOT, 'scripts/leak-probe.sh')], {
      encoding: 'utf8', env: { ...env, LOG: at('log'), LEAK: leak, LEAK_PROBE_DEV: at('dev'), LEAK_PROBE_RESOLV: at('resolv') },
    });
    const cards = new Set([...fs.readFileSync(at('log'), 'utf8').matchAll(/--interface (\S+)/g)].map((m) => m[1]));
    return { stdout, cards: [...cards] };
  };
  const local = 'nameserver 127.0.0.1\n';
  const safe = probe('', local);
  assert.equal(safe.stdout, SAFE);
  assert.deepEqual(safe.cards, ['if!eth0']);
  assert.match(probe('-4', local).stdout, /bypass4=leak\nbypass6=blocked/);
  assert.match(probe('-6', local).stdout, /bypass4=blocked\nbypass6=leak/);
  for (const resolver of ['nameserver 127.0.0.11\n', `${local}nameserver 192.168.1.1\n`, '']) assert.match(probe('', resolver).stdout, /dns=other/);
});

test('leak-test.sh passes, fails and gives up with different exit codes', posix, (t) => {
  const docker = `echo "$*" >> "$LOG"
case "$*" in
  *leak-probe.sh*) [ -n "$ANSWER" ] || exit 1; printf '%s' "$ANSWER" ;;
  *"sh -c"*) for last; do :; done; echo "vpn $last" >> "$LOG" ;;
  *curl*) exit "$STOPPED_CURL" ;;
esac`;
  const run = (answer, { own = '203.0.113.5', args = [], stoppedCurl = 7 } = {}) => {
    const { dir, env } = programs(t, { docker, curl: 'printf "ip=$OWN\\n"', sleep: ':' });
    const log = path.join(dir, 'log');
    const result = spawnSync('bash', [path.join(REPO_ROOT, 'scripts/leak-test.sh'), ...args], {
      encoding: 'utf8', env: { ...env, LOG: log, ANSWER: answer, OWN: own, STOPPED_CURL: String(stoppedCurl) },
    });
    return { ...result, log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' };
  };
  const good = run(SAFE);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.doesNotMatch(good.log, /^vpn /m, 'the VPN is left alone unless asked');
  assert.equal(run(SAFE, { own: '198.51.100.7' }).status, 1, 'the same address as this computer');
  assert.equal(run(SAFE.replace('bypass4=blocked', 'bypass4=leak')).status, 1);
  assert.equal(run(SAFE.replace('dns=local', 'dns=other')).status, 1);
  assert.equal(run('').status, 2);
  assert.equal(run('tunnel=fail\n').status, 2);
  assert.equal(run(SAFE, { args: ['--nope'] }).status, 2);

  const stopped = run(SAFE, { args: ['--stop-vpn'] });
  assert.equal(stopped.status, 0, stopped.stdout + stopped.stderr);
  assert.deepEqual(stopped.log.match(/^vpn .*$/gm), ['vpn stopped', 'vpn running'], 'and it is started again');
  const leaking = run(SAFE, { args: ['--stop-vpn'], stoppedCurl: 0 });
  assert.equal(leaking.status, 1);
  assert.match(leaking.log, /^vpn running$/m);
});

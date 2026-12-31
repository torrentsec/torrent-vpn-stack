'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const net = require('node:net');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const docker = require('../src/core/docker');
const { tempDir } = require('./helpers');

/** execFile stand-in: maps "arg arg" to stdout text or an Error. */
function fakeExecFile(answers) {
  return (file, args, options, callback) => {
    assert.equal(file, 'docker');
    assert.ok(Array.isArray(args));
    assert.ok(!options.shell);
    const answer = answers[args.join(' ')] ?? new Error('failed');
    if (answer instanceof Error) callback(answer, '', answer.stderr ?? '');
    else callback(null, answer, '');
  };
}

const INFO = 'info --format {{.ServerVersion}}';
const HEALTHY = {
  '--version': 'Docker version 27.3.1, build ce12230\n',
  'compose version --short': '2.29.7\n',
  [INFO]: '27.3.1\n',
};
const check = (answers) => docker.createDockerClient({ execFileImpl: fakeExecFile(answers) }).checkDocker();

test('compareVersions', () => {
  assert.equal(docker.compareVersions('2.24.0', '2.24'), 0);
  assert.equal(docker.compareVersions('2.23.9', '2.24.0'), -1);
  assert.equal(docker.compareVersions('v2.24.1-desktop.1', '2.24.0'), 1);
  assert.equal(docker.compareVersions('2.9', '2.24'), -1);
  assert.equal(docker.compareVersions('10.0', '9.9.9'), 1);
});

test('checkDocker when all is well', async () => {
  assert.deepEqual(await check(HEALTHY), {
    installed: true, version: '27.3.1', composeVersion: '2.29.7', composeOk: true, running: true, error: null,
  });
});

test('checkDocker Compose version boundary and long format', async () => {
  const short = 'compose version --short';
  assert.equal((await check({ ...HEALTHY, [short]: 'v2.24.0' })).composeOk, true);
  const old = await check({ ...HEALTHY, [short]: '2.23.3' });
  assert.equal(old.composeOk, false);
  assert.match(old.error, /2\.23\.3 is too old/);
  const long = await check({ ...HEALTHY, [short]: new Error('x'), 'compose version': 'Docker Compose version v2.30.1' });
  assert.equal(long.composeVersion, '2.30.1');
  const none = await check({ ...HEALTHY, [short]: new Error('x') });
  assert.equal(none.composeOk, false);
  assert.equal(none.composeVersion, null);
});

test('checkDocker when missing or not running', async () => {
  const missing = await check({ '--version': Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }) });
  assert.equal(missing.installed, false);
  assert.match(missing.error, /not found/);
  const stopped = await check({ ...HEALTHY, [INFO]: Object.assign(new Error('x'), { stderr: 'Cannot connect to the Docker daemon' }) });
  assert.equal(stopped.installed, true);
  assert.equal(stopped.running, false);
  assert.match(stopped.error, /Cannot connect/);
  assert.equal((await check({ ...HEALTHY, [INFO]: '\n' })).running, false);
});

function fakeSpawn(script) {
  const calls = [];
  const spawnImpl = (file, args, options) => {
    calls.push({ file, args, options });
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    setImmediate(async () => {
      await script(child);
    });
    return child;
  };
  return { calls, client: docker.createDockerClient({ spawnImpl }) };
}

test('compose streams whole lines and reports the exit code', async () => {
  const { calls, client } = fakeSpawn((child) => {
    child.stdout.write('one\ntw');
    child.stdout.write('o\r\n10%\r90%\nlast');
    child.stderr.write('warn\n');
    setImmediate(() => child.emit('close', 3));
  });
  const lines = [];
  const result = await client.compose('/some/dir', ['up', '-d'], { onLine: (line, stream) => lines.push(`${stream}:${line}`) });
  assert.deepEqual(lines.filter((l) => l.startsWith('stdout')), ['stdout:one', 'stdout:two', 'stdout:90%', 'stdout:last']);
  assert.ok(lines.includes('stderr:warn'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 3);
  assert.equal(result.stderr, 'warn\n');
  assert.deepEqual(calls[0].args, ['compose', 'up', '-d']);
  assert.equal(calls[0].file, 'docker');
  assert.equal(calls[0].options.cwd, '/some/dir');
  assert.equal(calls[0].options.shell, false);
});

test('compose rejects anything outside the allowlist without starting it', async () => {
  const { calls, client } = fakeSpawn(() => {});
  for (const args of [['exec', 'x'], ['run'], ['rm'], ['-f', 'other.yaml', 'up'], [], ['UP']]) {
    await assert.rejects(client.compose('/d', args), /not allowed/);
  }
  await assert.rejects(client.compose('/d', 'up -d'), TypeError);
  await assert.rejects(client.compose('/d', ['up', 1]), TypeError);
  assert.equal(calls.length, 0);
});

test('compose tells a missing folder apart from missing Docker', async (t) => {
  const dir = tempDir(t);
  const { client } = fakeSpawn((child) => child.emit('error', Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' })));
  await assert.rejects(client.compose(path.join(dir, 'gone'), ['ps']), /folder does not exist/);
  await assert.rejects(client.compose(dir, ['ps']), /spawn docker ENOENT/);
});

test('dockerEnv keeps .env in charge and finds Docker on macOS', () => {
  const env = docker.dockerEnv({
    platform: 'darwin', homedir: '/Users/a', env: { PATH: '/bin', TZ: 'X', COMPOSE_PROFILES: 'all', COMPOSE_FILE: 'x', HOME: '/h' },
  });
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'PATH']);
  assert.match(env.PATH, /^\/bin:\/usr\/local\/bin:.*\/Users\/a\/\.docker\/bin/);
});

test('parseComposePs reads both output formats', () => {
  const rows = [
    { Service: 'gluetun', State: 'running', Health: 'healthy', Status: 'Up 2 minutes (healthy)', Name: 'gluetun' },
    { Service: 'sonarr', State: 'exited', Health: '', Status: 'Exited (0)' },
  ];
  const expected = [
    { service: 'gluetun', state: 'running', health: 'healthy', status: 'Up 2 minutes (healthy)' },
    { service: 'sonarr', state: 'exited', health: '', status: 'Exited (0)' },
  ];
  assert.deepEqual(docker.parseComposePs(JSON.stringify(rows)), expected);
  assert.deepEqual(docker.parseComposePs(`time="x" level=warning\n${rows.map((r) => JSON.stringify(r)).join('\n')}\n`), expected);
  assert.deepEqual(docker.parseComposePs(rows), expected);
  assert.deepEqual(docker.parseComposePs(JSON.stringify(rows[0])), [expected[0]]);
  for (const empty of ['', '[]', 'null', undefined]) assert.deepEqual(docker.parseComposePs(empty), []);
});

test('isPortFree', async () => {
  const server = net.createServer();
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  assert.equal(await docker.isPortFree(port), false);
  await new Promise((resolve) => { server.close(resolve); });
  assert.equal(await docker.isPortFree(port), true);
  for (const bad of [0, 70000, '80']) assert.equal(await docker.isPortFree(bad), false);
});

test('freeDiskSpace works for folders that do not exist yet', async (t) => {
  assert.ok(await docker.freeDiskSpace(path.join(tempDir(t), 'a/b')) > 0);
});

test('a compose command that hangs is stopped, but a pull that reports goes on', async () => {
  const start = (script) => {
    const killed = [];
    const spawnImpl = () => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: () => killed.push(true) });
      setImmediate(() => script(child));
      return child;
    };
    return { killed, client: docker.createDockerClient({ spawnImpl, composeTimeouts: { ps: 80 }, pullSilenceMs: 200 }) };
  };
  const stuck = start(() => {});
  await assert.rejects(stuck.client.compose('/some/dir', ['ps']), /ps did not finish in time/);
  assert.equal(stuck.killed.length, 1);
  await assert.rejects(start(() => {}).client.compose('/some/dir', ['pull']), /pull did not finish in time/);

  const busy = start((child) => {
    let lines = 0;
    const timer = setInterval(() => {
      child.stderr.write('layer\n');
      if ((lines += 1) === 8) { clearInterval(timer); child.emit('close', 0); }
    }, 50);
  });
  assert.equal((await busy.client.compose('/some/dir', ['pull'])).ok, true);
  assert.equal(busy.killed.length, 0);
});

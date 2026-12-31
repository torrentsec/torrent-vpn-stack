'use strict';

const childProcess = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { ENV_KEYS } = require('./env');
const { LEAK_PROBE_ARGS } = require('./leak');

const MIN_COMPOSE_VERSION = '2.24.0';
const ALLOWED_SUBCOMMANDS = Object.freeze(['up', 'down', 'ps', 'pull', 'logs', 'restart', 'config']);
const CHECK_TIMEOUT_MS = 15_000;
// Longest a command may take. A stuck Docker must not leave the app waiting for
// ever, but starting waits for health checks and stopping for a clean shutdown.
const MINUTE = 60_000;
const COMPOSE_TIMEOUT_MS = Object.freeze({
  ps: MINUTE, logs: MINUTE, exec: MINUTE, config: MINUTE, down: 15 * MINUTE, restart: 15 * MINUTE, up: 30 * MINUTE,
});
// Downloads take as long as they take, so a pull only has to keep reporting.
const PULL_SILENCE_MS = 15 * MINUTE;
// Followed logs can run for days, so only the most recent output is kept.
const MAX_CAPTURE = 5_000_000;

/** Compare dotted versions numerically, ignoring a leading "v" and any suffix. */
function compareVersions(a, b) {
  const parts = (v) => (/\d+(?:\.\d+)*/.exec(String(v))?.[0] ?? '0').split('.').map(Number);
  const [left, right] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

/**
 * Environment for Docker commands. Compose lets shell variables override .env,
 * so anything the stack reads is removed to keep .env in charge. Apps opened
 * from the macOS Finder get a minimal PATH, so usual Docker locations are added.
 */
function dockerEnv({ env = process.env, platform = process.platform, homedir = os.homedir() } = {}) {
  const result = { ...env };
  for (const { key } of ENV_KEYS) delete result[key];
  for (const key of ['COMPOSE_FILE', 'COMPOSE_PROJECT_NAME', 'COMPOSE_ENV_FILES']) delete result[key];
  if (platform === 'darwin') {
    result.PATH = [
      env.PATH,
      '/usr/local/bin',
      '/opt/homebrew/bin',
      path.posix.join(homedir, '.docker/bin'),
      '/Applications/Docker.app/Contents/Resources/bin',
    ].filter(Boolean).join(':');
  }
  return result;
}

function createDockerClient({
  execFileImpl = childProcess.execFile,
  spawnImpl = childProcess.spawn,
  env = dockerEnv(),
  composeTimeouts = COMPOSE_TIMEOUT_MS,
  pullSilenceMs = PULL_SILENCE_MS,
} = {}) {
  /** Never rejects: resolves {ok, stdout, stderr, error}. */
  function run(args) {
    return new Promise((resolve) => {
      const options = { env, timeout: CHECK_TIMEOUT_MS, windowsHide: true };
      execFileImpl('docker', args, options, (error, stdout, stderr) => {
        resolve({ ok: !error, stdout: String(stdout ?? '').trim(), stderr: String(stderr ?? '').trim(), error });
      });
    });
  }

  async function checkDocker() {
    const result = {
      installed: false, version: null, composeVersion: null, composeOk: false, running: false, error: null,
    };
    const docker = await run(['--version']);
    if (!docker.ok) {
      result.error = docker.error.code === 'ENOENT' ? 'docker: command not found' : docker.stderr || docker.error.message;
      return result;
    }
    result.installed = true;
    result.version = /\d+\.\d+(?:\.\d+)?/.exec(docker.stdout)?.[0] ?? null;

    let compose = await run(['compose', 'version', '--short']);
    if (!compose.ok || !/\d+\.\d+/.test(compose.stdout)) compose = await run(['compose', 'version']);
    if (compose.ok) result.composeVersion = /\d+\.\d+(?:\.\d+)?/.exec(compose.stdout)?.[0] ?? null;
    result.composeOk = result.composeVersion !== null
      && compareVersions(result.composeVersion, MIN_COMPOSE_VERSION) >= 0;

    const info = await run(['info', '--format', '{{.ServerVersion}}']);
    // Some versions exit 0 with empty output when the engine is unreachable.
    result.running = info.ok && /\d/.test(info.stdout);

    if (!result.running) {
      result.error = info.stderr || info.error?.message || 'Cannot connect to the Docker daemon';
    } else if (!result.composeOk) {
      result.error = result.composeVersion
        ? `Docker Compose version ${result.composeVersion} is too old`
        : "'compose' is not a docker command";
    }
    return result;
  }

  /**
   * Run `docker compose <args>` in installDir. Resolves {ok, code, stdout,
   * stderr} for any exit code; rejects if it cannot start, is aborted or hangs.
   */
  async function compose(installDir, args, { onLine, signal } = {}) {
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
      throw new TypeError('compose arguments must be an array of strings');
    }
    // Nothing else may run inside a container.
    const isLeakProbe = args.length === LEAK_PROBE_ARGS.length && args.every((a, i) => a === LEAK_PROBE_ARGS[i]);
    if (!ALLOWED_SUBCOMMANDS.includes(args[0]) && !isLeakProbe) {
      throw new Error(`Docker Compose command not allowed: ${args[0]}`);
    }
    return new Promise((resolve, reject) => {
      const child = spawnImpl('docker', ['compose', ...args], {
        cwd: installDir, env, signal, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
      const captured = { stdout: '', stderr: '' };
      const following = args[0] === 'logs' && args.some((a) => a === '-f' || a === '--follow');
      const limit = args[0] === 'pull' ? pullSilenceMs : composeTimeouts[args[0]];
      let timer = null;
      const startTimer = () => {
        clearTimeout(timer);
        if (!limit || following) return;
        timer = setTimeout(() => {
          child.kill?.();
          reject(new Error(`docker compose ${args[0]} did not finish in time, so it was stopped`));
        }, limit);
      };
      startTimer();
      const flushers = ['stdout', 'stderr'].map((name) => {
        let pending = '';
        const emit = (line) => {
          // Progress output redraws a line with "\r"; keep the final state.
          const text = line.replace(/\r+$/, '').split('\r').pop();
          if (text && onLine) onLine(text, name);
        };
        child[name].setEncoding('utf8');
        child[name].on('data', (chunk) => {
          if (args[0] === 'pull') startTimer();
          captured[name] = (captured[name] + chunk).slice(-MAX_CAPTURE);
          const lines = (pending + chunk).split('\n');
          pending = lines.pop();
          lines.forEach(emit);
        });
        return () => emit(pending);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        // Node also reports ENOENT for "docker" when the folder is missing.
        if (error.code === 'ENOENT' && !fs.existsSync(installDir)) {
          reject(new Error(`The install folder does not exist: ${installDir}`));
        } else {
          reject(error);
        }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        flushers.forEach((flush) => flush());
        resolve({ ok: code === 0, code, ...captured });
      });
    });
  }

  return { checkDocker, compose };
}

/** Accepts an array, a JSON array string, or one JSON object per line. */
function parseComposePs(input) {
  let entries = input;
  if (typeof input === 'string') {
    try {
      entries = JSON.parse(input);
    } catch {
      entries = input.split(/\r?\n/).flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return []; // blank line or a warning mixed into the output
        }
      });
    }
  }
  return [entries].flat().filter((e) => e && (e.Service || e.service)).map((e) => ({
    service: e.Service ?? e.service,
    state: String(e.State ?? e.state ?? '').toLowerCase(),
    health: String(e.Health ?? e.health ?? '').toLowerCase(),
    status: String(e.Status ?? e.status ?? ''),
  }));
}

function canConnect(port, host) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function isPortFree(port, host = '127.0.0.1') {
  if (!Number.isInteger(port) || port < 1 || port > 65535) return false;
  // Some systems let us bind 127.0.0.1 while another program holds the same
  // port on every address, so look for a listener first.
  if (await canConnect(port, '127.0.0.1')) return false;
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** Free bytes on the drive that holds (or will hold) `dir`; null if unknown. */
async function freeDiskSpace(dir) {
  let current = path.resolve(dir);
  while (!fs.existsSync(current) && path.dirname(current) !== current) current = path.dirname(current);
  try {
    const stats = await fs.promises.statfs(current);
    return stats.bavail * stats.bsize;
  } catch {
    return null;
  }
}

module.exports = {
  MIN_COMPOSE_VERSION,
  ALLOWED_SUBCOMMANDS,
  compareVersions,
  createDockerClient,
  dockerEnv,
  freeDiskSpace,
  isPortFree,
  parseComposePs,
};

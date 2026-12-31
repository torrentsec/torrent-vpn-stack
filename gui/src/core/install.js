'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  APP_NAME, APP_VERSION, FIRST_RUN_APPS, MARKER_FILENAME, SERVICES, ALWAYS_ON, alwaysOnFor, getService, isLoopback, normaliseSelection, parseProfiles, serviceUrl,
} = require('./config');
const {
  buildEnvValues, defaultsForPlatform, parseEnv, recyclarrApiKey, serializeEnv, validateWireGuardKey,
} = require('./env');
const {
  DEFAULT_PROVIDER, PORT_SYNC_MOD, UNPINNED_PORT_SYNC_MOD, portCheck, portVerdict, providerFromEnv, validateProviderChoices, validateProviderEnv, warningsForChoices,
} = require('./providers');
const { parseComposePs } = require('./docker');
const { LEAK_PROBE_ARGS, leakCheck } = require('./leak');
const { cleanupLimits, describePull, hasSeparateHttpPassword, parsePullStatus, validateSeedbox } = require('./seedbox');
const { VPN_RESERVED_PORTS } = require('./fields');
const { compareVersions, downloadedVersion } = require('./updates');
const { overrideStagingDirs, overrideMounts } = require('./staging');
const { migrateStarterConfig } = require('./recyclarr');

// Same layout as scripts/setup.sh.
const CONFIG_FOLDERS = Object.freeze(['qbittorrent', 'prowlarr', 'sonarr', 'radarr', 'lidarr', 'bazarr', 'jellyfin', 'plex', 'seerr', 'sabnzbd', 'recyclarr', 'seedbox-pull', 'media-gateway']);
const DATA_FOLDERS = Object.freeze([
  'torrents/incomplete', 'torrents/tv', 'torrents/movies', 'torrents/music',
  'media/tv', 'media/movies', 'media/music',
]);
// Only these are ever removed from services/, so files people add are safe.
const TEMPLATE_FILES = Object.freeze([
  'compose.yaml', 'compose.seedbox.yaml', 'services/_base.yaml',
  ...SERVICES.map((s) => `services/${s.id}.yaml`),
  'scripts/leak-probe.sh', 'scripts/seedbox-pull.sh', 'scripts/staging-cleanup.sh', 'media-gateway/server.js',
]);
// Written by earlier versions; uninstall still has to clean these up.
const RETIRED_FILES = Object.freeze(['services/flaresolverr.yaml']);
// The folders those files are in, apart from the install folder itself.
const TEMPLATE_FOLDERS = Object.freeze([...new Set(TEMPLATE_FILES.map((f) => path.posix.dirname(f)))].filter((f) => f !== '.'));
// Made in advance, because Docker would create it for root only.
const CONFIG_SUBFOLDERS = Object.freeze(['media-gateway/data']);


const fsp = fs.promises;

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

async function unlessMissing(promise, fallback = null) {
  try {
    return await promise;
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return fallback;
    throw error;
  }
}

const lstat = (p, fsImpl = fsp) => unlessMissing(fsImpl.lstat(p));

/** True when `child` is strictly below `parent`. */
function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

const isRoot = (dir) => path.parse(dir).root === dir;

/** Resolve a folder and refuse the ones that must never be managed as a whole. */
async function safeInstallDir(installDir, homedir = os.homedir(), fsImpl = fsp) {
  if (typeof installDir !== 'string' || !path.isAbsolute(installDir)) {
    throw fail('UNSAFE_PATH', 'The install folder must be a full path.');
  }
  const canonical = async (p) => unlessMissing(fsImpl.realpath(p), path.resolve(p));
  const dir = await canonical(installDir);
  const home = await canonical(homedir);
  if (isRoot(dir) || dir === home || isInside(dir, home)) {
    throw fail('UNSAFE_PATH', `This folder cannot be used as the install folder: ${dir}`);
  }
  return dir;
}

async function readMarker(dir, fsImpl = fsp) {
  const file = path.join(dir, MARKER_FILENAME);
  if (!(await lstat(file, fsImpl))?.isFile()) return null;
  try {
    const marker = JSON.parse(await fsImpl.readFile(file, 'utf8'));
    return marker?.app === APP_NAME ? marker : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

const readEnvText = (dir, fsImpl = fsp) => unlessMissing(fsImpl.readFile(path.join(dir, '.env'), 'utf8'), '');

/**
 * Write then rename: the secrets are never readable by others, also when the
 * old file was, and a crash cannot leave a half-written .env.
 */
async function writeEnvText(dir, text, fsImpl = fsp) {
  const envFile = path.join(dir, '.env');
  const temporary = `${envFile}.tmp`;
  await fsImpl.rm(temporary, { force: true });
  await fsImpl.writeFile(temporary, text, { mode: 0o600, flag: 'wx' });
  await fsImpl.chmod(temporary, 0o600).catch(() => {}); // not every drive supports modes
  await fsImpl.rename(temporary, envFile);
}

/** Work out what an install involves without touching the disk. */
function planInstall(choices = {}) {
  const mode = choices.mode === 'seedbox' ? 'seedbox' : 'vpn';
  const selected = normaliseSelection(choices.services);
  const services = [...alwaysOnFor(mode), ...selected];
  const errors = mode === 'seedbox' ? validateSeedbox(choices.seedbox ?? {}) : validateProviderChoices(choices);
  const warnings = mode === 'seedbox' ? [] : warningsForChoices(choices);

  if (mode === 'vpn' && choices.qbtPort !== undefined) {
    const port = Number(choices.qbtPort);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      errors.push({ field: 'qbtPort', message: 'Choose a port number between 1024 and 65535.' });
    } else if (VPN_RESERVED_PORTS.includes(port)) {
      errors.push({ field: 'qbtPort', message: `Port ${port} is used by the VPN itself. Choose another number.` });
    } else if (services.some((id) => id !== 'qbittorrent' && getService(id).port === port)) {
      errors.push({ field: 'qbtPort', message: 'Another app you chose already uses that port number.' });
    }
  }
  if (selected.some((id) => getService(id).dockerSocketWarning)) {
    warnings.push('Update checks and automatic restarts can control everything Docker runs on this computer. Only turn them on if you accept that.');
  }
  if (selected.includes('recyclarr')) {
    warnings.push('Quality profiles will be overwritten in Sonarr and Radarr. Edits you make to them will be undone.');
  }
  if (selected.includes('sabnzbd')) {
    warnings.push('Usenet downloads need a paid Usenet provider and an indexer. They do not go through the VPN.');
  }
  if (!isLoopback(choices.bindAddress)) {
    warnings.push('Other devices on your network will be able to open these apps. Sonarr, Radarr, Lidarr and Prowlarr will ask everyone for a sign-in.');
    const open = selected.filter((id) => FIRST_RUN_APPS.includes(id)).map((id) => getService(id).appName);
    if (open.length) {
      warnings.push(`Until you finish the first-time setup of ${open.join(', ')}, anyone on your network can do it for you and take over the app. Open each one straight after installing and set a password.`);
    }
  }

  return {
    services,
    folders: [...CONFIG_FOLDERS.map((f) => `config/${f}`), ...DATA_FOLDERS.map((f) => `data/${f}`)],
    ports: services.map((id) => (id === 'qbittorrent' && choices.qbtPort ? Number(choices.qbtPort) : getService(id).port)).filter(Boolean),
    errors,
    warnings,
    valid: errors.length === 0,
  };
}

function storageDirs(dir, env) {
  const dataDir = path.resolve(dir, env.DATA_DIR || './data');
  return {
    configDir: path.resolve(dir, env.CONFIG_DIR || './config'),
    dataDir,
    // Container path -> host folder, so Downloads can turn an app's root
    // folder (/movies, /data/media/tv) and output path into folders it can
    // watch while an import copies across drives. Override mounts come
    // last: in compose they win over the base file for the same target.
    mounts: [
      { source: dataDir, target: '/data' },
      ...[['MOVIES_DATA_DIR', 'movies'], ['TV_DATA_DIR', 'tv']]
        .filter(([key]) => env[key])
        .map(([key, name]) => ({
          source: path.join(path.resolve(dir, env[key]), 'torrents', name),
          target: `/data/torrents/${name}`,
        })),
      ...overrideMounts(dir, env),
    ],
    // Download folders with a root of their own, if any.
    stagingDirs: [...new Set([
      ...[['MOVIES_DATA_DIR', 'movies'], ['TV_DATA_DIR', 'tv']]
        .filter(([key]) => env[key])
        .map(([key, name]) => path.join(path.resolve(dir, env[key]), 'torrents', name)),
      // A drive mounted over /data/torrents in compose.override.yaml (for
      // example F:/stack-data/torrents) is where partial copies really are;
      // without this the Downloads page cannot see them or their speed.
      ...overrideStagingDirs(dir, env),
    ])],
  };
}

// A partial file that has not grown for this long was left behind, not copied.
const ACTIVE_PARTIAL_MS = 10 * 60 * 1000;

/**
 * Live seedbox-pull evidence: partial files being written right now and
 * files already in the ledger. The status file is only written at the end
 * of a cycle, so mid-copy it can be hours stale with an old error; this is
 * what the dashboard should believe.
 */
async function livePullStatus(configDir, dataDir, stagingDirs = [], now = Date.now()) {
  const ledger = await unlessMissing(
    fs.promises.readFile(path.join(configDir, 'seedbox-pull', 'ledger.tsv'), 'utf8'), '');
  const ledgerFiles = ledger.split('\n').filter((line) => line.trim()).length;
  let partialCount = 0;
  let copyingBytes = 0;
  const walk = async (dir, depth) => {
    if (depth > 6) return;
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.name.startsWith('.seedbox-pull.partial-')) {
        const stat = await fs.promises.stat(full).catch(() => null);
        if (!stat || now - stat.mtimeMs > ACTIVE_PARTIAL_MS) continue;
        partialCount += 1;
        copyingBytes += stat.size;
      }
    }
  };
  const torrents = dataDir ? path.join(dataDir, 'torrents') : null;
  if (torrents) await walk(torrents, 0);
  for (const folder of stagingDirs) if (!torrents || !isInside(torrents, folder)) await walk(folder, 1);
  return { copying: partialCount > 0, copyingBytes, partialCount, ledgerFiles };
}

/**
 * Create or update an install. Safe to run again: existing .env values stay
 * unless `choices` replaces them, and nothing in config or data is touched.
 */
async function writeInstall({
  installDir, templateDir, choices = {}, fsImpl = fsp, homedir = os.homedir(),
}) {
  const plan = planInstall(choices);
  if (!plan.valid) throw fail('INVALID_CHOICES', plan.errors.map((e) => e.message).join(' '));

  const dir = await safeInstallDir(installDir, homedir, fsImpl);
  const previous = await readMarker(dir, fsImpl);
  const template = await fsImpl.readFile(path.join(templateDir, 'compose.yaml'), 'utf8');
  if (!previous) {
    // An identical file is fine: it is ours, from an install that was cut short.
    const present = await unlessMissing(fsImpl.readFile(path.join(dir, 'compose.yaml'), 'utf8'));
    if (present !== null && present !== template) {
      throw fail('FOLDER_IN_USE', 'This folder already holds a different Docker project. Choose another folder.');
    }
  }

  const envText = await readEnvText(dir, fsImpl);
  const user = process.platform === 'win32' ? {} : { uid: process.getuid(), gid: process.getgid() };
  const flat = choices.seedbox ? {
    ...choices,
    seedboxHost: choices.seedbox.host, seedboxPort: choices.seedbox.port, seedboxUser: choices.seedbox.user,
    seedboxRemoteDir: choices.seedbox.remoteDir, seedboxQbtUrl: choices.seedbox.qbtUrl ?? '',
    seedboxQbtUsername: choices.seedbox.qbtUsername ?? '',
    seedboxCleanupRatio: choices.seedbox.cleanupRatio, seedboxCleanupSeedDays: choices.seedbox.cleanupSeedDays,
  } : choices;
  const env = buildEnvValues(flat, parseEnv(envText), defaultsForPlatform(user));
  const [providerError] = choices.mode === 'seedbox' ? [] : validateProviderEnv(env);
  if (providerError) {
    const protonKey = providerFromEnv(env)?.id === DEFAULT_PROVIDER && providerError.envKey === 'WIREGUARD_PRIVATE_KEY';
    throw Object.assign(fail(protonKey ? 'INVALID_WIREGUARD_KEY' : 'INVALID_CHOICES', providerError.message), { field: providerError.field });
  }
  const nextEnvText = serializeEnv(env, envText);

  // The marker goes first so a half-finished install can be retried or removed.
  for (const folder of TEMPLATE_FOLDERS) await fsImpl.mkdir(path.join(dir, folder), { recursive: true });
  const now = new Date().toISOString();
  const mode = env.DOWNLOAD_MODE === 'seedbox' ? 'seedbox' : 'vpn';
  const marker = {
    app: APP_NAME,
    version: APP_VERSION,
    mode,
    createdAt: previous?.createdAt ?? now,
    updatedAt: now,
    services: [...alwaysOnFor(mode), ...parseProfiles(env.COMPOSE_PROFILES)],
  };
  await fsImpl.writeFile(path.join(dir, MARKER_FILENAME), `${JSON.stringify(marker, null, 2)}\n`);

  for (const file of TEMPLATE_FILES) {
    await fsImpl.copyFile(path.join(templateDir, file), path.join(dir, file));
  }

  // Hardware transcoding override: generated, so it always matches the
  // media servers actually selected. Removed when the choice is off.
  const overrideFile = path.join(dir, 'compose.transcoding.yaml');
  if ((env.COMPOSE_FILE || '').includes('compose.transcoding.yaml')) {
    const selected = parseProfiles(env.COMPOSE_PROFILES);
    const players = ['jellyfin', 'plex'].filter((id) => selected.includes(id));
    const text = [
      '# Generated by Stack Setup: let the media player use the graphics chip.',
      '# Linux only; needs /dev/dri on this computer. Delete this file and',
      '# remove it from COMPOSE_FILE in .env to turn it off by hand.',
      'services:',
      ...players.flatMap((id) => [`  ${id}:`, '    devices:', '      - /dev/dri:/dev/dri']),
      '',
    ].join('\n');
    await fsImpl.writeFile(overrideFile, text);
  } else {
    await fsImpl.rm(overrideFile, { force: true }).catch(() => {});
  }

  await writeEnvText(dir, nextEnvText, fsImpl);

  const { configDir, dataDir, stagingDirs } = storageDirs(dir, env);
  const folders = [
    ...CONFIG_FOLDERS.map((f) => path.join(configDir, f)),
    ...CONFIG_SUBFOLDERS.map((f) => path.join(configDir, f)),
    ...DATA_FOLDERS.map((f) => path.join(dataDir, f)),
    ...stagingDirs,
  ];
  for (const folder of folders) await fsImpl.mkdir(folder, { recursive: true });

  // Recyclarr starter config: copy the template once, never overwrite edits
  // (the wiring step fills in API keys).
  // No sign-in prompt on this computer: seed each *arr config so its first
  // open does not force an authentication setup dialog. When other devices can
  // reach the apps, everyone has to sign in; Connect my apps sets the password.
  // Only when absent; the app fills in the rest itself.
  const required = isLoopback(env.BIND_ADDRESS) ? 'DisabledForLocalAddresses' : 'Enabled';
  for (const app of ['sonarr', 'radarr', 'lidarr', 'prowlarr']) {
    const file = path.join(configDir, app, 'config.xml');
    if (!(await lstat(file, fsImpl))) {
      await fsImpl.writeFile(file, [
        '<Config>',
        '  <AuthenticationMethod>Forms</AuthenticationMethod>',
        `  <AuthenticationRequired>${required}</AuthenticationRequired>`,
        '  <AllowedHosts>127.0.0.1,localhost</AllowedHosts>',
        '</Config>',
        '',
      ].join('\n')).catch(() => {});
    }
  }

  const recyclarrConfig = path.join(configDir, 'recyclarr', 'recyclarr.yml');
  if (!(await lstat(recyclarrConfig, fsImpl))) {
    const templateText = await unlessMissing(
      fsImpl.readFile(path.join(templateDir, 'config-templates', 'recyclarr.yml'), 'utf8'), null,
    );
    if (templateText !== null) await fsImpl.writeFile(recyclarrConfig, templateText);
  }

  if (mode === 'seedbox') {
    const stateDir = path.join(configDir, 'seedbox-pull');
    await fsImpl.mkdir(stateDir, { recursive: true });
    if (choices.seedboxKeyPrivate) {
      const keyFile = path.join(stateDir, 'id_ed25519');
      await fsImpl.writeFile(keyFile, choices.seedboxKeyPrivate, { mode: 0o600 });
      await fsImpl.chmod(keyFile, 0o600).catch(() => {});
    } else if (choices.seedboxKeyPath) {
      const keyFile = path.join(stateDir, 'id_ed25519');
      await fsImpl.copyFile(choices.seedboxKeyPath, keyFile);
      await fsImpl.chmod(keyFile, 0o600).catch(() => {});
    }
    if (choices.knownHosts) {
      await fsImpl.writeFile(path.join(stateDir, 'known_hosts'), choices.knownHosts);
    }
  }

  const warnings = [...plan.warnings];
  if (process.platform === 'linux') {
    const { uid } = await fsImpl.stat(dataDir);
    if (String(uid) !== env.PUID) {
      warnings.push(`The data folder belongs to user ${uid}, but the apps run as user ${env.PUID}, so they may not be able to save files there.`);
    }
  }
  return { installDir: dir, marker, files: [...TEMPLATE_FILES, '.env', MARKER_FILENAME], folders, warnings };
}

/** Describe an install without exposing any secret. Null if there isn't one. */
async function readInstall(installDir) {
  const dir = path.resolve(installDir);
  const marker = await readMarker(dir);
  if (!marker) return null;
  const env = parseEnv(await readEnvText(dir));
  const provider = providerFromEnv(env);
  const mode = env.DOWNLOAD_MODE === 'seedbox' || marker.mode === 'seedbox' ? 'seedbox' : 'vpn';
  const { configDir, dataDir, stagingDirs } = storageDirs(dir, env);
  const cleanup = cleanupLimits(env);
  let pullStatus = mode === 'seedbox'
    ? parsePullStatus(await unlessMissing(fs.promises.readFile(path.join(configDir, 'seedbox-pull', 'status'), 'utf8'), ''))
    : null;
  if (mode === 'seedbox') {
    const live = await livePullStatus(configDir, dataDir, stagingDirs);
    const view = describePull(pullStatus, live);
    pullStatus = { ...(pullStatus ?? { lastRun: null, result: '', filesPulled: 0, totalPulled: 0, lastError: '' }), live, view };
  }
  return {
    installDir: dir,
    marker,
    mode,
    pullStatus,
    services: [...alwaysOnFor(mode), ...parseProfiles(env.COMPOSE_PROFILES)],
    settings: {
      serverCountries: env.SERVER_COUNTRIES || '',
      serverCities: env.SERVER_CITIES || '',
      provider: provider?.id ?? null,
      serverRegions: env.SERVER_REGIONS || '',
      forwardedPort: env.FORWARDED_PORT || '',
      forwardedPortExpires: env.FORWARDED_PORT_EXPIRES || '',
      qbtPort: Number(env.QBT_WEBUI_PORT) || 8080,
      seedbox: {
        host: env.SEEDBOX_HOST || '', port: Number(env.SEEDBOX_PORT) || 22, user: env.SEEDBOX_USER || '',
        remoteDir: env.SEEDBOX_REMOTE_DIR || '', qbtUrl: env.SEEDBOX_QBT_URL || '',
        qbtUsername: env.SEEDBOX_QBT_USERNAME || '',
        qbtPasswordRemembered: Boolean(env.SEEDBOX_QBT_PASSWORD),
        torrentCleanup: env.SEEDBOX_TORRENT_CLEANUP === 'on',
        httpBase: env.SEEDBOX_HTTP_BASE || '', httpUser: env.SEEDBOX_HTTP_USER || '',
        httpPasswordSeparate: hasSeparateHttpPassword(env),
        httpStreams: Math.min(16, Number(env.SEEDBOX_HTTP_STREAMS) || 16),
        pullParallel: Math.min(4, Math.max(1, Number(env.SEEDBOX_PULL_PARALLEL) || 2)),
        cleanupRatio: cleanup.ratio, cleanupSeedDays: cleanup.seedDays,
        httpConfigured: Boolean(env.SEEDBOX_HTTP_BASE && env.SEEDBOX_HTTP_USER && env.SEEDBOX_HTTP_PASSWORD),
      },
      timeZone: env.TZ || 'Etc/UTC',
      bindAddress: env.BIND_ADDRESS || '127.0.0.1',
      hwTranscoding: env.HW_TRANSCODING === 'on',
      ...storageDirs(dir, env),
    },
    hasWireGuardKey: validateWireGuardKey(env.WIREGUARD_PRIVATE_KEY).valid,
    hasVpnCredentials: validateProviderEnv(env).length === 0,
    hasApiKey: Boolean(env.GSP_GTN_API_KEY),
    hasQbtLogin: Boolean(env.QBT_USERNAME && env.QBT_PASSWORD),
  };
}

/**
 * The port currently forwarded according to Gluetun's logs, or null. Logs span
 * restarts, so an older port is dropped once forwarding restarts, stops or fails.
 */
function findForwardedPort(logText) {
  let port = null;
  for (const line of String(logText ?? '').replace(/\x1b\[[0-9;]*m/g, '').split('\n')) {
    const match = /ports? forwarded\D*(\d{1,5})\b/i.exec(line);
    if (match) {
      const number = Number(match[1]);
      port = number > 0 && number <= 65535 ? number : null;
    } else if (/\[port forwarding\] (?:starting|stopping)|(?:removing|clearing) port file|error.*port forward|port forward.*(?:error|fail)|running version .* built on/i.test(line)) {
      port = null;
    }
  }
  return port;
}

/** qBittorrent's most recent first-run password, or null. */
function extractQbtTempPassword(logText) {
  const matches = [...String(logText ?? '').matchAll(/temporary password[^:\r\n]*:\s*(\S+)/gi)];
  return matches.length ? matches[matches.length - 1][1] : null;
}

async function isReachable(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    return response.status < 500;
  } catch {
    return false;
  }
}

/**
 * Check a seedbox install. The verdict is never "protected": downloads happen
 * on the seedbox, and files are copied here over an encrypted SSH connection.
 */
async function verifySeedboxInstall({ docker, installDir, sleepImpl, attempts }) {
  const env = parseEnv(await readEnvText(installDir));
  const expected = [...alwaysOnFor('seedbox'), ...parseProfiles(env.COMPOSE_PROFILES)];
  const { configDir, dataDir, stagingDirs } = storageDirs(path.resolve(installDir), env);
  let result;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    if (attempt > 1) await sleepImpl(5000);
    let entries = [];
    try {
      const ps = await docker.compose(installDir, ['ps', '--all', '--format', 'json']);
      if (ps.ok) entries = parseComposePs(ps.stdout);
    } catch { /* no evidence yet */ }
    const running = (id) => entries.find((e) => e.service === id)?.state === 'running';
    const missing = expected.filter((id) => !running(id)).map((id) => getService(id).plainName);
    const status = parsePullStatus(await unlessMissing(
      fs.promises.readFile(path.join(configDir, 'seedbox-pull', 'status'), 'utf8'), '',
    ));
    const pull = running('seedbox-pull')
      ? describePull(status, await livePullStatus(configDir, dataDir, stagingDirs))
      : { ok: false, detail: 'The copy service is not running.' };
    const pullOk = pull.ok;
    const checks = [
      {
        id: 'services', label: 'Apps are running', ok: missing.length === 0,
        detail: missing.length ? `Not running yet: ${missing.join(', ')}.` : 'Every app you chose is running.',
      },
      {
        id: 'seedbox-pull', label: 'Copying from your seedbox works', ok: pullOk, detail: pull.detail,
      },
    ];
    result = {
      checks,
      verdict: pullOk && missing.length === 0 ? 'seedbox-running' : 'seedbox-unverified',
      provider: null,
      pfType: 'seedbox',
      pullStatus: status,
    };
    if (checks.every((c) => c.ok)) break;
  }
  return result;
}

/**
 * Check a started install, retrying while it comes up. The verdict is
 * "protected" only with Gluetun healthy, qBittorrent running, and a port:
 *   auto               Gluetun's logs show a forwarded port
 *   static, ephemeral  one was entered and has not expired (it is not tested)
 *   none               never; it is "running-no-port-forwarding" instead
 * Anything less is reported as unverified. `leakTest` also tries to get out beside
 * the tunnel, from inside the qBittorrent container; if that works, the verdict is
 * never "protected". It connects to the internet, so it is not for every refresh.
 */
async function verifyInstall({
  docker,
  installDir,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  attempts = 24,
  now = new Date(),
  leakTest = false,
}) {
  const env = parseEnv(await readEnvText(installDir));
  if (env.DOWNLOAD_MODE === 'seedbox') return verifySeedboxInstall({ docker, installDir, sleepImpl, attempts });
  const provider = providerFromEnv(env);
  // An unknown provider gets the strictest treatment: evidence from the logs.
  const pfType = provider?.pfType ?? 'auto';
  const expected = [...ALWAYS_ON, ...parseProfiles(env.COMPOSE_PROFILES)];
  const bind = env.BIND_ADDRESS;
  const url = serviceUrl('qbittorrent', {
    host: !bind || bind === '0.0.0.0' ? '127.0.0.1' : bind,
    qbtPort: env.QBT_WEBUI_PORT,
  });
  const output = async (args) => {
    try {
      const result = await docker.compose(installDir, args);
      return result.ok ? result.stdout : '';
    } catch {
      return ''; // no evidence, which the checks below report as such
    }
  };

  let result;
  for (let attempt = 1; attempt <= Math.max(1, attempts); attempt += 1) {
    if (attempt > 1) await sleepImpl(5000);

    const entries = parseComposePs(await output(['ps', '--all', '--format', 'json']));
    const find = (id) => entries.find((e) => e.service === id);
    const running = (id) => find(id)?.state === 'running';
    const missing = expected.filter((id) => !running(id)).map((id) => getService(id).plainName);
    const vpnOk = running('gluetun') && find('gluetun').health === 'healthy';
    const evidencePort = vpnOk && pfType === 'auto' ? findForwardedPort(await output(['logs', '--no-color', '--no-log-prefix', 'gluetun'])) : null;
    const downloadsRunning = running('qbittorrent');
    const reachable = downloadsRunning && await isReachable(url, fetchImpl);

    const incoming = portCheck({ provider, env, evidencePort, now });
    const checks = [
      {
        id: 'services',
        label: 'Apps are running',
        ok: missing.length === 0,
        detail: missing.length ? `Not running yet: ${missing.join(', ')}.` : 'Every app you chose is running.',
      },
      {
        id: 'vpn',
        label: 'VPN is connected',
        ok: vpnOk,
        detail: vpnOk ? 'The VPN reports a working connection.' : 'The VPN has not reported a working connection.',
      },
      incoming,
      {
        id: 'qbittorrent-web',
        label: 'Downloads page opens',
        ok: reachable,
        detail: reachable ? `Opens at ${url}` : `No answer from ${url} yet.`,
      },
    ];
    result = {
      checks,
      ...portVerdict({ provider, vpnOk, downloadsRunning, check: incoming }),
      provider: provider?.id ?? null,
      pfType,
    };
    if (checks.every((c) => c.ok || c.expected)) break;
  }
  const passed = (id) => result.checks.find((c) => c.id === id).ok;
  if (leakTest && passed('vpn') && result.verdict !== 'not-running') {
    const leak = leakCheck(await output([...LEAK_PROBE_ARGS]));
    result.checks.splice(2, 0, leak);
    if (!leak.ok && !leak.expected) {
      Object.assign(result, { verdict: 'running-unverified', headline: 'Running, but traffic can get past the VPN', detail: leak.detail });
    }
  }
  return result;
}

const timestamp = (now) => now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * Copy .env and the config folder into a new timestamped folder in destDir.
 * Links are skipped, not followed. `skipped` lists whatever was not copied, and
 * `complete` is false if any of that was unexpected (such as an unreadable file).
 */
async function backupConfig({ installDir, destDir, now = new Date() }) {
  const dir = await fsp.realpath(installDir);
  const { configDir } = storageDirs(dir, parseEnv(await readEnvText(dir)));
  const envFile = path.join(dir, '.env');
  const configStat = await lstat(configDir);
  if (!configStat && !(await lstat(envFile))) throw fail('NOTHING_TO_BACK_UP', 'There are no settings to back up in this folder.');

  await fsp.mkdir(destDir, { recursive: true });
  const dest = await fsp.realpath(destDir);
  const realConfig = await unlessMissing(fsp.realpath(configDir), configDir);
  if (dest === realConfig || isInside(realConfig, dest)) {
    throw fail('UNSAFE_PATH', 'Choose a backup folder outside the settings folder.');
  }

  const base = path.join(dest, `stack-setup-backup-${timestamp(now)}`);
  let target = base;
  for (let n = 2; ; n += 1) {
    try {
      await fsp.mkdir(target, { mode: 0o700 }); // holds secrets
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      target = `${base}-${n}`;
    }
  }

  let fileCount = 0;
  let complete = true;
  const skipped = [];
  async function copy(from, to) {
    try {
      const stat = await fsp.lstat(from);
      if (stat.isDirectory()) {
        await fsp.mkdir(to, { mode: 0o700 });
        for (const name of await fsp.readdir(from)) await copy(path.join(from, name), path.join(to, name));
      } else if (stat.isFile()) {
        await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        fileCount += 1;
      } else {
        skipped.push({ path: from, reason: stat.isSymbolicLink() ? 'link' : 'special file' });
      }
    } catch (error) {
      complete = false;
      skipped.push({ path: from, reason: error.code || error.message });
    }
  }
  if (await lstat(envFile)) await copy(envFile, path.join(target, '.env'));
  if (configStat) await copy(configDir, path.join(target, 'config'));
  if (configStat?.isSymbolicLink()) complete = false; // none of the settings were copied
  return { path: target, fileCount, skipped, complete };
}

/**
 * Copy .env alone into backups/ in the install folder, under a new name each
 * time. Enough to go back to earlier VPN settings by hand.
 */
async function backupEnv({ installDir, now = new Date() }) {
  const dir = await fsp.realpath(installDir);
  const folder = path.join(dir, 'backups');
  await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
  const text = await fsp.readFile(path.join(dir, '.env'));
  const base = path.join(folder, `env-${timestamp(now)}`);
  for (let n = 1; ; n += 1) {
    const target = n === 1 ? base : `${base}-${n}`;
    try {
      await fsp.writeFile(target, text, { mode: 0o600, flag: 'wx' }); // holds secrets
      return { path: target };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

/**
 * Check a backup folder looks like one this app made: a .env and a config
 * folder. Returns what would be restored, without touching anything.
 */
async function restorePlan({ installDir, backupDir, homedir = os.homedir() }) {
  const dir = await safeInstallDir(installDir, homedir);
  if (!(await readMarker(dir))) {
    throw fail('NOT_MANAGED', `This folder was not set up by ${APP_NAME}, so nothing was restored.`);
  }
  if (typeof backupDir !== 'string' || !path.isAbsolute(backupDir)) {
    throw fail('UNSAFE_PATH', 'Choose the backup folder with the Choose button.');
  }
  const backup = await unlessMissing(fsp.realpath(backupDir), null);
  if (!backup || !(await lstat(backup))?.isDirectory()) {
    throw fail('BACKUP_NOT_FOUND', 'That backup folder could not be found.');
  }
  const { configDir } = storageDirs(dir, parseEnv(await readEnvText(dir)));
  if (backup === dir || backup === configDir || isInside(configDir, backup)) {
    throw fail('UNSAFE_PATH', 'Choose a backup folder outside the settings folder.');
  }
  const envStat = await lstat(path.join(backup, '.env'));
  const configStat = await lstat(path.join(backup, 'config'));
  if (!envStat?.isFile() || !configStat?.isDirectory()) {
    throw fail('NOT_A_BACKUP', 'That folder does not look like a backup from this app. It should hold a .env file and a config folder.');
  }
  return { installDir: dir, backupDir: backup, configDir };
}

/**
 * Restore .env and config from a backup. The current settings are backed up
 * first, so a restore can itself be undone. Stop the containers first.
 * Links in the backup are skipped, never followed.
 */
async function restoreBackup({ installDir, backupDir, homedir = os.homedir(), now = new Date() }) {
  const { installDir: dir, backupDir: backup, configDir } = await restorePlan({ installDir, backupDir, homedir });
  const safety = await backupConfig({ installDir: dir, destDir: path.join(dir, 'backups'), now });
  let fileCount = 0;
  const skipped = [];
  async function copy(from, to) {
    const stat = await fsp.lstat(from);
    if (stat.isDirectory()) {
      await fsp.mkdir(to, { recursive: true, mode: 0o700 });
      for (const name of await fsp.readdir(from)) await copy(path.join(from, name), path.join(to, name));
    } else if (stat.isFile()) {
      await fsp.mkdir(path.dirname(to), { recursive: true, mode: 0o700 });
      await fsp.copyFile(from, to);
      fileCount += 1;
    } else {
      skipped.push({ path: from, reason: stat.isSymbolicLink() ? 'link' : 'special file' });
    }
  }
  await copy(path.join(backup, 'config'), configDir);
  // .env last, with the same care as a fresh install: it holds secrets.
  const envText = await fsp.readFile(path.join(backup, '.env'));
  const temporary = path.join(dir, '.env.restore-tmp');
  await fsp.rm(temporary, { force: true });
  await fsp.writeFile(temporary, envText, { mode: 0o600, flag: 'wx' });
  await fsp.chmod(temporary, 0o600).catch(() => {});
  await fsp.rename(temporary, path.join(dir, '.env'));
  fileCount += 1;
  return { restoredFrom: backup, safetyBackup: safety.path, fileCount, skipped };
}

/**
 * List what an uninstall would remove, without removing it. Keeping data leaves
 * .env, config and data so a later install picks up where this one left off.
 * Folders stored outside the install folder are only ever reported, in `kept`.
 */
async function uninstallPlan({ installDir, deleteData = false, homedir = os.homedir() }) {
  const dir = await safeInstallDir(installDir, homedir);
  if (!(await readMarker(dir))) {
    throw fail('NOT_MANAGED', `This folder was not set up by ${APP_NAME}, so nothing was removed.`);
  }
  const { configDir, dataDir, stagingDirs } = storageDirs(dir, parseEnv(await readEnvText(dir)));
  const personal = [configDir, dataDir, ...stagingDirs, path.join(dir, '.env')];
  const candidates = [
    ...(deleteData ? personal : []),
    ...[...TEMPLATE_FILES, ...RETIRED_FILES].map((f) => path.join(dir, f)),
    path.join(dir, MARKER_FILENAME), // last, so an interrupted uninstall can be retried
  ];

  const remove = [];
  const kept = [];
  for (const target of candidates) {
    if (!(await lstat(target))) continue;
    // Resolve the parent, not the target: a link is itself removed, never what
    // it points to, but a linked parent could lead outside the folder.
    const real = path.join(await fsp.realpath(path.dirname(target)), path.basename(target));
    (isInside(dir, target) && isInside(dir, real) ? remove : kept).push(target);
  }
  if (!deleteData) {
    for (const target of personal) if (await lstat(target)) kept.push(target);
  }
  return { installDir: dir, remove, kept };
}

/** Remove an install. Stop the containers first (`docker compose down`). */
async function uninstall(options) {
  const { installDir, remove, kept } = await uninstallPlan(options);
  const removed = [];
  for (const target of remove) {
    await fsp.rm(target, { recursive: true, force: true });
    removed.push(target);
  }
  // Only succeeds when nothing of the user's is left in it.
  for (const name of TEMPLATE_FOLDERS) {
    const folder = path.join(installDir, name);
    if ((await lstat(folder))?.isDirectory()) {
      try {
        await fsp.rmdir(folder);
        removed.push(folder);
      } catch {
        kept.push(folder);
      }
    }
  }
  return { removed, kept };
}


/**
 * Replace a Recyclarr starter config that version 9 cannot read, keeping its keys
 * and a backup. A file with changes of its own is left alone; Connect my apps
 * reports it. Returns what to tell the person, if anything.
 */
async function refreshRecyclarrConfig({ dir, env, templateDir, now, fsImpl }) {
  const file = path.join(storageDirs(dir, env).configDir, 'recyclarr', 'recyclarr.yml');
  const temporary = `${file}.stack-setup-tmp`;
  try {
    const stat = await lstat(file, fsImpl);
    if (!stat?.isFile()) return [];
    const template = await fsImpl.readFile(path.join(templateDir, 'config-templates', 'recyclarr.yml'), 'utf8');
    const next = migrateStarterConfig(await fsImpl.readFile(file, 'utf8'), template);
    if (next === null) return [];
    const folder = path.join(dir, 'backups', `stack-files-${timestamp(now)}`);
    const backup = path.join(folder, 'recyclarr.yml');
    await fsImpl.mkdir(folder, { recursive: true });
    await fsImpl.copyFile(file, backup);
    await fsImpl.chmod(backup, 0o600).catch(() => {}); // holds API keys
    await fsImpl.rm(temporary, { force: true });
    await fsImpl.writeFile(temporary, next, { mode: stat.mode & 0o777, flag: 'wx' });
    await fsImpl.rename(temporary, file);
    return [`Updated the Recyclarr config for version 9 and kept its API keys. The earlier one is at ${backup}. If Recyclarr is on, restart it.`];
  } catch {
    await fsImpl.rm(temporary, { force: true }).catch(() => {});
    return ['The Recyclarr config is for an older version and could not be updated.'];
  }
}

/**
 * Refresh bundled stack files; backup replaced, never media/override, and in
 * config only an unchanged Recyclarr starter file. In .env only two lines can
 * change: the add-on this app wrote before it was pinned, and Recyclarr's key if
 * there is none it accepts.
 */
async function refreshStackFiles({installDir,templateDir,homedir=os.homedir(),now=new Date(),fsImpl=fsp}) {
  const dir=await safeInstallDir(installDir,homedir,fsImpl);
  if(!(await readMarker(dir,fsImpl))) throw fail('NOT_MANAGED','Folder not set up by Stack Setup.');
  const updated=[],restored=[],skipped=[],work=[];
  for(const file of TEMPLATE_FILES){
    const source=path.join(templateDir,file), target=path.join(dir,file);
    const bundled=await fsImpl.readFile(source);
    const stat=await lstat(target,fsImpl);
    if(!stat) work.push({file,source,target,state:'missing'});
    else if(!stat.isFile()) skipped.push({file,reason:'not a file'});
    else if(!bundled.equals(await fsImpl.readFile(target))) work.push({file,source,target,state:'stale'});
  }
  const envText=await readEnvText(dir);
  const env=parseEnv(envText), envChanges={}, envLines=[];
  if(env.PORT_SYNC_MOD===UNPINNED_PORT_SYNC_MOD){
    envChanges.PORT_SYNC_MOD=PORT_SYNC_MOD;
    envLines.push('Updated .env: the port-sync add-on is now a fixed, checked version.');
  }
  // Without a .env there is nothing to add to; an install writes the whole file.
  const recyclarrKey=recyclarrApiKey(env);
  if(envText.trim() && recyclarrKey!==env.RECYCLARR_API_KEY){
    envChanges.RECYCLARR_API_KEY=recyclarrKey;
    envLines.push('Updated .env: added the key that Recyclarr needs from version 9.');
  }
  if(envLines.length) await writeEnvText(dir,serializeEnv(envChanges,envText),fsImpl);
  const ownLines=[...envLines,...await refreshRecyclarrConfig({dir,env,templateDir,now,fsImpl})];
  if(!work.length) return {updated,restored,skipped,backupPath:null,lines:ownLines};
  let backupPath=null;
  const stale=work.filter(w=>w.state==='stale');
  if(stale.length){
    backupPath=path.join(dir,'backups',`stack-files-${timestamp(now)}`);
    for(const w of stale){ await fsImpl.mkdir(path.dirname(path.join(backupPath,w.file)),{recursive:true}); await fsImpl.copyFile(w.target,path.join(backupPath,w.file)); }
  }
  for(const w of work){
    await fsImpl.mkdir(path.dirname(w.target),{recursive:true});
    const tmp=`${w.target}.stack-setup-tmp`;
    await fsImpl.copyFile(w.source,tmp);
    try{ await fsImpl.rename(tmp,w.target); }catch(e){ await fsImpl.copyFile(tmp,w.target); await fsImpl.rm(tmp,{force:true}); }
    (w.state==='stale'?updated:restored).push(w.file);
  }
  const lines=[...ownLines,...updated.map(f=>`Updated setup file: ${f}`),...restored.map(f=>`Restored missing setup file: ${f}`)];
  if(backupPath) lines.push(`Earlier copies backed up to ${backupPath}. Stop everything, then Start everything to use new files.`);
  return {updated,restored,skipped,backupPath,lines};
}

async function dirSize(p,fsImpl=fsp){
  let total=0; const st=await lstat(p,fsImpl); if(!st) return 0; if(st.isFile()) return st.size;
  for(const e of await fsImpl.readdir(p,{withFileTypes:true}).catch(()=>[])){
    if(e.isSymbolicLink()) continue;
    total+=await dirSize(path.join(p,e.name),fsImpl);
  } return total;
}

/** Version of an installer file, also of a second download such as "… (1).exe". Null if it is not clear. */
function installerVersion(name) {
  const plain=name.replace(/ \(\d{1,3}\)(?=\.[A-Za-z]+$)/,'');
  const ext=/\.(exe|dmg|appimage)$/i.exec(plain)?.[1];
  return ext ? downloadedVersion(plain.replace(/\.[A-Za-z]+$/,`.${{exe:'exe',dmg:'dmg',appimage:'AppImage'}[ext.toLowerCase()]}`)) : null;
}

/**
 * Audit accumulation: old installers/quarantine/backups/logs/tmp. Keep newest backup.
 * An installer counts as old only if its version is clearly older than this app
 * and it is not the file this app is running from (an AppImage).
 */
async function auditAccumulation({installDir,installerFolders=[],homedir=os.homedir(),fsImpl=fsp,runningFile=null,currentVersion=APP_VERSION}={}) {
  const real=async p=>fsImpl.realpath(p).catch(()=>path.resolve(p));
  const running=runningFile?await real(runningFile):null;
  const isOld=async(name,p)=>{ const version=installerVersion(name); return version!==null && compareVersions(version,currentVersion)<0 && await real(p)!==running; };
  const dir=await safeInstallDir(installDir,homedir,fsImpl);
  const items=[];
  const add=async(kind,p,keep=false)=>{ const bytes=await dirSize(p,fsImpl); if(bytes||keep) items.push({kind,path:p,bytes,keep}); };
  // backups: keep newest one
  const backupsDir=path.join(dir,'backups');
  const backups=(await fsImpl.readdir(backupsDir,{withFileTypes:true}).catch(()=>[])).filter(e=>e.isDirectory()).map(e=>e.name).sort();
  for(const [i,name] of backups.entries()) await add('backup',path.join(backupsDir,name),i===backups.length-1);
  // logs/tmp in install root only
  for(const e of await fsImpl.readdir(dir,{withFileTypes:true}).catch(()=>[])){
    if(e.isFile() && (/\.log$/i.test(e.name)||e.name.endsWith('.tmp')||e.name.endsWith('.stack-setup-tmp'))) await add('log/tmp',path.join(dir,e.name));
  }
  // old installers + quarantine in known folders (not installDir)
  for(const folder of installerFolders){
    for(const e of await fsImpl.readdir(folder,{withFileTypes:true}).catch(()=>[])){
      const p=path.join(folder,e.name);
      if(e.isFile() && await isOld(e.name,p)) await add('old installer',p);
      if(e.isDirectory() && e.name==='Old Stack Setup installers') await add('quarantine',p);
    }
  }
  const removable=items.filter(i=>!i.keep);
  return {items,totalBytes:items.reduce((a,i)=>a+i.bytes,0),removableBytes:removable.reduce((a,i)=>a+i.bytes,0),
    lines:items.map(i=>`${i.kind}: ${i.path} (${i.bytes} bytes)${i.keep?' — kept (newest backup)':''}`)};
}

/** `only`: the paths that were agreed to. Anything that turned up since stays. */
async function cleanAccumulation({only=null,...opts}={}) {
  const audit=await auditAccumulation(opts);
  const removed=[];
  for(const item of audit.items.filter(i=>!i.keep&&(only===null||only.includes(i.path)))){
    // never config/.env/media: audit only lists known kinds outside those
    if(/[/\\](config|data|media)([/\\]|$)/.test(item.path)||item.path.endsWith('.env')) continue;
    await fsp.rm(item.path,{recursive:true,force:true}); removed.push(item);
  }
  return {removed,freedBytes:removed.reduce((a,i)=>a+i.bytes,0),kept:audit.items.filter(i=>i.keep)};
}

module.exports = {
  CONFIG_FOLDERS,
  DATA_FOLDERS,
  TEMPLATE_FILES,
  backupConfig,
  backupEnv,
  extractQbtTempPassword,
  findForwardedPort,
  planInstall,
  readInstall,
  restoreBackup,
  restorePlan,
  uninstall,
  uninstallPlan,
  verifyInstall,
  livePullStatus,
  writeInstall,
  writeEnvText,
  refreshStackFiles,
  auditAccumulation,
  cleanAccumulation,
};

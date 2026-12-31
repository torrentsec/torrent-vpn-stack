'use strict';

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { KEPT, describePlan, findCleanInstall } = require('../core/cleaninstall');
const config = require('../core/config');
const { MIN_COMPOSE_VERSION, createDockerClient, freeDiskSpace, isPortFree, parseComposePs } = require('../core/docker');
const { SECRET_KEYS, parseEnv, redactSecrets, serializeEnv } = require('../core/env');
const { translateError, translateLogLines } = require('../core/errors');
const { summariseHealth } = require('../core/health');
const install = require('../core/install');
const { getProvider } = require('../core/providers');
const { SEEDBOX_PROVIDERS, generateSeedboxKey, parseQbtUrl, rememberedSignIn, validateSeedbox } = require('../core/seedbox');
const { wireApps } = require('../core/wiring');
const { fetchDownloads, createDownloadStabiliser } = require('../core/downloads');
const { compareVersions } = require('../core/updates');
const { createDemoHandlers } = require('./demo');
const { describeProblem, problem, technicalText } = require('./problems');
const { assessProtection } = require('./protection');
const { STAGES, stageLabel } = require('./stages');
const { beginPendingUpdate, downloadUpdate, fetchLatest, replaceAppImage } = require('./updates');
const { VALIDATORS } = require('./validate');
const {
  describeVpn, incomingWords, needsEnteredPort, portAdvice, providersForWindow, secretsIn, vpnChoices, vpnProblems, vpnWarnings,
} = require('./vpn');

const { getService } = config;
const LOW_DISK_BYTES = 10e9;
const LOG_LINES = 300;

const cleanLine = (line) => String(line).replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

/** Docker's needs in order; later rows wait for earlier ones. */
function dockerRows(docker) {
  const row = (id, label, status, detail, fix = null) => ({ id, label, status, detail, fix });
  const waiting = (id, label) => row(id, label, 'waiting', 'Checked once the item above is ready.');
  const { fixLabel, fixAction, whatHappened, why } = translateError(docker.error ?? '');
  const broken = (id, label) => row(id, label, 'problem', `${whatHappened} ${why}`, { fixLabel, fixAction });
  const needed = `Version ${MIN_COMPOSE_VERSION.replace(/\.0$/, '')} or newer is needed.`;

  if (!docker.installed) {
    return [broken('docker', 'Docker is installed'), waiting('docker-running', 'Docker is running'), waiting('docker-version', 'Docker is up to date')];
  }
  const rows = [row('docker', 'Docker is installed', 'ok', docker.version ? `Version ${docker.version}.` : 'Found.')];
  rows.push(docker.running
    ? row('docker-running', 'Docker is running', 'ok', 'It is on and working.')
    : broken('docker-running', 'Docker is running'));
  if (docker.composeOk) {
    rows.push(row('docker-version', 'Docker is up to date', 'ok', 'It has everything this setup needs.'));
  } else {
    const found = docker.composeVersion ? `Your Docker Compose is version ${docker.composeVersion}.` : 'Docker Compose was not found.';
    rows.push(row('docker-version', 'Docker is up to date', 'problem', `${found} ${needed}`, { fixLabel: 'Update Docker', fixAction: 'update-docker' }));
  }
  return rows;
}

/**
 * Everything the window can ask for, without any Electron code, so it can be
 * tested directly. `ui` supplies the parts that need the desktop.
 */
function createBackend({
  templateDir,
  settings,
  forcedDemo = false,
  docker = createDockerClient(),
  emit = () => {},
  ui = {},
  platform = process.platform,
  homedir = os.homedir(),
  portFree = isPortFree,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  verifyAttempts = 24,
  demoDelayMs = 700,
  sshExec = null,
  clock = () => new Date(),
  findCleanup = findCleanInstall,
  arch = process.arch,
  appVersion = config.APP_VERSION,
  updatesDir = path.join(os.tmpdir(), 'stack-setup-updates'),
  runningFile = null,
}) {
  const defaultInstallDir = path.join(homedir, 'stack-setup');
  let operation = null; // { name, controller, cancellable }
  const knownSecrets = new Set();
  let activeProvider = null; // id, so that errors get advice that fits
  let pendingKey = null; // generated seedbox key pair, until it is installed
  let pendingKnownHosts = null; // host key recorded by the connection test
  let pendingKnownHostsFor = null; // {host, port} that host key belongs to
  let pendingSeedboxTest = null; // details of the last successful connection test
  const downloadSamples = new Map(); // progress samples for download speed, between polls
  const stabiliseDownloads = createDownloadStabiliser(); // last-known list, anti-flicker

  const isDemo = () => forcedDemo || settings.get().demo;
  const secrets = () => [...knownSecrets];
  const remember = (...values) => values.forEach((v) => { if (v) knownSecrets.add(v); });
  const log = (line) => emit('install:log', { line: redactSecrets(cleanLine(line), secrets()) });

  async function rememberSecretsIn(dir) {
    const text = await fs.promises.readFile(path.join(dir, '.env'), 'utf8').catch(() => '');
    const env = parseEnv(text);
    remember(...SECRET_KEYS.map((key) => env[key]));
  }

  async function findInstall() {
    for (const dir of [settings.get().installDir, defaultInstallDir]) {
      const found = dir && await install.readInstall(dir);
      if (found) {
        await rememberSecretsIn(found.installDir);
        activeProvider = found.settings.provider;
        return found;
      }
    }
    return null;
  }

  async function requireInstall() {
    const found = await findInstall();
    if (!found) throw problem('NOT_INSTALLED', 'No setup was found on this computer.');
    return found;
  }

  async function requireProvider() {
    const found = await requireInstall();
    if (found.mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no VPN details to change.');
    if (!found.settings.provider) throw problem('UNKNOWN_PROVIDER', 'The VPN provider in your settings is not one this app knows.');
    return found;
  }

  async function requireVpnInstall() {
    const found = await requireInstall();
    if (found.mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no local qBittorrent or VPN details to change.');
    return found;
  }

  /** The same rules the form shows, applied again before anything is saved. */
  function assertVpn(vpn, options) {
    const [first] = vpnProblems(vpn, { now: clock(), ...options });
    if (first) throw problem('INVALID_CHOICES', first.message, { field: first.field });
  }

  /** Changes to the provider in use must be meant for that provider. */
  function assertSameProvider(vpn, found) {
    if (vpn.provider !== found.settings.provider) {
      throw problem('INVALID_REQUEST', 'These details are for a different VPN provider from the one in use.');
    }
  }

  function assertNotCancelled() {
    if (operation?.controller.signal.aborted) throw problem('CANCELLED', 'You cancelled before it finished.');
  }

  /** One change at a time, with the running step reported if it fails. */
  async function exclusive(name, work) {
    if (operation) throw problem('BUSY', 'Another change has not finished yet.');
    operation = { name, controller: new AbortController(), cancellable: false };
    let current = null;
    const report = (stage, status, extra = {}) => {
      current = status === 'active' ? stage : null;
      operation.cancellable = status === 'active' && extra.cancellable === true;
      emit('install:progress', {
        operation: name, stage, status, label: stageLabel(stage), detail: '', ...extra, cancellable: operation.cancellable,
      });
    };
    try {
      return await work(report);
    } catch (caught) {
      const error = operation.controller.signal.aborted ? problem('CANCELLED', 'You cancelled before it finished.') : caught;
      if (error === caught) technicalText(error).split('\n').forEach(log);
      if (current) report(current, 'failed', { detail: describeProblem(error, secrets(), { provider: activeProvider }).title });
      throw error;
    } finally {
      operation = null;
    }
  }

  /** Run Docker and throw, with its output attached, if it does not succeed. */
  async function compose(dir, args, { onLine } = {}) {
    const result = await docker.compose(dir, args, {
      signal: operation?.controller.signal,
      onLine: (line) => {
        log(line);
        onLine?.(line);
      },
    });
    if (!result.ok) {
      throw Object.assign(new Error(`docker compose ${args[0]} stopped with code ${result.code}`), {
        stderr: (result.stderr || result.stdout).slice(-8000),
      });
    }
    return result;
  }

  async function download(dir, count, report) {
    report('download', 'active', { cancellable: true, detail: 'This can take several minutes the first time.' });
    let finished = 0;
    await compose(dir, ['pull'], {
      onLine(line) {
        if (!/\bPulled\b/.test(line)) return;
        finished = Math.min(finished + 1, count);
        report('download', 'active', {
          cancellable: true, detail: `${finished} of ${count} ready.`, percent: Math.round((finished / count) * 100),
        });
      },
    });
    assertNotCancelled();
    report('download', 'done');
  }

  async function verify(dir, attempts = verifyAttempts) {
    const verification = await install.verifyInstall({ docker, installDir: dir, fetchImpl, sleepImpl, attempts, now: clock() });
    return { verification, protection: assessProtection(verification) };
  }

  async function verifyStage(dir, report) {
    report('verify', 'active', { detail: 'This can take up to two minutes.' });
    const result = await verify(dir);
    const { confirmed, limited, headline } = result.protection;
    let detail = `Finished. ${headline}.`;
    if (result.verification.pfType === 'seedbox') {
      detail = confirmed ? 'Copying from your seedbox works.' : headline;
    } else if (confirmed) {
      // Only an automatic port was seen working; one that was typed in was not.
      detail = result.verification.pfType === 'auto' ? 'VPN protection confirmed.' : 'VPN connection confirmed. Your port has not been tested.';
    } else if (limited) {
      detail = 'VPN connection confirmed. Incoming connections are not available.';
    }
    report('verify', 'done', { detail });
    const savedInstall = await install.readInstall(dir);
    const saved = savedInstall.settings;
    return {
      ...result,
      mode: savedInstall.mode,
      portAdvice: savedInstall.mode === 'seedbox'
        ? { task: false, port: null, text: '' }
        : portAdvice(getProvider(saved.provider), saved.forwardedPort),
    };
  }

  async function startStage(dir, args, report, options = {}) {
    report('start', 'active', { detail: 'Waiting for the VPN to connect first.', ...options });
    await compose(dir, ['up', '-d', ...args]);
    assertNotCancelled();
    report('start', 'done');
  }

  /** Save VPN settings and restart the two apps that share the connection. */
  async function applyVpn(dir, choices, report) {
    report('settings', 'active');
    await install.writeInstall({ installDir: dir, templateDir, choices, homedir });
    activeProvider = choices.provider;
    settings.update({ provider: choices.provider });
    report('settings', 'done');
    await startStage(dir, ['--force-recreate', 'gluetun', 'qbittorrent'], report);
    return verifyStage(dir, report);
  }

  async function assertDockerReady() {
    const state = await docker.checkDocker();
    if (!state.installed || !state.running || !state.composeOk) throw new Error(state.error);
  }

  /**
   * Uninstalling with "delete everything" removes config and data from this
   * folder, so it must not start out holding anything of the user's.
   */
  async function assertFolderUsable(dir) {
    const letters = path.basename(dir).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!letters) throw problem('UNSAFE_PATH', 'The folder name needs at least one letter from A to Z, or a number.', { field: 'installDir' });
    let names;
    try {
      names = await fs.promises.readdir(dir);
    } catch (error) {
      if (error.code === 'ENOENT') return;
      if (error.code === 'ENOTDIR') throw problem('UNSAFE_PATH', 'That is a file, not a folder.', { field: 'installDir' });
      throw error;
    }
    if (!names.some((name) => name !== '.DS_Store' && name !== 'desktop.ini')) return;
    if (await install.readInstall(dir)) return;
    const env = parseEnv(await fs.promises.readFile(path.join(dir, '.env'), 'utf8').catch(() => ''));
    if (env.DOWNLOAD_MODE === 'seedbox' && env.SEEDBOX_HOST) return; // kept from an earlier uninstall
    if (env.GSP_GTN_API_KEY && (env.WIREGUARD_PRIVATE_KEY || env.OPENVPN_PASSWORD)) return; // kept from an earlier uninstall
    throw problem('FOLDER_NOT_EMPTY', `Choose an empty folder instead of ${dir}`, { field: 'installDir' });
  }

  function assertDataFolders({ installDir, ...choices }) {
    const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);
    for (const field of ['dataDir', 'moviesDataDir', 'tvDataDir']) {
      const folder = choices[field];
      if (folder && (inside(folder, installDir) || inside(path.join(installDir, 'config'), folder) || inside(path.join(installDir, 'services'), folder))) {
        throw problem('INVALID_REQUEST', 'Keep downloads in their own folder, separate from the install folder itself.', { field });
      }
    }
  }

  /** Folder settings for .env. The data folder chosen again counts as blank, so imports stay instant. */
  function folderChoices({ installDir, dataDir, moviesDataDir, tvDataDir }) {
    const separate = (folder) => (folder && folder !== dataDir ? folder : '');
    return {
      dataDir: dataDir === path.join(installDir, 'data') ? './data' : dataDir,
      moviesDataDir: separate(moviesDataDir),
      tvDataDir: separate(tvDataDir),
    };
  }

  function assertPlan(choices) {
    const plan = install.planInstall(choices);
    if (!plan.valid) throw problem('INVALID_CHOICES', plan.errors[0].message, { field: plan.errors[0].field });
    return plan;
  }

  async function busyPorts(serviceIds, qbtPort, host, mode = 'vpn') {
    const found = [];
    for (const id of [...config.alwaysOnFor(mode), ...serviceIds]) {
      const port = id === 'qbittorrent' ? qbtPort : getService(id).port;
      if (port && !(await portFree(port, host))) found.push({ id, port, plainName: getService(id).plainName });
    }
    return found;
  }

  /**
   * Connect the apps to each other. Never fails the operation around it:
   * each app reports separately, and the dashboard can run it again.
   */
  async function runWiring(found, {
    seedboxQbtPassword = '', rememberSeedboxQbtPassword = false, seedboxHttpUsername = '', seedboxHttpPassword = '',
  } = {}) {
    try {
      remember(seedboxQbtPassword, seedboxHttpPassword);
      const envFile = path.join(found.installDir, '.env');
      const existing = await fs.promises.readFile(envFile, 'utf8').catch(() => '');
      const env = parseEnv(existing);
      const notes = [];
      if (rememberSeedboxQbtPassword) {
        // Remembering also enables segmented HTTPS copies. The downloads
        // sign-in is only for those, so without Remember it is not used.
        const remembered = rememberedSignIn(env, {
          qbtPassword: seedboxQbtPassword, httpUsername: seedboxHttpUsername, httpPassword: seedboxHttpPassword,
        });
        if (Object.keys(remembered).length) {
          try {
            await install.writeEnvText(found.installDir, serializeEnv(remembered, existing));
          } catch (error) {
            // Never claim remembered when the file was not written.
            log(`Could not save the remembered seedbox password: ${error.message}`);
            return [{ app: 'qbittorrent', action: 'Remember seedbox password', status: 'failed',
              detail: `The password could not be saved to the settings file (${redactSecrets(error.message, secrets())}). `
                + 'Check the install folder is writable, then run Connect my apps again.' }];
          }
        }
        if (seedboxHttpPassword && !remembered.SEEDBOX_HTTP_BASE && !env.SEEDBOX_HTTP_BASE) {
          notes.push({ app: 'qbittorrent', action: 'Faster HTTPS copies', status: 'manual',
            detail: 'Your downloads sign-in is saved, but the downloads address could not be worked out. '
              + 'Enter an https qBittorrent address on the Connection page, then run Connect my apps again. Copies use SFTP until then.' });
        }
        Object.assign(env, remembered);
      }
      if (seedboxQbtPassword) env.SEEDBOX_QBT_PASSWORD = seedboxQbtPassword;
      if (found.mode === 'seedbox' && env.SEEDBOX_QBT_URL && parseQbtUrl(env.SEEDBOX_QBT_URL)?.protocol !== 'https:') {
        // Only possible in a settings file edited by hand. The password would
        // cross the internet unprotected, so the address is not used at all.
        notes.push({ app: 'qbittorrent', action: 'Seedbox address', status: 'failed',
          detail: 'The qBittorrent address of your seedbox must start with https://. Correct it on the Connection page, then run Connect my apps again.' });
        env.SEEDBOX_QBT_URL = '';
      }
      if (found.mode !== 'seedbox' && !env.QBT_PASSWORD) {
        // First run: the temporary password from the logs signs in once, so
        // folders and categories can be set before a permanent one exists.
        const temporary = await temporaryPassword(found.installDir).catch(() => null);
        if (temporary) {
          env.QBT_USERNAME = env.QBT_USERNAME || 'admin';
          env.QBT_PASSWORD = temporary;
        }
      }
      const rows = await wireApps({
        mode: found.mode,
        services: found.services,
        configDir: found.settings.configDir,
        env,
        qbtPort: found.settings.qbtPort,
        fetchImpl,
      });
      return [...notes, ...rows];
    } catch (error) {
      // Surface the cause plainly (secrets redacted) instead of a generic
      // row that sends people in circles; the log keeps the same text.
      const cause = redactSecrets(error?.message || String(error), secrets());
      log(`Connecting your apps failed: ${cause}`);
      return [{ app: 'qbittorrent', action: 'Connect your apps', status: 'failed',
        detail: `Connecting did not finish: ${cause} Run it again from the Apps page.` }];
    }
  }

  /**
   * Turn the deletion of seeded torrents on or off, and pass it on to the copy
   * service at once: until that restarts, it goes on by the old setting.
   */
  async function setTorrentCleanup(found, on) {
    const row = (status, detail) => ({ app: 'qbittorrent', action: 'Delete finished torrents from the seedbox', status, detail });
    try {
      const existing = await fs.promises.readFile(path.join(found.installDir, '.env'), 'utf8');
      if (on && !parseEnv(existing).SEEDBOX_QBT_PASSWORD) {
        return row('failed', 'This stays off, because it needs the saved qBittorrent password.');
      }
      await install.writeEnvText(found.installDir, serializeEnv({ SEEDBOX_TORRENT_CLEANUP: on ? 'on' : 'off' }, existing));
      const ps = await docker.compose(found.installDir, ['ps', '--all', '--format', 'json']);
      const running = !ps.ok || parseComposePs(ps.stdout).some((e) => e.service === 'seedbox-pull' && e.state === 'running');
      if (running) await compose(found.installDir, ['up', '-d', 'seedbox-pull']);
      return row('done', on
        ? 'On. Stopped torrents that have seeded enough are deleted from the seedbox with their files, once they have been copied here and kept for the waiting time.'
        : 'Off. No torrent is deleted from the seedbox.');
    } catch (error) {
      log(`Changing torrent cleanup failed: ${error.message}`);
      return row('failed', `The setting could not be passed on to the copy service (${redactSecrets(error.message, secrets())}). Until it restarts, it goes on as before. Run Connect my apps again.`);
    }
  }

  async function temporaryPassword(dir) {
    const result = await docker.compose(dir, ['logs', '--no-color', '--no-log-prefix', 'qbittorrent']).catch(() => null);
    const password = result?.ok ? install.extractQbtTempPassword(cleanLine(result.stdout)) : null;
    remember(password);
    return password;
  }

  function assertSeedbox(details) {
    const [first] = validateSeedbox(details);
    if (first) throw problem('INVALID_CHOICES', first.message, { field: first.field });
  }

  const runSsh = sshExec ?? ((args) => new Promise((resolve) => {
    execFile('ssh', args, { timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), spawnError: error && typeof error.code === 'string' ? error.code : null });
    });
  }));

  const seedboxTestKey = (d) => JSON.stringify([d.host, d.port, d.user, d.remoteDir, d.keySource, d.keyPath || '']);
  const sameSeedboxTarget = (a, b) => Boolean(a && b && a.host === b.host && Number(a.port) === Number(b.port));

  function assertSeedboxTested(details, { unchanged = false } = {}) {
    if (unchanged && details.keySource === 'keep') return;
    if (!pendingSeedboxTest || seedboxTestKey(pendingSeedboxTest) !== seedboxTestKey(details)
      || !sameSeedboxTarget(pendingKnownHostsFor, details) || !pendingKnownHosts) {
      throw problem('INVALID_CHOICES', 'Test the seedbox connection first, so the key and the seedbox identity are recorded.', { field: 'host' });
    }
  }

  /** Test SSH sign-in and the completed folder. Records the host key (trust on first use). */
  async function testSeedboxConnection(details) {
    assertSeedbox(details);
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'stack-setup-ssh-'));
    try {
      let keyFile = details.keyPath;
      if (details.keySource === 'generated') {
        if (!pendingKey) throw problem('INVALID_CHOICES', 'Create a key first, then add the public key to your seedbox.', { field: 'keySource' });
        keyFile = path.join(dir, 'id_ed25519');
        await fs.promises.writeFile(keyFile, pendingKey.privateKey, { mode: 0o600 });
      } else if (details.keySource === 'keep' && !keyFile) {
        const found = await findInstall();
        if (!found || found.mode !== 'seedbox') {
          throw problem('INVALID_CHOICES', 'Choose the SSH key file to use.', { field: 'keyPath' });
        }
        keyFile = path.join(found.settings.configDir, 'seedbox-pull', 'id_ed25519');
      }
      if (!keyFile) throw problem('INVALID_CHOICES', 'Choose the SSH key file to use.', { field: 'keyPath' });
      const knownHostsFile = path.join(dir, 'known_hosts');
      if (pendingKnownHosts && sameSeedboxTarget(pendingKnownHostsFor, details)) {
        await fs.promises.writeFile(knownHostsFile, pendingKnownHosts);
      }
      const quoted = `'${details.remoteDir.replace(/'/g, `'\\''`)}'`;
      const result = await runSsh([
        '-p', String(details.port), '-i', keyFile,
        '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'IdentitiesOnly=yes',
        '-o', 'StrictHostKeyChecking=accept-new', '-o', `UserKnownHostsFile=${knownHostsFile}`,
        `${details.user}@${details.host}`, '--', `test -d ${quoted} && echo STACK_SETUP_OK`,
      ]);
      let knownHosts = await fs.promises.readFile(knownHostsFile, 'utf8').catch(() => '');
      // Record every host key type, not just the one ssh negotiated:
      // rclone may negotiate a different type and then refuse the server.
      if (result.code === 0) {
        const scanned = await new Promise((resolve) => {
          execFile('ssh-keyscan', ['-p', String(details.port), '-t', 'ed25519,rsa,ecdsa', details.host],
            { timeout: 15000 }, (error, stdout) => resolve(error ? '' : String(stdout ?? '')));
        });
        const lines = new Set(knownHosts.split('\n').filter(Boolean));
        for (const line of scanned.split('\n')) if (line.trim() && !line.startsWith('#')) lines.add(line.trim());
        if (lines.size) knownHosts = [...lines].join('\n') + '\n';
      }
      const hostKeyChanged = /host key verification failed|remote host identification has changed/i.test(result.stderr);
      if (knownHosts && !hostKeyChanged) {
        pendingKnownHosts = knownHosts;
        pendingKnownHostsFor = { host: details.host, port: details.port };
      }
      const fingerprint = hostFingerprint(knownHosts, details);
      let api = null;
      if (details.qbtUrl) {
        api = await fetchImpl(details.qbtUrl, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
          .then((r) => ({ reachable: true, status: r.status }))
          .catch(() => ({ reachable: false, status: null }));
      }
      const finish = (ok, reason, detail) => {
        pendingSeedboxTest = ok ? { ...details } : null;
        return { ok, reason, detail, fingerprint, api };
      };
      if (result.spawnError === 'ENOENT') {
        return finish(false, 'ssh-not-found', 'The ssh program was not found on this computer, so the connection could not be tested.');
      }
      if (result.code === 0 && result.stdout.includes('STACK_SETUP_OK')) {
        return finish(true, 'ok', 'Signed in with the key, and the completed folder is there.');
      }
      const stderr = result.stderr;
      if (hostKeyChanged) {
        return finish(false, 'host-key-changed', 'The seedbox identity does not match the one recorded earlier. Do not continue until you know why.');
      }
      if (/permission denied/i.test(stderr)) {
        return finish(false, 'key-not-accepted', 'The seedbox did not accept this key. Add the public key to ~/.ssh/authorized_keys on the seedbox, then test again.');
      }
      if (/could not resolve|connection timed out|connection refused|no route to host|network is unreachable/i.test(stderr)) {
        return finish(false, 'unreachable', 'The seedbox could not be reached. Check the address and SSH port.');
      }
      return finish(false, 'folder-missing', 'Signed in, but the completed folder was not found. Check the path as SFTP shows it.');
    } finally {
      await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  function hostFingerprint(knownHosts, details = {}) {
    const labels = [details.host, details.port && Number(details.port) !== 22 ? `[${details.host}]:${details.port}` : null].filter(Boolean);
    const lines = String(knownHosts).split('\n').filter((l) => l.trim() && !l.startsWith('#'));
    const line = lines.find((l) => labels.includes(l.trim().split(/\s+/)[0])) ?? lines[0];
    const blob = line?.trim().split(/\s+/)[2];
    if (!blob) return null;
    const hash = crypto.createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '');
    return `SHA256:${hash}`;
  }

  const real = {
    async getState() {
      const found=await findInstall();
      let stackFiles=null;
      if(found){ try{ stackFiles=await install.refreshStackFiles({installDir:found.installDir,templateDir,homedir,now:clock()}); stackFiles.lines.forEach(log);}catch(e){ log(e.message);} }
      return { install: found, stackFiles };
    },

    async checkComputer({ services, qbtPort, dataDir, mode = 'vpn' }) {
      const [result, busy, freeBytes, existing] = await Promise.all([
        docker.checkDocker(), busyPorts(services, qbtPort, undefined, mode), freeDiskSpace(dataDir), findInstall(),
      ]);
      const rows = dockerRows(result);
      const names = busy.map((b) => `${b.plainName} (${b.port})`).join(', ');
      if (!busy.length) {
        rows.push({ id: 'ports', label: 'Port numbers are free', status: 'ok', detail: 'Nothing else is using them.', fix: null });
      } else if (existing) {
        rows.push({ id: 'ports', label: 'Port numbers are free', status: 'note', detail: `In use, most likely by the apps you already have: ${names}.`, fix: null });
      } else {
        rows.push({ id: 'ports', label: 'Port numbers are free', status: 'note', detail: `Used by another program: ${names}. You can continue, and change the downloads port or your apps in a later step.`, fix: null });
      }
      const low = freeBytes !== null && freeBytes < LOW_DISK_BYTES;
      rows.push({
        id: 'disk',
        label: 'There is enough free space',
        status: freeBytes === null || low ? 'note' : 'ok',
        detail: freeBytes === null
          ? 'Free space could not be read.'
          : `${Math.floor(freeBytes / 1e9)} GB free.${low ? ' The apps alone need several GB, so consider making room.' : ''}`,
        fix: null,
      });
      return { rows, canContinue: result.installed && result.running && result.composeOk };
    },

    async checkFolders({ installDir, dataDir, moviesDataDir, tvDataDir, qbtPort, services, mode = 'vpn', seedbox = null }) {
      await assertFolderUsable(installDir);
      assertDataFolders({ installDir, dataDir, moviesDataDir, tvDataDir });
      assertPlan(mode === 'seedbox' ? { services, mode, seedbox: seedbox ?? {} } : { services, qbtPort, mode });
      return { freeBytes: await freeDiskSpace(dataDir) };
    },

    async pickFolder({ kind, current }) {
      const picked = await ui.pickFolder({ kind, current });
      if (!picked) return { cancelled: true };
      if (kind !== 'install') return { path: picked };
      // A folder with other things in it gets a new subfolder instead.
      let target = picked;
      try {
        await assertFolderUsable(picked);
      } catch {
        target = path.join(picked, 'stack-setup');
      }
      return { path: target, dataDir: path.join(target, 'data') };
    },

    async checkVpn({ vpn, mode, qbtPort }) {
      const problems = vpnProblems(vpn, { mode, qbtPort, now: clock() });
      return { problems, warnings: problems.length ? [] : vpnWarnings(vpn), incoming: problems.length ? '' : incomingWords(vpn) };
    },

    async checkSeedbox({ seedbox }) {
      return { problems: validateSeedbox(seedbox) };
    },

    async generateSeedboxKey() {
      pendingKey = generateSeedboxKey();
      pendingKnownHosts = null;
      pendingKnownHostsFor = null;
      pendingSeedboxTest = null;
      return { publicKey: pendingKey.publicKey };
    },

    async pickKeyFile() {
      const picked = await ui.pickFile?.();
      return picked ? { path: picked } : { cancelled: true };
    },

    async testSeedbox({ seedbox }) {
      return testSeedboxConnection(seedbox);
    },

    install(choices) {
      const seedboxMode = choices.mode === 'seedbox';
      if (!seedboxMode) {
        remember(...secretsIn(choices.vpn));
        activeProvider = choices.vpn.provider;
      }
      return exclusive('install', async (report) => {
        report('check', 'active');
        if (seedboxMode) assertSeedbox(choices.seedbox);
        else assertVpn(choices.vpn, { qbtPort: choices.qbtPort });
        await assertFolderUsable(choices.installDir);
        assertDataFolders(choices);
        const wanted = seedboxMode ? {
          mode: 'seedbox',
          seedbox: choices.seedbox,
          seedboxKeyPrivate: choices.seedbox.keySource === 'generated' ? pendingKey?.privateKey : undefined,
          seedboxKeyPath: choices.seedbox.keySource === 'existing' ? choices.seedbox.keyPath : undefined,
          knownHosts: pendingKnownHosts ?? undefined,
          services: choices.services,
          bindAddress: choices.allowNetwork ? '0.0.0.0' : '127.0.0.1',
          ...folderChoices(choices),
        } : {
          ...vpnChoices(choices.vpn),
          services: choices.services,
          qbtPort: choices.qbtPort,
          bindAddress: choices.allowNetwork ? '0.0.0.0' : '127.0.0.1',
          ...folderChoices(choices),
        };
        if (seedboxMode && choices.seedbox.keySource === 'generated' && !pendingKey) {
          throw problem('INVALID_CHOICES', 'Create a key first, then add the public key to your seedbox.', { field: 'keySource' });
        }
        if (seedboxMode && choices.seedbox.keySource === 'keep') {
          throw problem('INVALID_CHOICES', 'Create a key or choose a key file for a new setup.', { field: 'keySource' });
        }
        if (seedboxMode) assertSeedboxTested(choices.seedbox);
        const plan = assertPlan(wanted);
        await assertDockerReady();
        // On a retry the ports may be held by the apps from the first attempt.
        if (!(await install.readInstall(choices.installDir))) {
          const busyAll = await busyPorts(choices.services, choices.qbtPort, wanted.bindAddress, choices.mode);
          // Plex already running on this computer is a feature, not a clash:
          // skip the Docker copy and keep using the existing one.
          if (busyAll.some((b) => b.id === 'plex')) {
            wanted.services = wanted.services.filter((id) => id !== 'plex');
            report('check', 'active', { detail: 'Plex is already running on this computer, so the Docker copy will not be installed. Your existing Plex keeps working; point its libraries at the tv and movies folders.' });
          }
          const [busy] = busyAll.filter((b) => b.id !== 'plex');
          if (busy) {
            throw problem(busy.id === 'qbittorrent' ? 'PORT_BUSY' : 'APP_PORT_BUSY', `Port ${busy.port}, needed by ${busy.plainName}, is taken.`);
          }
        }
        report('check', 'done');

        report('files', 'active');
        const written = await install.writeInstall({ installDir: choices.installDir, templateDir, choices: wanted, homedir });
        const dir = written.installDir;
        settings.update(seedboxMode ? { installDir: dir } : { installDir: dir, provider: choices.vpn.provider });
        await rememberSecretsIn(dir);
        report('files', 'done');

        report('folders', 'active');
        for (const folder of written.folders) await fs.promises.access(folder);
        assertNotCancelled();
        report('folders', 'done', { detail: written.installDir });

        await download(dir, plan.services.length, report);
        try {
          await startStage(dir, ['--remove-orphans'], report, { cancellable: true });
        } catch (error) {
          if (operation.controller.signal.aborted) {
            // Do not leave half of the apps running after a cancel.
            await docker.compose(dir, ['down'], { onLine: log }).catch((e) => log(e.message));
          }
          throw error;
        }
        const result = await verifyStage(dir, report);
        report('connect', 'active');
        const found = await install.readInstall(dir);
        const wiring = found ? await runWiring(found) : [];
        report('connect', 'done');
        if (seedboxMode) {
          pendingKey = null;
          pendingSeedboxTest = null;
        }
        return {
          ...result, wiring, mode: choices.mode, installDir: dir, warnings: written.warnings,
          temporaryPassword: seedboxMode ? null : await temporaryPassword(dir),
          seedbox: seedboxMode ? { ...choices.seedbox, api: parseQbtUrl(choices.seedbox.qbtUrl) } : null,
        };
      });
    },

    async cancelInstall() {
      if (!operation?.cancellable) return { cancelled: false };
      operation.controller.abort();
      return { cancelled: true };
    },

    async getDashboard() {
      const found = await requireInstall();
      const stackFiles=await install.refreshStackFiles({installDir:found.installDir,templateDir,homedir,now:clock()}).catch(()=>null);
      const ps = await docker.compose(found.installDir, ['ps', '--all', '--format', 'json']);
      if (!ps.ok) throw Object.assign(new Error('docker compose ps failed'), { stderr: ps.stderr });
      const health = summariseHealth(parseComposePs(ps.stdout), found.services);
      const checked = await verify(found.installDir, 1);
      const downloads = stabiliseDownloads(await fetchDownloads({
        configDir: found.settings.configDir, dataDir: found.settings.dataDir, stagingDirs: found.settings.stagingDirs,
        mounts: found.settings.mounts ?? [],
        services: found.services, mode: found.mode, fetchImpl,
        seedbox: found.settings.seedbox, samples: downloadSamples,
      }).catch(() => ({
        items: [], recent: [], errors: [], copyingBytes: null,
        apps: { sonarr: { ok: false, error: null }, radarr: { ok: false, error: null } },
      })));
      return {
        ...checked,
        mode: found.mode,
        pullStatus: found.pullStatus,
        seedbox: found.mode === 'seedbox' ? { ...found.settings.seedbox, api: parseQbtUrl(found.settings.seedbox.qbtUrl) } : null,
        vpn: found.mode === 'seedbox' ? null : describeVpn({ settings: found.settings, checks: checked.verification.checks, now: clock() }),
        portAdvice: found.mode === 'seedbox'
          ? { task: false, port: null, text: '' }
          : portAdvice(getProvider(found.settings.provider), found.settings.forwardedPort),
        health,
        downloads,
        installDir: found.installDir,
        stackFiles,
        settings: found.settings,
        services: health.services.map((s) => ({ ...s, appName: getService(s.id).appName, hasPage: getService(s.id).port !== null })),
        checkedAt: new Date().toISOString(),
      };
    },

    async serviceAction({ action, service }) {
      const { installDir, services } = await requireInstall();
      if (service !== 'all' && !services.includes(service)) throw problem('INVALID_REQUEST', 'That app is not part of your setup.');
      // Downloads run inside the VPN's network, so they always go together.
      const targets = { all: [], gluetun: ['gluetun', 'qbittorrent'] }[service] ?? [service];
      const command = {
        start: ['up', '-d', ...targets],
        stop: ['down', ...targets],
        restart: ['restart', ...targets],
      }[action];
      await exclusive('serviceAction', () => compose(installDir, command));
      return { action, service };
    },

    async update({ allowIncompleteBackup }) {
      const { installDir, services } = await requireInstall();
      return exclusive('update', async (report) => {
        report('backup', 'active');
        const backup = await install.backupConfig({ installDir, destDir: path.join(installDir, 'backups') });
        if (!backup.complete && !allowIncompleteBackup) {
          throw problem('BACKUP_INCOMPLETE', 'Some of your settings could not be copied.', {
            stderr: backup.skipped.map((s) => `${s.path}: ${s.reason}`).join('\n'),
          });
        }
        report('backup', 'done', { detail: backup.path });
        await download(installDir, services.length, report);
        await startStage(installDir, ['--remove-orphans'], report);
        return { ...(await verifyStage(installDir, report)), backupPath: backup.path };
      });
    },

    async changeServices({ services }) {
      const found = await requireInstall();
      const choices = {
        services, qbtPort: found.settings.qbtPort, mode: found.mode,
        ...(found.mode === 'seedbox' ? { seedbox: found.settings.seedbox } : {}),
      };
      const plan = assertPlan(choices);
      return exclusive('changeServices', async (report) => {
        report('settings', 'active');
        // Docker does not treat a switched-off app as an orphan, so removed
        // apps are stopped by name while the settings still include them.
        const removed = found.services.filter((id) => !plan.services.includes(id));
        if (removed.length) await compose(found.installDir, ['down', ...removed]);
        await install.writeInstall({ installDir: found.installDir, templateDir, choices, homedir });
        report('settings', 'done');
        await download(found.installDir, plan.services.length, report);
        await startStage(found.installDir, ['--remove-orphans'], report);
        const result = await verifyStage(found.installDir, report);
        report('connect', 'active');
        const updated = await install.readInstall(found.installDir);
        const wiring = updated ? await runWiring(updated) : [];
        report('connect', 'done');
        return { ...result, wiring };
      });
    },

    /** Connect the apps to each other again. Safe to re-run. */
    async wireApps(request) {
      const found = await requireInstall();
      const { user, qbtUsername } = found.settings.seedbox;
      if (request.seedboxHttpPassword && !(request.seedboxHttpUsername || qbtUsername || user)) {
        throw problem('INVALID_CHOICES', 'Enter the downloads username that goes with the downloads password.', { field: 'seedboxHttpUsername' });
      }
      const { torrentCleanup, qbtPasswordRemembered } = found.settings.seedbox;
      const cleanup = found.mode === 'seedbox' ? request.seedboxTorrentCleanup : null;
      if (cleanup && !qbtPasswordRemembered && !(request.rememberSeedboxQbtPassword && request.seedboxQbtPassword)) {
        throw problem('INVALID_CHOICES', 'Deleting finished torrents needs the qBittorrent password. Enter it and tick Remember, or leave this off.', { field: 'seedboxTorrentCleanup' });
      }
      return exclusive('wireApps', async (report) => {
        report('connect', 'active');
        const stackFiles=await install.refreshStackFiles({installDir:found.installDir,templateDir,homedir,now:clock()}).catch(()=>null);
        const wiring = await runWiring(found, request);
        if (typeof cleanup === 'boolean' && cleanup !== torrentCleanup) wiring.push(await setTorrentCleanup(found, cleanup));
        if(stackFiles?.lines.length) wiring.unshift({app:'Stack Setup',action:'Setup files',status:'manual',detail:stackFiles.lines.join(' ')});
        report('connect', 'done');
        // What is saved now, so the page can say so. Never the passwords.
        const updated = await install.readInstall(found.installDir);
        return { wiring, stackFiles, seedbox: updated?.settings.seedbox ?? null };
      });
    },

    /** New sign-in or location for the provider in use. Blank keeps what is there. */
    async changeVpn({ vpn }) {
      const found = await requireProvider();
      remember(...secretsIn(vpn));
      assertSameProvider(vpn, found);
      assertVpn(vpn, { mode: 'edit' });
      return exclusive('changeVpn', (report) => applyVpn(found.installDir, vpnChoices(vpn, 'edit'), report));
    },

    async changePort({ vpn }) {
      const found = await requireProvider();
      assertSameProvider(vpn, found);
      if (!needsEnteredPort(getProvider(vpn.provider))) throw problem('INVALID_REQUEST', 'This VPN provider has no port to enter.');
      assertVpn(vpn, { mode: 'port', qbtPort: found.settings.qbtPort });
      return exclusive('changePort', (report) => applyVpn(found.installDir, vpnChoices(vpn, 'port'), report));
    },

    /**
     * Move to another provider. Everything is checked and the old settings are
     * copied before the first change, so a refusal leaves them as they were.
     */
    async changeProvider({ vpn }) {
      const found = await requireVpnInstall();
      const { installDir } = found;
      remember(...secretsIn(vpn));
      assertVpn(vpn, { qbtPort: found.settings.qbtPort });
      return exclusive('changeProvider', async (report) => {
        report('backup', 'active');
        await assertDockerReady();
        const { path: backupPath } = await install.backupEnv({ installDir, now: clock() });
        report('backup', 'done', { detail: backupPath });
        return { ...(await applyVpn(installDir, vpnChoices(vpn), report)), backupPath };
      });
    },

    async changeSeedbox({ seedbox }) {
      const found = await requireInstall();
      if (found.mode !== 'seedbox') throw problem('INVALID_REQUEST', 'This setup does not use a seedbox.');
      assertSeedbox(seedbox);
      if (seedbox.keySource === 'generated' && !pendingKey) {
        throw problem('INVALID_CHOICES', 'Create a key first, then add the public key to your seedbox.', { field: 'keySource' });
      }
      const saved = found.settings.seedbox;
      const unchanged = seedbox.host === saved.host && Number(seedbox.port) === Number(saved.port)
        && seedbox.user === saved.user && seedbox.remoteDir === saved.remoteDir;
      assertSeedboxTested(seedbox, { unchanged });
      return exclusive('changeSeedbox', async (report) => {
        report('settings', 'active');
        await install.writeInstall({
          installDir: found.installDir, templateDir, homedir,
          choices: {
            mode: 'seedbox', seedbox,
            seedboxKeyPrivate: seedbox.keySource === 'generated' ? pendingKey.privateKey : undefined,
            seedboxKeyPath: seedbox.keySource === 'existing' ? seedbox.keyPath : undefined,
            knownHosts: sameSeedboxTarget(pendingKnownHostsFor, seedbox) ? pendingKnownHosts ?? undefined : undefined,
          },
        });
        pendingKey = null;
        pendingSeedboxTest = null;
        report('settings', 'done');
        await startStage(found.installDir, ['--force-recreate', 'seedbox-pull'], report);
        return verifyStage(found.installDir, report);
      });
    },

    async changeLogin({ username, password }) {
      const { installDir } = await requireVpnInstall();
      remember(password);
      return exclusive('changeLogin', async (report) => {
        report('settings', 'active');
        await install.writeInstall({
          installDir, templateDir, homedir, choices: { qbtUsername: username, qbtPassword: password },
        });
        report('settings', 'done');
        await startStage(installDir, ['gluetun', 'qbittorrent'], report);
        return verifyStage(installDir, report);
      });
    },

    async getTemporaryPassword() {
      const { installDir } = await requireVpnInstall();
      return { password: await temporaryPassword(installDir) };
    },

    async getLogs({ service }) {
      const { installDir, services, settings: saved } = await requireInstall();
      if (!services.includes(service)) throw problem('INVALID_REQUEST', 'That app is not part of your setup.');
      // Reading the password first means it is also hidden from the log.
      if (service === 'qbittorrent') await temporaryPassword(installDir);
      const result = await docker.compose(installDir, ['logs', '--no-color', '--tail', String(LOG_LINES), service]);
      if (!result.ok) throw Object.assign(new Error('docker compose logs failed'), { stderr: result.stderr });
      const lines = `${result.stdout}\n${result.stderr}`.split(/\r?\n/).filter(Boolean)
        .map((line) => redactSecrets(cleanLine(line), secrets()));
      return { service, problems: translateLogLines(lines, { provider: saved.provider }), lines };
    },

    async openApp({ service }) {
      const { settings: saved } = await requireInstall();
      const url = config.serviceUrl(service, { qbtPort: saved.qbtPort });
      await ui.openUrl(url);
      return { opened: true, url };
    },

    async openDocker() {
      return { opened: Boolean(await ui.openDocker()) };
    },

    /** What the Windows installer would replace. Only looks; changes nothing. */
    async getCleanup() {
      const found = await findInstall();
      const { configDir, dataDir, stagingDirs = [] } = found?.settings ?? {};
      const plan = await findCleanup({
        platform,
        folders: ui.installerFolders?.() ?? [],
        protectedDirs: [found?.installDir ?? defaultInstallDir, configDir, dataDir, ...stagingDirs],
        now: clock(),
      });
      const lines = plan.supported ? describePlan(plan) : ['Only the Windows installer does this. On this computer, replace the old app yourself.'];
      return { lines, kept: KEPT };
    },

    async getAccumulation() {
      const found=await requireInstall();
      return install.auditAccumulation({installDir:found.installDir,installerFolders:ui.installerFolders?.()??[],homedir});
    },
    async cleanAccumulation() {
      const found=await requireInstall();
      return exclusive('cleanAccumulation',async()=>install.cleanAccumulation({installDir:found.installDir,installerFolders:ui.installerFolders?.()??[],homedir}));
    },
    async checkAppUpdate() {
      const latest = await fetchLatest({ fetchImpl, platform, arch });
      const available = latest !== null && compareVersions(latest.version, appVersion) > 0;
      return { current: appVersion, latest: latest?.version ?? null, available, canInstall: available && latest.asset !== null };
    },

    async installAppUpdate() {
      const result = await exclusive('installAppUpdate', async () => {
        const latest = await fetchLatest({ fetchImpl, platform, arch });
        if (!latest?.asset || compareVersions(latest.version, appVersion) <= 0) {
          throw problem('UPDATE_CHECK_FAILED', 'There is no newer version for this computer right now.');
        }
        assertNotCancelled();
        const file = await downloadUpdate({
          asset: latest.asset, folder: updatesDir, fetchImpl, running: runningFile,
          signal: operation.controller.signal,
          onProgress: (percent) => emit('app-update:progress', { percent }),
        });
        assertNotCancelled();
        // In-place update: record it first, with the app settings, so a
        // failed update rolls back cleanly on the next start. The setup
        // folder, .env, downloads and media are never touched.
        beginPendingUpdate({ folder: updatesDir, from: appVersion, to: latest.version, settings: settings.get(), file });
        if (platform === 'linux' && runningFile) {
          const replaced = replaceAppImage({ downloaded: file, running: runningFile });
          return { version: latest.version, opened: true, closing: true, inPlace: true, file: replaced.file };
        }
        if (!await ui.openUpdate(file)) {
          throw problem('UPDATE_NOT_OPENED', `The new version was downloaded, but it could not be opened. It is at ${file}`);
        }
        return { version: latest.version, opened: true, closing: platform === 'win32', inPlace: platform === 'win32', file };
      });
      if (result.closing) ui.quitForUpdate();
      return result;
    },

    async backup() {
      const { installDir } = await requireInstall();
      const destDir = await ui.pickFolder({ kind: 'backup', current: homedir });
      if (!destDir) return { cancelled: true };
      return exclusive('backup', async () => {
        const { path: target, fileCount, skipped, complete } = await install.backupConfig({ installDir, destDir });
        return { path: target, fileCount, complete, skipped: complete ? [] : skipped };
      });
    },

    /**
     * Restore settings from a backup folder the user picks. Current settings
     * are backed up first; apps stop, restore, then start and verify.
     */
    async restoreBackup() {
      const found = await requireInstall();
      const backupDir = await ui.pickFolder({ kind: 'backup', current: homedir });
      if (!backupDir) return { cancelled: true };
      // Refuse a folder that is not a backup before anything stops.
      await install.restorePlan({ installDir: found.installDir, backupDir, homedir });
      return exclusive('restoreBackup', async (report) => {
        report('backup', 'active');
        report('backup', 'done', { detail: 'Current settings are copied first, so this can be undone.' });
        report('stop', 'active');
        await compose(found.installDir, ['down', '--remove-orphans']);
        report('stop', 'done');
        report('restore', 'active');
        const restored = await install.restoreBackup({ installDir: found.installDir, backupDir, homedir, now: clock() });
        await rememberSecretsIn(found.installDir);
        report('restore', 'done', { detail: restored.restoredFrom });
        await startStage(found.installDir, ['--remove-orphans'], report);
        const result = await verifyStage(found.installDir, report);
        return { ...result, ...restored };
      });
    },

    /** Hardware transcoding for Jellyfin/Plex: Linux graphics chip, opt-in. */
    async setTranscoding({ on }) {
      const found = await requireInstall();
      return exclusive('setTranscoding', async (report) => {
        report('settings', 'active');
        await install.writeInstall({
          installDir: found.installDir, templateDir, homedir,
          choices: { mode: found.mode, hwTranscoding: on, ...(found.mode === 'seedbox' ? { seedbox: found.settings.seedbox } : {}) },
        });
        report('settings', 'done');
        await startStage(found.installDir, ['--remove-orphans'], report);
        const result = await verifyStage(found.installDir, report);
        return { ...result, hwTranscoding: on };
      });
    },

    async uninstall({ keepData }) {
      const { installDir } = await requireInstall();
      return exclusive('uninstall', async (report) => {
        const options = { installDir, deleteData: !keepData, homedir };
        report('stop', 'active');
        await install.uninstallPlan(options); // refuses unsafe folders before anything stops
        // If this fails nothing is deleted: the apps would still be using it.
        await compose(installDir, ['down', '--remove-orphans', ...(keepData ? [] : ['--volumes'])]);
        report('stop', 'done');
        report('remove', 'active');
        const { removed, kept } = await install.uninstall(options);
        const backups = path.join(installDir, 'backups');
        if (fs.existsSync(backups)) kept.push(backups);
        settings.update({ installDir: null });
        report('remove', 'done');
        return { removed, kept, installDir };
      });
    },

    async copyText({ text }) {
      await ui.copyText(text);
      return { copied: true };
    },
  };

  const demo = createDemoHandlers({ emit, ui, delayMs: demoDelayMs, homedir });

  // The same in both modes.
  const baseState = () => ({
    demo: isDemo(),
    demoForced: forcedDemo,
    platform,
    appName: config.APP_NAME,
    version: config.APP_VERSION,
    services: config.SERVICES.map((s) => ({ ...s })),
    presets: Object.fromEntries(Object.entries(config.PRESETS).map(([id, list]) => [id, [...list]])),
    stages: STAGES,
    providers: providersForWindow(),
    seedboxProviders: SEEDBOX_PROVIDERS.map((p) => ({ ...p })),
    lastProvider: isDemo() ? null : settings.get().provider,
    defaults: { installDir: defaultInstallDir, dataDir: path.join(defaultInstallDir, 'data'), qbtPort: 8080 },
  });

  /** Answer one request. Never throws. */
  async function call(name, request) {
    let demoMode = isDemo();
    try {
      if (!Object.hasOwn(VALIDATORS, name)) throw problem('INVALID_REQUEST', 'Unexpected request.');
      const input = VALIDATORS[name](request);
      let data;
      if (name === 'setDemo') {
        if (operation || demo.isBusy()) throw problem('BUSY', 'Another change has not finished yet.');
        if (!forcedDemo) settings.update({ demo: input.on });
        demo.reset();
        demoMode = isDemo();
        data = { demo: demoMode };
      } else {
        data = await (demoMode ? demo.handlers : real)[name](input);
        if (name === 'getState') data = { ...baseState(), ...data };
      }
      return { ok: true, data: { ...data, isDemo: demoMode }, isDemo: demoMode };
    } catch (error) {
      return { ok: false, error: describeProblem(error, secrets(), { provider: demoMode ? null : activeProvider }), isDemo: demoMode };
    }
  }

  return {
    call,
    isBusy: () => operation !== null,
    abort: () => operation?.controller.abort(),
  };
}

module.exports = { createBackend, dockerRows };

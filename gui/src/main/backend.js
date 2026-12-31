'use strict';

const { execFile } = require('node:child_process');
const dns = require('node:dns');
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
const { SEEDBOX_PROVIDERS, generateSeedboxKey, hostKeys, isPublicAddress, parseQbtUrl, rememberedSignIn, validateSeedbox } = require('../core/seedbox');
const { GENERATED_USER, appApiKey, generatePassword, setQbittorrentLogin, wireApps } = require('../core/wiring');
const { fetchDownloads, createDownloadStabiliser } = require('../core/downloads');
const { compareVersions } = require('../core/updates');
const { createDemoHandlers } = require('./demo');
const { describeProblem, problem, technicalText } = require('./problems');
const { assessProtection } = require('./protection');
const { STAGES, stageLabel } = require('./stages');
const { assertDownload, beginPendingUpdate, downloadUpdate, fetchLatest, isInstallable, replaceAppImage } = require('./updates');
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
  sshScan = null,
  lookupImpl = dns.promises.lookup,
  clock = () => new Date(),
  findCleanup = findCleanInstall,
  arch = process.arch,
  appVersion = config.APP_VERSION,
  updatesDir = path.join(os.tmpdir(), 'stack-setup-updates'),
  runningFile = null,
}) {
  const defaultInstallDir = path.join(homedir, 'stack-setup');
  let demoOn = false; // never saved: the app always starts as itself
  let operation = null; // { name, controller, cancellable }
  const knownSecrets = new Set();
  let activeProvider = null; // id, so that errors get advice that fits
  let pendingKey = null; // generated seedbox key pair, until it is installed
  let pendingKnownHosts = null; // host key recorded by the connection test
  let pendingKnownHostsFor = null; // {host, port} that host key belongs to
  let pendingSeedboxTest = null; // details of the last successful connection test
  const downloadSamples = new Map(); // progress samples for download speed, between polls
  const stabiliseDownloads = createDownloadStabiliser(); // last-known list, anti-flicker

  const isDemo = () => forcedDemo || demoOn;
  const secrets = () => [...knownSecrets];
  const remember = (...values) => values.forEach((v) => { if (v) knownSecrets.add(v); });
  const log = (line) => emit('install:log', { line: redactSecrets(cleanLine(line), secrets()) });

  async function rememberSecretsIn(dir) {
    const text = await fs.promises.readFile(path.join(dir, '.env'), 'utf8').catch(() => '');
    const env = parseEnv(text);
    remember(...SECRET_KEYS.map((key) => env[key]));
  }

  /** The apps print their own keys in their logs. */
  async function rememberAppKeys(configDir) {
    remember(...await Promise.all(['sonarr', 'radarr', 'lidarr', 'prowlarr', 'sabnzbd'].map((app) => appApiKey(configDir, app))));
    const bazarr = await fs.promises.readFile(path.join(configDir, 'bazarr', 'config', 'config.yaml'), 'utf8').catch(() => '');
    remember(...[...bazarr.matchAll(/^\s*(?:apikey|password):[ \t]*['"]?([^\s'"]{4,})/gm)].map((m) => m[1]));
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

  function assertIdle() {
    if (operation) throw problem('BUSY', 'Another change has not finished yet.');
  }

  /**
   * Ask in a dialog of the desktop itself, which the page cannot answer or
   * imitate. Without a way to ask, the answer is no.
   */
  async function confirmed(question) {
    assertIdle();
    return await ui.confirm?.(question) === true;
  }

  /** Copy the bundled files over old ones, unless something else is changing them. */
  async function refreshFiles(found) {
    if (operation) return null;
    return exclusive('refresh', () => install.refreshStackFiles({ installDir: found.installDir, templateDir, homedir, now: clock() }))
      .catch(() => null); // exclusive has logged why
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

  async function verify(dir, attempts = verifyAttempts, { leakTest = false } = {}) {
    const verification = await install.verifyInstall({ docker, installDir: dir, fetchImpl, sleepImpl, attempts, now: clock(), leakTest });
    return { verification, protection: assessProtection(verification) };
  }

  async function verifyStage(dir, report) {
    report('verify', 'active', { detail: 'This can take up to two minutes.' });
    const result = await verify(dir, verifyAttempts, { leakTest: true });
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

  // Every "up" also removes containers left from another mode or an older version.
  const UP = ['up', '-d', '--remove-orphans'];

  async function startStage(dir, args, report, options = {}) {
    report('start', 'active', { detail: 'Waiting for the VPN to connect first.', ...options });
    await compose(dir, [...UP, ...args]);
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
  /**
   * qBittorrent starts with a temporary password that changes on every restart.
   * Apps connected with that one would soon be locked out, so set a permanent
   * one first. It is saved before it is set: losing it would lock everyone out.
   */
  async function permanentQbtLogin(found, env) {
    const temporary = await temporaryPassword(found.installDir).catch(() => null);
    if (!temporary) return null;
    const username = 'admin';
    const base = `http://127.0.0.1:${found.settings.qbtPort}`;
    const password = generatePassword();
    remember(password);
    const before = await fs.promises.readFile(path.join(found.installDir, '.env'), 'utf8');
    await install.writeEnvText(found.installDir, serializeEnv({ QBT_USERNAME: username, QBT_PASSWORD: password }, before));
    try {
      await setQbittorrentLogin({ base, username, password: temporary, newPassword: password, fetchImpl });
    } catch (error) {
      await install.writeEnvText(found.installDir, before);
      log(`A permanent qBittorrent password was not set: ${error.message}`);
      return null;
    }
    Object.assign(env, { QBT_USERNAME: username, QBT_PASSWORD: password });
    // The port sync inside the container gets its sign-in when that is created.
    const restarted = await compose(found.installDir, [...UP, 'qbittorrent']).then(() => true, () => false);
    if (restarted) await qbittorrentAnswers(base);
    return { username, password, restarted };
  }

  async function qbittorrentAnswers(base) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const up = await fetchImpl(base, { redirect: 'manual', signal: AbortSignal.timeout(5000) }).then((x) => x.status < 500, () => false);
      if (up) return;
      await sleepImpl(2000);
    }
  }

  /** One sign-in for the *arr apps, made when other devices can reach them. */
  async function sharedAppLogin(found, env) {
    if (config.isLoopback(env.BIND_ADDRESS) || !found.services.some((id) => ['sonarr', 'radarr', 'lidarr', 'prowlarr'].includes(id))) return null;
    if (!env.APPS_USERNAME || !env.APPS_PASSWORD) {
      const values = { APPS_USERNAME: GENERATED_USER, APPS_PASSWORD: generatePassword() };
      remember(values.APPS_PASSWORD);
      const envFile = path.join(found.installDir, '.env');
      await install.writeEnvText(found.installDir, serializeEnv(values, await fs.promises.readFile(envFile, 'utf8')));
      Object.assign(env, values);
    }
    return { username: env.APPS_USERNAME, password: env.APPS_PASSWORD };
  }

  /**
   * Returns { rows, logins }: what was done, and the sign-ins this app made,
   * for the person at this computer to see. `logins` never goes in a log.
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
            return { logins: [], rows: [{ app: 'qbittorrent', action: 'Remember seedbox password', status: 'failed',
              detail: `The password could not be saved to the settings file (${redactSecrets(error.message, secrets())}). `
                + 'Check the install folder is writable, then run Connect my apps again.' }] };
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
      const logins = [];
      if (found.mode !== 'seedbox' && !env.QBT_PASSWORD) {
        const made = await permanentQbtLogin(found, env);
        if (made) {
          logins.push({ app: 'qBittorrent', username: made.username, password: made.password });
          notes.push({ app: 'qbittorrent', action: 'Permanent password', status: 'done',
            detail: 'The temporary password was replaced by a permanent one, saved as QBT_PASSWORD in the .env settings file.' });
          if (!made.restarted) {
            notes.push({ app: 'qbittorrent', action: 'Restart downloads', status: 'manual', detail: 'Restart Downloads from the Apps page, so the VPN port can be passed on with the new password.' });
          }
        }
      }
      const shared = await sharedAppLogin(found, env);
      if (shared) logins.push({ app: 'Sonarr, Radarr, Lidarr and Prowlarr', ...shared });
      const rows = await wireApps({
        mode: found.mode,
        services: found.services,
        configDir: found.settings.configDir,
        env,
        qbtPort: found.settings.qbtPort,
        fetchImpl,
      });
      return { rows: [...notes, ...rows], logins };
    } catch (error) {
      // Surface the cause plainly (secrets redacted) instead of a generic
      // row that sends people in circles; the log keeps the same text.
      const cause = redactSecrets(error?.message || String(error), secrets());
      log(`Connecting your apps failed: ${cause}`);
      return { logins: [], rows: [{ app: 'qbittorrent', action: 'Connect your apps', status: 'failed',
        detail: `Connecting did not finish: ${cause} Run it again from the Apps page.` }] };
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
      if (running) await compose(found.installDir, [...UP, 'seedbox-pull']);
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

  // Runs without a sign-in and proves nothing by itself: see testSeedboxConnection.
  const scanHostKeys = sshScan ?? (({ host, port }) => new Promise((resolve) => {
    execFile('ssh-keyscan', ['-p', String(port), '-t', 'ed25519,rsa,ecdsa', host],
      { timeout: 15000 }, (error, stdout) => resolve(error ? '' : String(stdout ?? '')));
  }));

  /** Whether the qBittorrent page answers. Only ever asks servers on the internet. */
  async function probeQbt(address) {
    const { host } = parseQbtUrl(address);
    const found = await lookupImpl(host.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []);
    if (!found.length) return { reachable: false, status: null };
    if (!found.every((a) => isPublicAddress(a.address))) return { reachable: false, status: null, notPublic: true };
    return fetchImpl(address, { redirect: 'manual', signal: AbortSignal.timeout(8000) })
      .then((r) => ({ reachable: true, status: r.status }))
      .catch(() => ({ reachable: false, status: null }));
  }

  /** The identity recorded for this server: from a test just now, or saved earlier. */
  async function recordedHostKeys(details) {
    if (pendingKnownHosts && sameSeedboxTarget(pendingKnownHostsFor, details)) return pendingKnownHosts;
    const found = await findInstall();
    if (found?.mode !== 'seedbox' || !sameSeedboxTarget(found.settings.seedbox, details)) return '';
    return fs.promises.readFile(path.join(found.settings.configDir, 'seedbox-pull', 'known_hosts'), 'utf8').catch(() => '');
  }

  const seedboxTestKey = (d) => JSON.stringify([d.host, d.port, d.user, d.remoteDir, d.keySource, d.keyPath || '']);
  const sameSeedboxTarget = (a, b) => Boolean(a && b && a.host === b.host && Number(a.port) === Number(b.port));

  function assertSeedboxTested(details, { unchanged = false } = {}) {
    if (unchanged && details.keySource === 'keep') return;
    if (!pendingSeedboxTest || seedboxTestKey(pendingSeedboxTest) !== seedboxTestKey(details)
      || !sameSeedboxTarget(pendingKnownHostsFor, details) || !pendingKnownHosts) {
      throw problem('INVALID_CHOICES', 'Test the seedbox connection first, so the key and the seedbox identity are recorded.', { field: 'host' });
    }
  }

  /**
   * Test SSH sign-in and the completed folder. The first test records the
   * server's identity (trust on first use). Later ones insist on it, also after
   * a restart; only `replaceHostKey`, confirmed by the user, starts afresh.
   */
  async function testSeedboxConnection(details, { replaceHostKey = false } = {}) {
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
      const recorded = replaceHostKey ? '' : await recordedHostKeys(details);
      if (recorded) await fs.promises.writeFile(knownHostsFile, recorded);
      const known = hostKeys(recorded, details);
      const quoted = `'${details.remoteDir.replace(/'/g, `'\\''`)}'`;
      const result = await runSsh([
        '-p', String(details.port), '-i', keyFile,
        '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'IdentitiesOnly=yes',
        // accept-new also refuses a changed key; it only adds a server not seen before.
        '-o', `StrictHostKeyChecking=${known.length ? 'yes' : 'accept-new'}`, '-o', `UserKnownHostsFile=${knownHostsFile}`,
        '-o', 'GlobalKnownHostsFile=none', '-o', 'HashKnownHosts=no', '-o', 'UpdateHostKeys=no',
        '--', `${details.user}@${details.host}`, `test -d ${quoted} && echo STACK_SETUP_OK`,
      ]);
      let knownHosts = await fs.promises.readFile(knownHostsFile, 'utf8').catch(() => '');
      let hostKeyChanged = /host key verification failed|remote host identification has changed/i.test(result.stderr);
      let seen = [];
      if (!hostKeyChanged && !recorded && result.code === 0) {
        // Record every host key type, not just the one ssh negotiated: rclone may
        // negotiate a different type and then refuse the server. A scan is not
        // verified, so it only counts if it agrees with the key ssh just used.
        const scanned = await scanHostKeys(details);
        const verified = hostKeys(knownHosts, details);
        seen = hostKeys(scanned, details);
        hostKeyChanged = verified.some((k) => seen.some((x) => x.type === k.type && x.blob !== k.blob));
        if (!hostKeyChanged && verified.some((k) => seen.some((x) => x.blob === k.blob))) {
          const label = Number(details.port) === 22 ? details.host : `[${details.host}]:${details.port}`;
          const extra = seen.filter((x) => !verified.some((k) => k.type === x.type));
          knownHosts = `${knownHosts.trimEnd()}\n${extra.map((k) => `${label} ${k.type} ${k.blob}\n`).join('')}`;
        }
      } else if (hostKeyChanged) seen = hostKeys(await scanHostKeys(details), details);
      if (knownHosts && !hostKeyChanged) {
        pendingKnownHosts = knownHosts;
        pendingKnownHostsFor = { host: details.host, port: details.port };
      }
      const shown = (keys) => keys.map(({ type, fingerprint }) => ({ type, fingerprint }));
      const fingerprints = shown(hostKeys(knownHosts, details));
      const newFingerprints = hostKeyChanged ? shown(seen) : [];
      const api = details.qbtUrl ? await probeQbt(details.qbtUrl) : null;
      const finish = (ok, reason, detail) => {
        pendingSeedboxTest = ok ? { ...details } : null;
        return { ok, reason, detail, fingerprints, newFingerprints, api };
      };
      if (result.spawnError === 'ENOENT') {
        return finish(false, 'ssh-not-found', 'The ssh program was not found on this computer, so the connection could not be tested.');
      }
      // Before success: signing in proves little if the identity is in doubt.
      if (hostKeyChanged) {
        return finish(false, 'host-key-changed', recorded
          ? 'The seedbox identity does not match the one recorded earlier. Do not continue until you know why.'
          : 'Two checks of the seedbox identity gave different answers. Do not continue until you know why.');
      }
      if (result.code === 0 && result.stdout.includes('STACK_SETUP_OK')) {
        return finish(true, 'ok', 'Signed in with the key, and the completed folder is there.');
      }
      const stderr = result.stderr;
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

  const accumulation = (found) => ({ installDir: found.installDir, installerFolders: ui.installerFolders?.() ?? [], homedir, runningFile, currentVersion: appVersion });

  const real = {
    async getState() {
      const found = await findInstall();
      const stackFiles = found ? await refreshFiles(found) : null;
      stackFiles?.lines.forEach(log);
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
      assertIdle(); // a running change may be using the current key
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

    async testSeedbox({ seedbox, replaceHostKey }) {
      if (replaceHostKey && !await confirmed({
        message: 'Replace the recorded seedbox identity?',
        detail: `${seedbox.host} no longer identifies itself as it did before. That happens when a provider replaces a server, but also when somebody is intercepting the connection. Only continue if your provider confirmed the change.`,
        confirmLabel: 'Replace identity',
      })) return { cancelled: true };
      return exclusive('testSeedbox', () => testSeedboxConnection(seedbox, { replaceHostKey }));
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
          await startStage(dir, [], report, { cancellable: true });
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
        const { rows: wiring, logins } = found ? await runWiring(found) : { rows: [], logins: [] };
        report('connect', 'done');
        if (seedboxMode) {
          pendingKey = null;
          pendingSeedboxTest = null;
        }
        return {
          ...result, wiring, logins, mode: choices.mode, installDir: dir, warnings: written.warnings,
          // Once a permanent password is set, the temporary one no longer works.
          temporaryPassword: seedboxMode || logins.some((l) => l.app === 'qBittorrent') ? null : await temporaryPassword(dir),
          seedbox: seedboxMode ? { ...choices.seedbox, api: parseQbtUrl(choices.seedbox.qbtUrl) } : null,
        };
      });
    },

    async cancelInstall() {
      if (!operation?.cancellable) return { cancelled: false };
      operation.controller.abort();
      return { cancelled: true };
    },

    /** Only looks. An agent may ask for this at any moment, also during a change. */
    async getDashboard() {
      const found = await requireInstall();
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
        start: [...UP, ...targets],
        stop: ['down', ...targets],
        restart: ['restart', ...targets],
      }[action];
      await exclusive('serviceAction', () => compose(installDir, command));
      return { action, service };
    },

    async update({ allowIncompleteBackup }) {
      const { installDir, services } = await requireInstall();
      if (!await confirmed({
        message: 'Update your apps?',
        detail: `${allowIncompleteBackup ? 'This goes ahead even though the backup is not complete.' : 'Your settings are backed up first.'} The apps then restart, which interrupts downloads and anything that is playing.`,
        confirmLabel: 'Update',
      })) return { cancelled: true };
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
        await startStage(installDir, [], report);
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
        await startStage(found.installDir, [], report);
        const result = await verifyStage(found.installDir, report);
        report('connect', 'active');
        const updated = await install.readInstall(found.installDir);
        const { rows: wiring, logins } = updated ? await runWiring(updated) : { rows: [], logins: [] };
        report('connect', 'done');
        return { ...result, wiring, logins };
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
        const { rows: wiring, logins } = await runWiring(found, request);
        if (typeof cleanup === 'boolean' && cleanup !== torrentCleanup) wiring.push(await setTorrentCleanup(found, cleanup));
        if(stackFiles?.lines.length) wiring.unshift({app:'Stack Setup',action:'Setup files',status:'manual',detail:stackFiles.lines.join(' ')});
        report('connect', 'done');
        // What is saved now, so the page can say so. Never the passwords.
        const updated = await install.readInstall(found.installDir);
        return { wiring, logins, stackFiles, seedbox: updated?.settings.seedbox ?? null };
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
        const result = await verifyStage(installDir, report);
        // The apps still hold the old sign-in.
        report('connect', 'active');
        const { rows: wiring } = await runWiring(await install.readInstall(installDir));
        report('connect', 'done');
        return { ...result, wiring };
      });
    },

    async getTemporaryPassword() {
      const { installDir } = await requireVpnInstall();
      return { password: await temporaryPassword(installDir) };
    },

    async getLogs({ service }) {
      const { installDir, services, settings: saved } = await requireInstall();
      await rememberAppKeys(saved.configDir);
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
      return install.auditAccumulation(accumulation(found));
    },
    async cleanAccumulation() {
      const found=await requireInstall();
      const { items } = await install.auditAccumulation(accumulation(found));
      const removable = items.filter((i) => !i.keep);
      if (!removable.length) return { removed: [], freedBytes: 0, kept: items };
      if (!await confirmed({
        message: `Delete ${removable.length} old ${removable.length === 1 ? 'item' : 'items'}?`,
        detail: `These are deleted for good:\n${removable.slice(0, 15).map((i) => i.path).join('\n')}${removable.length > 15 ? `\nand ${removable.length - 15} more` : ''}`,
        confirmLabel: 'Delete',
      })) return { cancelled: true };
      return exclusive('cleanAccumulation', () => install.cleanAccumulation({ ...accumulation(found), only: removable.map((i) => i.path) }));
    },
    async checkAppUpdate() {
      const latest = await fetchLatest({ fetchImpl, platform, arch });
      const available = latest !== null && compareVersions(latest.version, appVersion) > 0;
      return { current: appVersion, latest: latest?.version ?? null, available, canInstall: available && isInstallable(latest.asset) };
    },

    async installAppUpdate() {
      if (!await confirmed({
        message: 'Download and install a new version of Stack Setup?',
        detail: 'It comes from this project’s releases on GitHub and is checked against the checksum published there. It is not signed, so nothing else proves who made it.',
        confirmLabel: 'Download and install',
      })) return { cancelled: true };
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
        // In-place update: record it first, with the app settings, so
        // settings damaged by a failed update can be put back. The setup
        // folder, .env, downloads and media are never touched.
        // Checked once more as it is on disk, right before it runs.
        await assertDownload({ asset: latest.asset, file });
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
      if (!await confirmed({
        message: 'Restore these settings?',
        detail: `All apps stop, and the settings of every app are replaced by the ones in:\n${backupDir}\nYour current settings are backed up first.`,
        confirmLabel: 'Restore',
      })) return { cancelled: true };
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
        await startStage(found.installDir, [], report);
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
        await startStage(found.installDir, [], report);
        const result = await verifyStage(found.installDir, report);
        return { ...result, hwTranscoding: on };
      });
    },

    async uninstall({ keepData }) {
      const { installDir } = await requireInstall();
      if (!await confirmed({
        message: keepData ? 'Uninstall the apps?' : 'Uninstall and delete everything?',
        detail: keepData ? `The apps are stopped and removed from:\n${installDir}\nYour downloads and settings stay.`
          : `Your downloads, media library and settings are deleted for good from:\n${installDir}\nThis cannot be undone.`,
        confirmLabel: keepData ? 'Uninstall' : 'Delete everything',
      })) return { cancelled: true };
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
        if (!forcedDemo) demoOn = input.on;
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

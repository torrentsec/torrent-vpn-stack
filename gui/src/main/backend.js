'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../core/config');
const { MIN_COMPOSE_VERSION, createDockerClient, freeDiskSpace, isPortFree, parseComposePs } = require('../core/docker');
const { SECRET_KEYS, parseEnv, redactSecrets } = require('../core/env');
const { translateError, translateLogLines } = require('../core/errors');
const { summariseHealth } = require('../core/health');
const install = require('../core/install');
const { getProvider } = require('../core/providers');
const { createDemoHandlers } = require('./demo');
const { describeProblem, problem, technicalText } = require('./problems');
const { assessProtection } = require('./protection');
const { STAGES, stageLabel } = require('./stages');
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
    ? row('docker-running', 'Docker is running', 'ok', 'Ready to use.')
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
  clock = () => new Date(),
}) {
  const defaultInstallDir = path.join(homedir, 'stack-setup');
  let operation = null; // { name, controller, cancellable }
  const knownSecrets = new Set();
  let activeProvider = null; // id, so that errors get advice that fits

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
    if (!found.settings.provider) throw problem('UNKNOWN_PROVIDER', 'The VPN provider in your settings is not one this app knows.');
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
    // Only an automatic port was seen working; one that was typed in was not.
    if (confirmed) detail = result.verification.pfType === 'auto' ? 'VPN protection confirmed.' : 'VPN connection confirmed. Your port has not been tested.';
    if (limited) detail = 'VPN connection confirmed. Incoming connections are not available.';
    report('verify', 'done', { detail });
    const { settings: saved } = await install.readInstall(dir);
    return { ...result, portAdvice: portAdvice(getProvider(saved.provider), saved.forwardedPort) };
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
    if (env.GSP_GTN_API_KEY && (env.WIREGUARD_PRIVATE_KEY || env.OPENVPN_PASSWORD)) return; // kept from an earlier uninstall
    throw problem('FOLDER_NOT_EMPTY', `Choose an empty folder instead of ${dir}`, { field: 'installDir' });
  }

  function assertDataFolder(installDir, dataDir) {
    const inside = (parent, child) => child === parent || child.startsWith(parent + path.sep);
    if (inside(dataDir, installDir) || inside(path.join(installDir, 'config'), dataDir) || inside(path.join(installDir, 'services'), dataDir)) {
      throw problem('INVALID_REQUEST', 'Keep downloads in their own folder, separate from the install folder itself.', { field: 'dataDir' });
    }
  }

  function assertPlan(choices) {
    const plan = install.planInstall(choices);
    if (!plan.valid) throw problem('INVALID_CHOICES', plan.errors[0].message, { field: plan.errors[0].field });
    return plan;
  }

  async function busyPorts(serviceIds, qbtPort, host) {
    const found = [];
    for (const id of [...config.ALWAYS_ON, ...serviceIds]) {
      const port = id === 'qbittorrent' ? qbtPort : getService(id).port;
      if (port && !(await portFree(port, host))) found.push({ id, port, plainName: getService(id).plainName });
    }
    return found;
  }

  async function temporaryPassword(dir) {
    const result = await docker.compose(dir, ['logs', '--no-color', '--no-log-prefix', 'qbittorrent']).catch(() => null);
    const password = result?.ok ? install.extractQbtTempPassword(cleanLine(result.stdout)) : null;
    remember(password);
    return password;
  }

  const real = {
    async getState() {
      return { install: await findInstall() };
    },

    async checkComputer({ services, qbtPort, dataDir }) {
      const [result, busy, freeBytes, existing] = await Promise.all([
        docker.checkDocker(), busyPorts(services, qbtPort), freeDiskSpace(dataDir), findInstall(),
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

    async checkFolders({ installDir, dataDir, qbtPort, services }) {
      await assertFolderUsable(installDir);
      assertDataFolder(installDir, dataDir);
      assertPlan({ services, qbtPort });
      return { freeBytes: await freeDiskSpace(dataDir) };
    },

    async pickFolder({ kind, current }) {
      const picked = await ui.pickFolder({ kind, current });
      if (!picked) return { cancelled: true };
      if (kind === 'data') return { path: picked };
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

    install(choices) {
      remember(...secretsIn(choices.vpn));
      activeProvider = choices.vpn.provider;
      return exclusive('install', async (report) => {
        report('check', 'active');
        assertVpn(choices.vpn, { qbtPort: choices.qbtPort });
        await assertFolderUsable(choices.installDir);
        assertDataFolder(choices.installDir, choices.dataDir);
        const wanted = {
          ...vpnChoices(choices.vpn),
          services: choices.services,
          qbtPort: choices.qbtPort,
          bindAddress: choices.allowNetwork ? '0.0.0.0' : '127.0.0.1',
          dataDir: choices.dataDir === path.join(choices.installDir, 'data') ? './data' : choices.dataDir,
        };
        const plan = assertPlan(wanted);
        await assertDockerReady();
        // On a retry the ports may be held by the apps from the first attempt.
        if (!(await install.readInstall(choices.installDir))) {
          const [busy] = await busyPorts(choices.services, choices.qbtPort, wanted.bindAddress);
          if (busy) {
            throw problem(busy.id === 'qbittorrent' ? 'PORT_BUSY' : 'APP_PORT_BUSY', `Port ${busy.port}, needed by ${busy.plainName}, is taken.`);
          }
        }
        report('check', 'done');

        report('files', 'active');
        const written = await install.writeInstall({ installDir: choices.installDir, templateDir, choices: wanted, homedir });
        const dir = written.installDir;
        settings.update({ installDir: dir, provider: choices.vpn.provider });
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
        return {
          ...result, installDir: dir, warnings: written.warnings, temporaryPassword: await temporaryPassword(dir),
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
      const ps = await docker.compose(found.installDir, ['ps', '--all', '--format', 'json']);
      if (!ps.ok) throw Object.assign(new Error('docker compose ps failed'), { stderr: ps.stderr });
      const health = summariseHealth(parseComposePs(ps.stdout), found.services);
      const checked = await verify(found.installDir, 1);
      return {
        ...checked,
        vpn: describeVpn({ settings: found.settings, checks: checked.verification.checks, now: clock() }),
        portAdvice: portAdvice(getProvider(found.settings.provider), found.settings.forwardedPort),
        health,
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
      const choices = { services, qbtPort: found.settings.qbtPort };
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
        return verifyStage(found.installDir, report);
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
      const found = await requireInstall();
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

    async changeLogin({ username, password }) {
      const { installDir } = await requireInstall();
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
      const { installDir } = await requireInstall();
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

    async backup() {
      const { installDir } = await requireInstall();
      const destDir = await ui.pickFolder({ kind: 'backup', current: homedir });
      if (!destDir) return { cancelled: true };
      return exclusive('backup', async () => {
        const { path: target, fileCount, skipped, complete } = await install.backupConfig({ installDir, destDir });
        return { path: target, fileCount, complete, skipped: complete ? [] : skipped };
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

'use strict';

const path = require('node:path');
const { KEPT } = require('../core/cleaninstall');
const { ALWAYS_ON, APP_VERSION, alwaysOnFor, getPreset, getService, serviceUrl } = require('../core/config');
const { describePull, generateSeedboxKey, parseQbtUrl, validateSeedbox } = require('../core/seedbox');
const { translateLogLines } = require('../core/errors');
const { summariseHealth } = require('../core/health');
const { DEMO_PORT, createMockBackend } = require('../core/mock');
const { getProvider } = require('../core/providers');
const { problem } = require('./problems');
const { assessProtection } = require('./protection');
const { STAGES } = require('./stages');
const {
  describeVpn, incomingWords, needsEnteredPort, portAdvice, vpnChoices, vpnProblems, vpnWarnings,
} = require('./vpn');

const DEMO_PASSWORD = 'demo-only';
const DEMO_PROVIDER = 'airvpn'; // shows a port that was entered by hand

/** Port settings for the demo. A sample stands in for whatever was left empty. */
function samplePort({ provider: id, fields, portType }) {
  const provider = getProvider(id);
  if (!needsEnteredPort(provider) || portType === 'later') return { forwardedPort: '', forwardedPortExpires: '' };
  const inSixDays = new Date(Date.now() + 6 * 864e5).toISOString().slice(0, 10);
  return {
    forwardedPort: fields.forwardedPort || String(DEMO_PORT),
    forwardedPortExpires: portType === 'ephemeral' ? fields.forwardedPortExpires || inSixDays : '',
  };
}

/**
 * Answers every request with sample data. Nothing here runs Docker, writes a
 * file or opens a page.
 */
function createDemoHandlers({ emit, ui, delayMs, homedir }) {
  const installDir = path.join(homedir, 'stack-setup');
  let mock;
  let stopped;
  let installed;
  let choices;
  let vpn; // the provider and settings that are safe to show again
  let mode = 'vpn';
  let seedbox = null;
  let run = null; // { cancelled, cancellable }

  function reset() {
    mock = createMockBackend({ delayMs, provider: DEMO_PROVIDER });
    vpn = { provider: DEMO_PROVIDER, serverCountries: '', serverCities: '', serverRegions: '', ...samplePort({ provider: DEMO_PROVIDER, fields: {}, portType: null }) };
    stopped = new Set();
    installed = false;
    choices = { services: getPreset('tv-and-films'), qbtPort: 8080, allowNetwork: false };
    mode = 'vpn';
    seedbox = null;
  }
  reset();

  const wait = () => new Promise((resolve) => { setTimeout(resolve, delayMs); });
  const activeServices = () => [...alwaysOnFor(mode), ...choices.services];
  const allStopped = () => activeServices().every((id) => stopped.has(id));

  const samplePull = () => {
    const status = { lastRun: new Date().toISOString(), lastSuccess: new Date().toISOString(), interval: 300, result: 'ok', filesPulled: 2, totalPulled: 42, lastError: '' };
    return { ...status, view: describePull(status) };
  };

  function summary() {
    return {
      installDir,
      mode,
      pullStatus: mode === 'seedbox' ? samplePull() : null,
      services: activeServices(),
      settings: {
        ...vpn,
        qbtPort: choices.qbtPort,
        bindAddress: choices.allowNetwork ? '0.0.0.0' : '127.0.0.1',
        hwTranscoding: false,
        configDir: path.join(installDir, 'config'),
        dataDir: path.join(installDir, 'data'),
        seedbox: seedbox ?? { host: '', port: 22, user: '', remoteDir: '', qbtUrl: '', qbtUsername: '' },
      },
      hasWireGuardKey: true,
      hasApiKey: true,
      hasQbtLogin: false,
    };
  }

  async function verified() {
    if (mode === 'seedbox') {
      const verification = {
        verdict: 'seedbox-running', provider: null, pfType: 'seedbox',
        pullStatus: samplePull(),
        checks: [
          { id: 'services', label: 'Apps are running', ok: true, detail: 'Sample result.', isDemo: true },
          { id: 'seedbox-pull', label: 'Copying from your seedbox works', ok: true, detail: 'Sample result: 42 files copied so far.', isDemo: true },
        ],
      };
      return { verification, protection: assessProtection(verification, { demo: true }), portAdvice: { task: false, port: null, text: '' }, mode };
    }
    const verification = await mock.verify({ env: { FORWARDED_PORT: vpn.forwardedPort, FORWARDED_PORT_EXPIRES: vpn.forwardedPortExpires } });
    return {
      verification,
      protection: assessProtection(verification, { demo: true }),
      portAdvice: portAdvice(getProvider(vpn.provider), vpn.forwardedPort),
    };
  }

  /** Play the stages of an operation with pauses, as the real one would. */
  async function play(operation, work = async () => {}) {
    if (run) throw problem('BUSY', 'Another change has not finished yet.');
    run = { cancelled: false, cancellable: false };
    const report = (stage, status) => {
      run.cancellable = operation === 'install' && status === 'active' && stage.id !== 'verify';
      emit('install:progress', {
        operation, stage: stage.id, label: `Demo: ${stage.label}`, status, detail: '', cancellable: run.cancellable, isDemo: true,
      });
    };
    try {
      for (const stage of STAGES[operation]) {
        report(stage, 'active');
        emit('install:log', { line: `[demo] ${stage.label} (nothing is really happening)`, isDemo: true });
        await wait();
        if (run.cancelled) {
          report(stage, 'failed');
          throw problem('CANCELLED', 'You cancelled the demo before it finished.');
        }
        report(stage, 'done');
      }
      return await work();
    } finally {
      run = null;
    }
  }

  function restart() {
    stopped.clear();
    mock = createMockBackend({ services: choices.services, delayMs: 0, provider: vpn.provider });
  }

  /** Keep places and ports only. Keys and passwords typed in the demo are dropped. */
  function applyVpn(request, mode = 'new') {
    const { serverCountries = '', serverCities = '', serverRegions = '' } = vpnChoices(request);
    if (mode !== 'port') vpn = { ...vpn, provider: request.provider, serverCountries, serverCities, serverRegions };
    if (mode !== 'edit') Object.assign(vpn, samplePort(request));
    restart();
  }

  /** Mistakes are pointed out as usual, but anything may be left empty. */
  const problemsIn = (request, mode, qbtPort) => vpnProblems(request, { mode, qbtPort, blankAllowed: true });

  function assertVpn(request, mode, qbtPort = choices.qbtPort) {
    const [first] = problemsIn(request, mode, qbtPort);
    if (first) throw problem('INVALID_CHOICES', first.message, { field: first.field });
    if (mode !== 'new' && request.provider !== vpn.provider) throw problem('INVALID_REQUEST', 'These details are for a different VPN provider from the one in use.');
  }

  const demoWiring = () => [
    { app: 'qbittorrent', action: 'Download folders and categories', status: 'done', detail: 'Sample: downloads save to the right folders.' },
    { app: 'sonarr', action: 'Torrent downloads', status: 'done', detail: 'Sample: connected to qBittorrent.' },
    { app: 'prowlarr', action: 'Choose search sources', status: 'manual', detail: 'Sample: add the indexers you use in Prowlarr.' },
  ];

  const handlers = {
    async getState() {
      return { install: installed ? summary() : null };
    },

    async checkComputer() {
      await wait();
      const docker = await mock.checkDocker();
      const row = (id, label, detail) => ({ id, label: `Demo: ${label}`, status: 'ok', detail, fix: null });
      return {
        rows: [
          row('docker', 'Docker is installed', `Sample result: version ${docker.version}.`),
          row('docker-running', 'Docker is running', 'Sample result.'),
          row('docker-version', 'Docker is up to date', 'Sample result.'),
          row('ports', 'Port numbers are free', 'Sample result.'),
          row('disk', 'There is enough free space', 'Sample result: 250 GB free.'),
        ],
        canContinue: true,
      };
    },

    async checkFolders() {
      return { freeBytes: 250e9 };
    },

    async pickFolder({ kind, current }) {
      const picked = await ui.pickFolder({ kind, current });
      if (!picked) return { cancelled: true };
      return kind !== 'install' ? { path: picked } : { path: picked, dataDir: path.join(picked, 'data') };
    },

    async checkVpn({ vpn: request, mode, qbtPort }) {
      const problems = problemsIn(request, mode, qbtPort);
      const port = samplePort(request);
      const invented = port.forwardedPort !== (request.fields.forwardedPort ?? '');
      const words = problems.length ? '' : incomingWords({ ...request, fields: { ...request.fields, ...port } });
      return { problems, warnings: problems.length ? [] : vpnWarnings(request), incoming: invented && words ? `Sample: ${words}` : words };
    },

    async checkSeedbox({ seedbox: request }) {
      return { problems: validateSeedbox(request) };
    },

    async generateSeedboxKey() {
      return { publicKey: generateSeedboxKey('stack-setup-demo').publicKey };
    },

    async pickKeyFile() {
      return { cancelled: true };
    },

    async testSeedbox({ seedbox: request }) {
      await wait();
      const problems = validateSeedbox(request);
      if (problems.length) throw problem('INVALID_CHOICES', problems[0].message, { field: problems[0].field });
      return {
        ok: true, reason: 'ok', detail: 'Sample result: signed in with the key, and the completed folder is there.',
        fingerprints: [{ type: 'ssh-ed25519', fingerprint: 'SHA256:demo' }], newFingerprints: [], api: request.qbtUrl ? { reachable: true, status: 200 } : null,
      };
    },

    async install({ vpn: request, seedbox: seedboxRequest, mode: installMode, ...rest }) {
      if (installMode === 'seedbox') {
        const problems = validateSeedbox(seedboxRequest);
        if (problems.length) throw problem('INVALID_CHOICES', problems[0].message, { field: problems[0].field });
        return play('install', async () => {
          choices = { ...rest };
          mode = 'seedbox';
          seedbox = { ...seedboxRequest };
          stopped.clear();
          installed = true;
          return {
            ...(await verified()), wiring: demoWiring(), mode, installDir, warnings: [], temporaryPassword: null,
            seedbox: { ...seedbox, api: parseQbtUrl(seedbox.qbtUrl) },
          };
        });
      }
      assertVpn(request, 'new', rest.qbtPort);
      return play('install', async () => {
        choices = { ...rest };
        mode = 'vpn';
        applyVpn(request);
        installed = true;
        return { ...(await verified()), wiring: demoWiring(), mode, installDir, warnings: [], temporaryPassword: DEMO_PASSWORD };
      });
    },

    async changeSeedbox({ seedbox: request }) {
      if (mode !== 'seedbox') throw problem('INVALID_REQUEST', 'This setup does not use a seedbox.');
      const problems = validateSeedbox(request);
      if (problems.length) throw problem('INVALID_CHOICES', problems[0].message, { field: problems[0].field });
      return play('changeSeedbox', async () => {
        seedbox = { ...request };
        return verified();
      });
    },

    async cancelInstall() {
      if (!run?.cancellable) return { cancelled: false };
      run.cancelled = true;
      return { cancelled: true };
    },

    async getDashboard() {
      const sample = activeServices().map((service) => ({
        service,
        state: stopped.has(service) ? 'exited' : 'running',
        health: service === 'gluetun' && !stopped.has(service) ? 'healthy' : '',
        status: stopped.has(service) ? 'Exited (0) (demo)' : 'Up 5 minutes (demo)',
      }));
      const health = summariseHealth(sample, mode === 'seedbox' ? ['seedbox-pull', ...choices.services] : choices.services);
      const checked = await verified();
      return {
        ...checked,
        mode,
        pullStatus: summary().pullStatus,
        downloads: {
          items: [{
            id: 'demo-1', app: 'sonarr', appLabel: 'TV shows', title: 'Sample Show S01E01 2160p WEB-DL',
            state: mode === 'seedbox' ? 'copying' : 'downloading', label: mode === 'seedbox' ? 'Copying home from the seedbox' : 'Downloading',
            percent: 15, copiedBytes: 1100000000,
            size: 7400000000, sizeleft: 6300000000, timeleft: null, downloadClient: 'qBittorrent', error: null,
            details: { stage: mode === 'seedbox' ? 'Copying home from the seedbox' : 'Downloading', status: 'completed', trackedState: 'importPending', app: 'TV shows', downloadClient: 'qBittorrent', connection: mode === 'seedbox' ? 'Seedbox qBittorrent (sample)' : 'qBittorrent behind the VPN (sample)', transport: mode === 'seedbox' ? 'Copy home: segmented HTTPS (sample)' : null, parallelCopies: mode === 'seedbox' ? 2 : null, streams: mode === 'seedbox' ? 8 : null, category: 'tv', quality: 'WEBDL-2160p', indexer: 'Sample indexer', protocol: 'torrent', size: 7400000000, downloadedBytes: 1100000000, copiedBytes: 1100000000, remainingBytes: 6300000000, percent: 15, speedBps: 8500000, speedSource: 'Measured', etaSeconds: 741, timeleft: null, estimatedCompletionTime: null, added: null, outputPath: '/data/torrents/tv/Sample Show S01E01', remotePathMapping: mode === 'seedbox' ? '/downloads/completed/ \u2192 /data/torrents/' : null, statusMessages: [], error: null, downloadId: 'sample' },
          }, {
            id: 'demo-2', app: 'radarr', appLabel: 'Films', title: 'Sample Film (2026) 1080p BluRay',
            state: 'downloading', label: mode === 'seedbox' ? 'Downloading on the seedbox' : 'Downloading',
            percent: 62, copiedBytes: 4464000000,
            size: 7200000000, sizeleft: 2736000000, timeleft: '00:04:12', downloadClient: 'qBittorrent', error: null,
            details: { stage: 'Downloading', app: 'Films', downloadClient: 'qBittorrent', size: 7200000000, downloadedBytes: 4464000000, remainingBytes: 2736000000, percent: 62, speedBps: 12000000, etaSeconds: 228, statusMessages: [], error: null },
          }, {
            id: 'demo-3', app: 'radarr', appLabel: 'Films', title: 'Sample Import (2026) 1080p BluRay',
            state: 'importing', label: 'Copying into your library',
            percent: 41, copiedBytes: 2952000000,
            size: 7200000000, sizeleft: 0, timeleft: null, downloadClient: 'qBittorrent', error: null,
            details: { stage: 'Copying into your library', app: 'Films', downloadClient: 'qBittorrent', size: 7200000000, downloadedBytes: 2952000000, copiedBytes: 2952000000, importCopiedBytes: 2952000000, importTotalBytes: 7200000000, importPath: 'Sample Import (2026)/Sample Import (2026) [Bluray-1080p].mkv (sample)', remainingBytes: 4248000000, percent: 41, speedBps: 180000000, speedSource: 'Measured from the copy into your library', etaSeconds: 24, statusMessages: [], error: null },
          }],
          recent: [{
            id: 'demo-recent', app: 'radarr', appLabel: 'Films', title: 'Earlier Sample Film (2025)',
            state: 'done', label: 'In your library', percent: 100, size: 5100000000, error: null,
          }],
          errors: [], copyingBytes: 1100000000,
          totalSpeedBps: 200500000, totalEtaSeconds: 64, measuringSpeed: false,
        },
        seedbox: mode === 'seedbox' ? { ...seedbox, api: parseQbtUrl(seedbox.qbtUrl) } : null,
        vpn: mode === 'seedbox' ? null : describeVpn({ settings: summary().settings, checks: checked.verification.checks }),
        health: { ...health, headline: `Demo: ${health.headline}` },
        installDir,
        settings: summary().settings,
        services: health.services.map((s) => ({ ...s, appName: getService(s.id).appName, hasPage: getService(s.id).port !== null })),
        checkedAt: new Date().toISOString(),
      };
    },

    async serviceAction({ action, service }) {
      await wait();
      const targets = { all: activeServices(), gluetun: [...ALWAYS_ON] }[service] ?? [service];
      for (const id of targets) {
        if (action === 'stop') stopped.add(id);
        else stopped.delete(id);
      }
      // The sample checks only know "all on" and "off".
      const downloadsOff = stopped.has('qbittorrent') || stopped.has('seedbox-pull') || allStopped();
      await mock.compose(installDir, [downloadsOff ? 'down' : 'up']);
      return { action, service };
    },

    update: () => play('update', async () => ({ ...(await verified()), backupPath: path.join(installDir, 'backups', 'demo') })),
    changeServices: ({ services }) => play('changeServices', async () => {
      choices.services = services;
      restart();
      return verified();
    }),
    async changeVpn({ vpn: request }) {
      if (mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no VPN details to change.');
      assertVpn(request, 'edit');
      return play('changeVpn', async () => {
        applyVpn(request, 'edit');
        return verified();
      });
    },
    async changePort({ vpn: request }) {
      if (mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no VPN port to change.');
      if (!needsEnteredPort(getProvider(request.provider))) throw problem('INVALID_REQUEST', 'This VPN provider has no port to enter.');
      assertVpn(request, 'port');
      return play('changePort', async () => {
        applyVpn(request, 'port');
        return verified();
      });
    },
    async changeProvider({ vpn: request }) {
      if (mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no VPN provider to change.');
      assertVpn(request, 'new');
      return play('changeProvider', async () => {
        applyVpn(request);
        return { ...(await verified()), backupPath: path.join(installDir, 'backups', 'demo') };
      });
    },
    async changeLogin() {
      if (mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no local qBittorrent sign-in to change.');
      return play('changeLogin', verified);
    },

    async getTemporaryPassword() {
      if (mode === 'seedbox') throw problem('INVALID_REQUEST', 'This setup uses a seedbox, so it has no local qBittorrent password.');
      return { password: DEMO_PASSWORD };
    },

    async getLogs({ service }) {
      const { lines } = await mock.logs();
      const own = lines.filter((line) => line.includes(` ${service} `));
      return { service, problems: translateLogLines(own), lines: own.length ? own : [`[demo] ${service} | Sample activity.`] };
    },

    async openApp({ service }) {
      return { opened: false, url: serviceUrl(service, { qbtPort: choices.qbtPort }) };
    },

    async openDocker() {
      return { opened: false };
    },

    async getCleanup() {
      return { lines: ['Sample result: nothing to clean up.'], kept: KEPT };
    },

    async getAccumulation() {
      return { items: [], totalBytes: 0, removableBytes: 0, lines: ['Sample result: nothing to remove.'] };
    },
    async cleanAccumulation() {
      return { removed: [], freedBytes: 0, kept: [] };
    },
    async checkAppUpdate() {
      return { current: APP_VERSION, latest: null, available: false, canInstall: false };
    },
    async installAppUpdate() {
      return { version: null, opened: false, closing: false, file: null };
    },
    wireApps: () => play('wireApps', async () => ({ wiring: demoWiring() })),

    restoreBackup: () => play('restoreBackup', async () => ({
      ...(await verified()), restoredFrom: path.join(installDir, 'backups', 'demo'),
      safetyBackup: path.join(installDir, 'backups', 'demo-safety'), fileCount: 0, skipped: [],
    })),

    setTranscoding: ({ on }) => play('setTranscoding', async () => ({ ...(await verified()), hwTranscoding: on })),

    async backup() {
      await wait();
      return { path: path.join(installDir, 'backups', 'demo'), fileCount: 0, complete: true, skipped: [] };
    },

    uninstall: () => play('uninstall', async () => {
      reset();
      return { removed: [], kept: [], installDir };
    }),

    async copyText({ text }) {
      await ui.copyText(text);
      return { copied: true };
    },
  };

  return { handlers, reset, isBusy: () => run !== null };
}

module.exports = { DEMO_PASSWORD, createDemoHandlers };

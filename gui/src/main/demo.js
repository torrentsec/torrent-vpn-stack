'use strict';

const path = require('node:path');
const { ALWAYS_ON, getPreset, getService, serviceUrl } = require('../core/config');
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
  let run = null; // { cancelled, cancellable }

  function reset() {
    mock = createMockBackend({ delayMs, provider: DEMO_PROVIDER });
    vpn = { provider: DEMO_PROVIDER, serverCountries: '', serverCities: '', serverRegions: '', ...samplePort({ provider: DEMO_PROVIDER, fields: {}, portType: null }) };
    stopped = new Set();
    installed = false;
    choices = { services: getPreset('tv-and-films'), qbtPort: 8080, allowNetwork: false };
  }
  reset();

  const wait = () => new Promise((resolve) => { setTimeout(resolve, delayMs); });
  const activeServices = () => [...ALWAYS_ON, ...choices.services];
  const allStopped = () => activeServices().every((id) => stopped.has(id));

  function summary() {
    return {
      installDir,
      services: activeServices(),
      settings: {
        ...vpn,
        qbtPort: choices.qbtPort,
        bindAddress: choices.allowNetwork ? '0.0.0.0' : '127.0.0.1',
        configDir: path.join(installDir, 'config'),
        dataDir: path.join(installDir, 'data'),
      },
      hasWireGuardKey: true,
      hasApiKey: true,
      hasQbtLogin: false,
    };
  }

  async function verified() {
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
      return kind === 'data' ? { path: picked } : { path: picked, dataDir: path.join(picked, 'data') };
    },

    async checkVpn({ vpn: request, mode, qbtPort }) {
      const problems = problemsIn(request, mode, qbtPort);
      const port = samplePort(request);
      const invented = port.forwardedPort !== (request.fields.forwardedPort ?? '');
      const words = problems.length ? '' : incomingWords({ ...request, fields: { ...request.fields, ...port } });
      return { problems, warnings: problems.length ? [] : vpnWarnings(request), incoming: invented && words ? `Sample: ${words}` : words };
    },

    async install({ vpn: request, ...rest }) {
      assertVpn(request, 'new', rest.qbtPort);
      return play('install', async () => {
        choices = { ...rest };
        applyVpn(request);
        installed = true;
        return { ...(await verified()), installDir, warnings: [], temporaryPassword: DEMO_PASSWORD };
      });
    },

    async cancelInstall() {
      if (!run?.cancellable) return { cancelled: false };
      run.cancelled = true;
      return { cancelled: true };
    },

    async getDashboard() {
      const { entries } = await mock.ps();
      const sample = entries.map((e) => (stopped.has(e.service) ? { ...e, state: 'exited', health: '', status: 'Exited (0) (demo)' } : e));
      const health = summariseHealth(sample, choices.services);
      const checked = await verified();
      return {
        ...checked,
        vpn: describeVpn({ settings: summary().settings, checks: checked.verification.checks }),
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
      const downloadsOff = stopped.has('qbittorrent') || allStopped();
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
      assertVpn(request, 'edit');
      return play('changeVpn', async () => {
        applyVpn(request, 'edit');
        return verified();
      });
    },
    async changePort({ vpn: request }) {
      if (!needsEnteredPort(getProvider(request.provider))) throw problem('INVALID_REQUEST', 'This VPN provider has no port to enter.');
      assertVpn(request, 'port');
      return play('changePort', async () => {
        applyVpn(request, 'port');
        return verified();
      });
    },
    async changeProvider({ vpn: request }) {
      assertVpn(request, 'new');
      return play('changeProvider', async () => {
        applyVpn(request);
        return { ...(await verified()), backupPath: path.join(installDir, 'backups', 'demo') };
      });
    },
    changeLogin: () => play('changeLogin', verified),

    async getTemporaryPassword() {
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

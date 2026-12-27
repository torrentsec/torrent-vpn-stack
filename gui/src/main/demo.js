'use strict';

const path = require('node:path');
const { ALWAYS_ON, getPreset, getService, serviceUrl } = require('../core/config');
const { validateWireGuardKey } = require('../core/env');
const { translateLogLines } = require('../core/errors');
const { summariseHealth } = require('../core/health');
const { createMockBackend } = require('../core/mock');
const { problem } = require('./problems');
const { assessProtection } = require('./protection');
const { STAGES } = require('./stages');

const DEMO_PASSWORD = 'demo-only';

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
  let run = null; // { cancelled, cancellable }

  function reset() {
    mock = createMockBackend({ delayMs });
    stopped = new Set();
    installed = false;
    choices = { services: getPreset('tv-and-films'), qbtPort: 8080, serverCountries: '', serverCities: '', allowNetwork: false };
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
        serverCountries: choices.serverCountries,
        serverCities: choices.serverCities,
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
    const verification = await mock.verify();
    return { verification, protection: assessProtection(verification, { demo: true }) };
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

  async function applyServices(services) {
    choices.services = services;
    stopped.clear();
    mock = createMockBackend({ services, delayMs: 0 });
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

    async validateKey({ key }) {
      return key.trim() ? validateWireGuardKey(key) : { valid: true, reason: null }; // no key needed to look around
    },

    install(request) {
      return play('install', async () => {
        choices = { ...request };
        await applyServices(request.services);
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
      return {
        ...(await verified()),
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
      await applyServices(services);
      return verified();
    }),
    changeVpn: ({ serverCountries, serverCities }) => play('changeVpn', async () => {
      Object.assign(choices, { serverCountries, serverCities });
      return verified();
    }),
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

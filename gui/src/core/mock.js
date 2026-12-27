'use strict';

const { ALWAYS_ON, getPreset, normaliseSelection } = require('./config');
const { summariseHealth } = require('./health');

// Sample data for trying the interface. Nothing here runs a command, reads a
// file or opens a connection.
const DEMO_BANNER = 'Demo — nothing is installed';

const demo = (value) => ({ ...value, isDemo: true, banner: DEMO_BANNER });

const DEMO_LOGS = Object.freeze([
  '[demo] gluetun | [wireguard] Connecting to 192.0.2.1:51820',
  '[demo] gluetun | [healthcheck] healthy!',
  '[demo] gluetun | [port forwarding] port forwarded is 54321',
  '[demo] qbittorrent | WebUI will be started shortly after internal preparations.',
]);

const INSTALL_STEPS = Object.freeze([
  { id: 'check', label: 'Checking Docker' },
  { id: 'files', label: 'Creating folders and settings' },
  { id: 'download', label: 'Downloading apps' },
  { id: 'start', label: 'Starting apps' },
  { id: 'verify', label: 'Checking the VPN' },
]);

/**
 * Stand-in for the real backend. Every result is an object with isDemo: true
 * and the banner, including results that are otherwise lists (`entries`,
 * `lines`, `steps`), so the interface can always tell them apart.
 */
function createMockBackend({ services = getPreset('tv-and-films'), delayMs = 0 } = {}) {
  let selected = normaliseSelection(services);
  let running = true;
  const wait = () => new Promise((resolve) => { setTimeout(resolve, delayMs); });
  const psEntries = () => [...ALWAYS_ON, ...selected].map((service) => ({
    service,
    state: running ? 'running' : 'exited',
    health: running && service === 'gluetun' ? 'healthy' : '',
    status: running ? 'Up 5 minutes (demo)' : 'Exited (0) (demo)',
    isDemo: true,
  }));

  return {
    isDemo: true,
    banner: DEMO_BANNER,

    async checkDocker() {
      return demo({
        installed: true, version: '29.0.0', composeVersion: '2.40.0', composeOk: true, running: true, error: null,
      });
    },

    async compose(_installDir, args, { onLine } = {}) {
      await wait();
      if (args[0] === 'down') running = false;
      if (args[0] === 'up' || args[0] === 'restart') running = true;
      let lines = [`[demo] docker compose ${args.join(' ')} (not run)`];
      if (args[0] === 'logs') lines = DEMO_LOGS;
      if (args[0] === 'ps') lines = psEntries().map((entry) => JSON.stringify(entry));
      if (onLine) lines.forEach((line) => onLine(line, 'stdout'));
      return demo({ ok: true, code: 0, stdout: `${lines.join('\n')}\n`, stderr: '' });
    },

    async ps() {
      return demo({ entries: psEntries() });
    },

    async logs() {
      return demo({ lines: [...DEMO_LOGS] });
    },

    async health() {
      const result = summariseHealth(psEntries(), selected);
      return demo({ ...result, headline: `Demo: ${result.headline}` });
    },

    async install(choices = {}, { onStep } = {}) {
      if (choices.services) selected = normaliseSelection(choices.services);
      const steps = [];
      for (const step of INSTALL_STEPS) {
        await wait();
        const done = demo({ ...step, label: `Demo: ${step.label}`, status: 'done' });
        steps.push(done);
        if (onStep) onStep(done);
      }
      running = true;
      return demo({ steps, services: [...ALWAYS_ON, ...selected] });
    },

    async verify() {
      const check = (id, label, okDetail) => ({
        id, label: `Demo: ${label}`, ok: running, detail: running ? okDetail : 'Stopped in this demo.', isDemo: true,
      });
      return demo({
        verdict: running ? 'protected' : 'not-running',
        checks: [
          check('services', 'Apps are running', 'Sample result.'),
          check('vpn', 'VPN is connected', 'Sample result. No VPN is in use.'),
          check('forwarded-port', 'Incoming connections are set up', 'Sample port 54321.'),
          check('qbittorrent-web', 'Downloads page opens', 'Sample result. No page is available.'),
        ],
      });
    },
  };
}

module.exports = { DEMO_BANNER, createMockBackend };

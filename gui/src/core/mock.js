'use strict';

const { ALWAYS_ON, getPreset, normaliseSelection } = require('./config');
const { summariseHealth } = require('./health');
const { DEFAULT_PROVIDER, getProvider, portCheck, portVerdict } = require('./providers');

// Sample data for trying the interface. Nothing here runs a command, reads a
// file or opens a connection.
const DEMO_BANNER = 'Demo — nothing is installed';

const demo = (value) => ({ ...value, isDemo: true, banner: DEMO_BANNER });

const DEMO_PORT = 54321;
// Sample options for a provider that works differently from ProtonVPN.
const DEMO_OTHER_PROVIDER = Object.freeze({ provider: 'mullvad' });

const demoLogs = (provider) => [
  `[demo] gluetun | [${provider.vpnType}] Connecting to 192.0.2.1`,
  '[demo] gluetun | [healthcheck] healthy!',
  ...(provider.pfType === 'auto' ? [`[demo] gluetun | [port forwarding] port forwarded is ${DEMO_PORT}`] : []),
  '[demo] qbittorrent | WebUI will be started shortly after internal preparations.',
];

const INSTALL_STEPS = Object.freeze([
  { id: 'check', label: 'Checking Docker' },
  { id: 'files', label: 'Creating folders and settings' },
  { id: 'download', label: 'Downloading apps' },
  { id: 'start', label: 'Starting apps' },
  { id: 'verify', label: 'Checking everything works' },
]);

/**
 * Stand-in for the real backend. Every result is an object with isDemo: true
 * and the banner, including results that are otherwise lists (`entries`,
 * `lines`, `steps`), so the interface can always tell them apart.
 */
function createMockBackend({ services = getPreset('tv-and-films'), delayMs = 0, provider: providerId = DEFAULT_PROVIDER } = {}) {
  let provider = getProvider(providerId);
  if (!provider) throw new Error(`Unknown VPN provider: ${providerId}`);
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
      if (args[0] === 'logs') lines = demoLogs(provider);
      if (args[0] === 'ps') lines = psEntries().map((entry) => JSON.stringify(entry));
      if (onLine) lines.forEach((line) => onLine(line, 'stdout'));
      return demo({ ok: true, code: 0, stdout: `${lines.join('\n')}\n`, stderr: '' });
    },

    async ps() {
      return demo({ entries: psEntries() });
    },

    async logs() {
      return demo({ lines: demoLogs(provider) });
    },

    async health() {
      const result = summariseHealth(psEntries(), selected);
      return demo({ ...result, headline: `Demo: ${result.headline}` });
    },

    async install(choices = {}, { onStep } = {}) {
      if (choices.provider) provider = getProvider(choices.provider) ?? provider;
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

    /** `env` replaces the sample port settings. */
    async verify({ env = {} } = {}) {
      const check = (id, label, okDetail) => ({
        id, label: `Demo: ${label}`, ok: running, detail: running ? okDetail : 'Stopped in this demo.', isDemo: true,
      });
      const incoming = portCheck({ provider, env: { FORWARDED_PORT: String(DEMO_PORT), ...env }, evidencePort: DEMO_PORT });
      const summary = portVerdict({ provider, vpnOk: running, downloadsRunning: running, check: incoming });
      return demo({
        ...summary,
        headline: `Demo: ${summary.headline}`,
        provider: provider.id,
        pfType: provider.pfType,
        checks: [
          check('services', 'Apps are running', 'Sample result.'),
          check('vpn', 'VPN is connected', 'Sample result. No VPN is in use.'),
          {
            ...check(incoming.id, incoming.label, incoming.ok && provider.pfType === 'auto' ? `Sample port ${DEMO_PORT}.` : `Sample result. ${incoming.detail}`),
            ok: running && incoming.ok,
            ...(incoming.expected && { expected: true }),
          },
          check('qbittorrent-web', 'Downloads page opens', 'Sample result. No page is available.'),
        ],
      });
    },
  };
}

module.exports = { DEMO_BANNER, DEMO_PORT, DEMO_OTHER_PROVIDER, createMockBackend };

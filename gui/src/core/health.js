'use strict';

const { ALWAYS_ON, getService, normaliseSelection } = require('./config');

// Every state has words and an icon, so meaning never depends on colour.
const STATES = Object.freeze({
  running: { statusText: 'Running', icon: 'check-circle' },
  starting: { statusText: 'Starting', icon: 'clock' },
  stopped: { statusText: 'Stopped', icon: 'stop-circle' },
  attention: { statusText: 'Needs attention', icon: 'alert-triangle' },
});

function serviceState(entry) {
  if (!entry) return 'stopped';
  if (entry.state === 'running') {
    if (entry.health === 'unhealthy') return 'attention';
    return entry.health === 'starting' ? 'starting' : 'running';
  }
  if (entry.state === 'created') return 'starting';
  if (entry.state === 'exited') {
    // 130, 137 and 143 are how a container ends when it is asked to stop.
    const code = /exited \((\d+)\)/i.exec(entry.status || '')?.[1] ?? '0';
    return ['0', '130', '137', '143'].includes(code) ? 'stopped' : 'attention';
  }
  return 'attention'; // restarting, paused, dead or something new
}

function summary(services, core = ALWAYS_ON) {
  const inState = (state) => services.filter((s) => s.state === state);
  const names = (list) => list.map((s) => s.plainName).join(', ');
  const stopped = inState('stopped');
  const attention = inState('attention');
  const starting = inState('starting');

  if (stopped.length === services.length) {
    return ['stopped', 'Everything is stopped', 'Start your apps to use them.', 'stopped'];
  }
  if (attention.length) {
    return ['needs-attention', 'Something needs attention', `Check: ${names(attention)}.`, 'attention'];
  }
  if (stopped.some((s) => core.includes(s.id))) {
    return ['downloads-stopped', 'Downloads are stopped', `Not running: ${names(stopped)}.`, 'stopped'];
  }
  if (stopped.length) {
    return ['needs-attention', 'Something needs attention', `Not running: ${names(stopped)}.`, 'attention'];
  }
  if (starting.length) {
    return ['starting', 'Getting things ready', `Still starting: ${names(starting)}.`, 'starting'];
  }
  return ['running', 'Everything is running', 'All of your apps are on.', 'running'];
}

/**
 * Turn parsed `docker compose ps` entries into words for the status page.
 * "Running" does not mean the VPN was verified; verifyInstall answers that.
 */
function summariseHealth(psEntries, selectedServices = []) {
  const core = selectedServices.includes('seedbox-pull') ? ['seedbox-pull'] : ALWAYS_ON;
  const ids = [...core, ...normaliseSelection(selectedServices.filter((id) => !core.includes(id) && !ALWAYS_ON.includes(id)))];
  const services = ids.map((id) => {
    const state = serviceState(psEntries.find((e) => e.service === id));
    return { id, plainName: getService(id).plainName, state, ...STATES[state] };
  });
  const [verdict, headline, detail, state] = summary(services, core);
  return { verdict, headline, detail, icon: STATES[state].icon, services };
}

module.exports = { STATES, summariseHealth };

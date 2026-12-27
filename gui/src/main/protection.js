'use strict';

const NEXT_STEPS = Object.freeze({
  services: 'Open the dashboard and look for an app that is stopped or needs attention.',
  vpn: 'Check your ProtonVPN key, and the country or city if you chose one.',
  'forwarded-port': 'Make sure the key was created with NAT-PMP (Port Forwarding) on, using a paid Proton plan.',
  'qbittorrent-web': 'The downloads page can take a few minutes to open the first time. Wait, then check again.',
});

/**
 * Decide what may be said about protection. "Confirmed" needs the protected
 * verdict and a downloads page that answers; demo results never count.
 */
function assessProtection({ verdict, checks }, { demo = false } = {}) {
  const pageOpens = checks.some((c) => c.id === 'qbittorrent-web' && c.ok);
  const confirmed = !demo && verdict === 'protected' && pageOpens;
  const nextSteps = checks.filter((c) => !c.ok).map((c) => NEXT_STEPS[c.id]).filter(Boolean);
  if (demo) {
    return { confirmed, headline: 'Demo: sample results only', detail: 'No VPN is in use and nothing was checked.', nextSteps: [] };
  }
  if (confirmed) {
    return {
      confirmed,
      headline: 'Running and protected',
      detail: 'The VPN is connected, ProtonVPN opened a port for you, and the downloads page opens.',
      nextSteps,
    };
  }
  if (verdict === 'not-running') {
    return {
      confirmed, headline: 'Downloads are not running', detail: 'Protection can only be checked while downloads are running.', nextSteps,
    };
  }
  return {
    confirmed,
    headline: 'Running, but protection could not be confirmed yet',
    detail: 'Downloads can only use the VPN connection, but not every check has passed.',
    nextSteps,
  };
}

module.exports = { assessProtection };

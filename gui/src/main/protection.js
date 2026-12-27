'use strict';

const { DEFAULT_PROVIDER, getProvider } = require('../core/providers');

function nextStep(id, provider) {
  const name = provider?.displayName ?? 'VPN';
  const forwarded = {
    [DEFAULT_PROVIDER]: 'Make sure the key was created with NAT-PMP (Port Forwarding) on, using a paid Proton plan.',
    pia: 'Choose a region outside the US, or leave the region empty. Servers in the US do not offer port forwarding.',
  };
  return {
    services: 'Open the dashboard and look for an app that is stopped or needs attention.',
    vpn: `Check your ${name} sign-in details, and the country, city or region if you chose one.`,
    'forwarded-port': forwarded[provider?.id] ?? 'Check that your VPN plan includes port forwarding.',
    'entered-port': `Get a port on the ${name} website, then choose “Update forwarded port” on the dashboard.`,
    'qbittorrent-web': 'The downloads page can take a few minutes to open the first time. Wait, then check again.',
  }[id];
}

/**
 * Decide what may be said about protection.
 *   confirmed  the protected verdict, and a downloads page that answers
 *   limited    the same, but with a provider that has no incoming connections
 * Demo results never count as either. Only a port that the VPN itself reported
 * is called open; one that was typed in has not been tested.
 */
function assessProtection({ verdict, checks, provider: id = null }, { demo = false } = {}) {
  if (demo) {
    return {
      confirmed: false, limited: false, headline: 'Demo: sample results only', detail: 'No VPN is in use and nothing was checked.', nextSteps: [],
    };
  }
  const provider = getProvider(id);
  const find = (checkId) => checks.find((c) => c.id === checkId);
  const pageOpens = Boolean(find('qbittorrent-web')?.ok);
  const confirmed = verdict === 'protected' && pageOpens;
  const limited = verdict === 'running-no-port-forwarding' && pageOpens;
  const failed = checks.filter((c) => !c.ok && !c.expected);
  const answer = (headline, detail) => ({
    confirmed, limited, headline, detail, nextSteps: failed.map((c) => nextStep(c.id, provider)).filter(Boolean),
  });

  if (confirmed) {
    const entered = find('entered-port');
    return answer('Running and protected', entered
      ? `The VPN is connected and the downloads page opens. ${entered.detail}`
      : `The VPN is connected, ${provider?.displayName ?? 'it'} opened a port for you, and the downloads page opens.`);
  }
  if (limited) {
    return answer('Protected downloads, slower seeding', `The VPN is connected and the downloads page opens. ${provider.displayName} does not offer incoming connections, so some people cannot connect to you.`);
  }
  if (verdict === 'not-running') return answer('Downloads are not running', 'Protection can only be checked while downloads are running.');
  if (failed.length === 1 && failed[0].id === 'entered-port') {
    return answer('Running, but your forwarded port needs attention', `The VPN is connected and the downloads page opens. ${failed[0].detail} Until then, seeding is slower.`);
  }
  return answer('Running, but protection could not be confirmed yet', 'Downloads can only use the VPN connection, but not every check has passed.');
}

module.exports = { assessProtection };

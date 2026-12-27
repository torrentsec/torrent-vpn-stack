'use strict';

const { DEFAULT_PROVIDER, getProvider } = require('./providers');

const FAILED = '(?:fail|error|refused|time(?:d )?out|not supported|unsupported)';
const re = (source) => new RegExp(source, 'i');

// First match wins, so specific problems come before general ones. `fixAction`
// is a stable name the interface maps to a button.
const RULES = [
  {
    id: 'docker-permission',
    test: /permission denied while trying to connect to the docker|docker\.sock.*permission denied/i,
    title: 'Docker needs permission',
    whatHappened: 'Your user account is not allowed to use Docker yet.',
    why: 'On Linux, only members of the "docker" group can use it.',
    fixLabel: 'Show me how to allow it',
    fixAction: 'open-docker-permission-help',
  },
  {
    id: 'docker-not-running',
    test: /cannot connect to the docker daemon|is the docker daemon running|failed to connect to the docker api|error during connect|docker desktop is not running/i,
    title: 'Docker is not running',
    whatHappened: 'Docker is installed, but it is not running right now.',
    why: 'Your apps run inside Docker, so it needs to be open first.',
    fixLabel: 'Open Docker',
    fixAction: 'start-docker',
  },
  {
    id: 'docker-not-found',
    test: /docker(?:\.exe)?['"]?:? (?:command )?not found|command not found: docker|spawn docker(?:\.exe)? ENOENT|'docker' is not recognized/i,
    title: 'Docker is not installed',
    whatHappened: 'Docker could not be found on this computer.',
    why: 'Docker is the free program that runs your apps. It is installed separately.',
    fixLabel: 'Get Docker',
    fixAction: 'install-docker',
  },
  {
    id: 'compose-too-old',
    test: /compose' is not a docker command|compose version \S+ is too old|additional propert(?:y|ies) .*not allowed/i,
    title: 'Docker needs an update',
    whatHappened: 'This version of Docker is missing something the setup needs.',
    why: 'Docker Compose 2.24 or newer is required.',
    fixLabel: 'Update Docker',
    fixAction: 'update-docker',
  },
  {
    id: 'missing-setting',
    test: /required variable \S+ is missing a value/i,
    title: 'A setting is missing',
    whatHappened: 'One of the required settings is empty.',
    why: 'Your VPN sign-in and the internal access key must be filled in before anything can start.',
    fixLabel: 'Review settings',
    fixAction: 'open-settings',
  },
  {
    id: 'already-installed-elsewhere',
    test: /container name .* is already in use/i,
    title: 'Another copy is already set up',
    whatHappened: 'Docker already has an app with the same name.',
    why: 'This usually means the stack was set up before, from a different folder.',
    fixLabel: 'Show how to stop the other copy',
    fixAction: 'open-existing-install-help',
  },
  {
    id: 'port-in-use',
    test: /port is already allocated|address already in use|EADDRINUSE|ports are not available|port \d* ?(?:is )?already in use|only one usage of each socket address/i,
    title: 'Another program is using the same port',
    whatHappened: 'One of your apps could not start because its port number is taken.',
    why: 'Only one program can use a port number at a time.',
    fixLabel: 'Choose another port',
    fixAction: 'change-port',
  },
  {
    id: 'disk-full',
    test: /no space left|ENOSPC|disk quota exceeded|not enough space on the disk/i,
    title: 'The disk is full',
    whatHappened: 'There is not enough free space to continue.',
    why: 'The apps, your downloads and your library all need room on this drive.',
    fixLabel: 'Check free space',
    fixAction: 'check-disk-space',
  },
  {
    id: 'download-failed',
    test: /failed to (?:pull|resolve reference)|pull access denied|error pulling|manifest unknown|toomanyrequests|error response from daemon: (?:get|head) "?https/i,
    title: 'An app could not be downloaded',
    whatHappened: 'Docker could not download one of the apps.',
    why: 'The internet connection may have dropped, or the download site may be busy.',
    fixLabel: 'Try again',
    fixAction: 'retry',
  },
  {
    id: 'port-sync-key-mismatch',
    test: /(?:gluetun|gtn|control server|:8000).*(?:\b401\b|unauthori[sz]ed)|(?:\b401\b|unauthori[sz]ed).*(?:gluetun|gtn|control server|:8000)/i,
    title: 'The internal access key does not match',
    whatHappened: 'The downloads app could not ask the VPN which port to use.',
    why: 'Both sides need the same internal key. They can differ after settings are changed.',
    fixLabel: 'Apply settings again',
    fixAction: 'restart-stack',
  },
  {
    id: 'qbittorrent-login',
    test: /(?:qbittorrent|qbt|web ?ui).*(?:\b40[13]\b|unauthori[sz]ed|forbidden|(?:auth\w*|log ?in|credentials|password).*(?:fail|error|denied|invalid|incorrect|wrong|required))/i,
    title: 'Port syncing cannot sign in to downloads',
    whatHappened: 'The VPN port could not be passed on, because qBittorrent asked for a login.',
    why: 'It needs your qBittorrent username and password, or "Bypass authentication for clients on localhost" turned on in qBittorrent.',
    fixLabel: 'Enter qBittorrent login',
    fixAction: 'enter-qbt-login',
  },
  {
    id: 'permission-denied',
    test: /permission denied|EACCES|EPERM|operation not permitted/i,
    title: 'A folder cannot be opened',
    whatHappened: 'An app was not allowed to read or save files in one of its folders.',
    why: 'The folder belongs to a different user on this computer.',
    fixLabel: 'Show folder help',
    fixAction: 'open-permissions-help',
  },
  {
    id: 'vpn-credentials',
    test: /AUTH_FAILED|credentials might be wrong|(?:openvpn|port forwarding).*(?:user(?:name)?|password) is empty/i,
    title: 'The VPN did not accept your sign-in',
    whatHappened: 'The VPN provider refused the username or password.',
    why: 'One of them is missing or mistyped, or your subscription has ended.',
    fixLabel: 'Check VPN settings',
    fixAction: 'open-vpn-settings',
  },
  {
    id: 'wireguard-address-missing',
    test: /interface address is not set|WIREGUARD_ADDRESSES\b.*(?:missing|not set|empty)/i,
    title: 'The VPN address is missing',
    whatHappened: 'The VPN could not start, because no address was entered.',
    why: 'This provider needs the Address value from the same config file as your key.',
    fixLabel: 'Enter the address',
    fixAction: 'open-vpn-settings',
  },
  {
    id: 'preshared-key',
    test: /pre-?shared[ _]key\b.*(?:not set|not valid|missing|empty)/i,
    title: 'The preshared key is missing or wrong',
    whatHappened: 'The VPN could not start with the preshared key it was given.',
    why: 'AirVPN always needs the PresharedKey value from the config file. Windscribe needs it if the file has one.',
    fixLabel: 'Enter the preshared key',
    fixAction: 'open-vpn-settings',
  },
  {
    // The first two are this app's own words; providers drop a port silently.
    id: 'forwarded-port-expired',
    test: /forwarded port (?:\d+ )?(?:has )?expired|forwarded port is not set|VPN input ports: cannot have a zero port/i,
    title: 'Your forwarded port needs replacing',
    whatHappened: 'The port for incoming connections has run out, or none was entered.',
    why: 'You get this port on your VPN provider\'s website. Some ports, such as Windscribe\'s 7-day ones, stop working and must be replaced.',
    fixLabel: 'Enter a new port',
    fixAction: 'update-forwarded-port',
  },
  {
    id: 'region-no-port-forwarding',
    test: /no server found.*\bregions? (?:.*, )?(?:us\b|united states).*port forwarding only/i,
    title: 'This region has no port forwarding',
    whatHappened: 'No suitable VPN server was found in the US region you chose.',
    why: 'Private Internet Access does not offer port forwarding on its US servers.',
    fixLabel: 'Choose a region outside the US',
    fixAction: 'open-vpn-settings',
  },
  {
    id: 'provider-settings-mismatch',
    test: /port forwarding cannot be enabled|port forwarding only filter is not supported|the (?:country|region|city) specified is not valid/i,
    title: 'Some settings do not suit your VPN provider',
    whatHappened: 'The VPN could not start, because a setting does not work with the provider you chose.',
    why: 'Providers differ in port forwarding and in how they name places. This can happen when settings are left over from another provider.',
    fixLabel: 'Check VPN settings',
    fixAction: 'open-vpn-settings',
  },
  {
    id: 'no-forwarded-port',
    test: re(`no forwarded port|(?:nat-?pmp|port.forward\\w*).*${FAILED}|${FAILED}.*(?:nat-?pmp|port.forward)`),
    title: 'Incoming connections are not set up',
    whatHappened: 'ProtonVPN did not open a port for your downloads.',
    why: 'This usually happens when the key was created without "NAT-PMP (Port Forwarding)", or on a free Proton plan.',
    fixLabel: 'Create a new key',
    fixAction: 'replace-wireguard-key',
  },
  {
    id: 'vpn-not-connecting',
    test: /gluetun.*(?:unhealthy|restarting|exited)|dependency failed to start|(?:wireguard|private key).*(?:invalid|not valid|illegal|cannot|fail|error)|(?:invalid|illegal).*(?:wireguard|private key)|no server found|healthcheck.*(?:fail|error)|program has been unhealthy/i,
    title: 'The VPN is not connecting',
    whatHappened: 'The VPN could not make a connection. Downloads stay blocked until it does.',
    why: 'Usually the key needs replacing, or no suitable server matches the country or city you chose.',
    fixLabel: 'Check VPN settings',
    fixAction: 'open-vpn-settings',
  },
  {
    id: 'network',
    test: /no such host|temporary failure in name resolution|network is unreachable|i\/o timeout|tls handshake timeout|connection (?:reset|refused)|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRE(?:SET|FUSED)|fetch failed/i,
    title: 'Connection problem',
    whatHappened: 'Something could not be reached over the network.',
    why: 'Your internet connection may have dropped, or a service may be busy.',
    fixLabel: 'Try again',
    fixAction: 'retry',
  },
];

const UNKNOWN = {
  id: 'unknown',
  title: 'Something did not work',
  whatHappened: 'A step did not finish, and the cause is not one this app recognises.',
  why: 'The activity log has the full details.',
  fixLabel: 'Show the log',
  fixAction: 'open-logs',
};

function toText(input) {
  if (input === null || typeof input !== 'object') return String(input ?? '');
  return [input.message, input.code, input.stderr].filter(Boolean).join('\n');
}

// The advice in RULES is for ProtonVPN; its key options do not exist elsewhere.
function forProvider(message, id) {
  const provider = getProvider(id);
  if (message.id !== 'no-forwarded-port' || !provider || provider.id === DEFAULT_PROVIDER) return message;
  return {
    ...message,
    whatHappened: `${provider.displayName} did not open a port for your downloads.`,
    why: provider.warnings[0],
    fixLabel: 'Check VPN settings',
    fixAction: 'open-vpn-settings',
  };
}

/**
 * Explain a Docker, Compose or log error in plain words. Give the id of the
 * VPN provider, if known, for advice that fits it.
 */
function translateError(textOrError, { provider } = {}) {
  const text = toText(textOrError);
  const { test, ...message } = RULES.find((rule) => rule.test.test(text)) ?? UNKNOWN;
  return forProvider(message, provider);
}

/** Recognised problems in a set of log lines, each listed once. */
function translateLogLines(lines = [], options = {}) {
  const found = new Map();
  for (const line of lines) {
    const message = translateError(line, options);
    if (message.id !== 'unknown' && !found.has(message.id)) found.set(message.id, message);
  }
  return [...found.values()];
}

module.exports = { translateError, translateLogLines };

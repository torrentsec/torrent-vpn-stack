'use strict';

const { VPN_RESERVED_PORTS, validateField } = require('./fields');

// Prices and claims below were checked on this date. Show it next to them.
const CHECKED = 'December 2026';
const COST_FACT = 'No free privacy-first VPN offers port forwarding. All six of these cost money.';
// Pinned by digest, as in services/qbittorrent.yaml; a test keeps them the same.
const PORT_SYNC_MOD = 'ghcr.io/t-anc/gsp-qbittorent-gluetun-sync-port-mod:main@sha256:d2d281ee7bbd86e298955f19241fc65625e86b56b603210a3eeb518763996a1b';
// What installs from before 1.4.0 have in .env.
const UNPINNED_PORT_SYNC_MOD = 'ghcr.io/t-anc/gsp-qbittorent-gluetun-sync-port-mod:main';
const DEFAULT_PROVIDER = 'protonvpn';

/*
 * How each provider handles incoming connections (`pfType`):
 *   auto       Gluetun asks for a port and the sync mod passes it to qBittorrent
 *   static     the person reserves a port with the provider and enters it once
 *   ephemeral  as static, but the port runs out and must be replaced
 *   none       the provider offers no port forwarding
 */

const field = (envKey, choice, label, hint, kind, extra = {}) => ({
  envKey, choice, label, hint, secret: false, required: true, validate: kind, ...extra,
});
const wireguardKey = (hint) => field('WIREGUARD_PRIVATE_KEY', 'wireguardPrivateKey', 'Private key', hint, 'wireguardKey', { secret: true });
const presharedKey = (hint, extra) => field('WIREGUARD_PRESHARED_KEY', 'wireguardPresharedKey', 'Preshared key', hint, 'wireguardKey', { secret: true, ...extra });
const addresses = () => field('WIREGUARD_ADDRESSES', 'wireguardAddresses', 'Address', 'The Address value in the same config file, for example 10.64.0.2/32.', 'address');

const place = (envKey, choice, label, hint) => ({ envKey, choice, label, hint });
const COUNTRIES = place('SERVER_COUNTRIES', 'serverCountries', 'Countries', 'Optional, separated by commas. Leave empty for any.');
const CITIES = place('SERVER_CITIES', 'serverCities', 'Cities', 'Optional, separated by commas. Leave empty for any.');
const regions = (hint) => place('SERVER_REGIONS', 'serverRegions', 'Regions', hint);

const NO_PORT_WARNING = (name) => `${name} does not offer port forwarding. Downloads work, but seeding will be slower and some people will not be able to connect to you.`;
const LISTENING_PORT_STEP = 'In qBittorrent, open Tools → Options → Connection and enter the same port number as the listening port. Turn off "Use UPnP / NAT-PMP port forwarding from my router".';

/*
 * `caveatHeadline` is the drawback that must never be hidden. In `setupSteps`,
 * `port` marks where to get a port and `after` marks work that has to wait
 * until qBittorrent is running. `showServerFields` is for providers where the
 * place decides whether incoming connections work.
 */
const PROVIDERS = Object.freeze([
  {
    id: 'protonvpn',
    gluetunName: 'protonvpn',
    displayName: 'ProtonVPN',
    summary: 'Sets up incoming connections for you. Needs a paid plan.',
    priceNote: 'Paid plan needed. The free plan has no port forwarding.',
    privacyEvidence: ['Works with a WireGuard key, so your Proton password is never entered here.'],
    caveatHeadline: 'The free plan is not enough: it has no port forwarding.',
    caveats: ['Port forwarding is not available on the free plan.', 'The key must be created with NAT-PMP (Port Forwarding) turned on.'],
    pfType: 'auto',
    pfPlainWords: 'Good for seeding — a port is set up for you',
    torrentingFit: 2,
    vpnType: 'wireguard',
    credentialFields: [wireguardKey('The PrivateKey value in the config you create on the ProtonVPN website.')],
    serverFields: [COUNTRIES, CITIES],
    setupSteps: [
      { text: 'Open the WireGuard page of your Proton account.', url: 'https://account.proton.me/u/0/vpn/WireGuard', linkLabel: 'Open the ProtonVPN website' },
      { text: 'Turn on NAT-PMP (Port Forwarding), then create a config for any server.' },
      { text: 'Copy the PrivateKey value.' },
    ],
    warnings: [],
  },
  {
    id: 'mullvad',
    gluetunName: 'mullvad',
    displayName: 'Mullvad',
    summary: 'Very little personal data needed, but no incoming connections.',
    priceNote: '€5 a month, always the same price.',
    privacyEvidence: ['An account number is all you need. No email address.', 'Accepts cash and Monero.', 'Servers run from memory only.', 'Publishes its independent audits.'],
    caveatHeadline: 'No port forwarding, so seeding is slower.',
    caveats: ['No port forwarding since 2023, so seeding is slower.'],
    pfType: 'none',
    pfPlainWords: 'Seeding will be slower — no incoming connections',
    torrentingFit: 5,
    vpnType: 'wireguard',
    credentialFields: [wireguardKey('The PrivateKey value in the WireGuard config you generate.'), addresses()],
    serverFields: [COUNTRIES, CITIES],
    setupSteps: [
      { text: 'Sign in to your Mullvad account and open the WireGuard configuration page.', url: 'https://mullvad.net/en/account', linkLabel: 'Open the Mullvad website' },
      { text: 'Generate a key and download a config file for any server.' },
      { text: 'Copy the PrivateKey and Address values from the file.' },
    ],
    warnings: [NO_PORT_WARNING('Mullvad')],
  },
  {
    id: 'ivpn',
    gluetunName: 'ivpn',
    displayName: 'IVPN',
    summary: 'Audited every year and needs no email, but no incoming connections.',
    priceNote: '$6 a month or $60 a year.',
    privacyEvidence: ['An account ID is all you need. No email address.', 'Accepts cash and Monero.', 'Its apps are open source.', 'Audited every year by Cure53.', 'Based in Gibraltar.'],
    caveatHeadline: 'No port forwarding, so seeding is slower.',
    caveats: ['No port forwarding since September 2023, so seeding is slower.'],
    pfType: 'none',
    pfPlainWords: 'Seeding will be slower — no incoming connections',
    torrentingFit: 6,
    vpnType: 'wireguard',
    credentialFields: [wireguardKey('The PrivateKey value in the WireGuard config you generate.'), addresses()],
    serverFields: [COUNTRIES, CITIES],
    setupSteps: [
      { text: 'Sign in to your IVPN account and open the WireGuard section.', url: 'https://www.ivpn.net/account', linkLabel: 'Open the IVPN website' },
      { text: 'Generate a key and download a config file for any server.' },
      { text: 'Copy the PrivateKey and Address values from the file.' },
    ],
    warnings: [NO_PORT_WARNING('IVPN')],
  },
  {
    id: 'airvpn',
    gluetunName: 'airvpn',
    displayName: 'AirVPN',
    summary: 'You reserve a port once and keep it.',
    priceNote: 'About €2.75 a month on the 3-year plan. A three-day pass is €2.',
    privacyEvidence: ['Its app is open source.', 'Servers run from memory only.'],
    caveatHeadline: 'Based in Italy, and its no-logs claim has no independent audit.',
    caveats: ['Based in Italy, a member of the 14 Eyes intelligence group.', 'No independent audit of its no-logs claim.', 'A small network.', 'Not sold to residents of Italy.'],
    pfType: 'static',
    pfPlainWords: 'Best for seeding — you set up a port once and keep it',
    torrentingFit: 1,
    vpnType: 'wireguard',
    credentialFields: [
      wireguardKey('The PrivateKey value in the WireGuard config you generate.'),
      presharedKey('The PresharedKey value in the same config file.'),
      addresses(),
      field('FORWARDED_PORT', 'forwardedPort', 'Reserved port', 'The port number you reserved on the AirVPN website.', 'port'),
    ],
    serverFields: [COUNTRIES],
    setupSteps: [
      { text: 'Sign in to AirVPN and use the Config Generator to make a WireGuard config.', url: 'https://airvpn.org/generator/', linkLabel: 'Open the AirVPN Config Generator' },
      { text: 'Copy the PrivateKey, PresharedKey and Address values from the file.' },
      { text: 'Reserve a port for both TCP and UDP, and note its number.', url: 'https://airvpn.org/ports/', linkLabel: 'Open the AirVPN ports page', port: true },
      { text: LISTENING_PORT_STEP, after: true },
    ],
    warnings: ['Reserve a port on the AirVPN website first, then enter the same number here and in qBittorrent. It is not passed on for you.'],
  },
  {
    id: 'pia',
    gluetunName: 'private internet access',
    displayName: 'Private Internet Access',
    summary: 'Low starting price, and sets up incoming connections for you.',
    priceNote: 'About $2 a month on a long plan. Renews at about $57 a year.',
    privacyEvidence: ['Its no-logs claim has been audited by Deloitte.'],
    caveatHeadline: 'A US company owned by Kape Technologies.',
    caveats: ['A US company.', 'Owned by Kape Technologies.', 'An email address is required.', 'No port forwarding on servers in the US.'],
    pfType: 'auto',
    pfPlainWords: 'Good for seeding — a port is set up for you outside the US',
    torrentingFit: 3,
    vpnType: 'openvpn', // Gluetun has no WireGuard support for this provider
    credentialFields: [
      field('OPENVPN_USER', 'openvpnUser', 'Username', 'Your PIA username. It usually starts with "p", and is not your email address.', 'text'),
      field('OPENVPN_PASSWORD', 'openvpnPassword', 'Password', 'Your PIA password.', 'password', { secret: true }),
    ],
    showServerFields: true,
    serverFields: [regions('Optional, separated by commas, for example Netherlands. Choose regions outside the US.')],
    setupSteps: [
      { text: 'Sign in to your PIA account to check your username and password.', url: 'https://www.privateinternetaccess.com', linkLabel: 'Open the Private Internet Access website' },
      { text: 'Enter them here. If you choose a region, pick one outside the US.' },
    ],
    warnings: ['Servers in the US do not offer port forwarding. Leave the region empty or choose one outside the US.'],
  },
  {
    id: 'windscribe',
    gluetunName: 'windscribe',
    displayName: 'Windscribe',
    summary: 'Incoming connections work, but the port must be replaced every 7 days unless you pay for a static IP.',
    priceNote: 'Build-A-Plan from $3 a month. Pro is $69 a year. A static IP adds $24 a year.',
    privacyEvidence: ['Its apps are open source.', 'Servers run from memory only.'],
    caveatHeadline: 'Based in Canada, and its no-logs claim has no dedicated audit.',
    caveats: ['Based in Canada, a member of the 5 Eyes intelligence group.', 'No audit dedicated to its no-logs claim.', 'Keeps a count of the data you used in the last 30 days and the time you were last active.'],
    pfType: 'ephemeral',
    pfPlainWords: 'Fine for seeding — but you must replace the port every 7 days',
    torrentingFit: 4,
    vpnType: 'wireguard',
    credentialFields: [
      wireguardKey('The PrivateKey value in the WireGuard config you generate.'),
      presharedKey('The PresharedKey value in the same config file. Leave empty if there is none.', { required: false }),
      addresses(),
      field('FORWARDED_PORT', 'forwardedPort', 'Forwarded port', 'The port number Windscribe gave you. Without one, seeding is slower.', 'port', { required: false }),
      field('FORWARDED_PORT_EXPIRES', 'forwardedPortExpires', 'Port runs out on', 'The last day the port works. The dashboard warns you when it is close.', 'date', { required: false }),
    ],
    showServerFields: true,
    serverFields: [regions('Optional, separated by commas. Use the region your port belongs to.')],
    setupSteps: [
      { text: 'Sign in to Windscribe and use the config generator to make a WireGuard config.', url: 'https://windscribe.com/myaccount', linkLabel: 'Open the Windscribe website' },
      { text: 'Copy the PrivateKey, PresharedKey and Address values from the file.' },
      { text: 'In your Windscribe account, open the port forwarding page and request a port. Note its number and when it runs out.', url: 'https://windscribe.com/myaccount', linkLabel: 'Open your Windscribe account', port: true },
      { text: LISTENING_PORT_STEP, after: true },
    ],
    warnings: ['A Windscribe port stops working after 7 days. Request a new one, then enter it here and in qBittorrent. A port on a static IP does not run out.'],
  },
].map((provider) => Object.freeze({ ...provider, checked: CHECKED })));

// Settings that follow from the provider, never typed in by hand.
const DERIVED_KEYS = Object.freeze(['VPN_PROVIDER', 'VPN_TYPE', 'VPN_PORT_FORWARDING', 'PORT_FORWARD_ONLY', 'PORT_SYNC_MOD']);

const fieldsOf = (provider) => [...provider.credentialFields, ...provider.serverFields];

// Every setting a person can enter for any provider: choice name → .env key.
const PROVIDER_CHOICES = Object.freeze(Object.fromEntries(
  PROVIDERS.flatMap(fieldsOf).map(({ choice, envKey }) => [choice, envKey]),
));
const PROVIDER_FIELD_KEYS = Object.freeze(Object.values(PROVIDER_CHOICES));

function getProvider(id) {
  return PROVIDERS.find((p) => p.id === id) || null;
}

function requireProvider(id) {
  const provider = getProvider(id);
  if (!provider) throw new Error(`Unknown VPN provider: ${id}`);
  return provider;
}

/**
 * The provider a .env file uses. Files from before other providers were
 * supported do not name one and mean ProtonVPN. Null if it is not one of ours.
 */
function providerFromEnv(env = {}) {
  const name = (env.VPN_PROVIDER || '').trim().toLowerCase();
  if (!name) return getProvider(DEFAULT_PROVIDER);
  return PROVIDERS.find((p) => p.gluetunName === name) || null;
}

/** Whether a provider has a use for this .env key. */
const usesKey = (provider, key) => fieldsOf(provider).some((f) => f.envKey === key);

function derivedEnv(id) {
  const provider = requireProvider(id);
  const auto = provider.pfType === 'auto';
  // Proton keeps "on", as in installs from before this setting existed.
  const portForwardOnly = provider.id === 'pia' ? 'true' : 'on';
  return {
    VPN_PROVIDER: provider.gluetunName,
    VPN_TYPE: provider.vpnType,
    VPN_PORT_FORWARDING: auto ? 'on' : 'off',
    PORT_FORWARD_ONLY: auto ? portForwardOnly : 'off',
    PORT_SYNC_MOD: auto ? PORT_SYNC_MOD : '',
  };
}

/** Tidy a typed value. Passwords may start or end with a space. */
function cleanChoice(key, value) {
  if (value === undefined || value === null) return '';
  if (key === 'OPENVPN_PASSWORD') return String(value);
  const list = Array.isArray(value) ? value : [value];
  if (key !== 'WIREGUARD_ADDRESSES' && !key.startsWith('SERVER_')) return list.join(',').trim();
  return list.join(',').split(',').map((s) => s.trim()).filter(Boolean).join(',');
}

/**
 * Every provider-related .env value for `choices.provider` (ProtonVPN if not
 * given). Settings the provider does not use come back empty: Gluetun refuses
 * to start on a server filter the provider does not have.
 */
function envFor(choices = {}) {
  const provider = requireProvider(choices.provider ?? DEFAULT_PROVIDER);
  const values = derivedEnv(provider.id);
  for (const [choice, key] of Object.entries(PROVIDER_CHOICES)) {
    values[key] = usesKey(provider, key) ? cleanChoice(key, choices[choice]) : '';
  }
  return values;
}

/** Things to tell someone who picks this provider, in plain words. */
function warningsFor(id) {
  return [...requireProvider(id).warnings];
}

const localDate = (now) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
const isExpired = (date, now = new Date()) => Boolean(date) && validateField('date', date).valid && date < localDate(now);

/**
 * Problems with the provider settings in a set of .env values, as
 * { field, envKey, message }. An expired port is not one: it must not stop
 * someone changing their other settings.
 */
function validateProviderEnv(env = {}) {
  const provider = providerFromEnv(env);
  if (!provider) return [{ field: 'provider', envKey: 'VPN_PROVIDER', message: `This VPN provider is not supported here: ${env.VPN_PROVIDER}` }];
  const errors = [];
  for (const { choice, envKey, label, required, validate } of provider.credentialFields) {
    const value = env[envKey] || '';
    if (!value && !required) continue;
    const check = validateField(validate, value);
    if (!check.valid) errors.push({ field: choice, envKey, message: provider.id === DEFAULT_PROVIDER ? check.reason : `${label}: ${check.reason}` });
  }
  if (VPN_RESERVED_PORTS.includes(Number(env.QBT_WEBUI_PORT))) {
    errors.push({ field: 'qbtPort', envKey: 'QBT_WEBUI_PORT', message: `Port ${env.QBT_WEBUI_PORT} is used by the VPN itself. Choose another number for the qBittorrent page.` });
  }
  // The firewall opens this port to the internet, so it must never be the web page's.
  if (usesKey(provider, 'FORWARDED_PORT') && env.FORWARDED_PORT && Number(env.FORWARDED_PORT) === Number(env.QBT_WEBUI_PORT || 8080)) {
    errors.push({ field: 'forwardedPort', envKey: 'FORWARDED_PORT', message: 'The forwarded port must be different from the port of the qBittorrent page.' });
  }
  return errors;
}

/** Check typed values before anything is saved. Blank means "not given". */
function validateProviderChoices(choices = {}, { now = new Date() } = {}) {
  const errors = [];
  if (choices.provider !== undefined && !getProvider(choices.provider)) {
    errors.push({ field: 'provider', message: 'Choose one of the listed VPN providers.' });
  }
  const seen = new Set();
  for (const { choice, envKey, validate } of PROVIDERS.flatMap((p) => p.credentialFields)) {
    if (seen.has(choice)) continue;
    seen.add(choice);
    const value = cleanChoice(envKey, choices[choice]);
    if (!value) continue;
    const check = validateField(validate, value);
    if (!check.valid) errors.push({ field: choice, message: check.reason });
    else if (validate === 'date' && isExpired(value, now)) errors.push({ field: choice, message: 'This date has passed. Request a new port first.' });
  }
  const port = cleanChoice('FORWARDED_PORT', choices.forwardedPort);
  if (port && choices.qbtPort !== undefined && Number(port) === Number(choices.qbtPort)) {
    errors.push({ field: 'forwardedPort', message: 'The forwarded port must be different from the port of the qBittorrent page.' });
  }
  return errors;
}

/** Notes about the given choices, including ones that depend on the region. */
function warningsForChoices(choices = {}) {
  const provider = getProvider(choices.provider);
  if (!provider) return [];
  const warnings = warningsFor(provider.id);
  const chosen = cleanChoice('SERVER_REGIONS', choices.serverRegions).split(',');
  if (provider.id === 'pia' && chosen.some((region) => /^(?:us\b|united states|usa\b)/i.test(region))) {
    warnings.push('You chose a region in the US, where port forwarding is not available. The VPN may not start.');
  }
  return warnings;
}

/**
 * The incoming-connections line of an install check. `ok` means nothing is
 * left to do. Only `auto` is backed by evidence from the VPN, so only there do
 * the words say that a port was opened.
 */
function portCheck({ provider, env = {}, evidencePort = null, now = new Date() }) {
  const pfType = provider?.pfType ?? 'auto';
  const name = provider?.displayName ?? 'the VPN';
  if (pfType === 'none') {
    return {
      id: 'no-port-forwarding',
      label: 'Incoming connections are not available',
      ok: false,
      expected: true, // nothing to fix or wait for
      detail: `${name} does not offer port forwarding. Downloads work, but seeding is limited.`,
    };
  }
  // The provider picks this one, so it can only be noticed afterwards.
  if (pfType === 'auto' && evidencePort !== null && [Number(env.QBT_WEBUI_PORT || 8080), ...VPN_RESERVED_PORTS].includes(evidencePort)) {
    return {
      id: 'forwarded-port',
      label: 'Incoming connections are set up',
      ok: false,
      detail: `${name} opened port ${evidencePort}, which ${VPN_RESERVED_PORTS.includes(evidencePort) ? 'the VPN app' : 'the qBittorrent page'} uses here, so that can be reached from the internet. Restart downloads to get another port.`,
    };
  }
  if (pfType === 'auto') {
    return {
      id: 'forwarded-port',
      label: 'Incoming connections are set up',
      ok: evidencePort !== null,
      detail: evidencePort !== null
        ? `${provider ? name : 'The VPN'} opened port ${evidencePort} for you.`
        : `No forwarded port from ${name} was found.`,
    };
  }
  const port = env.FORWARDED_PORT || '';
  const expires = env.FORWARDED_PORT_EXPIRES || '';
  const check = { id: 'entered-port', label: 'A port for incoming connections is entered' };
  if (!port) return { ...check, ok: false, detail: `The forwarded port is not set. Get one from ${name} and enter it.` };
  if (!validateField('port', port).valid || Number(port) === Number(env.QBT_WEBUI_PORT || 8080)) {
    return { ...check, ok: false, detail: `Port ${port} cannot be used for incoming connections.` };
  }
  if (isExpired(expires, now)) return { ...check, ok: false, detail: `Forwarded port ${port} expired on ${expires}. Get a new one from ${name} and enter it.` };
  const until = expires ? ` It runs out on ${expires}.` : '';
  return {
    ...check,
    ok: true,
    detail: `Using port ${port}, which you entered. It has not been tested. qBittorrent must use the same number.${until}`,
  };
}

/** Sum up an install check. `vpnOk` and `downloadsRunning` are evidence; so is `check` from portCheck. */
function portVerdict({ provider, vpnOk, downloadsRunning, check }) {
  const name = provider?.displayName ?? 'the VPN';
  if (!downloadsRunning) {
    return { verdict: 'not-running', headline: 'Downloads are not running', detail: 'Protection can only be checked while downloads are running.' };
  }
  if (vpnOk && provider?.pfType === 'none') {
    return {
      verdict: 'running-no-port-forwarding',
      headline: 'Downloads are protected by the VPN, but seeding is limited',
      detail: check.detail,
    };
  }
  if (vpnOk && check.ok) return { verdict: 'protected', headline: 'Running and protected', detail: `The VPN is connected. ${check.detail}` };
  return {
    verdict: 'running-unverified',
    headline: 'Running, but protection could not be confirmed yet',
    detail: vpnOk ? check.detail : `No working connection to ${name} has been reported yet.`,
  };
}

module.exports = {
  CHECKED,
  COST_FACT,
  DEFAULT_PROVIDER,
  DERIVED_KEYS,
  PORT_SYNC_MOD,
  UNPINNED_PORT_SYNC_MOD,
  PROVIDERS,
  PROVIDER_CHOICES,
  PROVIDER_FIELD_KEYS,
  VPN_RESERVED_PORTS,
  cleanChoice,
  derivedEnv,
  envFor,
  getProvider,
  isExpired,
  portCheck,
  portVerdict,
  providerFromEnv,
  usesKey,
  validateProviderChoices,
  validateProviderEnv,
  warningsFor,
  warningsForChoices,
};

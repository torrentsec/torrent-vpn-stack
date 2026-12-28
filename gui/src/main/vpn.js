'use strict';

const { VPN_RESERVED_PORTS, validateField } = require('../core/fields');
const {
  CHECKED, COST_FACT, PROVIDERS, getProvider, isExpired, usesKey, warningsForChoices,
} = require('../core/providers');

/*
 * What the window needs to know about VPN providers, and what it may say about
 * them. A `vpn` request is { provider, fields, portType, noPortAccepted }:
 *   portType  Windscribe only: "ephemeral" runs out, "static" does not, and
 *             "later" means there is no port yet
 */

const PORT_CHOICES = Object.freeze(['forwardedPort', 'forwardedPortExpires']);
const PORT_TYPES = Object.freeze(['ephemeral', 'static', 'later']);
const SOON_DAYS = 2;
// Region names can hold numbers. The first character must be a letter.
const PLACE = /^[\p{L}\p{M}][\p{L}\p{M}\d .'’()&-]*$/u;

const needsEnteredPort = (provider) => Boolean(provider) && usesKey(provider, 'FORWARDED_PORT');

/** The catalogue as plain data, best for seeding first. Holds no secrets. */
function providersForWindow() {
  return {
    checked: CHECKED,
    costFact: COST_FACT,
    list: [...PROVIDERS].sort((a, b) => a.torrentingFit - b.torrentingFit).map((p) => ({ ...p, needsEnteredPort: needsEnteredPort(p) })),
  };
}

const splitPlaces = (value) => String(value ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const placesValid = (value) => splitPlaces(value).every((word) => PLACE.test(word));

/** Drop what does not belong with the kind of port that was chosen. */
function tidyPort({ provider: id, fields, portType, ...rest }) {
  const provider = getProvider(id);
  const type = provider.pfType === 'ephemeral' ? portType : null;
  const next = { ...fields };
  if (needsEnteredPort(provider) && type === 'later') next.forwardedPort = '';
  if (provider.pfType === 'ephemeral' && type !== 'ephemeral') next.forwardedPortExpires = '';
  return { ...rest, provider: id, fields: next, portType: type };
}

function portNeeded(provider, choice, portType) {
  if (provider.pfType !== 'ephemeral') return choice === 'forwardedPort';
  return choice === 'forwardedPort' ? portType !== 'later' : portType === 'ephemeral';
}

/**
 * Everything wrong with typed VPN details, as { field, message }. Each message
 * starts with the words of the field's label.
 *   new   a provider is being set up, so its required fields must be filled in
 *   edit  blank means "keep"; ports are left out because they have their own form
 *   port  only the forwarded port and its end date
 */
function vpnProblems(vpn, { mode = 'new', qbtPort = null, blankAllowed = false, now = new Date() } = {}) {
  const { provider: id, fields, portType, noPortAccepted } = tidyPort(vpn);
  const provider = getProvider(id);
  const problems = [];
  const add = (field, message) => problems.push({ field, message });
  // A key, its address and its preshared key all come from the same file.
  const keyReplaced = Boolean(fields.wireguardPrivateKey);

  for (const { choice, label, required, validate } of provider.credentialFields) {
    const isPort = PORT_CHOICES.includes(choice);
    if ((mode === 'port' && !isPort) || (mode === 'edit' && isPort)) continue;
    const value = fields[choice] ?? '';
    let needed = required && (mode !== 'edit' || keyReplaced);
    if (isPort) needed = portNeeded(provider, choice, portType);
    if (!value && (!needed || blankAllowed)) continue;

    const check = validateField(validate, value);
    if (!check.valid) {
      add(choice, `${label}: ${validate === 'date' ? 'Choose the last day the port works.' : check.reason}`);
    } else if (validate === 'date' && isExpired(value, now)) {
      add(choice, `${label}: This date has passed. Request a new port first.`);
    } else if (choice === 'forwardedPort' && Number(value) === Number(qbtPort)) {
      add(choice, `${label}: Use a different number from the qBittorrent page, which uses ${qbtPort}.`);
    }
  }
  if (mode !== 'port') {
    for (const { choice, label } of provider.serverFields) {
      if (!placesValid(fields[choice])) add(choice, `${label}: Use names separated by commas, for example Netherlands, Sweden.`);
    }
  }
  if (mode === 'new' && provider.pfType === 'none' && noPortAccepted !== true) {
    add('noPortAccepted', 'Tick the box to show you understand seeding will be slower.');
  }
  return problems;
}

/** The core `choices` for a checked request. In "edit", blanks are left out. */
function vpnChoices(vpn, mode = 'new') {
  const { provider: id, fields } = tidyPort(vpn);
  const provider = getProvider(id);
  const choices = { provider: id };
  for (const { choice } of [...provider.credentialFields, ...provider.serverFields]) {
    const isPort = PORT_CHOICES.includes(choice);
    if (mode === 'port' ? !isPort : mode === 'edit' && isPort) continue;
    choices[choice] = fields[choice] ?? '';
  }
  if (mode === 'edit') {
    for (const { choice } of provider.credentialFields) {
      // A new key without a preshared key clears the old one: it never fits.
      const clears = choice === 'wireguardPresharedKey' && choices.wireguardPrivateKey;
      if (!choices[choice] && !clears) delete choices[choice];
    }
  }
  return choices;
}

/** The secret values in a request, so they can be hidden from every log. */
function secretsIn({ provider: id, fields }) {
  return getProvider(id).credentialFields.filter((f) => f.secret).map((f) => fields[f.choice]).filter(Boolean);
}

const utcDay = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
const longDate = (text) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${text}T00:00:00Z`));

/** How long a port has left. `date` is the last day it works. Null if none is set. */
function portExpiry(date, now = new Date()) {
  if (!date || !validateField('date', date).valid) return null;
  const daysLeft = Math.round((Date.parse(`${date}T00:00:00Z`) - utcDay(now)) / 864e5);
  if (daysLeft < 0) return { state: 'expired', daysLeft, text: `It ran out on ${longDate(date)}.` };
  const left = daysLeft === 0 ? 'It runs out today.' : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left. It runs out on ${longDate(date)}.`;
  return { state: daysLeft <= SOON_DAYS ? 'soon' : 'ok', daysLeft, text: left };
}

/** Incoming connections in plain words, for the review before anything is saved. */
function incomingWords(vpn) {
  const { provider: id, fields, portType } = tidyPort(vpn);
  const provider = getProvider(id);
  if (!needsEnteredPort(provider)) return provider.pfPlainWords;
  const { forwardedPort: port, forwardedPortExpires: expires } = fields;
  if (!port) return 'No port yet. Seeding will be slower until you add one';
  if (provider.pfType === 'static') return `Port ${port}, which you reserved and keep`;
  if (portType === 'static') return `Port ${port} on a static IP. It does not run out`;
  return `Port ${port}${expires ? `, until ${longDate(expires)}` : ''}. You must replace it when it runs out`;
}

const vpnWarnings = (vpn) => warningsForChoices(vpnChoices(vpn));

/** What still has to be done about the port inside qBittorrent. */
function portAdvice(provider, port) {
  if (!provider) return { task: false, port: null, text: 'Check your VPN provider’s website for how it handles incoming connections.' };
  const { displayName: name, pfType } = provider;
  if (pfType === 'auto') {
    return { task: false, port: null, text: `You do not need to set a port in qBittorrent. The port from ${name} is passed on for you, as long as qBittorrent skips its sign-in for this computer or your sign-in is saved in this app.` };
  }
  if (pfType === 'none') return { task: false, port: null, text: `There is no port to set in qBittorrent, because ${name} does not offer incoming connections.` };
  if (!port) return { task: false, port: null, text: `You have not entered a port. When you get one from ${name}, choose “Update forwarded port” on the Connection page.` };
  return { task: true, port, text: `In qBittorrent, set the port for incoming connections to ${port}. This app cannot do that for you.` };
}

/** The incoming-connections row of the dashboard. */
function portStatus({ provider, settings, checks, now }) {
  const row = (status, detail, text) => ({ status, detail, ...(text && { text }) });
  if (!provider) return row('unconfirmed', 'This app does not recognise the VPN provider in your settings.');
  const name = provider.displayName;
  if (provider.pfType === 'none') return row('limited', `${name} does not offer port forwarding. Downloads work, but seeding is slower.`);
  if (provider.pfType === 'auto') {
    const check = checks.find((c) => c.id === 'forwarded-port');
    return row(check?.ok ? 'passed' : 'unconfirmed', check?.detail ?? 'Not checked yet.', check?.ok ? 'Set up' : undefined);
  }
  const port = settings.forwardedPort;
  if (!port) return row('limited', `Get a port from ${name} and enter it here. Until then, seeding is slower.`, 'No port entered');
  if (!validateField('port', port).valid || Number(port) === Number(settings.qbtPort)) {
    return row('attention', `Port ${port} cannot be used for incoming connections. Enter another one.`);
  }
  const expiry = portExpiry(settings.forwardedPortExpires, now);
  if (expiry?.state === 'expired') return row('expired', `Port ${port}. ${expiry.text}`);
  if (expiry?.state === 'soon') return row('soon', `Port ${port}. ${expiry.text}`);
  const lasting = expiry?.text ?? 'No end date is set.';
  return row('entered', `Port ${port}. ${lasting} qBittorrent must use the same number.`);
}

/** The VPN as shown on the dashboard. `alert` is set when a port needs replacing. */
function describeVpn({ settings, checks = [], now = new Date() }) {
  const provider = getProvider(settings.provider);
  const port = portStatus({ provider, settings, checks, now });
  let alert = null;
  if (port.status === 'expired') {
    alert = { title: 'Your forwarded port has run out', detail: `${port.detail} Seeding is slower until you enter a new one from ${provider.displayName}.` };
  } else if (port.status === 'soon') {
    alert = { title: 'Your forwarded port runs out soon', detail: `${port.detail} Get a new one from ${provider.displayName} and enter it here.` };
  }
  return {
    id: provider?.id ?? null,
    name: provider?.displayName ?? 'Unknown VPN provider',
    pfType: provider?.pfType ?? null,
    words: provider?.pfPlainWords ?? '',
    connected: checks.some((c) => c.id === 'vpn' && c.ok),
    port,
    alert,
    canUpdatePort: needsEnteredPort(provider),
    advice: portAdvice(provider, settings.forwardedPort),
  };
}

module.exports = {
  PLACE,
  PORT_TYPES,
  VPN_RESERVED_PORTS,
  describeVpn,
  incomingWords,
  needsEnteredPort,
  placesValid,
  portAdvice,
  portExpiry,
  providersForWindow,
  secretsIn,
  splitPlaces,
  tidyPort,
  vpnChoices,
  vpnProblems,
  vpnWarnings,
};

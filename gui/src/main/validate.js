'use strict';

const path = require('node:path');
const { SERVICES, OPTIONAL, normaliseSelection } = require('../core/config');
const { getProvider } = require('../core/providers');
const { PORT_TYPES, VPN_RESERVED_PORTS, placesValid, splitPlaces, tidyPort } = require('./vpn');

const UNINSTALL_TOKEN = 'uninstall-confirmed';

function invalid(message, field) {
  return Object.assign(new Error(message), { code: 'INVALID_REQUEST', field });
}

/** A plain object with only the expected keys. */
function shape(value, keys) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalid('Unexpected request.');
  for (const key of Object.keys(value)) if (!keys.includes(key)) throw invalid('Unexpected request.');
  return value;
}

function text(value, { field, max = 200, required = false } = {}) {
  if (typeof value !== 'string' || value.length > max || /[\0-\x1f\x7f]/.test(value)) {
    throw invalid('One of the fields has text that cannot be used.', field);
  }
  if (required && !value.trim()) throw invalid('One of the fields is empty.', field);
  return value;
}

function boolean(value) {
  if (typeof value !== 'boolean') throw invalid('Unexpected request.');
  return value;
}

function oneOf(value, allowed) {
  if (!allowed.includes(value)) throw invalid('Unexpected request.');
  return value;
}

function services(value) {
  if (!Array.isArray(value) || value.length > OPTIONAL.length || !value.every((id) => OPTIONAL.includes(id))) {
    throw invalid('One of the apps is not recognised.', 'services');
  }
  return normaliseSelection(value);
}

function folder(value, field) {
  text(value, { field, max: 1000, required: true });
  if (!path.isAbsolute(value)) throw invalid('Choose a folder with the Choose button.', field);
  return path.resolve(value);
}

function port(value) {
  if (!Number.isInteger(value) || value < 1024 || value > 65535) {
    throw invalid('Choose a port number between 1024 and 65535.', 'qbtPort');
  }
  if (VPN_RESERVED_PORTS.includes(value)) {
    throw invalid(`Port ${value} is used by the VPN. Choose another number.`, 'qbtPort');
  }
  return value;
}

/** "Netherlands, Sweden" → "Netherlands,Sweden" */
function places(value, field) {
  if (!placesValid(text(value, { field }))) {
    throw invalid('Use names separated by commas, for example: Netherlands, Sweden.', field);
  }
  return splitPlaces(value).join(',');
}

/**
 * VPN details. Only a listed provider and the fields it has are let through.
 * With `draft`, mistakes in server names pass, so they can be explained beside
 * the field instead.
 */
function vpn(value, { draft = false } = {}) {
  shape(value, ['provider', 'fields', 'portType', 'noPortAccepted']);
  const provider = typeof value.provider === 'string' ? getProvider(value.provider) : null;
  if (!provider) throw invalid('Choose one of the listed VPN providers.', 'provider');
  if (value.portType !== null) oneOf(value.portType, PORT_TYPES);
  if (provider.pfType === 'ephemeral' && value.portType === null) throw invalid('Choose which kind of port you have.', 'portType');
  const allowed = [...provider.credentialFields, ...provider.serverFields];
  shape(value.fields, allowed.map((f) => f.choice));
  const fields = {};
  for (const [name, raw] of Object.entries(value.fields)) {
    const { envKey } = allowed.find((f) => f.choice === name);
    text(raw, { field: name, max: draft ? 1000 : 200 });
    if (envKey === 'OPENVPN_PASSWORD') fields[name] = raw; // may start or end with a space
    else fields[name] = envKey.startsWith('SERVER_') && !draft ? places(raw, name) : raw.trim();
  }
  return tidyPort({ provider: provider.id, fields, portType: value.portType, noPortAccepted: boolean(value.noPortAccepted) });
}

const nothing = (value) => {
  if (value !== undefined && value !== null) throw invalid('Unexpected request.');
};

// One entry per request the window may make. Each returns a clean copy.
const VALIDATORS = Object.freeze({
  getState: nothing,
  setDemo: (v) => ({ on: boolean(shape(v, ['on']).on) }),
  checkComputer(v) {
    shape(v, ['services', 'qbtPort', 'dataDir']);
    return { services: services(v.services), qbtPort: port(v.qbtPort), dataDir: folder(v.dataDir, 'dataDir') };
  },
  checkFolders(v) {
    shape(v, ['installDir', 'dataDir', 'qbtPort', 'services']);
    return {
      installDir: folder(v.installDir, 'installDir'),
      dataDir: folder(v.dataDir, 'dataDir'),
      qbtPort: port(v.qbtPort),
      services: services(v.services),
    };
  },
  pickFolder(v) {
    shape(v, ['kind', 'current']);
    return { kind: oneOf(v.kind, ['install', 'data']), current: folder(v.current) };
  },
  checkVpn(v) {
    shape(v, ['vpn', 'mode', 'qbtPort']);
    if (!Number.isInteger(v.qbtPort)) throw invalid('Unexpected request.');
    return { vpn: vpn(v.vpn, { draft: true }), mode: oneOf(v.mode, ['new', 'edit', 'port']), qbtPort: v.qbtPort };
  },
  install(v) {
    shape(v, ['vpn', 'services', 'installDir', 'dataDir', 'qbtPort', 'allowNetwork']);
    return {
      vpn: vpn(v.vpn),
      services: services(v.services),
      installDir: folder(v.installDir, 'installDir'),
      dataDir: folder(v.dataDir, 'dataDir'),
      qbtPort: port(v.qbtPort),
      allowNetwork: boolean(v.allowNetwork),
    };
  },
  cancelInstall: nothing,
  getDashboard: nothing,
  serviceAction(v) {
    shape(v, ['action', 'service']);
    return {
      action: oneOf(v.action, ['start', 'stop', 'restart']),
      service: oneOf(v.service, ['all', ...SERVICES.map((s) => s.id)]),
    };
  },
  update: (v) => ({ allowIncompleteBackup: boolean(shape(v, ['allowIncompleteBackup']).allowIncompleteBackup) }),
  changeServices: (v) => ({ services: services(shape(v, ['services']).services) }),
  changeVpn: (v) => ({ vpn: vpn(shape(v, ['vpn']).vpn) }),
  changePort: (v) => ({ vpn: vpn(shape(v, ['vpn']).vpn) }),
  changeProvider: (v) => ({ vpn: vpn(shape(v, ['vpn']).vpn) }),
  changeLogin(v) {
    shape(v, ['username', 'password']);
    return {
      username: text(v.username, { field: 'username', required: true }).trim(),
      password: text(v.password, { field: 'password', required: true }),
    };
  },
  getTemporaryPassword: nothing,
  getLogs: (v) => ({ service: oneOf(shape(v, ['service']).service, SERVICES.map((s) => s.id)) }),
  openApp(v) {
    const withPage = SERVICES.filter((s) => s.port !== null).map((s) => s.id);
    return { service: oneOf(shape(v, ['service']).service, withPage) };
  },
  openDocker: nothing,
  backup: nothing,
  uninstall(v) {
    shape(v, ['keepData', 'confirm']);
    if (v.confirm !== UNINSTALL_TOKEN) throw invalid('Tick the confirmation box first.', 'confirm');
    return { keepData: boolean(v.keepData) };
  },
  copyText: (v) => ({ text: text(shape(v, ['text']).text, { max: 200, required: true }) }),
});

module.exports = { UNINSTALL_TOKEN, VALIDATORS };

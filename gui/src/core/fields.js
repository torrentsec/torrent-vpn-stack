'use strict';

const net = require('node:net');

// Checks for single settings. Each returns { valid, reason }, with the reason
// in words that can be shown as they are.
const ok = Object.freeze({ valid: true, reason: null });
const bad = (reason) => ({ valid: false, reason });
const trimmed = (value) => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '');

// qBittorrent shares the VPN's network, where Gluetun already uses these.
const VPN_RESERVED_PORTS = Object.freeze([8000, 9999]);

/** @returns {{valid: boolean, reason: string|null}} */
function validateWireGuardKey(key) {
  const text = typeof key === 'string' ? key.trim() : '';
  if (!text) return bad('Paste your key to continue.');
  if (text.length !== 44) return bad(`A key is 44 characters long. This one has ${text.length}.`);
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text) || Buffer.from(text, 'base64').length !== 32) {
    return bad('This does not look like a key. Copy the whole value, including the "=" at the end.');
  }
  return { ...ok };
}

function isCidr(text) {
  const match = /^([^/]+)\/(\d{1,3})$/.exec(text);
  if (!match) return 0;
  const version = net.isIP(match[1]);
  return version && Number(match[2]) <= (version === 4 ? 32 : 128) ? version : 0;
}

/** One or more addresses with a prefix, such as "10.2.0.2/32,fd00::2/128". */
function validateAddresses(value) {
  const list = trimmed(value).split(',').map((s) => s.trim());
  if (!list[0]) return bad('Paste the Address value from your config file.');
  const versions = list.map(isCidr);
  if (versions.includes(0)) return bad('Copy the whole Address value, including the "/" and number at the end, for example 10.64.0.2/32.');
  // Docker networks usually have no IPv6, and Gluetun then needs an IPv4 address.
  if (!versions.includes(4)) return bad('Include the IPv4 address, for example 10.64.0.2/32.');
  return { ...ok };
}

function validatePort(value) {
  const text = trimmed(value);
  const port = Number(text);
  if (!/^\d+$/.test(text) || port < 1024 || port > 65535) return bad('Enter a port number between 1024 and 65535.');
  if (VPN_RESERVED_PORTS.includes(port)) return bad(`Port ${port} is used by the VPN itself. Choose another number.`);
  return { ...ok };
}

/** A real calendar date written as YYYY-MM-DD. */
function validateDate(value) {
  const text = trimmed(value);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T00:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
    return bad('Enter a date as year-month-day, for example 2027-01-31.');
  }
  return { ...ok };
}

const validateText = (value) => (trimmed(value) ? { ...ok } : bad('This cannot be empty.'));

const VALIDATORS = Object.freeze({
  wireguardKey: validateWireGuardKey,
  address: validateAddresses,
  port: validatePort,
  date: validateDate,
  text: validateText,
  password: validateText,
});

/** Check a value against a catalogue `validate` kind. */
function validateField(kind, value) {
  if (!Object.hasOwn(VALIDATORS, kind)) throw new Error(`Unknown field kind: ${kind}`);
  return VALIDATORS[kind](value);
}

module.exports = {
  VPN_RESERVED_PORTS, validateAddresses, validateDate, validateField, validatePort, validateWireGuardKey,
};

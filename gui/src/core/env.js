'use strict';

const crypto = require('node:crypto');
const { normaliseSelection } = require('./config');

// Order and comments used when writing a new .env.
const ENV_KEYS = Object.freeze([
  { key: 'COMPOSE_PROFILES', comment: 'Optional services to run, comma-separated.' },
  { key: 'WIREGUARD_PRIVATE_KEY', comment: 'ProtonVPN WireGuard key, created with NAT-PMP (Port Forwarding) on. Keep it secret.' },
  { key: 'SERVER_COUNTRIES', comment: 'Optional VPN server filters, comma-separated. Empty means any.' },
  { key: 'SERVER_CITIES' },
  { key: 'GSP_GTN_API_KEY', comment: 'Shared secret used to read the forwarded port. Generated for you.' },
  { key: 'QBT_WEBUI_PORT', comment: 'qBittorrent web page port and optional login for port syncing.' },
  { key: 'QBT_USERNAME' },
  { key: 'QBT_PASSWORD' },
  { key: 'PUID', comment: 'Files are created as this user and group.' },
  { key: 'PGID' },
  { key: 'UMASK' },
  { key: 'TZ', comment: 'Timezone, for example Europe/London.' },
  { key: 'BIND_ADDRESS', comment: '127.0.0.1 = this computer only. 0.0.0.0 = every device on your network.' },
  { key: 'CONFIG_DIR', comment: 'App settings.' },
  { key: 'DATA_DIR', comment: 'Downloads and media. Keep it on one drive.' },
  { key: 'WATCHTOWER_SCHEDULE', comment: 'When automatic updates run, if enabled (6-field cron).' },
]);

const SECRET_KEYS = Object.freeze(['WIREGUARD_PRIVATE_KEY', 'GSP_GTN_API_KEY', 'QBT_PASSWORD']);

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=(.*)$/;

function parseValue(raw) {
  const text = raw.trim();
  const quoted = /^'((?:\\'|[^'])*)'|^"((?:\\.|[^"\\])*)"/.exec(text);
  if (quoted) {
    if (quoted[1] !== undefined) return quoted[1].replace(/\\'/g, "'");
    return quoted[2].replace(/\\(.)/g, (_, c) => ({ n: '\n', r: '\r', t: '\t' }[c] ?? c));
  }
  // An unquoted value ends at whitespace followed by "#".
  return raw.replace(/(^|\s)#.*$/, '').trim();
}

function parseLine(line) {
  const match = LINE.exec(line);
  return match ? { key: match[1], value: parseValue(match[2]) } : null;
}

const splitLines = (text) => text.replace(/^\uFEFF/, '').split(/\r?\n/);

/** Parse .env text into a plain object. The last assignment of a key wins. */
function parseEnv(text = '') {
  const values = {};
  for (const line of splitLines(text)) {
    const entry = parseLine(line);
    if (entry) values[entry.key] = entry.value;
  }
  return values;
}

function formatValue(key, value) {
  const text = String(value ?? '');
  // A line break would let one value define further settings.
  if (/[\0-\x08\x0a-\x1f\x7f]/.test(text)) {
    throw new Error(`${key} contains a line break or control character`);
  }
  if (/^[A-Za-z0-9_./:,@%+=-]*$/.test(text)) return text;
  // Single quotes stop Compose expanding "$" (common in passwords).
  if (!text.includes("'") && !text.endsWith('\\')) return `'${text}'`;
  return `"${text.replace(/[\\"$]/g, '\\$&')}"`;
}

/**
 * Produce .env text. With `existingText`, only lines whose value changed are
 * rewritten; comments, unknown keys and ordering stay as they were.
 */
function serializeEnv(values, existingText = '') {
  const format = (key) => `${key}=${formatValue(key, values[key])}`;
  const known = ENV_KEYS.filter(({ key }) => values[key] !== undefined);
  const block = ({ key, comment }) => (comment ? ['', `# ${comment}`, format(key)] : [format(key)]);

  if (!existingText.trim()) {
    const lines = ['# Settings for this stack. Contains secrets: do not share this file.'];
    for (const item of known) lines.push(...block(item));
    const extra = Object.keys(values).filter((k) => !ENV_KEYS.some(({ key }) => key === k));
    if (extra.length) lines.push('', '# Other settings', ...extra.map(format));
    return `${lines.join('\n')}\n`;
  }

  const lines = splitLines(existingText);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  const lastIndex = new Map();
  lines.forEach((line, i) => {
    const entry = parseLine(line);
    if (entry) lastIndex.set(entry.key, { i, value: entry.value });
  });
  for (const key of Object.keys(values)) {
    if (values[key] === undefined) continue;
    const found = lastIndex.get(key);
    if (found) {
      if (found.value !== String(values[key] ?? '')) lines[found.i] = format(key);
    } else {
      lines.push(...block(ENV_KEYS.find((item) => item.key === key) || { key }));
    }
  }
  return `${lines.join('\n')}\n`;
}

/** @returns {{valid: boolean, reason: string|null}} */
function validateWireGuardKey(key) {
  const text = typeof key === 'string' ? key.trim() : '';
  if (!text) return { valid: false, reason: 'Paste your key to continue.' };
  if (text.length !== 44) {
    return { valid: false, reason: `A key is 44 characters long. This one has ${text.length}.` };
  }
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text) || Buffer.from(text, 'base64').length !== 32) {
    return { valid: false, reason: 'This does not look like a key. Copy the whole PrivateKey value, including the "=" at the end.' };
  }
  return { valid: true, reason: null };
}

const ALPHANUMERIC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function generateApiKey() {
  return Array.from({ length: 32 }, () => ALPHANUMERIC[crypto.randomInt(ALPHANUMERIC.length)]).join('');
}

/**
 * Default .env values for this computer. Windows has no numeric user ids, and
 * containers should not run as root, so both cases fall back to 1000.
 */
function defaultsForPlatform({ platform = process.platform, uid, gid, timeZone } = {}) {
  const id = (n) => (platform !== 'win32' && Number.isInteger(n) && n > 0 ? String(n) : '1000');
  return {
    COMPOSE_PROFILES: '',
    WIREGUARD_PRIVATE_KEY: '',
    SERVER_COUNTRIES: '',
    SERVER_CITIES: '',
    GSP_GTN_API_KEY: '',
    QBT_WEBUI_PORT: '8080',
    QBT_USERNAME: '',
    QBT_PASSWORD: '',
    PUID: id(uid),
    PGID: id(gid),
    UMASK: '002',
    TZ: timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Etc/UTC',
    BIND_ADDRESS: '127.0.0.1',
    CONFIG_DIR: './config',
    DATA_DIR: './data',
    WATCHTOWER_SCHEDULE: '0 0 4 * * *',
  };
}

const CHOICE_TO_KEY = Object.freeze({
  wireguardPrivateKey: 'WIREGUARD_PRIVATE_KEY',
  serverCountries: 'SERVER_COUNTRIES',
  serverCities: 'SERVER_CITIES',
  apiKey: 'GSP_GTN_API_KEY',
  qbtPort: 'QBT_WEBUI_PORT',
  qbtUsername: 'QBT_USERNAME',
  qbtPassword: 'QBT_PASSWORD',
  puid: 'PUID',
  pgid: 'PGID',
  umask: 'UMASK',
  timeZone: 'TZ',
  bindAddress: 'BIND_ADDRESS',
  configDir: 'CONFIG_DIR',
  dataDir: 'DATA_DIR',
  watchtowerSchedule: 'WATCHTOWER_SCHEDULE',
});

/**
 * Combine choices, existing values and defaults, in that order of priority.
 * A blank secret in `choices` means "keep what is there", never "erase it".
 */
function buildEnvValues(choices = {}, existing = {}, defaults = defaultsForPlatform()) {
  const values = { ...existing };
  for (const [key, fallback] of Object.entries(defaults)) {
    if (!values[key]) values[key] = fallback;
  }
  for (const [name, key] of Object.entries(CHOICE_TO_KEY)) {
    if (choices[name] === undefined || choices[name] === null) continue;
    const value = Array.isArray(choices[name]) ? choices[name].join(',') : String(choices[name]).trim();
    if (!value && SECRET_KEYS.includes(key)) continue;
    // Passwords may legitimately start or end with a space.
    values[key] = key === 'QBT_PASSWORD' ? String(choices[name]) : value || defaults[key] || '';
  }
  if (choices.services !== undefined) {
    values.COMPOSE_PROFILES = normaliseSelection(choices.services).join(',');
  }
  if (!values.GSP_GTN_API_KEY) values.GSP_GTN_API_KEY = generateApiKey();
  return values;
}

const REDACTED = '[hidden]';
// Everything after KEY= or KEY: goes, up to the closing quote or end of line.
const SECRET_PATTERN = new RegExp(
  `((?:${SECRET_KEYS.join('|')}|\\\\?"apikey)\\\\?["']?[^\\S\\r\\n]*[=:][^\\S\\r\\n]*)("(?:\\\\.|[^"\\\\\\r\\n])*"|'[^'\\r\\n]*'|[^\\r\\n]+)`,
  'gi',
);

/** Remove secrets from text before it is shown, logged or exported. */
function redactSecrets(text, secretValues = []) {
  let result = String(text ?? '');
  // Longest first, so a short secret cannot leave part of a longer one behind.
  // Values under 4 characters would shred ordinary text; KEY= still covers them.
  const secrets = [...new Set(secretValues)]
    .filter((s) => typeof s === 'string' && s.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) result = result.split(secret).join(REDACTED);
  return result.replace(SECRET_PATTERN, `$1${REDACTED}`);
}

module.exports = {
  ENV_KEYS,
  SECRET_KEYS,
  REDACTED,
  parseEnv,
  serializeEnv,
  validateWireGuardKey,
  generateApiKey,
  defaultsForPlatform,
  buildEnvValues,
  redactSecrets,
};

'use strict';

const crypto = require('node:crypto');
const { normaliseSelection } = require('./config');
const { validateWireGuardKey } = require('./fields');
const {
  DERIVED_KEYS, PORT_SYNC_MOD, PROVIDER_CHOICES, PROVIDER_FIELD_KEYS, UNPINNED_PORT_SYNC_MOD, cleanChoice, derivedEnv, envFor, getProvider, providerFromEnv, usesKey,
} = require('./providers');

// Order and comments used when writing a new .env.
const ENV_KEYS = Object.freeze([
  { key: 'DOWNLOAD_MODE', comment: 'vpn = downloads on this computer. seedbox = downloads on a rented server.' },
  { key: 'COMPOSE_FILE', comment: 'Which compose files run. Managed by the desktop app; seedbox mode and hardware transcoding add files here.' },
  { key: 'COMPOSE_PROFILES', comment: 'Optional services to run, comma-separated.' },
  { key: 'SEEDBOX_HOST', comment: 'Seedbox mode only. The server, user and completed-downloads folder.' },
  { key: 'SEEDBOX_PORT' },
  { key: 'SEEDBOX_USER' },
  { key: 'SEEDBOX_REMOTE_DIR' },
  { key: 'SEEDBOX_KEY_FILE', comment: 'SSH key used to copy files home. The matching public key goes on the seedbox.' },
  { key: 'SEEDBOX_PULL_INTERVAL', comment: 'Seconds between checks for finished files.' },
  { key: 'SEEDBOX_PULL_MIN_AGE_SECONDS', comment: 'A file must be unchanged this many seconds before it is copied, so that one still downloading on the seedbox is not copied twice. 0 = do not wait.' },
  { key: 'SEEDBOX_BW_LIMIT', comment: 'Optional copy speed limit, for example 10M. Empty means no limit. Split fairly across parallel copies.' },
  { key: 'SEEDBOX_PULL_PARALLEL', comment: 'Files copied home at once, 1-4. Default 2; SFTP-only copies are capped at 2.' },
  { key: 'SEEDBOX_STALL_SECONDS', comment: 'A copy that hardly moves for this many seconds is ended and tried again.' },
  { key: 'SEEDBOX_HOLD_PARTIAL', comment: 'on = a torrent folder appears here only once all of its files are copied. off = file by file.' },
  { key: 'SEEDBOX_LOG_NAMES', comment: 'off = leave file and torrent names out of the copy log.' },
  { key: 'SEEDBOX_DNS', comment: 'Optional DNS server for the copy service, for example 1.1.1.1. Empty means the one this computer uses.' },
  { key: 'SEEDBOX_REMOTE_CLEANUP_DAYS', comment: 'Delete copied files from the seedbox after this many days, even if still seeding. Empty means off.' },
  { key: 'SEEDBOX_TORRENT_CLEANUP', comment: 'on = DELETE stopped torrents and their files from the seedbox at this ratio or after this many days of seeding, whichever comes first, once every file is copied home. off = never.' },
  { key: 'SEEDBOX_CLEANUP_RATIO' },
  { key: 'SEEDBOX_CLEANUP_SEED_DAYS' },
  { key: 'SEEDBOX_CLEANUP_GRACE_HOURS', comment: 'Hours a copy must have been here before the original may be deleted, so that it can be imported first. on = also check the copy against its hash.' },
  { key: 'SEEDBOX_VERIFY_HASH' },
  { key: 'SEEDBOX_STAGING_CLEANUP_DAYS', comment: 'Delete the local copy in data/torrents after this many days, if the library holds a second full copy of it. Empty means off.' },
  { key: 'STAGING_CLEANUP', comment: 'off = scripts/staging-cleanup.sh deletes nothing. on = it deletes the local copy after an import, but only if you added it in Sonarr or Radarr as a Custom Script.' },
  { key: 'STAGING_CLEANUP_REGISTRY', comment: 'Where that script notes each deleted copy, so that seedbox cleanup knows it was imported. A path inside the containers, directly in /data/torrents.' },
  { key: 'SEEDBOX_QBT_URL', comment: 'The seedbox qBittorrent address and user, for connecting the apps and for torrent cleanup.' },
  { key: 'SEEDBOX_QBT_USERNAME' },
  { key: 'SEEDBOX_QBT_PASSWORD', comment: 'Only filled when you tick remember in Connect my apps. Torrent cleanup needs it, but it does not turn that on. Anyone who can read this file can sign in to the seedbox qBittorrent.' },
  { key: 'SEEDBOX_HTTP_BASE', comment: 'Optional segmented HTTPS copy home (basic auth, range requests). All three HTTP settings must be set, otherwise copies use SFTP.' },
  { key: 'SEEDBOX_HTTP_USER' },
  { key: 'SEEDBOX_HTTP_PASSWORD', comment: 'The qBittorrent password, unless your seedbox has a different one for downloads. Anyone who can read this file can download from the seedbox over HTTPS.' },
  { key: 'SEEDBOX_HTTP_STREAMS', comment: 'Ceiling for adaptive HTTPS range streams, 1-16. Starts at 4 and adapts to measured speed.' },
  { key: 'VPN_PROVIDER', comment: 'VPN provider and connection type. These five settings belong together.' },
  { key: 'VPN_TYPE' },
  { key: 'VPN_PORT_FORWARDING' },
  { key: 'PORT_FORWARD_ONLY' },
  { key: 'PORT_SYNC_MOD' },
  { key: 'WIREGUARD_PRIVATE_KEY', comment: 'VPN sign-in. Only the ones your provider uses are filled in. Keep them secret.' },
  { key: 'WIREGUARD_PRESHARED_KEY' },
  { key: 'WIREGUARD_ADDRESSES' },
  { key: 'OPENVPN_USER' },
  { key: 'OPENVPN_PASSWORD' },
  { key: 'SERVER_COUNTRIES', comment: 'Optional VPN server filters, comma-separated. Empty means any.' },
  { key: 'SERVER_CITIES' },
  { key: 'SERVER_REGIONS' },
  { key: 'FORWARDED_PORT', comment: 'Port you got from the provider yourself, and its last day (YYYY-MM-DD). Empty if not used.' },
  { key: 'FORWARDED_PORT_EXPIRES' },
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
  { key: 'MOVIES_DATA_DIR', comment: 'Optional: other root folders for movie and TV downloads (torrents/movies, torrents/tv). Empty means DATA_DIR.' },
  { key: 'TV_DATA_DIR' },
  { key: 'PLEX_CLAIM', comment: 'Optional: links a new Plex server to your account on its first start. Normally empty.' },
  { key: 'WATCHTOWER_SCHEDULE', comment: 'When Watchtower looks for newer versions, if enabled (6-field cron). It only reports them.' },
  { key: 'RECYCLARR_API_KEY', comment: 'Secret that guards the server inside Recyclarr, 32 characters or more. Generated for you.' },
  { key: 'MEDIA_GATEWAY_PORT', comment: 'Port for the agent media gateway, on this computer only.' },
  { key: 'MEDIA_GATEWAY_REQUESTER_DAILY_LIMIT', comment: 'Media gateway: requests each token may make in 24 hours, by role. 0 = no limit.' },
  { key: 'MEDIA_GATEWAY_ADMIN_DAILY_LIMIT' },
  { key: 'MEDIA_GATEWAY_REQUIRE_APPROVAL', comment: 'on = an admin has to approve what requesters ask for.' },
  { key: 'MEDIA_GATEWAY_MIN_FREE_GB', comment: 'GB to keep free on the library disk, and GB set aside per film or season just requested.' },
  { key: 'MEDIA_GATEWAY_RESERVE_GB' },
  { key: 'RADARR_PROFILE', comment: 'Media gateway: quality profile for new films and series, spelled exactly as in the app. Without a match, requests are refused.' },
  { key: 'SONARR_PROFILE' },
  { key: 'PLEX_TOKEN', comment: 'Optional: lets the media gateway see what is playing and refresh Plex libraries.' },
  { key: 'APPS_USERNAME', comment: 'Sign-in for Sonarr, Radarr, Lidarr and Prowlarr, made for you when other devices can reach them.' },
  { key: 'APPS_PASSWORD' },
  { key: 'HW_TRANSCODING', comment: 'on = Jellyfin/Plex may use the graphics chip (Linux /dev/dri). Off unless you turn it on.' },
]);

const SECRET_KEYS = Object.freeze([
  'WIREGUARD_PRIVATE_KEY', 'WIREGUARD_PRESHARED_KEY', 'OPENVPN_PASSWORD', 'GSP_GTN_API_KEY', 'QBT_PASSWORD', 'PLEX_CLAIM', 'SEEDBOX_QBT_PASSWORD', 'SEEDBOX_HTTP_PASSWORD',
  'PLEX_TOKEN', 'APPS_PASSWORD', 'RECYCLARR_API_KEY',
]);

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
  return match ? { key: match[1], value: parseValue(match[2]), raw: match[2].trim() } : null;
}

// Sign-in values are always literal text, never a reference to another
// variable, so an unsafe existing line is re-quoted even if unchanged.
const SIGN_IN_KEYS = new Set([
  ...SECRET_KEYS, 'OPENVPN_USER', 'QBT_USERNAME', 'SEEDBOX_USER', 'SEEDBOX_QBT_USERNAME', 'SEEDBOX_HTTP_USER',
]);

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
 * Produce .env text. With `existingText`, only lines whose value changed, or
 * sign-in lines Compose would misread, are rewritten; comments, unknown keys
 * and ordering stay as they were.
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
    if (entry) lastIndex.set(entry.key, { i, ...entry });
  });
  for (const key of Object.keys(values)) {
    if (values[key] === undefined) continue;
    const found = lastIndex.get(key);
    if (found) {
      if (found.value !== String(values[key] ?? '')) lines[found.i] = format(key);
      // Same value, unsafe quoting: Compose would interpolate "$word" or cut
      // at " #", so rewrite the line in safe quotes, keeping any comment.
      else if (SIGN_IN_KEYS.has(key) && found.raw !== formatValue(key, found.value)) {
        const comment = /\s+#.*$/.exec(lines[found.i].slice(lines[found.i].indexOf('=') + 1));
        const keep = comment && !found.raw.startsWith("'") && !found.raw.startsWith('"') ? comment[0] : '';
        lines[found.i] = `${format(key)}${keep}`;
      }
    } else {
      lines.push(...block(ENV_KEYS.find((item) => item.key === key) || { key }));
    }
  }
  // Sign-in lines not being written are still made safe on any save.
  for (const [key, found] of lastIndex) {
    if (!SIGN_IN_KEYS.has(key) || values[key] !== undefined) continue;
    if (found.raw !== formatValue(key, found.value)) lines[found.i] = `${key}=${formatValue(key, found.value)}`;
  }
  return `${lines.join('\n')}\n`;
}

const ALPHANUMERIC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function generateApiKey() {
  return Array.from({ length: 32 }, () => ALPHANUMERIC[crypto.randomInt(ALPHANUMERIC.length)]).join('');
}

/** The key in these .env values, or a new one: Recyclarr 9 does not start with fewer than 32 characters. */
const recyclarrApiKey = ({ RECYCLARR_API_KEY: key = '' }) => (key.length >= 32 ? key : generateApiKey());

/**
 * Default .env values for this computer. Windows has no numeric user ids, and
 * containers should not run as root, so both cases fall back to 1000.
 */
function defaultsForPlatform({ platform = process.platform, uid, gid, timeZone } = {}) {
  const id = (n) => (platform !== 'win32' && Number.isInteger(n) && n > 0 ? String(n) : '1000');
  return {
    DOWNLOAD_MODE: 'vpn',
    COMPOSE_FILE: '',
    COMPOSE_PROFILES: '',
    SEEDBOX_HOST: '',
    SEEDBOX_PORT: '22',
    SEEDBOX_USER: '',
    SEEDBOX_REMOTE_DIR: '',
    SEEDBOX_KEY_FILE: './config/seedbox-pull/id_ed25519',
    SEEDBOX_PULL_INTERVAL: '300',
    SEEDBOX_PULL_MIN_AGE_SECONDS: '300',
    SEEDBOX_BW_LIMIT: '',
    SEEDBOX_PULL_PARALLEL: '2',
    SEEDBOX_STALL_SECONDS: '600',
    SEEDBOX_HOLD_PARTIAL: 'on',
    SEEDBOX_LOG_NAMES: 'on',
    SEEDBOX_DNS: '',
    SEEDBOX_REMOTE_CLEANUP_DAYS: '',
    SEEDBOX_TORRENT_CLEANUP: 'off',
    SEEDBOX_CLEANUP_RATIO: '1.5',
    SEEDBOX_CLEANUP_SEED_DAYS: '3.5',
    SEEDBOX_CLEANUP_GRACE_HOURS: '48',
    SEEDBOX_VERIFY_HASH: 'off',
    SEEDBOX_STAGING_CLEANUP_DAYS: '',
    STAGING_CLEANUP: 'on',
    STAGING_CLEANUP_REGISTRY: '/data/torrents/.import-confirmed',
    SEEDBOX_QBT_URL: '',
    SEEDBOX_QBT_USERNAME: '',
    SEEDBOX_HTTP_BASE: '',
    SEEDBOX_HTTP_USER: '',
    SEEDBOX_HTTP_PASSWORD: '',
    SEEDBOX_HTTP_STREAMS: '16',
    ...Object.fromEntries(PROVIDER_FIELD_KEYS.map((key) => [key, ''])),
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
    MOVIES_DATA_DIR: '',
    TV_DATA_DIR: '',
    PLEX_CLAIM: '',
    WATCHTOWER_SCHEDULE: '0 0 4 * * *',
    RECYCLARR_API_KEY: '',
    MEDIA_GATEWAY_PORT: '8770',
    MEDIA_GATEWAY_REQUESTER_DAILY_LIMIT: '10',
    MEDIA_GATEWAY_ADMIN_DAILY_LIMIT: '0',
    MEDIA_GATEWAY_REQUIRE_APPROVAL: 'off',
    MEDIA_GATEWAY_MIN_FREE_GB: '20',
    MEDIA_GATEWAY_RESERVE_GB: '10',
    RADARR_PROFILE: 'Ultra-HD',
    SONARR_PROFILE: 'Ultra-HD',
    PLEX_TOKEN: '',
    APPS_USERNAME: '',
    APPS_PASSWORD: '',
    HW_TRANSCODING: 'off',
  };
}

const CHOICE_TO_KEY = Object.freeze({
  ...PROVIDER_CHOICES,
  seedboxHost: 'SEEDBOX_HOST',
  seedboxPort: 'SEEDBOX_PORT',
  seedboxUser: 'SEEDBOX_USER',
  seedboxRemoteDir: 'SEEDBOX_REMOTE_DIR',
  seedboxCleanupRatio: 'SEEDBOX_CLEANUP_RATIO',
  seedboxCleanupSeedDays: 'SEEDBOX_CLEANUP_SEED_DAYS',
  seedboxQbtUrl: 'SEEDBOX_QBT_URL',
  seedboxQbtUsername: 'SEEDBOX_QBT_USERNAME',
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
  moviesDataDir: 'MOVIES_DATA_DIR',
  tvDataDir: 'TV_DATA_DIR',
  watchtowerSchedule: 'WATCHTOWER_SCHEDULE',
  hwTranscoding: 'HW_TRANSCODING',
});

/**
 * Existing values with the provider's own settings in place. Moving to another
 * provider empties the sign-in, server and port settings, because one
 * provider's values never work with another. `values.VPN_PROVIDER` is left
 * alone if it names a provider we do not know.
 */
function withProvider(existing, chosenId) {
  const current = providerFromEnv(existing);
  if (chosenId !== undefined && !getProvider(chosenId)) throw new Error(`Unknown VPN provider: ${chosenId}`);
  const provider = chosenId === undefined ? current : getProvider(chosenId);
  if (!provider) return { values: { ...existing }, provider: null };
  if (provider !== current) return { values: { ...existing, ...envFor({ provider: provider.id }) }, provider };

  const values = { ...existing };
  if (values.PORT_SYNC_MOD === UNPINNED_PORT_SYNC_MOD) values.PORT_SYNC_MOD = PORT_SYNC_MOD;
  const derived = derivedEnv(provider.id);
  for (const key of DERIVED_KEYS) {
    // Compose gives an empty PORT_SYNC_MOD a meaning (off), so it counts as set.
    const missing = values[key] === undefined || (values[key] === '' && key !== 'PORT_SYNC_MOD');
    if (chosenId !== undefined || missing) values[key] = derived[key];
  }
  return { values, provider };
}

/**
 * Combine choices, existing values and defaults, in that order of priority.
 * A blank secret in `choices` means "keep what is there", never "erase it".
 */
function buildEnvValues(choices = {}, existing = {}, defaults = defaultsForPlatform()) {
  const { values, provider } = withProvider(existing, choices.provider);
  const before = { ...values };
  for (const [key, fallback] of Object.entries(defaults)) {
    if (!values[key]) values[key] = fallback;
  }
  for (const [name, key] of Object.entries(CHOICE_TO_KEY)) {
    if (choices[name] === undefined || choices[name] === null) continue;
    const value = cleanChoice(key, choices[name]);
    if (!value && SECRET_KEYS.includes(key)) continue;
    // Passwords may legitimately start or end with a space.
    values[key] = key === 'QBT_PASSWORD' ? String(choices[name]) : value || defaults[key] || '';
  }
  // These come from the same config file, so an old one never suits a new key.
  if (choices.wireguardPresharedKey === '' && values.WIREGUARD_PRIVATE_KEY !== before.WIREGUARD_PRIVATE_KEY) {
    values.WIREGUARD_PRESHARED_KEY = '';
  }
  // Likewise, an old end date says nothing about a new port.
  if (!choices.forwardedPortExpires && values.FORWARDED_PORT !== (before.FORWARDED_PORT ?? '')) values.FORWARDED_PORT_EXPIRES = '';
  if (provider && choices.provider !== undefined) {
    for (const key of PROVIDER_FIELD_KEYS) if (!usesKey(provider, key)) values[key] = '';
  }
  if (choices.services !== undefined) {
    values.COMPOSE_PROFILES = normaliseSelection(choices.services).join(',');
  }
  if (choices.mode !== undefined) {
    const seedbox = choices.mode === 'seedbox';
    values.DOWNLOAD_MODE = seedbox ? 'seedbox' : 'vpn';
    if (!values.SEEDBOX_KEY_FILE) values.SEEDBOX_KEY_FILE = defaults.SEEDBOX_KEY_FILE;
  }
  if (choices.hwTranscoding !== undefined) {
    values.HW_TRANSCODING = choices.hwTranscoding === true || choices.hwTranscoding === 'on' ? 'on' : 'off';
  }
  // The compose file list follows the mode and the transcoding choice. The
  // override only joins when a media server is selected, so it never names
  // a service that is not there.
  const selected = (values.COMPOSE_PROFILES || '').split(',');
  const transcoding = values.HW_TRANSCODING === 'on'
    && selected.some((id) => ['jellyfin', 'plex', 'all'].includes(id));
  const baseFile = values.DOWNLOAD_MODE === 'seedbox' ? 'compose.seedbox.yaml' : 'compose.yaml';
  values.COMPOSE_FILE = transcoding ? `${baseFile}:compose.transcoding.yaml` : (values.DOWNLOAD_MODE === 'seedbox' ? baseFile : '');
  if (!values.GSP_GTN_API_KEY) values.GSP_GTN_API_KEY = generateApiKey();
  values.RECYCLARR_API_KEY = recyclarrApiKey(values);
  return values;
}

const REDACTED = '[hidden]';
// Everything after KEY= or KEY: goes, up to the closing quote or end of line.
const SECRET_PATTERN = new RegExp(
  `((?:${SECRET_KEYS.join('|')}|\\\\?"apikey)\\\\?["']?[^\\S\\r\\n]*[=:][^\\S\\r\\n]*)("(?:\\\\.|[^"\\\\\\r\\n])*"|'[^'\\r\\n]*'|[^\\r\\n]+)`,
  'gi',
);

// Sign-in details other programs print: request headers, names such as password=
// or "token": in web addresses and JSON, and https://user:password@host.
const HEADER_PATTERN = /((?:authorization|cookie|x-api-key)\\?["']?[^\S\r\n]*[:=,][^\S\r\n]*)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\r\n"']+)/gi;
const NAMED_PATTERN = /((?:password|passwd|pwd|passphrase|api[_-]?key|token|secret)\\?["']?[^\S\r\n]*[=:][^\S\r\n]*)("(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|[^\s&,;"'}\]]+)/gi;
const BEARER_PATTERN = /(\bbearer[^\S\r\n]+)[A-Za-z0-9._~+/=-]{8,}/gi;
const XML_PATTERN = /(<(?:api[_-]?key|password|token|ssl[_-]?cert[_-]?password)>)[^<\r\n]+/gi;
const ADDRESS_PATTERN = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@"']*:)[^\s/@"']+(?=@)/gi;

/** Remove secrets from text before it is shown, logged or exported. */
function redactSecrets(text, secretValues = []) {
  let result = String(text ?? '');
  // Longest first, so a short secret cannot leave part of a longer one behind.
  // Values under 4 characters would shred ordinary text; KEY= still covers them.
  const secrets = [...new Set(secretValues)]
    .filter((s) => typeof s === 'string' && s.length >= 4)
    .sort((a, b) => b.length - a.length);
  for (const secret of secrets) result = result.split(secret).join(REDACTED);
  return [SECRET_PATTERN, HEADER_PATTERN, BEARER_PATTERN, XML_PATTERN, ADDRESS_PATTERN].reduce((t, pattern) => t.replace(pattern, `$1${REDACTED}`), result)
    .replace(NAMED_PATTERN, (all, name, value) => (value.startsWith('[hidden') ? all : `${name}${REDACTED}`));
}

module.exports = {
  ENV_KEYS,
  SECRET_KEYS,
  REDACTED,
  parseEnv,
  serializeEnv,
  validateWireGuardKey,
  generateApiKey,
  recyclarrApiKey,
  defaultsForPlatform,
  buildEnvValues,
  redactSecrets,
};

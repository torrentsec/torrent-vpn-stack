'use strict';

const crypto = require('node:crypto');
const net = require('node:net');

// Seedbox providers, ranked by fit for this stack: SSH sign-in with a key,
// qBittorrent, and a qBittorrent address Sonarr and Radarr can reach from home.
// Prices were checked in December 2026 and change.
const SEEDBOX_PROVIDERS = Object.freeze([
  {
    id: 'ultra',
    displayName: 'Ultra.cc',
    price: 'From €6.50 a month',
    storage: '1 TB (€10.95 for 2 TB, €13.95 for 4 TB)',
    traffic: 'Downloads unmetered; upload capped (2 TB on the cheapest plan), then throttled. Copying files home does not count toward the upload allowance.',
    apiHint: 'Your qBittorrent address looks like https://your-user.server.usbx.me/qbittorrent',
    drawback: 'The upload cap limits seeding on cheap plans. No root access.',
  },
  {
    id: 'seedhost',
    displayName: 'Seedhost.eu',
    price: 'From €5 a month',
    storage: '2 TB, about €2.25 per TB',
    traffic: 'Hard monthly cap (2 TB on the €5 plan), then outgoing speed drops to 30 Mbps. Assume copying files home counts toward the cap.',
    apiHint: 'Your qBittorrent address looks like https://ds12345.seedhost.eu/your-user/qbittorrent',
    drawback: 'Traffic caps bite on cheap plans. The cheapest HD1 plan has no SSH and cannot be used here.',
  },
  {
    id: 'pulsed-media',
    displayName: 'Pulsed Media',
    price: 'From €6.99 a month',
    storage: '2 TB with RAID5 (€24.99 for 12 TB)',
    traffic: 'Monthly allowance, then 100 Mbps.',
    apiHint: 'Confirm the exact qBittorrent address form with Pulsed Media before paying.',
    drawback: 'Finland only, and a confusing range of product lines.',
  },
  {
    id: 'whatbox',
    displayName: 'Whatbox',
    price: 'From €14 a month',
    storage: '3.9 TB',
    traffic: '10 TB upload, then 100 Mbps. Downloads unmetered.',
    apiHint: 'Your qBittorrent address is the web link on your Whatbox manage page.',
    drawback: 'No cheap entry plan, and no RAID, so a disk failure loses the slot’s files.',
  },
  {
    id: 'feral',
    displayName: 'Feral Hosting',
    price: 'From £10 a month',
    storage: '1 TB (£20 for 2 TB, £60 for 8 TB)',
    traffic: 'Unlimited, the best here for long seeding.',
    apiHint: 'qBittorrent is installed by hand over SSH from their wiki, so expect the most setup work.',
    drawback: 'Expensive per TB, and unlimited traffic on a shared server means busy neighbours.',
  },
  {
    id: 'rapidseedbox',
    displayName: 'RapidSeedbox',
    price: 'From $19 a month (Premium)',
    storage: '1.2 TB',
    traffic: 'Unlimited within a fair-use policy.',
    apiHint: 'Premium plans have a dedicated IP address, so the qBittorrent address is straightforward.',
    drawback: 'Premium is expensive per TB. Their cheap Lean plans have no SSH shell, so this setup cannot use them.',
  },
  {
    id: 'other',
    displayName: 'Another seedbox',
    price: 'One you already have',
    storage: 'Any',
    traffic: 'Check whether seeding upload and copying files home count toward a cap.',
    apiHint: 'You need SSH sign-in with a key, qBittorrent, and a qBittorrent address you can reach from home.',
    drawback: 'Shared seedboxes may restrict SSH or access to qBittorrent. Check before you pay.',
  },
].map((p) => Object.freeze(p)));

const getSeedboxProvider = (id) => SEEDBOX_PROVIDERS.find((p) => p.id === id) || null;

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
// Never a leading "-": ssh would read the name as an option.
const USER = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;

/** Problems with seedbox form details, as {field, message} in plain words. */
function validateSeedbox(details = {}) {
  const errors = [];
  const host = String(details.host ?? '').trim();
  if (!HOST.test(host) || host.includes('..')) {
    errors.push({ field: 'host', message: 'Seedbox address: enter the host name your provider gave you, like seedbox.example.com.' });
  }
  const port = Number(details.port ?? 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push({ field: 'port', message: 'SSH port: use a number from 1 to 65535. Most seedboxes use 22.' });
  }
  if (!USER.test(String(details.user ?? '').trim())) {
    errors.push({ field: 'user', message: 'Username: enter the user name for your seedbox account.' });
  }
  const remoteDir = String(details.remoteDir ?? '').trim();
  if (!remoteDir.startsWith('/') || remoteDir === '/' || /[\0-\x1f\x7f]/.test(remoteDir)) {
    errors.push({ field: 'remoteDir', message: 'Completed folder: enter the full path on the seedbox, like /downloads/completed.' });
  }
  if (details.qbtUrl) {
    const parsed = parseQbtUrl(details.qbtUrl);
    if (!parsed) {
      errors.push({ field: 'qbtUrl', message: 'qBittorrent address: enter the full web address, starting with https://' });
    } else if (parsed.protocol !== 'https:') {
      errors.push({ field: 'qbtUrl', message: 'qBittorrent address: use the https address, because the password is sent over the internet.' });
    }
  }
  if (details.qbtUsername !== undefined && String(details.qbtUsername).trim() === '' && details.qbtUrl) {
    errors.push({ field: 'qbtUsername', message: 'qBittorrent username: enter the user name for qBittorrent on the seedbox.' });
  }
  const given = (value) => value !== undefined && value !== null && value !== '';
  if (given(details.cleanupRatio) && !(positiveNumber(details.cleanupRatio) <= 100)) {
    errors.push({ field: 'cleanupRatio', message: 'Seeding ratio: use a number above 0, up to 100. The usual value is 1.5.' });
  }
  if (given(details.cleanupSeedDays) && !(positiveNumber(details.cleanupSeedDays) <= 3650)) {
    errors.push({ field: 'cleanupSeedDays', message: 'Seeding days: use a number above 0, up to 3650. The usual value is 3.5.' });
  }
  return errors;
}

/**
 * A plain number above zero, like 2 or 1.5, otherwise NaN. The same spellings
 * count as in cleanup_limit in scripts/seedbox-pull.sh, so qBittorrent stops a
 * torrent at the same point where the cleanup looks for it.
 */
function positiveNumber(value) {
  const text = String(value ?? '');
  return /^\d*\.?\d*$/.test(text) && /[1-9]/.test(text) ? Number(text) : NaN;
}

/** When a seedbox torrent has seeded enough, from .env values. */
function cleanupLimits(env = {}) {
  const ratio = positiveNumber(env.SEEDBOX_CLEANUP_RATIO) || 1.5;
  const seedDays = positiveNumber(env.SEEDBOX_CLEANUP_SEED_DAYS) || 3.5;
  // Rounded up: a torrent stopped even a second early would stay just short of
  // the limit for ever. toFixed hides floating-point noise.
  return { ratio, seedDays, seedingMinutes: Math.ceil(Number((seedDays * 1440).toFixed(6))) };
}

const NOT_PUBLIC = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) NOT_PUBLIC.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 127], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) NOT_PUBLIC.addSubnet(address, bits, 'ipv6');

/** True for an IP address on the internet, false for this computer or a home network. */
function isPublicAddress(address) {
  const kind = net.isIP(address);
  // BlockList also applies the IPv4 ranges to ::ffff: addresses.
  return kind !== 0 && !NOT_PUBLIC.check(address, kind === 6 ? 'ipv6' : 'ipv4');
}

/** The host keys in known_hosts text that belong to one server, as {type, blob, fingerprint}. */
function hostKeys(text, { host, port } = {}) {
  const label = Number(port) === 22 || !port ? [host, `[${host}]:22`] : [`[${host}]:${port}`];
  const wanted = label.map((l) => String(l).toLowerCase());
  const keys = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const [names, type, blob] = line.trim().split(/\s+/);
    if (!blob || names.startsWith('#') || names.startsWith('@')) continue;
    if (!names.toLowerCase().split(',').some((n) => wanted.includes(n))) continue;
    const hash = crypto.createHash('sha256').update(Buffer.from(blob, 'base64')).digest('base64').replace(/=+$/, '');
    keys.set(`${type} ${blob}`, { type, blob, fingerprint: `SHA256:${hash}` });
  }
  return [...keys.values()];
}

/** Split a qBittorrent web address into the fields Sonarr and Radarr ask for. */
function parseQbtUrl(text) {
  try {
    const url = new URL(String(text).trim());
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return null;
    return {
      protocol: url.protocol,
      host: url.hostname,
      port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
      urlBase: url.pathname.replace(/\/+$/, ''),
      ssl: url.protocol === 'https:',
    };
  } catch {
    return null;
  }
}

/**
 * Segmented-HTTPS copy base derived from the qBittorrent address, following
 * the common provider layout https://host/<user>/downloads (Seedhost). Only
 * https, and only when the username is a plain account name. Returns '' when
 * it cannot be derived safely; SFTP then remains the transport.
 */
function deriveHttpBase(qbtUrl, username) {
  const user = String(username ?? '').trim();
  if (!USER.test(user)) return '';
  try {
    const url = new URL(String(qbtUrl ?? '').trim());
    if (url.protocol !== 'https:' || !url.hostname) return '';
    return `${url.origin}/${encodeURIComponent(user)}/downloads`;
  } catch {
    return '';
  }
}

/** True when the saved downloads password is not just the qBittorrent one. */
const hasSeparateHttpPassword = (env) => Boolean(env.SEEDBOX_HTTP_PASSWORD
  && env.SEEDBOX_HTTP_PASSWORD !== env.SEEDBOX_QBT_PASSWORD);

/**
 * The .env values to save when Remember is ticked in Connect my apps. `env`
 * is what is saved now. Blank downloads details mean the same sign-in as
 * qBittorrent, except that a separate password saved earlier is kept.
 */
function rememberedSignIn(env, { qbtPassword = '', httpUsername = '', httpPassword = '' } = {}) {
  const qbtUser = env.SEEDBOX_QBT_USERNAME || env.SEEDBOX_USER || '';
  const httpUser = httpUsername || qbtUser;
  const values = {};
  if (qbtPassword) values.SEEDBOX_QBT_PASSWORD = qbtPassword;
  if (!qbtPassword && !httpPassword) {
    // No new password: only the name that goes with a saved one can change.
    if (env.SEEDBOX_HTTP_PASSWORD && httpUser) values.SEEDBOX_HTTP_USER = httpUser;
    return values;
  }
  // Derive https://host/<user>/downloads from the qBittorrent address. SFTP
  // remains the fallback if that layout is wrong.
  const httpBase = deriveHttpBase(env.SEEDBOX_QBT_URL, qbtUser);
  if (!httpBase && !httpPassword) return values;
  if (httpBase) values.SEEDBOX_HTTP_BASE = httpBase;
  values.SEEDBOX_HTTP_USER = httpUser;
  if (httpPassword) values.SEEDBOX_HTTP_PASSWORD = httpPassword;
  else if (!hasSeparateHttpPassword(env)) values.SEEDBOX_HTTP_PASSWORD = qbtPassword;
  if (!env.SEEDBOX_HTTP_STREAMS) values.SEEDBOX_HTTP_STREAMS = '16';
  return values;
}

const sshString = (buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(buffer.length);
  return Buffer.concat([length, buffer]);
};

/**
 * A new ed25519 key pair in OpenSSH format, which both the ssh program and
 * rclone read. (A PEM/PKCS#8 key is rejected by ssh-keygen as invalid format.)
 * The private half stays in the install folder; the public line goes in
 * ~/.ssh/authorized_keys on the seedbox.
 */
function generateSeedboxKey(comment = 'stack-setup') {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const publicJwk = publicKey.export({ format: 'jwk' });
  const privateJwk = privateKey.export({ format: 'jwk' });
  const raw = Buffer.from(publicJwk.x, 'base64url');
  const seed = Buffer.from(privateJwk.d, 'base64url');
  const publicBlob = Buffer.concat([sshString(Buffer.from('ssh-ed25519')), sshString(raw)]);

  const check = crypto.randomBytes(4);
  const privateSection = Buffer.concat([
    check, check,
    sshString(Buffer.from('ssh-ed25519')),
    sshString(raw),
    sshString(Buffer.concat([seed, raw])),
    sshString(Buffer.from(comment)),
  ]);
  const paddingLength = (8 - (privateSection.length % 8)) % 8;
  const padding = Buffer.from(Array.from({ length: paddingLength }, (_, i) => i + 1));
  const one = Buffer.alloc(4);
  one.writeUInt32BE(1);
  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    sshString(Buffer.from('none')),
    sshString(Buffer.from('none')),
    sshString(Buffer.alloc(0)),
    one,
    sshString(publicBlob),
    sshString(Buffer.concat([privateSection, padding])),
  ]);
  const base64 = body.toString('base64').replace(/(.{70})/g, '$1\n');
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${base64}\n-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `ssh-ed25519 ${publicBlob.toString('base64')} ${comment}`,
  };
}

/** The status file seedbox-pull writes after each check, as plain values. */
function parsePullStatus(text = '') {
  const values = {};
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([a-z_]+)=(.*)$/.exec(line.trim());
    if (match) values[match[1]] = match[2];
  }
  if (!values.last_run) return null;
  return {
    lastRun: values.last_run,
    lastSuccess: values.last_success || (values.result === 'ok' ? values.last_run : ''),
    interval: Number(values.interval) || 300,
    result: values.result || '',
    filesPulled: Number(values.files_pulled) || 0,
    totalPulled: Number(values.total_pulled) || 0,
    lastError: values.last_error || '',
  };
}

/** "5 minutes ago", from a time in the status file. Empty if there is none. */
function agoWords(time, now = Date.now()) {
  const seconds = Math.max(0, (now - Date.parse(time)) / 1000);
  if (!Number.isFinite(seconds)) return '';
  const [count, unit] = seconds < 3600 ? [seconds / 60, 'minute'] : seconds < 172800 ? [seconds / 3600, 'hour'] : [seconds / 86400, 'day'];
  const whole = Math.floor(count);
  if (whole < 1) return 'just now';
  return `${whole} ${unit}${whole === 1 ? '' : 's'} ago`;
}

/**
 * What may be said about copying from the seedbox. Files copied in the past
 * prove nothing about now: only a copy that is moving at this moment outweighs a
 * failed check, and an old result does not count as success.
 * state: copying, ok, failed, stale or none.
 */
function describePull(status, live = null, now = Date.now()) {
  const copied = live?.ledgerFiles ?? status?.totalPulled ?? 0;
  const files = `${copied} ${copied === 1 ? 'file' : 'files'} copied so far.`;
  const success = agoWords(status?.lastSuccess, now);
  const since = success ? `Last success: ${success}.` : 'No check has succeeded yet.';
  if (live?.copying) return { state: 'copying', ok: true, text: 'Copying now', detail: `Copying home from your seedbox now. ${files}` };
  if (!status?.lastRun) {
    return { state: 'none', ok: false, text: 'Not confirmed', detail: 'No successful check yet. The first one can take a few minutes.' };
  }
  if (status.result !== 'ok') {
    return {
      state: 'failed', ok: false, text: 'Not working',
      detail: `The last check failed: ${status.lastError || 'no reason was given'}${/[.!?]$/.test(status.lastError) ? '' : '.'} ${since} ${files}`,
    };
  }
  const limit = Math.max(3 * (status.interval || 300), 1800) * 1000;
  if (!(now - Date.parse(status.lastRun) <= limit)) {
    return { state: 'stale', ok: false, text: 'Not confirmed', detail: `No check has finished lately. ${since} ${files}` };
  }
  return { state: 'ok', ok: true, text: 'Copying works', detail: `Last checked ${agoWords(status.lastRun, now)}. ${files}` };
}

module.exports = {
  SEEDBOX_PROVIDERS,
  getSeedboxProvider,
  validateSeedbox,
  cleanupLimits,
  parseQbtUrl,
  isPublicAddress,
  hostKeys,
  deriveHttpBase,
  hasSeparateHttpPassword,
  rememberedSignIn,
  generateSeedboxKey,
  parsePullStatus,
  describePull,
};

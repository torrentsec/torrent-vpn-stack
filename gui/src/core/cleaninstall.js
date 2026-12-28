'use strict';

// What a clean install replaces, worked out without changing anything. The
// Windows installer (build/installer.nsh) does the work by the same rules; a
// test keeps the two in step.
const childProcess = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { APP_NAME, APP_VERSION } = require('./config');
const { compareVersions } = require('./docker');

const PUBLISHER = 'torrentsec';
const UNINSTALLER = `Uninstall ${APP_NAME}.exe`;
const QUARANTINE_FOLDER = `Old ${APP_NAME} installers`;
// Any of these marks a folder as someone's setup or media.
const STACK_SIGNS = Object.freeze([
  '.stack-setup.json', '.env', 'compose.yaml', 'torrents\\movies', 'torrents\\tv', 'media\\movies', 'media\\tv',
]);
const UNINSTALL_KEYS = Object.freeze([
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
  'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
]);
const KEPT = 'Your setup folder, settings, .env file, downloads and media are not touched.';

const versionLabel = (version = APP_VERSION) => `${APP_NAME} ${version}`;

/** Version of a released Windows installer from its file name, or null. */
function installerVersion(name) {
  return /^Stack-Setup-(\d+(?:\.\d+)*)-(?:x64|arm64|ia32)(?: \(\d+\))?\.exe$/i.exec(name)?.[1] ?? null;
}

/** Read the output of `reg query <key> /s` into one object per key. */
function parseRegistry(text) {
  const entries = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (/^HKEY_/.test(line)) entries.push({ key: line.trim() });
    const value = /^\s+(\S.*?)\s{2,}REG_(?:EXPAND_)?SZ(?:\s{2,}(.*))?$/.exec(line);
    if (value && entries.length) entries.at(-1)[value[1]] = (value[2] ?? '').trim();
  }
  return entries;
}

/** A registry entry as an earlier copy of this app, or null if it is anything else. */
function readEntry(entry, pathImpl = path.win32) {
  const name = /^Stack Setup(?: (\d+(?:\.\d+)*))?$/i.exec(entry.DisplayName ?? '');
  const uninstaller = /^"([^"]+)"/.exec(entry.UninstallString ?? '')?.[1];
  if (!name || !uninstaller || (entry.Publisher && entry.Publisher !== PUBLISHER)) return null;
  if (pathImpl.basename(uninstaller).toLowerCase() !== UNINSTALLER.toLowerCase()) return null;
  return {
    version: name[1] ?? entry.DisplayVersion ?? null,
    scope: /^(?:HKEY_LOCAL_MACHINE|HKLM)\\/i.test(entry.key) ? 'everyone' : 'user',
    key: entry.key,
    uninstaller,
    folder: pathImpl.dirname(uninstaller),
  };
}

/** True when `child` is `parent` or below it. */
function within(parent, child, pathImpl) {
  const relative = pathImpl.relative(parent, child);
  return relative !== '..' && !relative.startsWith(`..${pathImpl.sep}`) && !pathImpl.isAbsolute(relative);
}

const dateFolder = (now) => [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

/** Where an old installer is moved to: a dated folder beside it, on the same drive. */
function quarantinePath(file, now = new Date(), pathImpl = path.win32) {
  return pathImpl.join(pathImpl.dirname(file), QUARANTINE_FOLDER, dateFolder(now), pathImpl.basename(file));
}

/**
 * Work out what a clean install of `version` replaces. Pure: touches nothing.
 * `protectedDirs` are the setup, settings, download and media folders. Anything
 * overlapping one goes in `left`, never in `remove` or `move`.
 */
function planCleanInstall({
  version = APP_VERSION, entries = [], installers = [], protectedDirs = [], now = new Date(), pathImpl = path.win32,
} = {}) {
  const guarded = protectedDirs.filter(Boolean);
  const plan = { version, label: versionLabel(version), remove: [], move: [], left: [], kept: [...guarded] };

  const copies = entries.map((entry) => readEntry(entry, pathImpl)).filter(Boolean);
  // One entry stays: the current version, for this user if there is a choice.
  const current = copies.find((c) => c.version === version && c.scope === 'user') ?? copies.find((c) => c.version === version);
  for (const copy of copies) {
    if (copy === current) continue;
    const item = { ...copy, label: copy.version ? versionLabel(copy.version) : APP_NAME };
    const risky = guarded.some((dir) => within(dir, copy.folder, pathImpl) || within(copy.folder, dir, pathImpl));
    (risky ? plan.left : plan.remove).push(item);
  }

  for (const file of installers) {
    const found = installerVersion(pathImpl.basename(file));
    if (!found || compareVersions(found, version) >= 0) continue;
    const item = { label: pathImpl.basename(file), version: found, from: file };
    if (guarded.some((dir) => within(dir, file, pathImpl))) plan.left.push(item);
    else plan.move.push({ ...item, to: quarantinePath(file, now, pathImpl) });
  }
  return plan;
}

/** The plan in plain words, one line for each thing. */
function describePlan({ label, remove, move, left }) {
  return [
    ...remove.map((r) => `Remove ${r.label}${r.scope === 'everyone' ? ', installed for everyone. Windows asks for permission first' : ''}. Only the app is removed.`),
    ...move.map((m) => `Move ${m.from} to ${m.to}. It is not deleted.`),
    ...left.map((l) => `Leave ${l.label} alone, because it shares a folder with your files.`),
    ...(remove.length || move.length || left.length ? [] : [`Nothing to clean up. ${label} is the only copy found.`]),
  ];
}

function queryRegistry(key, env = process.env) {
  const program = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe');
  return new Promise((resolve) => {
    childProcess.execFile(program, ['query', key, '/s'], {
      windowsHide: true, timeout: 15_000, maxBuffer: 32e6,
    }, (error, stdout) => resolve(error ? '' : stdout)); // a missing key is an error too
  });
}

/** Look for earlier copies and old installers. Reads only. Windows only. */
async function findCleanInstall({
  platform = process.platform, folders = [], protectedDirs = [], version = APP_VERSION, now = new Date(),
  query = queryRegistry, fsImpl = fs, pathImpl = path.win32,
} = {}) {
  if (platform !== 'win32') return { supported: false, ...planCleanInstall({ version, protectedDirs, now, pathImpl }) };
  const entries = (await Promise.all(UNINSTALL_KEYS.map((key) => query(key)))).flatMap(parseRegistry);
  const installers = [];
  for (const folder of new Set(folders)) {
    // Someone's setup or media folder is not searched at all.
    if (STACK_SIGNS.some((sign) => fsImpl.existsSync(pathImpl.join(folder, ...sign.split('\\'))))) continue;
    let names = [];
    try {
      names = fsImpl.readdirSync(folder, { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
    } catch {
      // Missing or not readable: nothing to list.
    }
    installers.push(...names.filter(installerVersion).map((name) => pathImpl.join(folder, name)));
  }
  return { supported: true, ...planCleanInstall({ version, entries, installers, protectedDirs, now, pathImpl }) };
}

module.exports = {
  KEPT,
  PUBLISHER,
  QUARANTINE_FOLDER,
  STACK_SIGNS,
  UNINSTALLER,
  describePlan,
  findCleanInstall,
  installerVersion,
  parseRegistry,
  planCleanInstall,
  quarantinePath,
  versionLabel,
};

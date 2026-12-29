'use strict';
const fs = require('node:fs');
const path = require('node:path');

/**
 * Host folders mounted into containers in compose override text, as
 * {source, target} pairs. Named volumes are skipped: only sources that
 * look like host paths (relative, ~, a Windows drive, or a ${VAR}) count,
 * because those are the ones this app can look inside. Library mounts
 * (for example D:/Movies:/movies) matter as much as staging mounts: they
 * are where an import copy lands, so Downloads can watch it grow.
 */
function parseOverrideVolumeMounts(text, env = {}) {
  const mounts = [];
  let source = null;
  const hostPath = (s) => /^(?:[.~/\\]|[A-Za-z]:[\\/]|\$\{?[A-Za-z_])/.test(s);
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim().replace(/^-\s*/, '');
    const long = line.match(/^(source|src):\s*['"]?(.+?)['"]?$/);
    if (long) { source = long[2]; continue; }
    const target = line.match(/^(target|dst|destination):\s*['"]?(\/[^'"]*)['"]?$/);
    if (target && source) {
      if (hostPath(source)) mounts.push({ source, target: target[2] });
      source = null; continue;
    }
    const short = line.match(/^['"]?(.+?):(\/[^:'"]*)(?::[a-z,]+)?['"]?$/i);
    if (short && hostPath(short[1])) mounts.push({ source: short[1], target: short[2] });
  }
  return mounts.map(({ source: s, target }) => ({
    source: s.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}|\$([A-Za-z_]\w*)/g,
      (m, a, fallback, b) => env[a || b] || fallback || m),
    target,
  }));
}

/** Host folders mounted at /data/torrents[/...] in compose override text. */
function parseOverrideMounts(text, env = {}) {
  return parseOverrideVolumeMounts(text, env)
    .filter(({ target }) => target === '/data/torrents' || target.startsWith('/data/torrents/'));
}

const resolveSource = (dir, source) => (/^[A-Za-z]:[\\/]/.test(source) && path.sep === '/'
  ? source.replace(/\\/g, '/') // keep Windows path recognisable in tests/logs
  : path.resolve(dir, source));

function overrideStagingDirs(dir, env = {}, fsImpl = fs) {
  const dirs = [];
  for (const file of ['compose.override.yaml', 'compose.override.yml']) {
    let text;
    try { text = fsImpl.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
    for (const { source } of parseOverrideMounts(text, env)) {
      const resolved = resolveSource(dir, source);
      if (!dirs.includes(resolved)) dirs.push(resolved);
    }
  }
  return dirs;
}

/** Every host-path mount in the compose override, sources resolved. */
function overrideMounts(dir, env = {}, fsImpl = fs) {
  const mounts = [];
  for (const file of ['compose.override.yaml', 'compose.override.yml']) {
    let text;
    try { text = fsImpl.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
    for (const mount of parseOverrideVolumeMounts(text, env)) {
      const resolved = { source: resolveSource(dir, mount.source), target: mount.target };
      if (!mounts.some((m) => m.source === resolved.source && m.target === resolved.target)) {
        mounts.push(resolved);
      }
    }
  }
  return mounts;
}

module.exports = { parseOverrideMounts, parseOverrideVolumeMounts, overrideStagingDirs, overrideMounts };

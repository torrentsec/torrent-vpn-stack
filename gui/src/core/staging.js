'use strict';
const fs = require('node:fs');
const path = require('node:path');

/** Host folders mounted at /data/torrents[/...] in compose override text. */
function parseOverrideMounts(text, env = {}) {
  const mounts = [];
  let source = null;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim().replace(/^-\s*/, '');
    const long = line.match(/^(source|src):\s*['"]?(.+?)['"]?$/);
    if (long) { source = long[2]; continue; }
    const target = line.match(/^(target|dst|destination):\s*['"]?(\/data\/torrents(?:\/[^'"]*)?)['"]?$/);
    if (target && source) { mounts.push({ source, target: target[2] }); source = null; continue; }
    const short = line.match(/^['"]?(.+?):(\/data\/torrents(?:\/[^:'"]*)?)(?::[a-z,]+)?['"]?$/i);
    if (short && /^(?:[.~/\\]|[A-Za-z]:[\\/]|\$\{?[A-Za-z_])/.test(short[1])) {
      mounts.push({ source: short[1], target: short[2] });
    }
  }
  return mounts.map(({ source: s, target }) => ({
    source: s.replace(/\$\{([A-Za-z_]\w*)(?::-([^}]*))?\}|\$([A-Za-z_]\w*)/g,
      (m, a, fallback, b) => env[a || b] || fallback || m),
    target,
  }));
}

function overrideStagingDirs(dir, env = {}, fsImpl = fs) {
  const dirs = [];
  for (const file of ['compose.override.yaml', 'compose.override.yml']) {
    let text;
    try { text = fsImpl.readFileSync(path.join(dir, file), 'utf8'); } catch { continue; }
    for (const { source } of parseOverrideMounts(text, env)) {
      const resolved = /^[A-Za-z]:[\\/]/.test(source) && path.sep === '/'
        ? source.replace(/\\/g, '/') // keep Windows path recognisable in tests/logs
        : path.resolve(dir, source);
      if (!dirs.includes(resolved)) dirs.push(resolved);
    }
  }
  return dirs;
}

module.exports = { parseOverrideMounts, overrideStagingDirs };

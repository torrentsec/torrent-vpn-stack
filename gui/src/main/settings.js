'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getProvider } = require('../core/providers');

const pick = (value) => ({
  installDir: typeof value?.installDir === 'string' && path.isAbsolute(value.installDir) ? value.installDir : null,
  demo: value?.demo === true,
  provider: getProvider(value?.provider)?.id ?? null,
});

/**
 * Remembers where the install is, which VPN provider was chosen last and
 * whether demo mode is on. Never secrets.
 * Without a file (forced demo mode) nothing is read from or written to disk.
 */
function createSettings(file = null) {
  let current = pick(null);
  if (file) {
    try {
      current = pick(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch {
      // Missing or damaged: start fresh. The install itself is not affected.
    }
  }
  return {
    get: () => ({ ...current }),
    update(changes) {
      const next = pick({ ...current, ...changes });
      if (file) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`);
        fs.renameSync(`${file}.tmp`, file);
      }
      current = next;
    },
  };
}

module.exports = { createSettings };

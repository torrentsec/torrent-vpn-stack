'use strict';

// Checks Docker Compose reads back exactly what the app writes to .env.
// Needs Docker Compose, so it is not part of `npm test`; validate.yml runs it.

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { SECRET_KEYS, serializeEnv } = require('../src/core/env');

const AWKWARD_VALUES = Object.freeze([
  'pa$word', 'pa#word', 'pa #word', '#start', '$start', 'end$', 'pa$word#x', 'a$$b', '$$',
  'a${HOME}b', '${', "it's", "'", 'say "hi"', ' leading', 'trailing ', 'two words',
  'a\\b', 'a\\$b', 'end\\', "a\\'b", 'a=b', '=start',
]);

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compose-env-'));
  try {
    fs.writeFileSync(path.join(dir, 'compose.yaml'), [
      'services:', '  check:', '    image: scratch', '    environment:', '      PROBE: "$$"',
      ...SECRET_KEYS.map((key) => `      ${key}: \${${key}}`), '',
    ].join('\n'));
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !SECRET_KEYS.includes(key) && !key.startsWith('COMPOSE_')));
    const read = () => {
      const output = execFileSync('docker', ['compose', '-p', 'envcheck', 'config', '--format', 'json'],
        { cwd: dir, env, encoding: 'utf8' });
      const { PROBE, ...values } = JSON.parse(output).services.check.environment;
      // `config` prints "$" as "$$" so its output is itself a valid file.
      if (PROBE !== '$$') return values;
      return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.split('$$').join('$')]));
    };
    const check = (value, existing) => {
      const expected = Object.fromEntries(SECRET_KEYS.map((key) => [key, value]));
      fs.writeFileSync(path.join(dir, '.env'), serializeEnv(expected, existing));
      assert.deepEqual(read(), expected, `Compose misread ${JSON.stringify(value)}`);
    };
    for (const value of AWKWARD_VALUES) check(value);
    check('pa$word#x', SECRET_KEYS.map((key) => `${key}=pa$word#x\n`).join(''));
    console.log(`Compose read all ${AWKWARD_VALUES.length} values exactly, for ${SECRET_KEYS.length} secrets`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (require.main === module) main();

module.exports = { AWKWARD_VALUES };

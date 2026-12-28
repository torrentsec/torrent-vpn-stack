'use strict';

/*
 * Save pictures of the demo screens: welcome, mode, providers,
 * seedbox-providers, seedbox, services, the Home/Downloads/Apps/Connection/Settings/Activity/Help pages and done.
 *
 *   node scripts/screenshot.js [folder]        (default: gui/out/screenshots)
 *
 * Needs `npm install` first, or ELECTRON_PATH pointing at an Electron program.
 * Arguments after `--` go to Electron. On a Linux machine without a display:
 *
 *   xvfb-run -a node scripts/screenshot.js out -- --disable-gpu
 *
 * In a container running as root, also add --no-sandbox. Use it only there.
 */

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const args = process.argv.slice(2);
const split = args.indexOf('--');
const own = split === -1 ? args : args.slice(0, split);
const extra = split === -1 ? [] : args.slice(split + 1);
const root = path.resolve(__dirname, '..');
const target = path.resolve(own[0] ?? path.join(root, 'out/screenshots'));

let electron = process.env.ELECTRON_PATH;
if (!electron) {
  try {
    electron = require('electron'); // outside Electron this is the program's path
  } catch {
    console.error('Electron was not found. Run `npm install` in gui/, or set ELECTRON_PATH.');
    process.exit(1);
  }
}

// A throwaway profile keeps this away from a real copy's settings.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-setup-screens-'));
const result = spawnSync(electron, [
  ...extra, '--force-device-scale-factor=1', `--user-data-dir=${profile}`, root, `--screenshot=${target}`,
], { stdio: 'inherit', timeout: 120_000 });
fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);

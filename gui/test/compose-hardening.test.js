'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const serviceFiles = fs.readdirSync(path.join(root, 'services'))
  .filter((f) => f.endsWith('.yaml') && f !== '_base.yaml');

test('every image is pinned by digest', () => {
  for (const f of serviceFiles) {
    const images = [...read(`services/${f}`).matchAll(/^\s+image:\s+(\S+)/gm)].map((m) => m[1]);
    assert.ok(images.length >= 1, f);
    for (const image of images) assert.match(image, /@sha256:[0-9a-f]{64}$/, `${f}: ${image}`);
  }
});

test('base template hardens every container', () => {
  const base = read('services/_base.yaml');
  for (const needle of ['no-new-privileges:true', 'cap_drop: [ALL]', 'stop_grace_period: 60s', 'memory: 2G', 'pids: 512']) {
    assert.ok(base.includes(needle), needle);
  }
  // LinuxServer images need these back to drop from root to PUID/PGID.
  assert.ok(base.includes('cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, SETGID, SETUID]'));
});

test('lightweight services carry tighter memory/PID limits than the base', () => {
  const limits = {
    bazarr: ['memory: 1G', 'pids: 512'],
    prowlarr: ['memory: 1G', 'pids: 512'],
    flaresolverr: ['memory: 1536M', 'pids: 1024'],
    byparr: ['memory: 1536M', 'pids: 1024', 'shm_size: 1g'],
    watchtower: ['memory: 256M', 'pids: 256'],
    recyclarr: ['memory: 256M', 'pids: 256'],
    autoheal: ['memory: 256M', 'pids: 256'],
  };
  for (const [service, needles] of Object.entries(limits)) {
    const yaml = read(`services/${service}.yaml`);
    for (const needle of needles) assert.ok(yaml.includes(needle), `${service}: ${needle}`);
  }
});

test('previously unchecked services have healthchecks', () => {
  for (const f of ['bazarr', 'flaresolverr', 'byparr', 'recyclarr', 'seedbox-pull']) {
    assert.ok(read(`services/${f}.yaml`).includes('healthcheck:'), f);
  }
});

test('watchtower only reports updates, never recreates unattended', () => {
  const watchtower = read('services/watchtower.yaml');
  assert.ok(watchtower.includes('WATCHTOWER_MONITOR_ONLY: "true"'));
  assert.ok(!watchtower.includes('WATCHTOWER_CLEANUP'));
});

test('byparr is in the all profile and flaresolverr is opt-in only', () => {
  assert.match(read('services/byparr.yaml'), /^    profiles: \[byparr, all\]\r?$/m);
  assert.match(read('services/flaresolverr.yaml'), /^    profiles: \[flaresolverr\]\r?$/m);
});

test('both compose files include both search helpers', () => {
  for (const f of ['compose.yaml', 'compose.seedbox.yaml']) {
    for (const service of ['byparr', 'flaresolverr']) {
      assert.ok(read(f).includes(`path: services/${service}.yaml`), `${f}: ${service}`);
    }
  }
});

test('flaresolverr config is a named volume', () => {
  const flaresolverr = read('services/flaresolverr.yaml');
  assert.ok(flaresolverr.includes('- flaresolverr-config:/config'));
  assert.match(flaresolverr, /^volumes:\r?\n  flaresolverr-config:/m);
});

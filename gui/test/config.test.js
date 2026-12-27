'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('../src/core/config');
const pkg = require('../package.json');
const { REPO_ROOT, SEEDBOX_SERVICE } = require('./helpers');

test('package.json mirrors the product name', () => {
  assert.equal(pkg.productName, config.APP_NAME);
  assert.equal(pkg.build.productName, config.APP_NAME);
  assert.equal(pkg.version, config.APP_VERSION);
});

test('catalogue matches the compose files', () => {
  const files = fs.readdirSync(path.join(REPO_ROOT, 'services')).filter((f) => !['_base.yaml', SEEDBOX_SERVICE].includes(f));
  assert.deepEqual(files.map((f) => path.basename(f, '.yaml')).sort(), config.SERVICES.map((s) => s.id).sort());
  for (const service of config.SERVICES) {
    const yaml = fs.readFileSync(path.join(REPO_ROOT, 'services', `${service.id}.yaml`), 'utf8');
    assert.equal(/profiles: \[(\w+)/.exec(yaml)?.[1] ?? null, service.profile, service.id);
    if (service.optional) assert.equal(/:(\d+):\d+$/m.exec(yaml)?.[1] ?? null, service.port && String(service.port), service.id);
    assert.ok(service.plainName && service.outcome.endsWith('.'));
  }
});

test('core services are always on and only watchtower warns about Docker access', () => {
  assert.deepEqual(config.ALWAYS_ON, ['qbittorrent', 'gluetun']);
  assert.deepEqual(config.SERVICES.filter((s) => s.dockerSocketWarning).map((s) => s.id), ['watchtower']);
});

test('presets', () => {
  assert.deepEqual(config.getPreset('just-downloads'), []);
  assert.deepEqual(config.getPreset('tv-and-films'), ['prowlarr', 'flaresolverr', 'sonarr', 'radarr', 'bazarr', 'jellyfin']);
  const everything = config.getPreset('everything');
  assert.ok(!everything.includes('watchtower'));
  assert.equal(everything.length, config.OPTIONAL.length - 1);
  assert.throws(() => config.getPreset('constructor'));
});

test('selection and profile helpers', () => {
  assert.deepEqual(config.normaliseSelection(['radarr', 'sonarr', 'radarr']), ['sonarr', 'radarr']);
  assert.throws(() => config.normaliseSelection(['nope']), /Unknown service/);
  assert.deepEqual(config.parseProfiles('radarr, custom'), ['radarr']);
  assert.ok(!config.parseProfiles('all').includes('watchtower'));
  assert.ok(config.parseProfiles('all,watchtower').includes('watchtower'));
});

test('service addresses', () => {
  assert.equal(config.serviceUrl('sonarr'), 'http://127.0.0.1:8989');
  assert.equal(config.serviceUrl('qbittorrent', { qbtPort: 9090 }), 'http://127.0.0.1:9090');
  for (const id of ['gluetun', 'flaresolverr', 'watchtower']) assert.equal(config.serviceUrl(id), null);
});

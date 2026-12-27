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
  const files = fs.readdirSync(path.join(REPO_ROOT, 'services')).filter((f) => f !== '_base.yaml');
  assert.deepEqual(files.map((f) => path.basename(f, '.yaml')).sort(), config.SERVICES.map((s) => s.id).sort());
  for (const service of config.SERVICES) {
    const yaml = fs.readFileSync(path.join(REPO_ROOT, 'services', `${service.id}.yaml`), 'utf8');
    assert.equal(/profiles: \[(\w+)/.exec(yaml)?.[1] ?? null, service.profile, service.id);
    if (service.optional) assert.equal(/:(\d+):\d+$/m.exec(yaml)?.[1] ?? null, service.port && String(service.port), service.id);
    assert.ok(service.plainName && service.outcome.endsWith('.'));
  }
});

test('core services are always on and only socket apps warn about Docker access', () => {
  assert.deepEqual(config.ALWAYS_ON, ['qbittorrent', 'gluetun']);
  assert.deepEqual(config.SERVICES.filter((s) => s.dockerSocketWarning).map((s) => s.id), ['autoheal', 'watchtower']);
});

test('presets', () => {
  assert.deepEqual(config.getPreset('just-downloads'), []);
  assert.deepEqual(config.getPreset('tv-and-films'), ['prowlarr', 'flaresolverr', 'sonarr', 'radarr', 'bazarr', 'jellyfin']);
  const everything = config.getPreset('everything');
  assert.ok(!everything.includes('watchtower'));
  assert.deepEqual(config.OPTIONAL.filter((id) => !everything.includes(id)), ['plex', 'sabnzbd', 'recyclarr', 'autoheal', 'watchtower']);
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
  assert.equal(config.serviceUrl('plex'), 'http://127.0.0.1:32400/web');
  for (const id of ['gluetun', 'flaresolverr', 'watchtower']) assert.equal(config.serviceUrl(id), null);
});

test('Plex and Jellyfin are described even-handedly and can be combined freely', () => {
  const [jellyfin, plex] = ['jellyfin', 'plex'].map(config.getService);
  assert.equal(plex.port, 32400);
  assert.equal(plex.outcome, jellyfin.outcome);
  assert.notEqual(plex.plainName, jellyfin.plainName);
  assert.match(jellyfin.tradeoff, /open source.*no account.*less polished/);
  assert.match(plex.tradeoff, /Polished.*account.*not open source.*cost money/);
  for (const ids of [[], ['jellyfin'], ['plex'], ['jellyfin', 'plex']]) {
    assert.deepEqual(config.normaliseSelection(ids), ids);
    assert.deepEqual(config.parseProfiles(ids.join(',')), ids);
  }
});

test('"all" means the same in the app and the compose files, and leaves out Plex', () => {
  const inAll = config.OPTIONAL.filter((id) => /profiles: \[.*\ball\b.*\]/.test(fs.readFileSync(path.join(REPO_ROOT, 'services', `${id}.yaml`), 'utf8')));
  assert.deepEqual(config.parseProfiles('all'), inAll);
  assert.ok(inAll.includes('jellyfin') && !inAll.includes('plex'));
  assert.ok(config.parseProfiles('all,plex').includes('plex'));
});

test('both compose files offer every optional service', () => {
  for (const file of ['compose.yaml', 'compose.seedbox.yaml']) {
    const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
    for (const id of config.OPTIONAL) assert.ok(text.includes(`path: services/${id}.yaml`), `${file}: ${id}`);
  }
});

test('Plex starts without special hardware and cannot change the library', () => {
  const yaml = fs.readFileSync(path.join(REPO_ROOT, 'services/plex.yaml'), 'utf8').replace(/^\s*#.*$/gm, '');
  assert.doesNotMatch(yaml, /devices|\/dev\/dri/);
  assert.match(yaml, /\/media:\/data\/media:ro$/m);
  assert.match(yaml, /BIND_ADDRESS:-127\.0\.0\.1\}:32400:32400$/m);
});

test('SABnzbd, Recyclarr and Autoheal are opt-in with plain warnings', () => {
  const everything = config.getPreset('everything');
  for (const id of ['sabnzbd', 'recyclarr', 'autoheal']) assert.ok(!everything.includes(id), id);
  assert.equal(config.getService('sabnzbd').port, 8085);
  assert.match(config.getService('sabnzbd').tradeoff, /paid Usenet provider/);
  assert.match(config.getService('sabnzbd').tradeoff, /does not use the VPN/);
  assert.match(config.getService('recyclarr').tradeoff, /Overwrites/);
  assert.equal(config.getService('autoheal').dockerSocketWarning, true);
  const sab = fs.readFileSync(path.join(REPO_ROOT, 'services/sabnzbd.yaml'), 'utf8');
  assert.match(sab, /BIND_ADDRESS:-127\.0\.0\.1\}:8085:8080$/m);
  assert.doesNotMatch(sab, /network_mode/); // Usenet does not go through the VPN
  const autoheal = fs.readFileSync(path.join(REPO_ROOT, 'services/autoheal.yaml'), 'utf8');
  assert.match(autoheal, /root-equivalent/);
  const base = fs.readFileSync(path.join(REPO_ROOT, 'services/_base.yaml'), 'utf8');
  assert.match(base, /autoheal: "true"/);
});

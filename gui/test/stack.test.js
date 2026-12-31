'use strict';

// Tests that read the compose files and workflows as YAML, the way Compose and
// GitHub do. js-yaml is only there after `npm install`; CI always has it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { ALL_PROFILE_MEMORY_GB, REPO_ROOT } = require('./helpers');
const pins = require('../scripts/image-pins');
const { PORT_SYNC_MOD } = require('../src/core/providers');

let yaml = null;
try { yaml = require('js-yaml'); } catch { if (process.env.CI) throw new Error('js-yaml is missing: run npm ci'); }
const options = { skip: yaml ? false : 'run npm install first' };

const read = (...parts) => fs.readFileSync(path.join(REPO_ROOT, ...parts), 'utf8');
const load = (...parts) => yaml.load(read(...parts));

/** Services with what they `extends` filled in; enough for the fields tested here. */
function services(entry) {
  const base = load('services/_base.yaml').services;
  const all = {};
  for (const { path: file } of load(entry).include) {
    for (const [name, own] of Object.entries(load(file).services)) {
      let merged = own;
      for (let parent = own.extends?.service; parent;) {
        const from = base[parent.replace(/\$\{.*\}/, '')];
        const limits = { ...from.deploy?.resources.limits, ...merged.deploy?.resources.limits };
        merged = { ...from, ...merged, deploy: { resources: { limits } } };
        parent = from.extends;
      }
      all[name] = merged;
    }
  }
  return all;
}

const ENTRIES = ['compose.yaml', 'compose.seedbox.yaml'];

function networksOf(all, name) {
  const service = all[name];
  if (service.network_mode?.startsWith('service:')) return networksOf(all, service.network_mode.slice('service:'.length));
  if (service.network_mode === 'none') return [];
  return service.networks ?? ['default'];
}

const canReach = (all, from, to) => networksOf(all, from).some((n) => networksOf(all, to).includes(n));

test('helpers, players and requests cannot reach what they have no business with', options, () => {
  for (const entry of ENTRIES) {
    const all = services(entry);
    const known = Object.keys(load(entry).networks);
    for (const name of Object.keys(all)) {
      for (const n of networksOf(all, name)) assert.ok(n === 'default' || known.includes(n), `${name}: ${n} is defined in ${entry}`);
    }
    const guarded = ['gluetun', 'qbittorrent', 'sonarr', 'radarr', 'lidarr', 'prowlarr', 'bazarr', 'sabnzbd', 'media-gateway'].filter((n) => all[n]);
    const allowed = {
      byparr: ['prowlarr'], flaresolverr: ['prowlarr'], seerr: ['sonarr', 'radarr'], jellyfin: [], plex: [], autoheal: [], watchtower: [],
    };
    for (const [from, reachable] of Object.entries(allowed)) {
      assert.deepEqual(guarded.filter((to) => canReach(all, from, to)), reachable, `${entry}: ${from}`);
    }
  }
});

test('apps that work together still share a network', options, () => {
  const pairs = [
    ['sonarr', 'gluetun'], ['radarr', 'gluetun'], ['lidarr', 'gluetun'], ['prowlarr', 'gluetun'],
    ['sonarr', 'sabnzbd'], ['radarr', 'sabnzbd'], ['lidarr', 'sabnzbd'],
    ['prowlarr', 'sonarr'], ['prowlarr', 'radarr'], ['prowlarr', 'lidarr'], ['prowlarr', 'byparr'], ['prowlarr', 'flaresolverr'],
    ['bazarr', 'sonarr'], ['bazarr', 'radarr'], ['recyclarr', 'sonarr'], ['recyclarr', 'radarr'],
    ['seerr', 'sonarr'], ['seerr', 'radarr'], ['seerr', 'jellyfin'], ['seerr', 'plex'],
    ...['radarr', 'sonarr', 'prowlarr', 'bazarr'].map((app) => ['media-gateway', app]),
  ];
  for (const entry of ENTRIES) {
    const all = services(entry);
    for (const [a, b] of pairs) if (all[a] && all[b]) assert.ok(canReach(all, a, b), `${entry}: ${a} and ${b}`);
  }
});

test('pages are published on this computer unless asked otherwise', options, () => {
  for (const entry of ENTRIES) {
    for (const [name, { ports = [] }] of Object.entries(services(entry))) {
      for (const port of ports) assert.match(port, /^(?:\$\{BIND_ADDRESS:-127\.0\.0\.1\}|127\.0\.0\.1):/, name);
    }
  }
  assert.ok(!JSON.stringify(services('compose.yaml').gluetun.ports).includes('8000'), 'the control server is not published');
});

test('Gluetun: kill switch, DNS and IPv6 do not depend on image defaults', options, () => {
  const { environment: env, networks } = services('compose.yaml').gluetun;
  assert.deepEqual(networks, ['downloads'], 'one network, so one way out for the firewall to guard');
  for (const entry of ENTRIES) assert.equal(load(entry).networks.downloads.enable_ipv6, false);
  const pinned = {
    FIREWALL_ENABLED_DISABLING_IT_SHOOTS_YOU_IN_YOUR_FOOT: 'on', FIREWALL_OUTBOUND_SUBNETS: '', FIREWALL_INPUT_PORTS: '',
    DNS_SERVER: 'on', DNS_ADDRESS: '127.0.0.1', DNS_KEEP_NAMESERVER: 'off', DNS_UPSTREAM_RESOLVER_TYPE: 'DoT', DNS_UPSTREAM_IPV6: 'off',
    HTTPPROXY: 'off', SHADOWSOCKS: 'off',
  };
  for (const [key, value] of Object.entries(pinned)) assert.equal(env[key], value, key);
});

test('every service has a healthcheck, its own or the one in its image', options, () => {
  // Read from the pinned images: these have a HEALTHCHECK of their own.
  const inImage = ['gluetun', 'autoheal', 'watchtower'];
  for (const entry of ENTRIES) {
    for (const [name, service] of Object.entries(services(entry))) assert.equal(Boolean(service.healthcheck), !inImage.includes(name), name);
  }
  const all = services('compose.yaml');
  const check = all.qbittorrent.healthcheck.test.join(' ');
  assert.match(check, /\$\$WEBUI_PORT/);
  assert.match(check, /127\.0\.0\.1\/8000/, 'fails in a network Gluetun has left');
  assert.deepEqual(all.qbittorrent.depends_on, { gluetun: { condition: 'service_healthy', restart: true } });
  assert.match(all['media-gateway'].healthcheck.test.join(' '), /\/healthz$/);
});

test('limits work on any computer, and the documented total is right', options, () => {
  const gb = (text) => Number.parseFloat(text) / (text.endsWith('M') ? 1024 : 1);
  const all = services('compose.yaml');
  let total = 0;
  for (const [name, service] of Object.entries(all)) {
    const { limits } = service.deploy.resources;
    assert.ok(limits.memory && limits.pids, name);
    // Docker refuses to start a container that may use more processors than there are.
    assert.equal(limits.cpus ?? service.cpus, undefined, name);
    if (!service.profiles || service.profiles.includes('all')) total += gb(limits.memory);
  }
  assert.equal(total, ALL_PROFILE_MEMORY_GB);
  assert.ok(read('README.md').includes(`${total} GB`), 'the README gives this total');
  for (const name of ['media-gateway', 'autoheal']) assert.equal(all[name].read_only, true, name);
  assert.equal(services('compose.seedbox.yaml')['seedbox-pull'].read_only, true);
});

test('only what needs the library can write to it', options, () => {
  const all = services('compose.yaml');
  const prefix = '${DATA_DIR:-./data}';
  const mounts = (name) => all[name].volumes.filter((v) => typeof v === 'string' && v.startsWith(prefix)).map((v) => v.slice(prefix.length));
  for (const name of ['sonarr', 'radarr', 'lidarr']) assert.deepEqual(mounts(name), [':/data'], `${name}: one mount, or imports are copies`);
  for (const name of ['qbittorrent', 'sabnzbd']) assert.deepEqual(mounts(name), ['/torrents:/data/torrents'], name);
  for (const name of ['jellyfin', 'plex']) assert.deepEqual(mounts(name), ['/media:/data/media:ro'], name);
  for (const name of ['seerr', 'prowlarr', 'byparr', 'flaresolverr']) {
    assert.deepEqual((all[name].volumes ?? []).filter((v) => v.includes('DATA_DIR')), [], name);
  }
});

test('the port-sync add-on is pinned by digest, the same everywhere', () => {
  assert.match(PORT_SYNC_MOD, /^ghcr\.io\/t-anc\/[\w-]+:main@sha256:[0-9a-f]{64}$/);
  let found = 0;
  for (const file of fs.readdirSync(path.join(REPO_ROOT, 'services'))) {
    for (const [, value] of read('services', file).matchAll(/^\s+DOCKER_MODS:\s*(\S+)/gm)) {
      found += 1;
      assert.equal(value, `\${PORT_SYNC_MOD-${PORT_SYNC_MOD}}`, file);
    }
  }
  assert.equal(found, 1);
  assert.ok(read('.env.example').split('\n').includes(`PORT_SYNC_MOD=${PORT_SYNC_MOD}`));
});

test('the image list for Dependabot matches what is used', () => {
  assert.equal(read(pins.LIST), pins.listText());
  assert.deepEqual(pins.outdated(), []);
});

const WORKFLOWS = ['release.yml', 'gui.yml', 'validate.yml'];

test('workflow actions are pinned by commit', () => {
  for (const file of WORKFLOWS) {
    const used = [...read('.github/workflows', file).matchAll(/uses:\s*(.+)$/gm)].map((m) => m[1]);
    assert.ok(used.length, file);
    for (const action of used) assert.match(action, /^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/, file);
  }
});

test('workflows get no more access than they need', options, () => {
  const publish = { contents: 'write', 'id-token': 'write', attestations: 'write' };
  for (const file of WORKFLOWS) {
    const { permissions, jobs } = load('.github/workflows', file);
    assert.deepEqual(permissions, { contents: 'read' }, file);
    for (const [name, job] of Object.entries(jobs)) {
      assert.deepEqual(job.permissions, name === 'publish' ? publish : undefined, `${file} ${name}`);
      for (const step of job.steps) {
        if (step.uses?.startsWith('actions/checkout@')) assert.equal(step.with['persist-credentials'], false);
        if (/\bnpm (?:ci|install)\b/.test(step.run ?? '')) assert.match(step.run, /npm ci --ignore-scripts/, `${file} ${name}`);
        if (step.uses?.startsWith('actions/cache@')) assert.equal(step.with['restore-keys'], undefined);
      }
    }
  }
});

test('a release appears only when every installer is built', options, () => {
  const { jobs } = load('.github/workflows/release.yml');
  assert.deepEqual([...jobs.publish.needs].sort(), Object.keys(jobs).filter((n) => n !== 'publish').sort());
  assert.ok(!jobs.publish.if.includes('always()'));
  const steps = jobs.publish.steps.map((s) => s.run ?? s.uses).join('\n');
  assert.ok(steps.includes('attest-build-provenance'));
  assert.ok(steps.indexOf('attest-build-provenance') < steps.indexOf('--draft --verify-tag'));
  assert.ok(steps.indexOf('--draft --verify-tag') < steps.indexOf('--draft=false'));
  assert.doesNotMatch(read('.github/workflows/release.yml'), /--clobber|gh release upload/);
  assert.doesNotMatch(steps, /\bnpm\b|\bnode /, 'the job that can publish runs no package code');
});

test('changes to anything the app ships run its tests, and Dependabot covers it all', options, () => {
  const { on } = load('.github/workflows/gui.yml');
  for (const event of ['push', 'pull_request']) {
    for (const p of ['gui/**', 'services/**', 'scripts/**', 'media-gateway/**', 'config-templates/**']) assert.ok(on[event].paths.includes(p), `${event} ${p}`);
  }
  assert.deepEqual(load('.github/dependabot.yml').updates.map((u) => [u['package-ecosystem'], u.directory]), [
    ['github-actions', '/'], ['npm', '/gui'], ['docker-compose', '/.github/images'],
  ]);
});

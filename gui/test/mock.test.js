'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DEMO_BANNER, DEMO_OTHER_PROVIDER, createMockBackend } = require('../src/core/mock');
const { createDockerClient, parseComposePs } = require('../src/core/docker');
const { findForwardedPort } = require('../src/core/install');

test('every demo result is labelled', async () => {
  assert.equal(DEMO_BANNER, 'Demo — nothing is installed');
  const mock = createMockBackend();
  assert.equal(mock.isDemo, true);
  const results = {
    check: await mock.checkDocker(),
    compose: await mock.compose('/x', ['up', '-d']),
    ps: await mock.ps(),
    logs: await mock.logs(),
    health: await mock.health(),
    install: await mock.install({ services: ['lidarr'] }),
    verify: await mock.verify(),
  };
  for (const [name, result] of Object.entries(results)) {
    assert.equal(result.isDemo, true, name);
    assert.equal(result.banner, DEMO_BANNER, name);
  }
  assert.ok(results.ps.entries.every((e) => e.isDemo));
  assert.ok(results.install.steps.every((s) => s.isDemo && s.label.startsWith('Demo')));
  assert.ok(results.verify.checks.every((c) => c.isDemo && c.label.startsWith('Demo')));
  assert.ok(results.logs.lines.every((l) => l.startsWith('[demo]')));
  assert.match(results.health.headline, /^Demo/);
});

test('demo results have the same fields as real ones', async () => {
  const mock = createMockBackend({ services: ['sonarr'] });
  const real = await createDockerClient({ execFileImpl: (f, a, o, cb) => cb(new Error('x')) }).checkDocker();
  const { isDemo, banner, ...shape } = await mock.checkDocker();
  assert.ok(isDemo && banner);
  assert.deepEqual(Object.keys(shape).sort(), Object.keys(real).sort());
  const ps = await mock.compose('/x', ['ps']);
  assert.deepEqual(parseComposePs(ps.stdout).map((e) => e.service), ['qbittorrent', 'gluetun', 'sonarr']);
  assert.equal(findForwardedPort((await mock.logs()).lines.join('\n')), 54321);
});

test('the demo can show a provider without port forwarding', async () => {
  const mock = createMockBackend(DEMO_OTHER_PROVIDER);
  const result = await mock.verify();
  assert.equal(result.verdict, 'running-no-port-forwarding');
  assert.equal(result.provider, 'mullvad');
  assert.match(result.headline, /^Demo: .*seeding is limited/);
  assert.equal(findForwardedPort((await mock.logs()).lines.join('\n')), null);
  await mock.install({ provider: 'airvpn' });
  assert.equal((await mock.verify()).verdict, 'protected');
  assert.throws(() => createMockBackend({ provider: 'nope' }), /Unknown VPN provider/);
});

test('demo stack can be stopped and started', async () => {
  const mock = createMockBackend();
  await mock.compose('/x', ['down']);
  assert.equal((await mock.health()).verdict, 'stopped');
  assert.equal((await mock.verify()).verdict, 'not-running');
  await mock.compose('/x', ['up', '-d']);
  assert.equal((await mock.health()).verdict, 'running');
});

test('the demo treats Plex like any other app', async () => {
  const mock = createMockBackend({ services: ['plex'] });
  assert.deepEqual((await mock.health()).services.map((s) => [s.id, s.state]), [['qbittorrent', 'running'], ['gluetun', 'running'], ['plex', 'running']]);
  assert.ok((await mock.install({ services: ['jellyfin', 'plex'] })).services.includes('plex'));
});

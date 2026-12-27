'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { summariseHealth } = require('../src/core/health');

const up = (service, health = '') => ({ service, state: 'running', health, status: 'Up' });
const down = (service, status = 'Exited (0)') => ({ service, state: 'exited', health: '', status });
const CORE = [up('gluetun', 'healthy'), up('qbittorrent')];

const cases = [
  ['running', 'Everything is running', [...CORE, up('sonarr', 'healthy')], ['sonarr']],
  ['starting', 'Getting things ready', [...CORE, up('sonarr', 'starting')], ['sonarr']],
  ['stopped', 'Everything is stopped', [], ['sonarr']],
  ['downloads-stopped', 'Downloads are stopped', [up('gluetun', 'healthy'), down('qbittorrent', 'Exited (143)')], []],
  ['downloads-stopped', 'Downloads are stopped', [up('gluetun', 'healthy')], []],
  ['needs-attention', 'Something needs attention', [up('gluetun', 'unhealthy'), down('qbittorrent')], []],
  ['needs-attention', 'Something needs attention', CORE, ['sonarr']],
  ['needs-attention', 'Something needs attention', [...CORE, down('sonarr', 'Exited (1)')], ['sonarr']],
  ['needs-attention', 'Something needs attention', [...CORE, { service: 'sonarr', state: 'restarting', health: '', status: '' }], ['sonarr']],
];

cases.forEach(([verdict, headline, entries, selected], i) => {
  test(`summariseHealth case ${i + 1}: ${headline}`, () => {
    const result = summariseHealth(entries, selected);
    assert.equal(result.verdict, verdict);
    assert.equal(result.headline, headline);
    assert.ok(result.detail && result.icon);
    assert.equal(result.services.length, 2 + selected.length);
    for (const s of result.services) assert.ok(s.plainName && s.statusText && s.icon);
  });
});

test('apps that were not chosen are ignored', () => {
  assert.equal(summariseHealth([...CORE, down('lidarr', 'Exited (1)')], ['qbittorrent']).verdict, 'running');
});

test('status words', () => {
  const words = (entry) => summariseHealth([entry]).services[1].statusText;
  assert.equal(words(up('gluetun', 'healthy')), 'Running');
  assert.equal(words(up('gluetun', 'starting')), 'Starting');
  assert.equal(words(down('gluetun')), 'Stopped');
  assert.equal(words(up('gluetun', 'unhealthy')), 'Needs attention');
});

'use strict';

const crypto = require('node:crypto');

// Muse integration: a small, read-mostly status surface for a personal
// agent. Everything here is pure so it can be tested without Electron.
// No secrets, paths, settings or download titles ever leave through it:
// only verdicts, service states and counts.

const MUSE_SCHEMA = 'stack-setup/muse/v1';
const DEFAULT_PORT = 47831;
const MIN_TOKEN_LENGTH = 32;
const ACTIONS = Object.freeze([
  { id: 'status', label: 'Check stack status', prompt: 'Check my media stack status', method: 'GET', path: '/muse/v1/status', mutates: false },
  { id: 'restart-all', label: 'Restart everything', prompt: 'Restart my media stack', method: 'POST', path: '/muse/v1/actions/restart-all', mutates: true },
  { id: 'start-all', label: 'Start everything', prompt: 'Start my media stack', method: 'POST', path: '/muse/v1/actions/start-all', mutates: true },
  { id: 'stop-all', label: 'Stop everything', prompt: 'Stop my media stack', method: 'POST', path: '/muse/v1/actions/stop-all', mutates: true },
]);

function tokenOk(header, token) {
  if (!token || typeof header !== 'string') return false;
  const given = header.startsWith('Bearer ') ? header.slice(7) : '';
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validToken(token) {
  return typeof token === 'string' && token.length >= MIN_TOKEN_LENGTH && /^[\x21-\x7e]+$/.test(token);
}

/** The port to listen on, or null if the setting is not a usable port number. */
function musePort(value) {
  if (value === undefined || value === null || String(value).trim() === '') return DEFAULT_PORT;
  const port = /^\d{1,5}$/.test(String(value).trim()) ? Number(value) : NaN;
  return port >= 1024 && port <= 65535 ? port : null;
}

/** Only this computer's own names: a web page that points its name here is refused. */
function hostOk(header, port) {
  return [`127.0.0.1:${port}`, `localhost:${port}`].includes(String(header ?? '').toLowerCase());
}

/** Sanitised status from a getDashboard() result. */
function buildMuseStatus(dashboard, { version = null, now = new Date() } = {}) {
  const health = dashboard?.health ?? {};
  const downloads = dashboard?.downloads ?? {};
  const items = Array.isArray(downloads.items) ? downloads.items : [];
  return {
    schema: MUSE_SCHEMA,
    app: 'Stack Setup',
    version,
    checkedAt: dashboard?.checkedAt ?? now.toISOString(),
    mode: dashboard?.mode ?? null,
    verdict: health.verdict ?? 'unknown',
    headline: health.headline ?? 'Status unknown',
    detail: health.detail ?? '',
    services: (health.services ?? []).map((s) => ({
      id: s.id, name: s.plainName, state: s.state, statusText: s.statusText,
    })),
    downloads: {
      active: items.length,
      copying: downloads.copyingBytes != null,
      errors: Array.isArray(downloads.errors) ? downloads.errors.length : 0,
    },
    actions: ACTIONS,
  };
}

/** Shape a health-dashboard collector can ingest alongside host metrics. */
function buildHealthFeed(status) {
  const attention = status.services.filter((s) => s.state === 'attention' || s.state === 'stopped');
  return {
    schema: 'stack-setup/health-feed/v1',
    checkedAt: status.checkedAt,
    ok: status.verdict === 'running',
    verdict: status.verdict,
    headline: status.headline,
    needsAttention: attention.map((s) => s.name),
    servicesUp: status.services.filter((s) => s.state === 'running').length,
    servicesTotal: status.services.length,
    downloadsActive: status.downloads.active,
  };
}

module.exports = { MUSE_SCHEMA, DEFAULT_PORT, MIN_TOKEN_LENGTH, ACTIONS, hostOk, musePort, tokenOk, validToken, buildMuseStatus, buildHealthFeed };

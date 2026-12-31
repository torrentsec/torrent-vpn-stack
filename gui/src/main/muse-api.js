'use strict';

const http = require('node:http');
const { MIN_TOKEN_LENGTH, hostOk, musePort, tokenOk, validToken, buildMuseStatus, buildHealthFeed } = require('../core/muse');

// Localhost-only API for a personal agent (Muse). Off unless
// STACK_SETUP_MUSE_TOKEN is set (32+ chars); every request needs it as a
// Bearer token. Read status, or start/stop/restart everything — nothing
// else. Never bind beyond 127.0.0.1: the token is a second lock, not a
// licence to expose this on a network.
const MAX_FAILURES = 10; // wrong tokens in a minute, then everybody waits

function createMuseApi({ backend, token, port, version = null, log = console.error, now = Date.now }) {
  if (!token) return null;
  if (!validToken(token)) {
    log(`Muse API is off: STACK_SETUP_MUSE_TOKEN needs at least ${MIN_TOKEN_LENGTH} characters, without spaces.`);
    return null;
  }
  const listenPort = port === 0 ? 0 : musePort(port); // 0 = any free port, for tests
  if (listenPort === null) {
    log('Muse API is off: STACK_SETUP_MUSE_PORT must be a number from 1024 to 65535.');
    return null;
  }
  let failures = [];
  // Backend errors are described problems ({title, whatHappened, why}), not
  // Error objects. whatHappened and technical can name folders, so only the
  // fixed texts are passed on.
  const errorText = (error, fallback) => [error?.title, error?.why].filter(Boolean).join(': ') || fallback;
  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 15_000 }, async (req, res) => {
    if (!hostOk(req.headers.host, req.socket.localPort)) return send(res, 403, { ok: false, error: 'forbidden' });
    // Every caller is on this computer, so there is one count for all. Refused
    // before the token is looked at, or guessing could simply go on.
    failures = failures.filter((t) => now() - t < 60_000);
    if (failures.length >= MAX_FAILURES) return send(res, 429, { ok: false, error: 'too many failed sign-ins' });
    if (!tokenOk(req.headers.authorization, token)) {
      failures.push(now());
      return send(res, 401, { ok: false, error: 'unauthorised' });
    }
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && (url.pathname === '/muse/v1/status' || url.pathname === '/muse/v1/health-feed')) {
        const result = await backend.call('getDashboard');
        if (!result.ok) return send(res, 503, { ok: false, error: errorText(result.error, 'status unavailable') });
        const status = buildMuseStatus(result.data, { version });
        return send(res, 200, url.pathname.endsWith('health-feed') ? buildHealthFeed(status) : status);
      }
      const action = /^\/muse\/v1\/actions\/(start|stop|restart)-all$/.exec(url.pathname);
      if (req.method === 'POST' && action) {
        const result = await backend.call('serviceAction', { action: action[1], service: 'all' });
        return send(res, result.ok ? 200 : 503, result.ok
          ? { ok: true, action: action[1], service: 'all' }
          : { ok: false, error: errorText(result.error, 'action failed') });
      }
      return send(res, 404, { ok: false, error: 'not found' });
    } catch {
      return send(res, 500, { ok: false, error: 'internal error' });
    }
  });
  server.on('error', () => {}); // port busy: GUI must still open
  server.listen(listenPort, '127.0.0.1');
  return { server, close: () => server.close() };
}

module.exports = { createMuseApi };

'use strict';

const http = require('node:http');
const { DEFAULT_PORT, tokenOk, validToken, buildMuseStatus, buildHealthFeed } = require('../core/muse');

// Localhost-only API for a personal agent (Muse). Off unless
// STACK_SETUP_MUSE_TOKEN is set (16+ chars); every request needs it as a
// Bearer token. Read status, or start/stop/restart everything — nothing
// else. Never bind beyond 127.0.0.1: the token is a second lock, not a
// licence to expose this on a network.
function createMuseApi({ backend, token, port = DEFAULT_PORT, version = null }) {
  if (!validToken(token)) return null;
  // Backend errors are described problems ({title, whatHappened, why}),
  // not Error objects; surface the plain-words parts, never technical.
  const errorText = (error, fallback) => [error?.title, error?.whatHappened, error?.why, error?.message]
    .filter(Boolean).join(': ') || fallback;
  const send = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  const server = http.createServer(async (req, res) => {
    if (!tokenOk(req.headers.authorization, token)) return send(res, 401, { ok: false, error: 'unauthorised' });
    const url = new URL(req.url, 'http://127.0.0.1');
    try {
      if (req.method === 'GET' && (url.pathname === '/muse/v1/status' || url.pathname === '/muse/v1/health-feed')) {
        const result = await backend.call('getDashboard', {});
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
  server.listen(port, '127.0.0.1');
  return { server, close: () => server.close() };
}

module.exports = { createMuseApi };

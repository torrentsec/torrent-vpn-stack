'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { translateError, translateLogLines } = require('../src/core/errors');

const CASES = {
  'docker-permission': ['permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock'],
  'docker-not-running': [
    'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?',
    'error during connect: open //./pipe/docker_engine: The system cannot find the file specified.',
  ],
  'docker-not-found': [
    'docker: command not found', 'zsh: command not found: docker', "'docker' is not recognized as an internal or external command",
    Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' }),
  ],
  'compose-too-old': ["docker: 'compose' is not a docker command.", 'Docker Compose version 2.20.1 is too old'],
  'missing-setting': ['error: required variable WIREGUARD_PRIVATE_KEY is missing a value: set WIREGUARD_PRIVATE_KEY in .env'],
  'already-installed-elsewhere': ['Conflict. The container name "/gluetun" is already in use by container "abc"'],
  'port-in-use': [
    'Bind for 127.0.0.1:8080 failed: port is already allocated', 'listen tcp4 127.0.0.1:8080: bind: address already in use',
    'port 8080 already in use', Object.assign(new Error('listen'), { code: 'EADDRINUSE' }),
  ],
  'disk-full': ['write /var/lib/docker/x: no space left on device', Object.assign(new Error('write'), { code: 'ENOSPC' })],
  'download-failed': ['failed to pull image lscr.io/linuxserver/qbittorrent: unauthorized', 'toomanyrequests: rate limit'],
  'port-sync-key-mismatch': ['qbittorrent | Gluetun control server returned 401', 'HTTP 401 from http://localhost:8000/v1/portforward'],
  'qbittorrent-login': ['qBittorrent authentication failed', 'could not log in: qbittorrent returned 403 Forbidden'],
  'permission-denied': ["mkdir: cannot create directory '/config/x': Permission denied", Object.assign(new Error('open'), { code: 'EACCES' })],
  'vpn-credentials': [
    'gluetun | ERROR [openvpn] AUTH: Received control message: AUTH_FAILED', 'Your credentials might be wrong',
    'ERROR VPN settings: OpenVPN settings: user is empty', 'port forwarding password is empty',
  ],
  'wireguard-address-missing': ['ERROR VPN settings: Wireguard settings: interface address is not set'],
  'preshared-key': ['ERROR Wireguard settings: pre-shared key is not set', 'Wireguard settings: pre-shared key is not valid: wgtypes: incorrect key size: 3'],
  'forwarded-port-expired': [
    'Forwarded port 40000 expired on 2027-01-03.', 'The forwarded port is not set.', 'ERROR firewall settings: VPN input ports: cannot have a zero port',
  ],
  'region-no-port-forwarding': [
    'ERROR [vpn] finding a VPN server: no server found: for VPN openvpn; protocol udp; region us east; port forwarding only',
    'no server found: for VPN openvpn; protocol udp; regions us east, us west; port forwarding only',
  ],
  'provider-settings-mismatch': [
    'ERROR port forwarding settings: port forwarding cannot be enabled: value is not one of the possible choices',
    'for VPN service provider mullvad: port forwarding only filter is not supported',
    'for VPN service provider private internet access: the country specified is not valid: no choice',
  ],
  'no-forwarded-port': [
    'No forwarded port', 'ERROR [vpn] starting port forwarding service: connection refused', 'NAT-PMP request timed out',
  ],
  'vpn-not-connecting': [
    'dependency failed to start: container gluetun is unhealthy', 'gluetun | Restarting (1) 5 seconds ago',
    'Wireguard settings: private key is not valid', 'ERROR no server found: for VPN wireguard',
  ],
  network: ['dial tcp: lookup example.org: no such host', 'read: connection reset by peer', new TypeError('fetch failed')],
  unknown: ['flux capacitor misaligned', '', null, undefined, {}],
};

for (const [id, inputs] of Object.entries(CASES)) {
  test(`translateError: ${id}`, () => {
    for (const input of inputs) {
      const result = translateError(input);
      assert.equal(result.id, id, String(input));
      assert.deepEqual(Object.keys(result).sort(), ['fixAction', 'fixLabel', 'id', 'title', 'whatHappened', 'why']);
      assert.ok(Object.values(result).every((v) => typeof v === 'string' && v));
    }
  });
}

test('port forwarding advice fits the provider', () => {
  const text = 'ERROR [vpn] starting port forwarding service: refused';
  assert.match(translateError(text).whatHappened, /ProtonVPN/);
  assert.deepEqual(translateError(text, { provider: 'protonvpn' }), translateError(text));
  const [pia] = translateLogLines([text], { provider: 'pia' });
  assert.equal(pia.id, 'no-forwarded-port');
  assert.match(pia.whatHappened, /Private Internet Access/);
  assert.match(pia.why, /outside the US/);
  assert.doesNotMatch(JSON.stringify(pia), /Proton|NAT-PMP/);
  // PIA renews its port by itself; this is not a problem.
  assert.deepEqual(translateLogLines(['WARN [port forwarding] Forwarded port data expired on Mon, 04 Jan 2027 00:00:00 UTC, getting another one']), []);
});

test('translateError reads stderr from failed commands', () => {
  assert.equal(translateError({ code: 1, stderr: 'no space left on device' }).id, 'disk-full');
});

test('translateLogLines lists each known problem once', () => {
  const lines = ['ok', 'no space left on device', 'NAT-PMP failed', 'No space left on device'];
  assert.deepEqual(translateLogLines(lines).map((e) => e.id), ['disk-full', 'no-forwarded-port']);
});

test('translateLogLines stays quiet on normal logs', () => {
  assert.deepEqual(translateLogLines([
    'gluetun | INFO [healthcheck] healthy!',
    'gluetun | INFO [port forwarding] port forwarded is 51234',
    'gluetun | INFO [wireguard] Connecting to 192.0.2.1:51820',
    'qbittorrent | The WebUI administrator password was not set. A temporary password is provided for this session: abc',
  ]), []);
});

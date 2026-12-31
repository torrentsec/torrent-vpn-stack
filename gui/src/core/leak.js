'use strict';

// The one command the app may run inside a container. The script only looks; it
// is described in scripts/leak-probe.sh.
const LEAK_PROBE_ARGS = Object.freeze(['exec', '-T', 'qbittorrent', 'sh', '/usr/local/bin/leak-probe.sh']);

const WAYS_OUT = Object.freeze([
  ['bypass4', 'blocked', 'IPv4 traffic'],
  ['bypass6', 'blocked', 'IPv6 traffic'],
  ['dns', 'local', 'website name lookups'],
]);

/**
 * The leak-test line of an install check, from what leak-probe.sh printed. Without
 * a complete answer it says "not tested": that is no evidence either way.
 */
function leakCheck(output) {
  const found = Object.fromEntries(String(output ?? '').split(/\r?\n/)
    .map((line) => /^([a-z0-9]+)=(\S+)$/.exec(line)).filter(Boolean).map(([, key, value]) => [key, value]));
  const check = { id: 'leak-test', label: 'Nothing gets past the VPN' };
  if (found.tunnel !== 'ok' || WAYS_OUT.some(([key]) => !found[key])) {
    return { ...check, ok: false, expected: true, detail: 'This could not be tested now.' };
  }
  const leaks = WAYS_OUT.filter(([key, safe]) => found[key] !== safe).map(([, , words]) => words);
  return leaks.length
    ? { ...check, ok: false, detail: `Not blocked outside the VPN: ${leaks.join(', ')}.` }
    : { ...check, ok: true, detail: 'IPv4, IPv6 and website name lookups outside the VPN are blocked.' };
}

module.exports = { LEAK_PROBE_ARGS, leakCheck };

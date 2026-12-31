'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const providers = require('../src/core/providers');
const fields = require('../src/core/fields');
const { ENV_KEYS, SECRET_KEYS, buildEnvValues, parseEnv, serializeEnv } = require('../src/core/env');
const { sampleKey } = require('./helpers');

const { PROVIDERS, PORT_SYNC_MOD, envFor, getProvider, providerFromEnv, warningsFor } = providers;
const KEY = sampleKey();
const PSK = sampleKey();
const EMPTY = {
  WIREGUARD_PRIVATE_KEY: '', WIREGUARD_PRESHARED_KEY: '', WIREGUARD_ADDRESSES: '', OPENVPN_USER: '', OPENVPN_PASSWORD: '', SERVER_COUNTRIES: '', SERVER_CITIES: '', SERVER_REGIONS: '', FORWARDED_PORT: '', FORWARDED_PORT_EXPIRES: '',
};

test('the catalogue has six complete providers', () => {
  assert.deepEqual(Object.fromEntries(PROVIDERS.map((p) => [p.id, p.pfType])), {
    protonvpn: 'auto', mullvad: 'none', ivpn: 'none', airvpn: 'static', pia: 'auto', windscribe: 'ephemeral',
  });
  assert.deepEqual(PROVIDERS.map((p) => p.torrentingFit).sort(), [1, 2, 3, 4, 5, 6]);
  const envKeys = ENV_KEYS.map((k) => k.key);
  for (const p of PROVIDERS) {
    for (const key of ['gluetunName', 'displayName', 'summary', 'priceNote', 'pfPlainWords', 'checked']) assert.ok(p[key], `${p.id} ${key}`);
    for (const key of ['privacyEvidence', 'caveats', 'credentialFields', 'setupSteps', 'serverFields']) assert.ok(p[key].length, `${p.id} ${key}`);
    for (const f of p.credentialFields) {
      assert.ok(f.label && f.hint && f.choice && envKeys.includes(f.envKey), `${p.id} ${f.envKey}`);
      assert.equal(f.secret, SECRET_KEYS.includes(f.envKey), `${p.id} ${f.envKey}`);
      assert.equal(typeof f.required, 'boolean');
      assert.doesNotThrow(() => fields.validateField(f.validate, ''));
    }
    assert.ok(p.setupSteps.some((s) => s.url));
    for (const s of p.setupSteps) if (s.url) assert.equal(new URL(s.url).protocol, 'https:');
  }
  assert.equal(PROVIDERS[0].checked, 'December 2026');
  assert.match(providers.COST_FACT, /No free privacy-first VPN offers port forwarding/);
  assert.deepEqual(JSON.parse(JSON.stringify(PROVIDERS)), PROVIDERS, 'plain data, so it can be sent to the window');
});

test('drawbacks and warnings are stated', () => {
  const caveats = (id) => getProvider(id).caveats.join(' ');
  assert.match(caveats('pia'), /US company[\s\S]*Kape[\s\S]*email/);
  assert.match(caveats('windscribe'), /5 Eyes[\s\S]*audit[\s\S]*30 days[\s\S]*last active/);
  assert.match(caveats('airvpn'), /14 Eyes[\s\S]*audit[\s\S]*small network[\s\S]*Italy/i);
  for (const id of ['mullvad', 'ivpn']) {
    assert.match(warningsFor(id).join(' '), /does not offer port forwarding.*seeding will be slower/);
    assert.match(getProvider(id).pfPlainWords, /slower/);
  }
  assert.match(warningsFor('windscribe').join(' '), /7 days/);
  assert.match(warningsFor('pia').join(' '), /outside the US/);
  assert.match(warningsFor('airvpn').join(' '), /Reserve a port/);
  assert.deepEqual(warningsFor('protonvpn'), []);
  assert.throws(() => warningsFor('nope'), /Unknown VPN provider/);
});

test('a US region is pointed out for PIA only', () => {
  const count = (provider, serverRegions) => providers.warningsForChoices({ provider, serverRegions }).length;
  assert.equal(count('pia', 'US East'), 2);
  assert.equal(count('pia', 'Netherlands, us texas'), 2);
  assert.equal(count('pia', 'Australia'), 1);
  assert.equal(count('windscribe', 'US East'), 1);
});

const WG = { WIREGUARD_PRIVATE_KEY: KEY, WIREGUARD_ADDRESSES: '10.64.0.2/32' };
const MANUAL = { VPN_TYPE: 'wireguard', VPN_PORT_FORWARDING: 'off', PORT_FORWARD_ONLY: 'off', PORT_SYNC_MOD: '' };
const wg = { wireguardPrivateKey: ` ${KEY} `, wireguardAddresses: '10.64.0.2/32' };
const ENV_CASES = [
  [{ provider: 'protonvpn', wireguardPrivateKey: KEY, serverCountries: 'Spain, France', serverCities: ['Paris'] }, {
    VPN_PROVIDER: 'protonvpn', VPN_TYPE: 'wireguard', VPN_PORT_FORWARDING: 'on', PORT_FORWARD_ONLY: 'on', PORT_SYNC_MOD, WIREGUARD_PRIVATE_KEY: KEY, SERVER_COUNTRIES: 'Spain,France', SERVER_CITIES: 'Paris',
  }],
  [{ provider: 'mullvad', ...wg, serverCountries: 'Sweden', forwardedPort: '51234' }, { ...MANUAL, ...WG, VPN_PROVIDER: 'mullvad', SERVER_COUNTRIES: 'Sweden' }],
  [{ provider: 'ivpn', ...wg, wireguardAddresses: '172.16.0.2/32, fd00::2/128' }, { ...MANUAL, ...WG, VPN_PROVIDER: 'ivpn', WIREGUARD_ADDRESSES: '172.16.0.2/32,fd00::2/128' }],
  [{ provider: 'airvpn', ...wg, wireguardPresharedKey: PSK, forwardedPort: 51234, serverCities: 'Paris' }, {
    ...MANUAL, ...WG, VPN_PROVIDER: 'airvpn', WIREGUARD_PRESHARED_KEY: PSK, FORWARDED_PORT: '51234',
  }],
  [{ provider: 'pia', openvpnUser: ' p123 ', openvpnPassword: ' pa$s ', serverRegions: 'Netherlands', serverCountries: 'Spain' }, {
    VPN_PROVIDER: 'private internet access', VPN_TYPE: 'openvpn', VPN_PORT_FORWARDING: 'on', PORT_FORWARD_ONLY: 'true', PORT_SYNC_MOD, OPENVPN_USER: 'p123', OPENVPN_PASSWORD: ' pa$s ', SERVER_REGIONS: 'Netherlands',
  }],
  [{ provider: 'windscribe', ...wg, wireguardPresharedKey: PSK, forwardedPort: '40000', forwardedPortExpires: '2027-01-03' }, {
    ...MANUAL, ...WG, VPN_PROVIDER: 'windscribe', WIREGUARD_PRESHARED_KEY: PSK, FORWARDED_PORT: '40000', FORWARDED_PORT_EXPIRES: '2027-01-03',
  }],
];

for (const [choices, expected] of ENV_CASES) {
  test(`.env values for ${choices.provider}`, () => {
    const env = envFor(choices);
    assert.deepEqual(env, { ...EMPTY, ...expected });
    const built = buildEnvValues(choices);
    for (const [key, value] of Object.entries(env)) assert.equal(built[key], value, key);
    assert.deepEqual(providers.validateProviderEnv(built), []);
    assert.equal(providerFromEnv(built).id, choices.provider);
    assert.deepEqual(parseEnv(serializeEnv(built)), built);
    assert.deepEqual(buildEnvValues({}, built), built, 'running again changes nothing');
  });
}

test('windscribe always has a preshared key setting, even when empty', () => {
  assert.equal(envFor({ provider: 'windscribe', ...wg }).WIREGUARD_PRESHARED_KEY, '');
  assert.match(serializeEnv(buildEnvValues({ provider: 'windscribe', ...wg })), /^WIREGUARD_PRESHARED_KEY=$/m);
});

test('an .env without a provider means ProtonVPN', () => {
  const old = { WIREGUARD_PRIVATE_KEY: KEY, GSP_GTN_API_KEY: 'api', SERVER_COUNTRIES: 'Spain' };
  assert.equal(providerFromEnv(old).id, 'protonvpn');
  assert.equal(providerFromEnv({ VPN_PROVIDER: '' }).pfType, 'auto');
  assert.equal(providerFromEnv({ VPN_PROVIDER: 'nordvpn' }), null);
  assert.equal(providerFromEnv({ VPN_PROVIDER: 'Private Internet Access' }).id, 'pia');
  const env = buildEnvValues({}, old);
  assert.equal(env.WIREGUARD_PRIVATE_KEY, KEY);
  assert.equal(env.SERVER_COUNTRIES, 'Spain');
  assert.equal(env.VPN_PROVIDER, 'protonvpn');
  assert.equal(env.PORT_SYNC_MOD, PORT_SYNC_MOD);
  assert.equal(env.VPN_PORT_FORWARDING, 'on');
});

test('changing provider drops the old sign-in, servers and port', () => {
  const old = buildEnvValues({ provider: 'airvpn', ...wg, wireguardPresharedKey: PSK, forwardedPort: '51234', serverCountries: 'Spain', qbtPassword: 'pw' });
  const next = buildEnvValues({ provider: 'pia', openvpnUser: 'p1', openvpnPassword: 'x' }, old);
  for (const key of ['WIREGUARD_PRIVATE_KEY', 'WIREGUARD_PRESHARED_KEY', 'WIREGUARD_ADDRESSES', 'FORWARDED_PORT', 'SERVER_COUNTRIES']) assert.equal(next[key], '', key);
  assert.equal(next.QBT_PASSWORD, 'pw');
  assert.equal(next.GSP_GTN_API_KEY, old.GSP_GTN_API_KEY);
  // A blank key must not fall back to the previous provider's.
  const blank = buildEnvValues({ provider: 'mullvad', wireguardPrivateKey: '', wireguardAddresses: '10.64.0.2/32' }, { WIREGUARD_PRIVATE_KEY: KEY });
  assert.deepEqual(providers.validateProviderEnv(blank).map((e) => e.field), ['wireguardPrivateKey']);
});

test('settings changed by hand are kept unless a provider is chosen', () => {
  const custom = { WIREGUARD_PRIVATE_KEY: KEY, VPN_PROVIDER: 'protonvpn', PORT_SYNC_MOD: '', PORT_FORWARD_ONLY: 'off' };
  assert.equal(buildEnvValues({}, custom).PORT_SYNC_MOD, '');
  assert.equal(buildEnvValues({}, custom).PORT_FORWARD_ONLY, 'off');
  const chosen = buildEnvValues({ provider: 'protonvpn' }, custom);
  assert.equal(chosen.PORT_SYNC_MOD, PORT_SYNC_MOD);
  assert.equal(chosen.PORT_FORWARD_ONLY, 'on');
  assert.equal(chosen.WIREGUARD_PRIVATE_KEY, KEY);
  assert.equal(buildEnvValues({}, { VPN_PROVIDER: 'nordvpn', VPN_TYPE: 'openvpn' }).VPN_PROVIDER, 'nordvpn');
  assert.throws(() => buildEnvValues({ provider: 'nordvpn' }), /Unknown VPN provider/);
});

test('a new port or key does not keep what belonged to the old one', () => {
  const old = buildEnvValues({ provider: 'windscribe', ...wg, wireguardPresharedKey: PSK, forwardedPort: '40000', forwardedPortExpires: '2027-01-03' });
  assert.equal(buildEnvValues({ services: [] }, old).FORWARDED_PORT_EXPIRES, '2027-01-03');
  assert.equal(buildEnvValues({ forwardedPort: '40001' }, old).FORWARDED_PORT_EXPIRES, '');
  assert.equal(buildEnvValues({ forwardedPort: '40001', forwardedPortExpires: '2027-01-10' }, old).FORWARDED_PORT_EXPIRES, '2027-01-10');
  assert.equal(buildEnvValues({ forwardedPort: '' }, old).FORWARDED_PORT, '');
  assert.equal(buildEnvValues({ wireguardPresharedKey: '' }, old).WIREGUARD_PRESHARED_KEY, PSK);
  assert.equal(buildEnvValues({ wireguardPrivateKey: sampleKey(), wireguardPresharedKey: '' }, old).WIREGUARD_PRESHARED_KEY, '');
});

test('address, port and date checks', () => {
  const cases = {
    address: [['10.2.0.2/32', '10.2.0.2/32, fd00::2/128', '10.0.0.1/8'], ['', '10.2.0.2', '10.2.0.2/33', '300.1.1.1/32', 'fd00::2/128', '10.2.0.2/32,,', 'x/32', undefined]],
    port: [['1024', 51234, ' 65535 '], ['', '0', '80', '65536', '12.5', '1e4', '-1', '8000', '9999', 'abc', null]],
    date: [['2027-01-03', '2028-02-29'], ['', '2027-02-29', '2027-13-01', '03/01/2027', '2027-1-3', 'soon']],
    password: [[' x '], ['', '  ']],
  };
  for (const [kind, [good, bad]] of Object.entries(cases)) {
    for (const value of good) assert.deepEqual(fields.validateField(kind, value), { valid: true, reason: null }, `${kind} ${value}`);
    for (const value of bad) {
      const result = fields.validateField(kind, value);
      assert.equal(result.valid, false, `${kind} ${value}`);
      assert.ok(result.reason);
    }
  }
  assert.throws(() => fields.validateField('nope', ''), /Unknown field kind/);
});

test('typed values are checked before saving', () => {
  const now = new Date(2027, 0, 3, 12);
  const errors = (choices) => providers.validateProviderChoices(choices, { now }).map((e) => e.field);
  assert.deepEqual(errors({}), []);
  assert.deepEqual(errors({ provider: 'nope' }), ['provider']);
  assert.deepEqual(errors({ wireguardAddresses: 'x', forwardedPort: '80' }), ['wireguardAddresses', 'forwardedPort']);
  assert.deepEqual(errors({ forwardedPortExpires: '2027-01-02' }), ['forwardedPortExpires']);
  assert.deepEqual(errors({ forwardedPortExpires: '2027-01-03' }), [], 'the last day still counts');
  assert.deepEqual(errors({ forwardedPort: '9090', qbtPort: 9090 }), ['forwardedPort']);
});

test('saved settings are checked for what the provider needs', () => {
  const missing = (provider) => providers.validateProviderEnv(envFor({ provider })).map((e) => e.envKey);
  assert.deepEqual(missing('protonvpn'), ['WIREGUARD_PRIVATE_KEY']);
  assert.deepEqual(missing('mullvad'), ['WIREGUARD_PRIVATE_KEY', 'WIREGUARD_ADDRESSES']);
  assert.deepEqual(missing('airvpn'), ['WIREGUARD_PRIVATE_KEY', 'WIREGUARD_PRESHARED_KEY', 'WIREGUARD_ADDRESSES', 'FORWARDED_PORT']);
  assert.deepEqual(missing('pia'), ['OPENVPN_USER', 'OPENVPN_PASSWORD']);
  assert.deepEqual(missing('windscribe'), ['WIREGUARD_PRIVATE_KEY', 'WIREGUARD_ADDRESSES']);
  const webPort = { ...envFor({ provider: 'windscribe', ...wg, forwardedPort: '8080' }), QBT_WEBUI_PORT: '' };
  assert.deepEqual(providers.validateProviderEnv(webPort).map((e) => e.field), ['forwardedPort'], 'the web page is never opened to the internet');
  assert.deepEqual(providers.validateProviderEnv({ VPN_PROVIDER: 'nordvpn' }).map((e) => e.field), ['provider']);
});

test('ports the VPN or the web page uses are refused, also when the provider picks one', () => {
  const base = envFor({ provider: 'windscribe', wireguardPrivateKey: KEY, wireguardAddresses: '10.64.0.2/32' });
  for (const port of ['8000', '9999']) {
    assert.deepEqual(providers.validateProviderEnv({ ...base, QBT_WEBUI_PORT: port }).map((e) => e.envKey), ['QBT_WEBUI_PORT']);
    assert.deepEqual(providers.validateProviderEnv({ ...base, FORWARDED_PORT: port }).map((e) => e.envKey), ['FORWARDED_PORT']);
  }
  const auto = (evidencePort, env = {}) => providers.portCheck({ provider: getProvider('protonvpn'), env, evidencePort });
  assert.equal(auto(51234).ok, true);
  for (const [port, env] of [[8080, {}], [9090, { QBT_WEBUI_PORT: '9090' }], [8000, {}]]) {
    assert.equal(auto(port, env).ok, false);
    assert.match(auto(port, env).detail, /reached from the internet/);
  }
});

test('an add-on without a digest is replaced by the pinned one, a choice is kept', () => {
  const env = (PORT_SYNC_MOD_VALUE) => buildEnvValues({}, { WIREGUARD_PRIVATE_KEY: KEY, VPN_PROVIDER: 'protonvpn', PORT_SYNC_MOD: PORT_SYNC_MOD_VALUE }).PORT_SYNC_MOD;
  assert.equal(env(providers.UNPINNED_PORT_SYNC_MOD), PORT_SYNC_MOD);
  assert.equal(env('ghcr.io/someone/else:v1'), 'ghcr.io/someone/else:v1');
});

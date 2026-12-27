'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { APP_NAME, PRESETS, SERVICES } = require('../src/core/config');
const { DEMO_BANNER } = require('../src/core/mock');
const { STAGES } = require('../src/main/stages');
const { providersForWindow } = require('../src/main/vpn');
const { fakeDocument } = require('./helpers');

const RENDERER = path.join(__dirname, '../src/renderer');
const read = (name) => fs.readFileSync(path.join(RENDERER, name), 'utf8');
const html = read('index.html').replace(/<!--[\s\S]*?-->/g, '');
const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
const scripts = fs.readdirSync(RENDERER).filter((f) => f.endsWith('.js')).map(read).join('\n');

const attribute = (tag, name) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
const tags = (source, name) => source.match(new RegExp(`<${name}\\b[^>]*>`, 'g')) ?? [];
const words = (markup) => markup.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const elements = (name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => words(m[1]));
const views = new Map([...html.matchAll(/<section data-view="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g)].map((m) => [m[1], m[2]]));

test('every form control has a label with words in it', () => {
  const labels = new Map([...html.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g)].map((m) => [attribute(m[1], 'for'), words(m[2])]));
  const controls = [...tags(html, 'input'), ...tags(html, 'select'), ...tags(html, 'textarea')];
  assert.ok(controls.length >= 15);
  for (const control of controls) assert.ok(labels.get(attribute(control, 'id')), `no label for ${control}`);
  // Controls made by script: each checkbox is created next to its label.
  const made = scripts.match(/h\('(?:input|select|textarea)'/g) ?? [];
  assert.equal(made.length, 5); // apps, VPN providers, seedbox providers, VPN fields and kinds of port
  assert.match(scripts, /h\('label', \{ class: 'card', for: `service-\$\{s\.id\}` \},\s*h\('input', \{ type: 'checkbox', id: `service-\$\{s\.id\}`/);
});

test('ids are unique and every reference to one exists', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, , list] of html.matchAll(/\s(for|aria-describedby|aria-labelledby|data-reveal)="([^"]+)"/g)) {
    for (const id of list.split(' ')) assert.ok(ids.includes(id), `missing id: ${id}`);
  }
  for (const [, id] of scripts.matchAll(/\$\('([a-z-]+)'\)/g)) {
    if (id !== 'uninstall-result') assert.ok(ids.includes(id), `script uses a missing id: ${id}`);
  }
  for (const id of ids.filter((i) => i.endsWith('-hint'))) {
    assert.match(html, new RegExp(`aria-describedby="[^"]*\\b${id}\\b`), `${id} is not linked to a field`);
  }
});

test('each screen has one heading and at most one main button at a time', () => {
  assert.ok(views.size >= 13);
  for (const [name, markup] of views) {
    assert.equal(tags(markup, 'h1').length, 1, `${name} headings`);
    const primary = tags(markup, 'button').filter((t) => /button-primary/.test(t));
    // Welcome and the dashboard hold two and show whichever applies.
    assert.ok(primary.length <= (['welcome', 'dashboard'].includes(name) ? 2 : 1), `${name} has ${primary.length} main buttons`);
  }
});

test('the wizard has every step', () => {
  const headings = {
    check: 'Check this computer',
    mode: 'Where should downloads happen?',
    providers: 'Choose your VPN',
    connect: 'Connect your VPN',
    'seedbox-providers': 'Choose your seedbox',
    seedbox: 'Connect your seedbox',
    services: 'Choose what to install',
    location: 'Choose where files live',
    review: 'Review and install',
    done: 'Setup finished',
  };
  assert.ok(views.has('welcome'));
  for (const [name, heading] of Object.entries(headings)) assert.match(words(views.get(name)), new RegExp(`^${heading}`));
  assert.match(html, /Step 1 of 8/);
  assert.match(html, /<progress[^>]*max="8"/);
  for (const preset of Object.keys(PRESETS)) assert.match(html, new RegExp(`name="preset" value="${preset}"`));
});

test('page structure supports assistive technology', () => {
  for (const part of ['<html lang="en"', '<header', '<main', '<nav', 'class="skip-link"', 'aria-live="polite"']) assert.ok(html.includes(part), part);
  assert.equal(tags(html, 'main').length, 1);
  for (const nav of tags(html, 'nav')) assert.ok(attribute(nav, 'aria-label'), nav);
  const summaries = (html.match(/<div class="error-summary"[^>]*>/g) ?? []);
  assert.ok(summaries.length >= 2);
  for (const tag of summaries) {
    assert.equal(attribute(tag, 'role'), 'alert');
    assert.equal(attribute(tag, 'tabindex'), '-1');
  }
  assert.match(scripts, /summary\.focus\(\)/);
});

test('demo banner is on every screen', () => {
  assert.ok(words(html).includes(DEMO_BANNER));
  assert.ok(html.indexOf('id="demo-banner"') < html.indexOf('<main'), 'the banner sits outside the screens');
  assert.equal(elements('title')[0], APP_NAME);
});

test('main wording avoids technical terms', () => {
  const banned = /gluetun|compose|\bprofiles?\b|\.env\b|containers?\b|wireguard|daemon|stack\b(?! setup)/i;
  const labels = [
    ...['h1', 'h2', 'button', 'legend', 'label', 'summary'].flatMap(elements),
    ...Object.values(STAGES).flat().map((s) => s.label),
    ...SERVICES.map((s) => s.plainName),
    ...[...scripts.matchAll(/(?:title|label|fixLabel|message): '([^']+)'/g)].map((m) => m[1]),
  ];
  assert.ok(labels.length > 60);
  for (const label of labels) assert.doesNotMatch(label, banned);
});

test('wording makes no promise of support', () => {
  assert.match(words(html), /without support or guaranteed updates/i);
  assert.doesNotMatch(words(html), /contact us|get support|we will (?:fix|update|help)|report (?:a|this) (?:bug|problem)/i);
});

test('styles cover target size, focus, motion and colour scheme', () => {
  const rule = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(/,(?![^(]*\))/).some((s) => s.trim() === selector)).map((m) => m[2]).join(';');
  for (const selector of ['.button', 'select', 'input:not([type="checkbox"], [type="radio"])', 'summary', '.card', '.check-row label', '.steps li > *', '.error-summary a']) {
    const size = /min-height:\s*(\d+)px/.exec(rule(selector));
    assert.ok(size && Number(size[1]) >= 44, `${selector} is at least 44px tall`);
  }
  assert.match(rule(':focus-visible'), /outline:\s*[23]px solid/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.doesNotMatch(css, /(?:^|[\s;{])height:\s*\d+(?:vh|rem|em)[^}]*overflow:\s*hidden/, 'nothing clips text');
});

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test('colours have enough contrast in both schemes', () => {
  assert.equal(Math.round(contrast('#000000', '#ffffff')), 21);
  const parse = (block) => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [m[1], m[2]]));
  const [light, dark] = [...css.matchAll(/:root\s*\{([^}]*)\}/g)].map((m) => parse(m[1]));
  assert.deepEqual(Object.keys(dark), Object.keys(light));
  const text = [
    ['text', 'bg'], ['text', 'surface'], ['muted', 'bg'], ['muted', 'surface'],
    ['on-primary', 'primary'], ['on-primary', 'primary-hover'], ['primary', 'surface'], ['primary', 'bg'],
    ['on-danger', 'danger'], ['on-danger', 'danger-hover'], ['danger', 'surface'], ['danger', 'danger-soft'],
    ['warn', 'warn-soft'], ['warn', 'surface'], ['ok', 'surface'],
    ['text', 'ok-soft'], ['text', 'warn-soft'], ['text', 'danger-soft'],
  ];
  const shapes = [['control-border', 'surface'], ['control-border', 'bg'], ['focus', 'surface'], ['focus', 'bg'], ['primary', 'border']];
  for (const [scheme, colours] of Object.entries({ light, dark })) {
    for (const [a, b] of text) assert.ok(contrast(colours[a], colours[b]) >= 4.5, `${scheme}: ${a} on ${b} is ${contrast(colours[a], colours[b]).toFixed(2)}`);
    for (const [a, b] of shapes) assert.ok(contrast(colours[a], colours[b]) >= 3, `${scheme}: ${a} on ${b} is ${contrast(colours[a], colours[b]).toFixed(2)}`);
  }
});

test('the page loads nothing from elsewhere and builds no HTML from text', () => {
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'/);
  for (const [, url] of html.matchAll(/(?:src|<link[^>]*href)="([^"]+)"/g)) assert.doesNotMatch(url, /^(?:https?:)?\/\//);
  assert.doesNotMatch(css, /@import|url\(/);
  assert.doesNotMatch(scripts, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
  assert.doesNotMatch(html, /\son[a-z]+="|\sstyle="/);
});

/** Run the real drawing code against a small stand-in for the page. */
function loadVpn() {
  const document = fakeDocument();
  const context = vm.createContext({ document, Intl });
  vm.runInContext(`${read('ui.js')}\n${read('vpn.js')}\nthis.VPN = VPN;`, context);
  return { VPN: context.VPN, document };
}
const { list: PROVIDER_LIST, checked } = providersForWindow();

test('provider cards show names, incoming connections and drawbacks from the catalogue', () => {
  const { VPN } = loadVpn();
  const drawback = { pia: /US company owned by Kape/, windscribe: /Canada/, airvpn: /Italy.*no independent audit/, mullvad: /seeding is slower/, ivpn: /seeding is slower/, protonvpn: /free plan/ };
  for (const p of PROVIDER_LIST) {
    const card = VPN.providerCard(p, { checked: false, checkedDate: checked });
    const [label, details] = card.children;
    for (const words of [p.displayName, p.pfPlainWords, p.priceNote, p.summary, p.caveatHeadline]) assert.ok(label.textContent.includes(words), `${p.id}: ${words}`);
    assert.match(label.textContent, drawback[p.id]);
    assert.equal(label.all('svg').length, 1, 'an icon beside the words');
    assert.equal(details.tag, 'details');
    for (const words of [...p.caveats, ...p.privacyEvidence, checked]) assert.ok(details.textContent.includes(words), `${p.id}: ${words}`);
    const [radio] = label.all('input');
    assert.deepEqual([radio.attributes.type, radio.attributes.name, 'checked' in radio.attributes], ['radio', 'provider', false]);
    assert.equal(label.attributes.for, radio.attributes.id);
  }
});

test('VPN fields have labels, linked hints and errors, and hide secrets', () => {
  const { VPN } = loadVpn();
  const banned = /gluetun|compose|\.env\b|containers?\b|wireguard|openvpn/i;
  for (const p of PROVIDER_LIST) {
    const sets = [VPN.newFields(p, { prefix: 'connect' }), VPN.editFields(p, { prefix: 'vpn', values: {} })];
    if (p.needsEnteredPort) sets.push(VPN.portFields(p, { prefix: 'port', values: {}, canWait: false }));
    for (const nodes of sets) {
      const all = (tag) => nodes.flatMap((n) => (n.tag === tag ? [n] : n.all(tag)));
      const ids = ['p', 'input'].flatMap(all).map((n) => n.attributes.id).filter(Boolean);
      assert.equal(new Set(ids).size, ids.length);
      for (const input of all('input')) {
        const label = all('label').find((l) => l.attributes.for === input.attributes.id);
        assert.ok(label?.textContent.trim(), input.attributes.id);
        assert.doesNotMatch(label.textContent, banned);
        for (const id of (input.attributes['aria-describedby'] ?? '').split(' ').filter(Boolean)) assert.ok(ids.includes(id), id);
        const field = p.credentialFields.find((f) => f.choice === input.dataset.choice);
        if (field) {
          assert.equal(input.attributes.type === 'password', field.secret, `${p.id} ${field.choice}`);
          assert.equal(all('button').some((b) => b.dataset.reveal === input.attributes.id), field.secret);
        }
      }
    }
    const asked = sets[0].flatMap((n) => n.all('input')).map((i) => i.dataset.choice).filter(Boolean);
    assert.deepEqual([...asked].sort(), [...p.credentialFields, ...p.serverFields].map((f) => f.choice).sort(), p.id);
    const links = VPN.steps(p).flatMap((n) => n.all('a'));
    assert.ok(links.length >= 1);
    for (const a of links) assert.doesNotMatch(a.textContent, banned);
  }
});

test('no provider is chosen in advance and the no-port warning has a tick box', () => {
  assert.doesNotMatch(html, /name="provider"/);
  assert.match(read('app.js'), /vpn: newVpn\(state\.lastProvider\)/);
  assert.match(words(views.get('connect')), /I understand seeding will be slower/);
  assert.match(words(views.get('welcome')), /No free privacy-first VPN offers/);
  assert.doesNotMatch(words(html), /ProtonVPN/);
});

test('the app chooser is even-handed about media players and says what presets include', () => {
  const text = words(views.get('services'));
  assert.match(text, /play your library with Jellyfin. To use Plex, both or neither — or to add Usenet downloads or quality profiles — pick “Choose myself”/);
  assert.match(text, /Pick either, both or neither/);
  assert.ok(PRESETS.everything.includes('jellyfin') && !PRESETS.everything.includes('plex'));
  assert.match(read('app.js'), /s\.tradeoff \? h\('span', \{ class: 'card-text' \}, s\.tradeoff\)/);
  assert.match(words(views.get('done')), /sign in with your Plex account/);
});

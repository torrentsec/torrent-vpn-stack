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

const PAGES = { dashboard: 'Home', downloads: 'Downloads', apps: 'Apps', connection: 'Connection', settings: 'Settings', logs: 'Activity', help: 'Help' };

test('the navigation lists every page, and each page is titled to match', () => {
  const [, nav] = /<nav class="app-nav" id="app-nav" aria-label="[^"]+" hidden>([\s\S]*?)<\/nav>/.exec(html);
  const links = [...nav.matchAll(/<button type="button" data-go="([^"]+)">([A-Za-z]+)(?: <span class="nav-badge" id="downloads-badge" hidden><\/span>)?<\/button>/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(links, Object.entries(PAGES));
  assert.match(nav, /id="downloads-badge"/); // live in-progress count
  for (const [name, label] of links) assert.equal(words(/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(views.get(name))[1]), label);
  assert.doesNotMatch(html + scripts, /back-nav/);
  for (const [, target] of html.matchAll(/data-go="([^"]+)"/g)) {
    assert.ok(views.has(target) || ['change-services', 'change-provider', 'seedbox-change'].includes(target), `nowhere to go: ${target}`);
  }
});

test('each page holds its own part of the old dashboard', () => {
  const homes = {
    dashboard: ['verdict', 'dashboard-actions', 'home-downloads-summary', 'home-apps-summary', 'home-connection-summary'],
    downloads: ['downloads-section', 'download-rows'],
    apps: ['service-rows'],
    connection: ['vpn-alert', 'vpn-section', 'seedbox-section', 'task-port', 'task-seedbox', 'task-vpn-details', 'task-change-provider', 'task-login'],
    settings: ['dash-backup', 'task-transcoding'],
    help: ['dashboard-checks'],
  };
  for (const [name, ids] of Object.entries(homes)) for (const id of ids) assert.ok(views.get(name).includes(`id="${id}"`), `${id} on ${name}`);
  const goes = {
    dashboard: ['downloads', 'apps', 'connection'], apps: ['change-services', 'wiring'], settings: ['update', 'restore', 'transcoding', 'uninstall'], help: ['wiring', 'logs'],
  };
  for (const [name, targets] of Object.entries(goes)) for (const target of targets) assert.ok(views.get(name).includes(`data-go="${target}"`), `${target} from ${name}`);
});

test('the navigation marks the page a screen belongs to and hides during setup', () => {
  const { UI } = loadVpn();
  for (const page of Object.keys(PAGES)) assert.equal(UI.navPage(page), page);
  const parents = {
    apps: ['wiring', 'services'], connection: ['vpn', 'port', 'login', 'seedbox', 'providers', 'connect', 'confirm-provider'], settings: ['update', 'restore', 'transcoding', 'uninstall'],
  };
  for (const [page, names] of Object.entries(parents)) for (const name of names) assert.equal(UI.navPage(name), page, name);
  for (const name of ['welcome', 'progress', 'done']) assert.equal(UI.navPage(name), null, name);
  for (const name of ['services', 'providers', 'connect', 'seedbox']) assert.equal(UI.navPage(name, true), null, `${name} during setup`);
  assert.match(scripts, /setAttribute\('aria-current', 'page'\)/);
  assert.match(scripts, /removeAttribute\('aria-current'\)/);
});

test('opening any live page refreshes it, and so do the timer and app actions', () => {
  const { UI } = loadVpn();
  assert.deepEqual([...UI.LIVE_PAGES], ['dashboard', 'downloads', 'apps', 'connection', 'settings', 'help']);
  const app = read('app.js');
  assert.match(app, /LIVE_PAGES\.map\(\(page\) => \[page, \(\) => refreshDashboard\(\)\]\)/);
  assert.match(app, /if \(onLivePage\(\) && !document\.hidden && !acting && !running\) refreshDashboard\(\)/);
  assert.equal(app.match(/if \(!onLivePage\(\)\) return;/g).length, 2);
  assert.doesNotMatch(app, /view [!=]== 'dashboard'/);
});

test('Home summaries count downloads and apps', () => {
  const { UI } = loadVpn();
  assert.equal(UI.downloadsSummary(undefined), 'None in progress.');
  assert.equal(UI.downloadsSummary({ items: [{ state: 'downloading' }, { state: 'attention' }], errors: ['x'] }), '2 in progress, 1 needs attention, some could not be checked.');
  const live = UI.liveProgress({ state: 'copying', percent: 15, copiedBytes: 1.1e9, size: 7.4e9, details: { speedBps: 8.5e6, etaSeconds: 741 } }, 5000);
  assert.equal(live.estimated, true);
  assert.ok(live.percent > 15 && live.percent < 16, `live percent ${live.percent}`);
  assert.ok(live.etaSeconds < 741);
  const capped = UI.liveProgress({ state: 'downloading', percent: 99, copiedBytes: 99, size: 100, details: { speedBps: 1e9 } }, 60000);
  assert.equal(capped.percent, 99.9); // an estimate never says finished
  assert.equal(UI.liveProgress({ state: 'waiting', percent: 15, size: 100, details: { speedBps: 10 } }, 5000).estimated, false);
  assert.equal(UI.liveProgress({ state: 'copying', percent: 15, size: 100, details: {} }, 5000).estimated, false);
  assert.equal(UI.appsSummary([{ state: 'running' }, { state: 'starting' }, { state: 'stopped' }]), '1 of 3 running.');
});

const { summariseHealth } = require('../src/core/health');
const { assessProtection } = require('../src/main/protection');

const HEALTH = {
  running: summariseHealth([{ service: 'gluetun', state: 'running' }, { service: 'qbittorrent', state: 'running' }]),
  starting: summariseHealth([{ service: 'gluetun', state: 'running' }, { service: 'qbittorrent', state: 'running', health: 'starting' }]),
  stopped: summariseHealth([]),
  'downloads-stopped': summariseHealth([{ service: 'gluetun', state: 'running' }]),
  'needs-attention': summariseHealth([{ service: 'gluetun', state: 'running', health: 'unhealthy' }, { service: 'qbittorrent', state: 'running' }]),
};
const PAGE_OPENS = { id: 'qbittorrent-web', ok: true, detail: '' };
const PROTECTED = assessProtection({ verdict: 'protected', checks: [PAGE_OPENS], provider: 'protonvpn' });
const LIMITED = assessProtection({ verdict: 'running-no-port-forwarding', checks: [PAGE_OPENS], provider: 'mullvad' });

test('Home says "Not turned on yet" until everything runs and protection is settled', () => {
  const { UI } = loadVpn();
  for (const [verdict, health] of Object.entries(HEALTH)) {
    assert.equal(health.verdict, verdict);
    if (verdict === 'running') continue;
    const status = UI.homeStatus({ health, protection: PROTECTED, mode: 'vpn' });
    assert.equal(status.label, 'Not turned on yet', verdict);
    assert.equal(status.on, false);
    assert.doesNotMatch(`${status.title} ${status.detail}`, /\bready\b|\bprotected\b|everything is running/i, verdict);
  }
  const unsettled = [
    assessProtection({ verdict: 'unverified', checks: [{ id: 'vpn', ok: false, detail: '' }], provider: 'protonvpn' }),
    assessProtection({ verdict: 'unverified', checks: [{ id: 'entered-port', ok: false, detail: 'No port was entered.' }], provider: 'airvpn' }),
    assessProtection({ verdict: 'not-running', checks: [], provider: 'protonvpn' }),
    assessProtection({ verdict: 'seedbox-unverified', checks: [] }),
  ];
  for (const protection of unsettled) {
    const status = UI.homeStatus({ health: HEALTH.running, protection, mode: 'vpn' });
    assert.equal(status.label, 'Not turned on yet', protection.headline);
    assert.notEqual(status.tone, 'ok');
    assert.doesNotMatch(status.title, /^Running/);
    assert.match(status.title, /^[A-Z]/);
  }
});

test('Home says it is on only with proof, and never claims a VPN for a seedbox', () => {
  const { UI } = loadVpn();
  for (const protection of [PROTECTED, LIMITED]) {
    const status = UI.homeStatus({ health: HEALTH.running, protection, mode: 'vpn' });
    assert.deepEqual([status.label, status.on, status.tone], ['On and protected', true, 'ok']);
  }
  assert.equal(UI.homeStatus({ health: HEALTH.running, protection: LIMITED, mode: 'vpn' }).title, LIMITED.headline);

  const working = assessProtection({ verdict: 'seedbox-running', checks: [] });
  const seedbox = UI.homeStatus({ health: HEALTH.running, protection: working, mode: 'seedbox' });
  assert.equal(seedbox.label, 'On — downloads on your seedbox');
  for (const health of Object.values(HEALTH)) {
    const { label, title, detail } = UI.homeStatus({ health, protection: working, mode: 'seedbox' });
    assert.doesNotMatch(`${label} ${title}`, /VPN|protect/i);
    if (health.verdict === 'running') assert.doesNotMatch(detail, /VPN|protect/i);
  }

  const demo = UI.homeStatus({ health: HEALTH.running, protection: assessProtection({}, { demo: true }), mode: 'vpn', isDemo: true });
  assert.deepEqual([demo.label, demo.on], ['Sample only', false]);
  assert.match(demo.detail, /nothing was checked/);
});

test('Home draws its one status from homeStatus, and nothing is labelled Ready', () => {
  const app = read('app.js');
  assert.match(app, /const top = homeStatus\(data\)/);
  assert.equal(scripts.match(/status-pill/g).length, 1);
  assert.doesNotMatch(app, /function headline/);
  const { UI } = loadVpn();
  assert.match(UI.statusRow({ status: 'ok', label: 'Docker' }).textContent, /Checked$/);
  assert.doesNotMatch(scripts + words(html), /\bReady\b/);
});

test('Home cards have plain headings, app names beneath and worded buttons', () => {
  const home = views.get('dashboard');
  const [, list] = /<ul class="home-cards"[^>]*>([\s\S]*?)<\/ul>/.exec(home);
  const cards = [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.deepEqual(cards.map((c) => words(/<h2[^>]*>([\s\S]*?)<\/h2>/.exec(c)[1])), ['Downloads', 'Media library', 'Privacy tunnel']);
  assert.deepEqual(cards.map((c) => words(/<button[^>]*>([\s\S]*?)<\/button>/.exec(c)[1])), ['View downloads', 'Manage apps', 'View connection']);
  ['downloads', 'apps', 'connection'].forEach((name, i) => {
    assert.ok(cards[i].includes(`id="home-${name}-subtitle"`), name);
    assert.ok(read('app.js').includes(`$('home-${name}-subtitle').textContent`), name);
  });
  assert.doesNotMatch(list, /[›»→]/);
  assert.match(css, /\.home-cards \.button\s*\{[^}]*width: 100%[^}]*border: 2px solid/);
});

test('Home card words follow what is installed', () => {
  const { UI } = loadVpn();
  const services = [
    { id: 'gluetun', appName: 'Gluetun' }, { id: 'qbittorrent', appName: 'qBittorrent' }, { id: 'seedbox-pull', appName: 'seedbox-pull' },
    { id: 'sonarr', appName: 'Sonarr' }, { id: 'plex', appName: 'Plex' },
  ];
  assert.deepEqual({ ...UI.homeCards({ services, mode: 'vpn', vpn: { id: 'airvpn', name: 'AirVPN' } }) }, {
    downloads: 'qBittorrent', apps: 'Sonarr, Plex', connectionTitle: 'Privacy tunnel', connection: 'AirVPN',
  });
  assert.deepEqual({ ...UI.homeCards({ services, mode: 'seedbox', vpn: null, seedbox: { user: 'sam', host: 'box.example' } }) }, {
    downloads: 'qBittorrent on your seedbox', apps: 'Sonarr, Plex', connectionTitle: 'Seedbox connection', connection: 'sam@box.example',
  });
  assert.equal(UI.homeCards({ services: [], mode: 'vpn', vpn: { id: null, name: 'Unknown VPN provider' } }).connection, 'Encrypted routing');
  assert.equal(UI.homeCards({ services: [], mode: 'seedbox', seedbox: null }).connection, 'Encrypted copies home');
  assert.equal(UI.homeCards({ services: [], mode: 'vpn' }).apps, 'No media apps added');
  const live = UI.liveProgress({ state: 'copying', percent: 15, copiedBytes: 1.1e9, size: 7.4e9, details: { speedBps: 8.5e6, etaSeconds: 741 } }, 5000);
  assert.equal(live.estimated, true);
  assert.ok(live.percent > 15 && live.percent < 16, `live percent ${live.percent}`);
  assert.ok(live.etaSeconds < 741);
  const capped = UI.liveProgress({ state: 'downloading', percent: 99, copiedBytes: 99, size: 100, details: { speedBps: 1e9 } }, 60000);
  assert.equal(capped.percent, 99.9); // an estimate never says finished
  assert.equal(UI.liveProgress({ state: 'waiting', percent: 15, size: 100, details: { speedBps: 10 } }, 5000).estimated, false);
  assert.equal(UI.liveProgress({ state: 'copying', percent: 15, size: 100, details: {} }, 5000).estimated, false);
  assert.equal(UI.appsSummary([]), 'None added yet.');
});

test('Home says the app can be closed, and downloads say what their details hold', () => {
  assert.match(words(views.get('dashboard')), /You can close this app — your downloads and media apps keep running\./);
  assert.ok(read('app.js').includes("h('summary', {}, 'Show details — size, time left, where it saves')"));
});

test('sidebar rows are equal, large and high contrast, and amber is never a text colour', () => {
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].includes('.app-nav button'));
  const base = rules.find((m) => m[1].trim() === '.app-nav button')[2];
  assert.match(base, /min-height: 52px/);
  assert.match(base, /align-items: center/);
  assert.match(base, /[\s;]color: var\(--text\)/);
  assert.ok(Number(/font-size: ([\d.]+)rem/.exec(base)[1]) >= 1.0625);
  assert.ok(base.indexOf('font: inherit') < base.indexOf('font-size'), 'the shorthand does not undo the size');
  for (const [, selector, body] of rules) {
    if (body !== base) assert.doesNotMatch(body, /height|font-size|padding|--muted/, `${selector.trim()} keeps the same row`);
  }
  assert.doesNotMatch(css, /(?:^|[\s;{])color:\s*var\(--accent\)/);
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

test('the location step offers optional film and TV download folders', () => {
  const location = views.get('location');
  for (const id of ['movies-data-dir', 'pick-movies', 'clear-movies', 'tv-data-dir', 'pick-tv', 'clear-tv']) {
    assert.ok(location.includes(`id="${id}"`), id);
  }
  assert.match(words(location), /Leave blank to use the folder above/);
  assert.match(words(location), /copied instead/);
  assert.match(scripts, /\['Film downloads', choices\.moviesDataDir, 'location'\]/);
  assert.match(scripts, /\['TV downloads', choices\.tvDataDir, 'location'\]/);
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
  assert.match(words(html), /no support or update schedule promised/i);
  assert.doesNotMatch(words(html), /contact us|get support|we will (?:fix|update|help)|report (?:a|this) (?:bug|problem)/i);
});

test('styles cover target size, focus, motion and colour scheme', () => {
  const rule = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(/,(?![^(]*\))/).some((s) => s.trim() === selector)).map((m) => m[2]).join(';');
  for (const selector of ['.button', 'select', 'input:not([type="checkbox"], [type="radio"])', 'summary', '.card', '.check-row label', '.steps li > *', '.app-nav button', '.error-summary a']) {
    const size = /min-height:\s*(\d+)px/.exec(rule(selector));
    assert.ok(size && Number(size[1]) >= 44, `${selector} is at least 44px tall`);
  }
  assert.match(rule(':focus-visible'), /outline:\s*[23]px solid/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{[^}]*animation: none/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
  assert.doesNotMatch(css, /(?:^|[\s;{])height:\s*\d+(?:vh|rem|em)[^}]*overflow:\s*hidden/, 'nothing clips text');
});

test('the sidebar becomes a row that scrolls sideways on narrow windows', () => {
  const narrow = css.slice(css.indexOf('@media (max-width: 48rem)'), css.indexOf('@media (prefers-reduced-motion'));
  assert.match(narrow, /\.layout\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(narrow, /\.app-nav ul\s*\{[^}]*display: flex[^}]*overflow-x: auto/);
  assert.match(narrow, /\.app-nav li\s*\{[^}]*flex: none/);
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
  vm.runInContext(`${read('ui.js')}\n${read('vpn.js')}\nthis.VPN = VPN; this.UI = UI;`, context);
  return { VPN: context.VPN, UI: context.UI, document };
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

test('the separate downloads sign-in is optional, masked and never shown once saved', () => {
  const text = words(views.get('wiring'));
  assert.match(text, /Downloads username \(if different\)/);
  assert.match(text, /Downloads password \(if different\)/);
  assert.match(html, /<input type="password" id="wiring-http-password" autocomplete="off"/);
  const app = read('app.js');
  assert.match(app, /placeholder = httpPasswordSeparate \? 'Saved\. Leave blank to keep it' : ''/);
  assert.match(app, /httpUser !== \(qbtUsername \|\| user\) \? httpUser : ''/);
});

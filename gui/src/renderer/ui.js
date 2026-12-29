'use strict';

// Small building blocks shared by every screen. Text is always set as text,
// never as HTML, so nothing from Docker or a log can become markup.
const UI = (() => {
  const $ = (id) => document.getElementById(id);

  function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  }

  const SHAPES = {
    'check-circle': ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M8 12.2l2.8 2.8L16 9.5'],
    clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7.5V12l3 2'],
    'stop-circle': ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M9 9h6v6H9z'],
    'alert-triangle': ['M12 4L2.8 19.5h18.4z', 'M12 10v4.2', 'M12 16.9v.1'],
    'x-circle': ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M9 9l6 6', 'M15 9l-6 6'],
    info: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 11v5', 'M12 7.9v.1'],
    circle: ['M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z'],
    spinner: ['M12 3a9 9 0 1 0 9 9'],
  };

  /** Icons always sit beside words, so assistive technology skips them. */
  function icon(name, tone = 'muted') {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    const attributes = {
      viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
      class: `icon tone-${tone}${name === 'spinner' ? ' icon-spin' : ''}`,
    };
    for (const [key, value] of Object.entries(attributes)) svg.setAttribute(key, value);
    for (const d of SHAPES[name] ?? SHAPES.info) {
      const shape = document.createElementNS(NS, 'path');
      shape.setAttribute('d', d);
      svg.append(shape);
    }
    return svg;
  }

  const STATUS = {
    ok: ['check-circle', 'ok', 'Checked'],
    problem: ['x-circle', 'danger', 'Needs fixing'],
    note: ['alert-triangle', 'warn', 'Worth checking'],
    waiting: ['clock', 'muted', 'Waiting'],
    pending: ['circle', 'muted', 'Waiting'],
    active: ['spinner', 'active', 'In progress'],
    done: ['check-circle', 'ok', 'Done'],
    failed: ['x-circle', 'danger', 'Did not finish'],
    passed: ['check-circle', 'ok', 'Passed'],
    unconfirmed: ['alert-triangle', 'warn', 'Not confirmed'],
    running: ['check-circle', 'ok', 'Running'],
    starting: ['clock', 'active', 'Starting'],
    stopped: ['stop-circle', 'muted', 'Stopped'],
    attention: ['alert-triangle', 'warn', 'Needs attention'],
    entered: ['info', 'muted', 'Entered, not tested'],
    limited: ['alert-triangle', 'warn', 'Not available'],
    soon: ['clock', 'warn', 'Runs out soon'],
    expired: ['x-circle', 'danger', 'Run out'],
  };

  /** One row: icon, name, detail, status in words, then any buttons. */
  function statusRow({ status, label, detail, text, actions = [] }) {
    const [name, tone, words] = STATUS[status];
    return h('li', {},
      icon(name, tone),
      h('div', { class: 'status-main' }, h('strong', {}, label), detail ? h('p', {}, detail) : null),
      h('span', { class: `status-text tone-${tone}` }, text ?? words),
      actions.length ? h('div', { class: 'row-actions' }, actions) : null);
  }

  /** Swap a container's content without losing the user's place in it. */
  function replace(container, nodes) {
    const key = container.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    container.replaceChildren(...[nodes].flat());
    if (key) [...container.querySelectorAll('[data-key]')].find((el) => el.dataset.key === key)?.focus();
  }

  function notice(tone, ...paragraphs) {
    return h('div', { class: `notice notice-${tone}` }, paragraphs.map((p) => h('p', {}, p)));
  }

  function announce(text) {
    if ($('announcer').textContent !== text) $('announcer').textContent = text;
  }

  /** Mark a field as wrong (or right again, with no message). */
  function setFieldError(input, message = '') {
    // Radio buttons share one message for the whole group.
    const slot = $(input.dataset.error ?? `${input.id}-error`);
    slot.textContent = message;
    slot.hidden = !message;
    if (message) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }

  /**
   * Show every problem with a form: a summary that takes focus, and the same
   * words beside each field. `problems` is [{ input, message }].
   */
  function showFormErrors(form, problems) {
    clearFormErrors(form);
    const summary = form.querySelector('.error-summary');
    const items = problems.map(({ input, message }) => {
      if (!input) return h('li', {}, message);
      setFieldError(input, message);
      const details = input.closest('details');
      if (details) details.open = true;
      return h('li', {}, h('a', {
        href: `#${input.id}`,
        onclick(event) {
          event.preventDefault();
          input.focus();
        },
      }, message));
    });
    summary.replaceChildren(h('h2', {}, 'There is a problem'), h('ul', {}, items));
    summary.hidden = false;
    summary.focus();
  }

  function clearFormErrors(form) {
    const summary = form.querySelector('.error-summary');
    summary.hidden = true;
    summary.replaceChildren();
    for (const input of form.querySelectorAll('[aria-invalid]')) setFieldError(input);
  }

  /** An explained problem with one button that helps. */
  function problemBox(error, { fixLabel = error.fixLabel, onFix, primary = true } = {}) {
    return h('div', { class: 'problem', role: 'alert', tabindex: '-1' },
      h('h2', {}, error.title),
      h('p', {}, error.whatHappened),
      h('p', {}, error.why),
      onFix ? h('div', { class: 'actions' }, h('button', {
        type: 'button', class: `button${primary ? ' button-primary' : ''}`, onclick: onFix, dataset: { key: 'fix' },
      }, fixLabel)) : null,
      error.technical ? h('details', {}, h('summary', {}, 'Technical details'), h('pre', {
        tabindex: '0', role: 'region', 'aria-label': 'Technical details',
      }, error.technical)) : null);
  }

  /** Look unavailable but stay reachable by keyboard, so focus is not lost. */
  function setBusy(button, busy, label) {
    if (busy) {
      button.dataset.label ??= button.textContent;
      if (label) button.textContent = label;
      button.setAttribute('aria-disabled', 'true');
    } else {
      if (button.dataset.label) button.textContent = button.dataset.label;
      delete button.dataset.label;
      button.removeAttribute('aria-disabled');
    }
  }

  const listNames = (names) => new Intl.ListFormat('en', { type: 'conjunction' }).format(names);
  const gigabytes = (bytes) => `${Math.floor(bytes / 1e9).toLocaleString('en')} GB`;

  // Pages drawn from the live status, which refresh while they are open.
  const LIVE_PAGES = ['dashboard', 'downloads', 'apps', 'connection', 'settings', 'help'];
  const NAV_PARENTS = {
    wiring: 'apps', services: 'apps',
    vpn: 'connection', port: 'connection', login: 'connection', seedbox: 'connection', providers: 'connection', connect: 'connection', 'confirm-provider': 'connection',
    update: 'settings', restore: 'settings', transcoding: 'settings', uninstall: 'settings',
  };

  /** The page to mark in the navigation, or null where it is not shown. */
  function navPage(view, inWizard = false) {
    if (inWizard) return null;
    return NAV_PARENTS[view] ?? ([...LIVE_PAGES, 'logs'].includes(view) ? view : null);
  }

  function downloadsSummary({ items = [], errors = [], totalSpeedBps = null } = {}) {
    const attention = items.filter((i) => i.state === 'attention').length;
    const parts = [items.length ? `${items.length} in progress` : 'None in progress'];
    if (totalSpeedBps) parts.push(`${(totalSpeedBps / 1e6).toFixed(1)} MB/s`);
    if (attention) parts.push(`${attention} ${attention === 1 ? 'needs' : 'need'} attention`);
    if (errors.length) parts.push('some could not be checked');
    return `${parts.join(', ')}.`;
  }

  /**
   * Between the five-second checks, move an active download forward at its
   * last measured speed so progress feels live. This is an estimate, capped
   * below complete: only a real check may say a download finished, and a
   * stale or speedless item does not move at all.
   */
  function liveProgress(item, elapsedMs) {
    const speed = item?.details?.speedBps;
    const size = item?.size ?? item?.details?.size;
    const done = item?.copiedBytes ?? item?.details?.downloadedBytes
      ?? (size && item?.percent != null ? (size * item.percent) / 100 : null);
    if (!['copying', 'downloading'].includes(item?.state) || !speed || !size || done == null || !(elapsedMs > 0)) {
      return { percent: item?.percent ?? null, doneBytes: done, etaSeconds: item?.details?.etaSeconds ?? null, estimated: false };
    }
    const moved = Math.min(done + (speed * elapsedMs) / 1000, size * 0.999);
    return {
      percent: Math.min(99.9, Math.floor((moved / size) * 1000) / 10),
      doneBytes: moved,
      etaSeconds: Math.max(0, Math.round((size - moved) / speed)),
      estimated: moved > done,
    };
  }

  const appsSummary = (services) => (services.length
    ? `${services.filter((s) => s.state === 'running').length} of ${services.length} running.` : 'None added yet.');

  /** Every check that can pass with this provider has passed. */
  const settled = (protection) => Boolean(protection?.confirmed || protection?.limited);

  /** The protection headline without "Running, but", which would argue with the label on Home. */
  const protectionTitle = ({ headline }) => headline.replace(/^Running, but (.)/, (_, first) => first.toUpperCase());

  /**
   * The one status Home may show: a label, and a title and detail that agree
   * with it. "On" needs running apps and proof of protection, not just one.
   */
  function homeStatus({ health, protection, mode, isDemo }) {
    const tones = { starting: 'active', 'needs-attention': 'warn' };
    if (isDemo) {
      return { on: false, label: 'Sample only', icon: 'info', tone: 'muted', title: health.headline, detail: `${health.detail} ${protection.detail}` };
    }
    if (health.verdict !== 'running') {
      return {
        on: false, label: 'Not turned on yet', icon: health.icon, tone: tones[health.verdict] ?? 'muted',
        title: health.verdict === 'starting' ? 'Your apps are starting' : health.headline, detail: health.detail,
      };
    }
    if (!settled(protection)) {
      return { on: false, label: 'Not turned on yet', icon: 'alert-triangle', tone: 'warn', title: protectionTitle(protection), detail: protection.detail };
    }
    return {
      on: true, label: mode === 'seedbox' ? 'On — downloads on your seedbox' : 'On and protected', icon: 'check-circle', tone: 'ok',
      title: protection.limited ? protection.headline : health.headline, detail: protection.detail,
    };
  }

  /** The apps behind the "Media library" card: all but downloads and how they connect. */
  const mediaApps = (services) => services.filter((s) => !['qbittorrent', 'gluetun', 'seedbox-pull'].includes(s.id));

  /** Words for the Home cards that depend on what is installed. */
  function homeCards({ services, mode, vpn, seedbox }) {
    const apps = mediaApps(services).map((s) => s.appName ?? s.plainName);
    const onSeedbox = mode === 'seedbox';
    const account = seedbox?.host ? [seedbox.user, seedbox.host].filter(Boolean).join('@') : 'Encrypted copies home';
    return {
      downloads: onSeedbox ? 'qBittorrent on your seedbox' : 'qBittorrent',
      apps: apps.join(', ') || 'No media apps added',
      connectionTitle: onSeedbox ? 'Seedbox connection' : 'Privacy tunnel',
      connection: onSeedbox ? account : (vpn?.id && vpn.name) || 'Encrypted routing',
    };
  }

  function appUpdateWords({ current, latest, available, canInstall, isDemo }) {
    if (isDemo) return ['muted', 'Demo: updates are not checked, and nothing is downloaded.'];
    if (!latest) return ['muted', 'No version has been published yet.'];
    if (!available) return ['ok', `You have the newest version, ${current}.`];
    if (!canInstall) return ['warn', `Version ${latest} is out, but there is no file for this computer yet. Try again later.`];
    return ['ok', `Version ${latest} is available. You have ${current}.`];
  }

  function appUpdateNextSteps({ version, file }, platform) {
    if (platform === 'win32') return [`Version ${version} is installing in place.`, 'Stack Setup closes now and reopens as the new version. Your settings, setup, downloads and media are kept exactly as they are. If the update does not finish, the old version and its settings are put back.'];
    if (platform === 'darwin') return [`Version ${version} is open in a new window.`, 'Quit Stack Setup, drag the new one to Applications and choose Replace. Your settings, setup, downloads and media are kept.'];
    return [`Version ${version} replaced this app in place.`, 'Close Stack Setup and open it again to use the new version. Your settings, setup, downloads and media are kept exactly as they are.'];
  }

  return {
    LIVE_PAGES, navPage, downloadsSummary, liveProgress, appsSummary, settled, protectionTitle, homeStatus, mediaApps, homeCards, appUpdateWords, appUpdateNextSteps,
    $, h, icon, statusRow, replace, notice, announce, setFieldError, showFormErrors, clearFormErrors, problemBox, setBusy, listNames, gigabytes,
  };
})();

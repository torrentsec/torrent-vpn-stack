'use strict';

(() => {
  const {
    $, h, icon, statusRow, replace, notice, announce, setFieldError, showFormErrors, clearFormErrors, problemBox, setBusy, listNames, gigabytes,
    LIVE_PAGES, navPage, downloadsSummary, confirmedProgress, appsSummary, settled, protectionTitle, homeStatus, mediaApps, homeCards, appUpdateWords, appUpdateNextSteps,
  } = UI;
  const { api } = window;

  const stepsFor = (mode) => [
    ['welcome', 'Welcome'],
    ['check', 'Check this computer'],
    ['mode', 'Where downloads happen'],
    ...(mode === 'seedbox'
      ? [['seedbox-providers', 'Choose your seedbox'], ['seedbox', 'Connect your seedbox']]
      : [['providers', 'Choose your VPN'], ['connect', 'Connect your VPN']]),
    ['services', 'Choose what to install'],
    ['location', 'Choose where files live'],
    ['review', 'Review and install'],
  ];
  const DOCS = {
    install: {
      win32: 'https://docs.docker.com/desktop/setup/install/windows-install/',
      darwin: 'https://docs.docker.com/desktop/setup/install/mac-install/',
      linux: 'https://docs.docker.com/engine/install/',
    },
    update: {
      win32: 'https://docs.docker.com/desktop/setup/install/windows-install/',
      darwin: 'https://docs.docker.com/desktop/setup/install/mac-install/',
      linux: 'https://docs.docker.com/compose/install/linux/',
    },
    permission: 'https://docs.docker.com/engine/install/linux-postinstall/',
  };
  const REFRESH_MS = 5000; // dashboard poll: download progress should feel live

  let state = null; // what the main process knows
  let view = 'welcome';
  let furthest = 0; // the last wizard step reached
  let toReview = false; // came from a "Change" link on the review screen
  let changing = false; // the app chooser was opened from the dashboard
  let switching = null; // VPN details for "Change VPN provider", until it is done or left
  let changingSeedbox = false; // the seedbox form was opened from the dashboard
  let connectToken = null; // which VPN details the connect form was drawn for
  let choices = null; // wizard answers, only ever kept in memory
  let running = null; // the operation shown on the progress screen
  let dashboard = null;
  let dashboardKey = '';
  const openDownloadDetails = new Set(); // expanded Details survive the 5s poll
  let downloadsAt = 0; // when the last real download check landed
  let downloadsStale = false;
  const shownPercent = new Map(); // bar position last check, for the glide

  const service = (id) => state.services.find((s) => s.id === id);
  const plainNames = (ids) => ids.map((id) => service(id).plainName);
  const alwaysOn = (mode = choices?.mode ?? dashboard?.mode ?? state.install?.mode ?? 'vpn') => (mode === 'seedbox' ? ['seedbox-pull'] : ['qbittorrent', 'gluetun']);
  const providerById = (id) => state.providers.list.find((p) => p.id === id);
  const newVpn = (provider = null) => ({
    provider, fields: {}, portType: null, noPortAccepted: false, warnings: [], incoming: '', token: {},
  });
  const vpnDraft = () => switching ?? choices.vpn;
  const vpnRequest = ({ provider, fields, portType, noPortAccepted }) => ({ provider, fields, portType, noPortAccepted });
  const stepIndex = (name) => stepsFor(choices?.mode).findIndex(([id]) => id === name);
  const openPage = (url) => window.open(url, '_blank', 'noreferrer');

  /** Ask the main process. Failures become an error in the usual shape. */
  async function ask(name, request) {
    try {
      return await api[name](request);
    } catch {
      return {
        ok: false,
        error: {
          id: 'internal', title: 'Something did not work', whatHappened: 'The app could not finish that request.', why: 'Try again. If it keeps happening, restart the app.', fixLabel: 'Try again', fixAction: 'retry', technical: '',
        },
      };
    }
  }

  function freshChoices() {
    return {
      mode: null,
      vpn: newVpn(state.lastProvider),
      seedbox: {
        provider: null, host: '', port: 22, user: '', remoteDir: '/downloads/completed',
        qbtUrl: '', qbtUsername: '', keySource: 'generated', keyPath: '', tested: false, publicKey: '',
      },
      preset: 'tv-and-films',
      services: [...state.presets['tv-and-films']],
      installDir: state.defaults.installDir,
      dataDir: state.defaults.dataDir,
      customDataDir: false,
      moviesDataDir: '',
      tvDataDir: '',
      qbtPort: state.defaults.qbtPort,
      allowNetwork: false,
    };
  }

  // ---------------------------------------------------------------- Screens

  const onEnter = {
    welcome: renderWelcome,
    check: () => runChecks(),
    mode: renderMode,
    providers: renderProviders,
    connect: renderConnect,
    'seedbox-providers': renderSeedboxProviders,
    seedbox: renderSeedbox,
    'confirm-provider': renderSwitch,
    services: renderServices,
    location: renderLocation,
    review: renderReview,
    ...Object.fromEntries(LIVE_PAGES.map((page) => [page, () => refreshDashboard()])),
    wiring: renderWiring,
    transcoding: renderTranscoding,
    vpn: renderVpn,
    port: renderPort,
    login: renderLogin,
    logs: renderLogs,
    uninstall: renderUninstall,
  };

  const onLivePage = () => LIVE_PAGES.includes(view);

  async function show(name, { focus = true } = {}) {
    if (name === 'seedbox-change') {
      changingSeedbox = true;
      name = 'seedbox';
    } else if (name === 'seedbox') {
      changingSeedbox = false;
    }
    if (name === 'change-services') {
      changing = true;
      name = 'services';
    } else if (name === 'services') {
      changing = false;
    }
    const asked = name;
    if (name === 'change-provider') {
      switching = newVpn();
      name = 'providers';
    } else if (switching && !['providers', 'connect', 'confirm-provider', 'progress'].includes(name)) {
      switching = null; // left part-way, so forget what was typed
      clearConnect();
    }
    if ((name === 'connect' && !vpnDraft().provider) || (name === 'confirm-provider' && !switching)) name = 'providers';
    if (view === 'done' && name !== 'done') forgetPassword();
    // Old messages should not greet someone who comes back later.
    if (onLivePage() && name !== view) $('dashboard-message').replaceChildren();
    if (view === 'welcome' && name !== 'welcome') $('uninstall-result')?.remove();
    view = name;
    delete document.body.dataset.ready;

    const step = switching || (changing && name === 'services') || (changingSeedbox && name === 'seedbox') ? -1 : stepIndex(name === 'progress' && running?.name === 'install' ? 'review' : name);
    if (step > furthest) furthest = step;
    renderSteps(step);
    for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== name;
    const heading = document.querySelector(`[data-view="${name}"] h1`);
    // One message box and one error box, shown on whichever live page is open.
    if (onLivePage()) heading.after($('dashboard-message'), $('dashboard-error'));
    const entering = onEnter[name]?.();
    document.title = `${heading.textContent}${step >= 0 ? ` – Step ${step + 1} of ${stepsFor(choices?.mode).length}` : ''} – ${state.appName}`;
    window.scrollTo(0, 0);
    if (focus) heading.focus({ preventScroll: true });
    await entering;
    if (view === name) document.body.dataset.ready = changing && name === 'services' ? 'change-services' : asked;
  }

  function renderSteps(step) {
    const inWizard = step >= 0;
    const page = navPage(view, inWizard);
    $('steps').hidden = !inWizard;
    $('app-nav').hidden = !page;
    $('layout').classList.toggle('single', !inWizard && !page);
    for (const button of $('app-nav').querySelectorAll('[data-go]')) {
      if (button.dataset.go === page) {
        button.setAttribute('aria-current', 'page');
        button.scrollIntoView({ block: 'nearest', inline: 'nearest' }); // the narrow layout scrolls sideways
      } else button.removeAttribute('aria-current');
    }
    if (!inWizard) return;
    const steps = stepsFor(choices?.mode);
    $('step-count').textContent = `Step ${step + 1} of ${steps.length}`;
    $('step-progress').max = steps.length;
    $('step-progress').value = step + 1;
    $('step-list').replaceChildren(...steps.map(([id, label], i) => {
      const reachable = i < step && !running;
      const mark = icon(i < step ? 'check-circle' : 'circle', i < step ? 'ok' : i === step ? 'active' : 'muted');
      return h('li', { 'aria-current': i === step ? 'step' : null },
        h(reachable ? 'button' : 'span', reachable ? { type: 'button', dataset: { go: id } } : {}, mark, h('span', {}, label)));
    }));
  }

  /** Move on, or straight back to the review if that is where they came from. */
  function next(name) {
    const target = toReview ? 'review' : name;
    toReview = false;
    show(target);
  }

  // 1 -------------------------------------------------------------- Welcome
  function renderWelcome() {
    const existing = state.install;
    $('welcome-existing').hidden = !existing;
    $('welcome-existing-path').textContent = existing?.installDir ?? '';
    $('welcome-needs').hidden = Boolean(existing);
    $('open-dashboard').hidden = !existing;
    $('get-started').hidden = Boolean(existing);
    $('try-demo').hidden = state.demo;
    $('demo-explained').hidden = state.demo;
  }

  async function setDemo(on) {
    const result = await ask('setDemo', { on });
    if (!result.ok) return;
    await loadState();
    show(on ? 'check' : 'welcome');
  }

  async function loadState() {
    const result = await ask('getState');
    if (!result.ok) return result;
    state = result.data;
    choices = freshChoices();
    furthest = 0;
    toReview = false;
    dashboard = null;
    dashboardKey = '';
    $('app-version').textContent = state.version;
    $('app-update-message').replaceChildren();
    $('task-install-app-update').hidden = true;
    $('demo-banner').hidden = !state.demo;
    $('leave-demo').hidden = state.demoForced;
    switching = null;
    clearConnect();
    renderServiceCards();
    return result;
  }

  async function refreshState() {
    const result = await ask('getState');
    if (result.ok) state = result.data;
  }

  // 2 ---------------------------------------------------- Check this computer
  let checking = 0;
  async function runChecks() {
    checking += 1;
    const mine = checking;
    $('check-error').replaceChildren();
    $('check-blocked').hidden = true;
    setBusy($('check-continue'), true);
    setBusy($('check-again'), true, 'Checking…');
    replace($('check-rows'), statusRow({ status: 'active', label: 'Checking this computer', detail: 'This takes a few seconds.' }));
    const result = await ask('checkComputer', { services: choices.services, qbtPort: choices.qbtPort, dataDir: choices.dataDir, mode: choices.mode ?? state.install?.mode ?? 'vpn' });
    if (mine !== checking) return;
    setBusy($('check-again'), false);
    if (!result.ok) {
      $('check-rows').replaceChildren();
      $('check-error').replaceChildren(problemBox(result.error, { onFix: () => runChecks(), primary: false }));
      return;
    }
    const { rows, canContinue } = result.data;
    replace($('check-rows'), rows.map((row) => statusRow({
      ...row, text: null, actions: row.fix ? [checkFix(row.fix)] : [],
    })));
    setBusy($('check-continue'), !canContinue);
    $('check-blocked').hidden = canContinue;
    announce(canContinue ? 'Checks finished. You can continue.' : 'Checks finished. Something needs fixing before you can continue.');
  }

  function checkFix({ fixLabel, fixAction }) {
    const url = {
      'install-docker': DOCS.install[state.platform] ?? DOCS.install.linux,
      'update-docker': DOCS.update[state.platform] ?? DOCS.update.linux,
      'open-docker-permission-help': DOCS.permission,
    }[fixAction];
    if (url) {
      return h('a', { class: 'button', href: url, target: '_blank', rel: 'noreferrer' }, fixLabel, h('span', { class: 'visually-hidden' }, ' (opens in your browser)'));
    }
    if (fixAction === 'start-docker') return h('button', { type: 'button', class: 'button', onclick: startDocker }, fixLabel);
    return h('a', { class: 'button', href: DOCS.install[state.platform] ?? DOCS.install.linux, target: '_blank', rel: 'noreferrer' }, 'Open Docker help');
  }

  async function startDocker() {
    const result = await ask('openDocker');
    const opened = result.ok && result.data.opened;
    const message = opened
      ? 'Docker is opening. Give it a minute, then try again.'
      : `This app could not open Docker for you. ${state.platform === 'linux' ? 'Start it with: sudo systemctl start docker' : 'Open Docker Desktop from your list of programs, then try again.'}`;
    const place = onLivePage() ? 'dashboard-message' : view === 'check' ? 'check-error' : 'progress-error';
    const box = notice(opened ? 'ok' : 'warn', message);
    if (place === 'progress-error') $(place).append(box);
    else $(place).replaceChildren(box);
    announce(message);
  }


  // ------------------------------------------------- Where downloads happen
  function renderMode() {
    clearFormErrors($('mode-form'));
    for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === choices.mode;
  }

  function submitMode(event) {
    event.preventDefault();
    const picked = document.querySelector('input[name="mode"]:checked');
    if (!picked) {
      showFormErrors($('mode-form'), [{ input: $('mode-vpn'), message: 'Choose where downloads should happen.' }]);
      return;
    }
    choices.mode = picked.value;
    next(choices.mode === 'seedbox' ? 'seedbox-providers' : 'providers');
  }

  // ------------------------------------------------------ Choose your seedbox
  function renderSeedboxProviders() {
    clearFormErrors($('seedbox-providers-form'));
    $('seedbox-provider-cards').replaceChildren(...state.seedboxProviders.map((provider) => (
      h('label', { class: 'card', for: `seedbox-provider-${provider.id}` },
        h('input', { type: 'radio', id: `seedbox-provider-${provider.id}`, name: 'seedbox-provider', value: provider.id, checked: provider.id === choices.seedbox.provider ? '' : null }),
        h('span', { class: 'card-title' }, provider.displayName),
        h('span', { class: 'card-text' }, `${provider.price} · ${provider.storage}`),
        h('span', { class: 'card-text' }, provider.traffic),
        h('span', { class: 'card-text' }, provider.drawback)))));
    for (const radio of document.querySelectorAll('input[name="seedbox-provider"]')) {
      radio.checked = radio.value === choices.seedbox.provider;
    }
  }

  function submitSeedboxProviders(event) {
    event.preventDefault();
    const picked = document.querySelector('input[name="seedbox-provider"]:checked');
    if (!picked) {
      showFormErrors($('seedbox-providers-form'), [{ input: document.querySelector('input[name="seedbox-provider"]'), message: 'Choose a seedbox to continue.' }]);
      return;
    }
    choices.seedbox.provider = picked.value;
    show('seedbox');
  }

  // ----------------------------------------------------- Connect your seedbox
  const seedboxDraft = () => (changingSeedbox ? dashboardSeedbox : choices.seedbox);
  let dashboardSeedbox = null;

  async function renderSeedbox() {
    clearFormErrors($('seedbox-form'));
    $('seedbox-test-result').replaceChildren();
    if (changingSeedbox) {
      const saved = await ensureSettings();
      if (view !== 'seedbox') return;
      dashboardSeedbox = {
        provider: 'other', ...saved.seedbox, keySource: 'keep', keyPath: '', tested: true, publicKey: '',
      };
    }
    const draft = seedboxDraft();
    const provider = state.seedboxProviders.find((p) => p.id === draft.provider);
    $('seedbox-title').textContent = changingSeedbox ? 'Change seedbox details' : 'Connect your seedbox';
    $('seedbox-api-hint').textContent = provider?.apiHint ?? '';
    $('seedbox-host').value = draft.host;
    $('seedbox-port').value = String(draft.port || 22);
    $('seedbox-user').value = draft.user;
    $('seedbox-remote-dir').value = draft.remoteDir;
    $('seedbox-qbt-url').value = draft.qbtUrl;
    $('seedbox-qbt-username').value = draft.qbtUsername;
    $('seedbox-key-keep-card').hidden = !changingSeedbox;
    for (const radio of document.querySelectorAll('input[name="seedbox-key"]')) radio.checked = radio.value === draft.keySource;
    $('seedbox-public-key').value = draft.publicKey ?? '';
    $('seedbox-key-path').value = draft.keyPath ?? '';
    $('seedbox-submit').textContent = changingSeedbox ? 'Save and reconnect' : 'Continue';
    $('seedbox-back').textContent = changingSeedbox ? 'Cancel' : 'Back';
    updateSeedboxKeyBoxes();
  }

  function readSeedboxForm() {
    const draft = seedboxDraft();
    Object.assign(draft, {
      host: $('seedbox-host').value.trim(),
      port: Number($('seedbox-port').value) || 0,
      user: $('seedbox-user').value.trim(),
      remoteDir: $('seedbox-remote-dir').value.trim(),
      qbtUrl: $('seedbox-qbt-url').value.trim(),
      qbtUsername: $('seedbox-qbt-username').value.trim(),
      keySource: document.querySelector('input[name="seedbox-key"]:checked')?.value ?? 'generated',
      keyPath: $('seedbox-key-path').value,
    });
    return draft;
  }

  const seedboxRequest = (draft) => ({
    provider: draft.provider, host: draft.host, port: draft.port, user: draft.user,
    remoteDir: draft.remoteDir, qbtUrl: draft.qbtUrl, qbtUsername: draft.qbtUsername,
    keySource: draft.keySource, keyPath: draft.keyPath,
  });

  function updateSeedboxKeyBoxes() {
    const source = document.querySelector('input[name="seedbox-key"]:checked')?.value;
    $('seedbox-public-key-box').hidden = source !== 'generated' || !$('seedbox-public-key').value;
    $('seedbox-key-file-box').hidden = source !== 'existing';
  }

  async function generateKey() {
    const result = await ask('generateSeedboxKey');
    if (!result.ok) {
      $('seedbox-test-result').replaceChildren(notice('warn', `${result.error.whatHappened} ${result.error.why}`));
      return;
    }
    seedboxDraft().publicKey = result.data.publicKey;
    seedboxDraft().tested = false;
    $('seedbox-public-key').value = result.data.publicKey;
    updateSeedboxKeyBoxes();
    announce('Key created. Add the public key to your seedbox, then test the connection.');
  }

  async function pickKeyFile() {
    const result = await ask('pickKeyFile');
    if (!result.ok || result.data.cancelled) return;
    $('seedbox-key-path').value = result.data.path;
    seedboxDraft().keyPath = result.data.path;
    seedboxDraft().tested = false;
  }

  async function checkSeedboxForm() {
    const draft = readSeedboxForm();
    const result = await ask('checkSeedbox', { seedbox: seedboxRequest(draft) });
    const problems = result.ok ? result.data.problems : [{ field: result.error.field, message: result.error.whatHappened }];
    const inputs = {
      host: 'seedbox-host', port: 'seedbox-port', user: 'seedbox-user', remoteDir: 'seedbox-remote-dir',
      qbtUrl: 'seedbox-qbt-url', qbtUsername: 'seedbox-qbt-username', keySource: 'seedbox-key-generated', keyPath: 'seedbox-key-path',
    };
    if (problems.length) {
      showFormErrors($('seedbox-form'), problems.map(({ field, message }) => ({ input: $(inputs[field] ?? 'seedbox-host'), message })));
      return null;
    }
    clearFormErrors($('seedbox-form'));
    return draft;
  }

  async function testSeedbox({ replaceHostKey = false } = {}) {
    const draft = await checkSeedboxForm();
    if (!draft) return;
    if (draft.keySource === 'generated' && !draft.publicKey) await generateKey();
    setBusy($('test-seedbox'), true, 'Testing…');
    const result = await ask('testSeedbox', { seedbox: seedboxRequest(draft), replaceHostKey });
    setBusy($('test-seedbox'), false);
    if (view !== 'seedbox') return;
    if (!result.ok) {
      draft.tested = false;
      $('seedbox-test-result').replaceChildren(notice('warn', `${result.error.whatHappened} ${result.error.why}`));
      return;
    }
    if (result.data.cancelled) return;
    const { ok, reason, detail, fingerprints = [], newFingerprints = [], api } = result.data;
    draft.tested = ok;
    const lines = [detail];
    const listed = (keys) => keys.map((k) => `${k.type} ${k.fingerprint}`).join(', ');
    if (fingerprints.length) lines.push(`Recorded seedbox identity: ${listed(fingerprints)}. Compare every one with your provider's if you can; they are recorded so a different server cannot pose as yours.`);
    if (newFingerprints.length) lines.push(`The server now shows: ${listed(newFingerprints)}. Ask your provider whether these are right.`);
    if (api?.notPublic) lines.push('The qBittorrent address is on a private network, so it was not tried.');
    else if (api) lines.push(api.reachable ? 'The qBittorrent address answers.' : 'The qBittorrent address did not answer. Check it before you rely on Sonarr and Radarr reaching it.');
    $('seedbox-test-result').replaceChildren(notice(ok ? 'ok' : 'warn', ...lines));
    if (reason === 'host-key-changed') {
      $('seedbox-test-result').append(h('button', { type: 'button', class: 'button', onclick: () => testSeedbox({ replaceHostKey: true }) }, 'Replace the recorded identity…'));
    }
    announce(detail);
  }

  async function submitSeedbox(event) {
    event.preventDefault();
    const draft = await checkSeedboxForm();
    if (!draft || view !== 'seedbox') return;
    if (!draft.tested && draft.keySource !== 'keep') {
      $('seedbox-test-result').replaceChildren(notice('warn', 'Test the connection first, so the key and the seedbox identity are recorded.'));
      $('test-seedbox').focus();
      return;
    }
    if (changingSeedbox) {
      runOperation({
        name: 'changeSeedbox', title: 'Reconnecting to your seedbox',
        request: { seedbox: seedboxRequest(draft) }, back: 'dashboard', message: 'Your seedbox details are saved.',
      });
      return;
    }
    next('services');
  }

  /** Sonarr/Radarr fields for the seedbox qBittorrent, from its address. */
  function seedboxWiringRows(seedbox) {
    if (!seedbox) return [];
    const api = seedbox.api;
    const rows = api ? [
      ['Host', api.host], ['Port', String(api.port)], ['Use SSL', api.ssl ? 'On' : 'Off'],
      ['URL Base', api.urlBase || '(leave empty)'],
    ] : [['qBittorrent address', seedbox.qbtUrl || 'Not entered']];
    rows.push(
      ['Username', seedbox.qbtUsername || 'Not entered'],
      ['Password', seedbox.qbtPasswordRemembered
        ? 'Remembered in the settings file on this computer'
        : 'Enter it in Sonarr and Radarr; it is not stored here'],
      ['Category', 'Set in each app; Connect my apps sets it for you'],
      ['Remote Path Mapping', `${seedbox.remoteDir}/  →  /data/torrents/`],
    );
    return rows.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, h('span', {}, value))));
  }

  // 3 -------------------------------------------------------- Choose your VPN
  async function renderProviders() {
    const forSwitch = Boolean(switching);
    $('providers-title').textContent = forSwitch ? 'Change VPN provider' : 'Choose your VPN';
    $('providers-lead').textContent = forSwitch
      ? 'Choose the VPN you want to move to. Nothing changes until you confirm.'
      : 'Choose the one you already pay for, or compare them here. The main difference is incoming connections, which other people need to download from you.';
    $('providers-cost').textContent = `${state.providers.costFact} Prices were checked in ${state.providers.checked}.`;
    $('providers-back').textContent = forSwitch ? 'Cancel' : 'Back';
    clearFormErrors($('providers-form'));
    const current = forSwitch ? (await ensureSettings()).provider : null;
    if (view !== 'providers') return;
    $('provider-cards').replaceChildren(...state.providers.list.map((p) => VPN.providerCard(p, {
      checked: p.id === vpnDraft().provider, checkedDate: state.providers.checked, inUse: p.id === current,
    })));
  }

  function submitProviders(event) {
    event.preventDefault();
    const radios = [...document.querySelectorAll('input[name="provider"]')];
    const picked = radios.find((radio) => radio.checked);
    let message = null;
    if (!picked) message = 'Choose a VPN to continue.';
    else if (switching && picked.value === savedSettings().provider) {
      message = `You already use ${providerById(picked.value).displayName}. Choose a different VPN, or go back and use “Change VPN details”.`;
    }
    if (message) {
      showFormErrors($('providers-form'), [{ input: picked ?? radios[0], message }]);
      return;
    }
    // One provider's details never work with another, so start again.
    if (vpnDraft().provider !== picked.value) Object.assign(vpnDraft(), newVpn(picked.value));
    show('connect');
  }

  // 4 ------------------------------------------------------- Connect your VPN
  const labelText = (input) => input.labels[0].textContent;

  function clearConnect() {
    connectToken = null;
    clearFormErrors($('connect-form'));
    $('connect-form').reset();
    $('connect-fields').replaceChildren();
  }

  function renderConnect() {
    const draft = vpnDraft();
    const provider = providerById(draft.provider);
    $('connect-title').textContent = `Connect ${provider.displayName}`;
    if (connectToken === draft.token) return; // keep what was typed
    clearConnect();
    connectToken = draft.token;
    $('connect-warnings').replaceChildren(...provider.warnings.map((w) => notice('warn', w)));
    $('connect-steps').replaceChildren(...VPN.steps(provider));
    $('connect-fields').replaceChildren(...VPN.newFields(provider, {
      prefix: 'connect', values: draft.fields, portType: draft.portType, demo: state.demo,
    }));
    VPN.updatePortFields($('connect-fields'));
    $('accept-field').hidden = provider.pfType !== 'none';
  }

  // The three forms for VPN details, and which rules the main process applies.
  const VPN_FORMS = {
    connect: { mode: 'new', provider: () => providerById(vpnDraft().provider), qbtPort: () => (switching ? savedSettings().qbtPort : choices.qbtPort) },
    vpn: { mode: 'edit', provider: () => providerById(savedSettings().provider), qbtPort: () => savedSettings().qbtPort },
    port: { mode: 'port', provider: () => providerById(savedSettings().provider), qbtPort: () => savedSettings().qbtPort },
  };
  const vpnInput = (name, field) => (field === 'noPortAccepted' ? $('accept-no-port') : $(`${name}-${field}`));

  function askAboutVpn(name) {
    const { mode, provider, qbtPort } = VPN_FORMS[name];
    const vpn = VPN.read($(`${name}-fields`), provider(), name === 'connect' && $('accept-no-port').checked);
    return ask('checkVpn', { vpn, mode, qbtPort: qbtPort() ?? state.defaults.qbtPort }).then((result) => ({ vpn, result }));
  }

  /** Check a whole form. Shows the problems, or returns the details. */
  async function checkVpnForm(name) {
    const form = $(`${name}-form`);
    const { vpn, result } = await askAboutVpn(name);
    const problems = result.ok ? result.data.problems : [{ field: result.error.field, message: result.error.whatHappened }];
    if (problems.length) {
      showFormErrors(form, problems.map(({ field, message }) => ({ input: vpnInput(name, field), message })));
      return null;
    }
    clearFormErrors(form);
    return { ...vpn, warnings: result.data.warnings, incoming: result.data.incoming };
  }

  /** Check one field when it is left, unless it is still empty. */
  async function checkVpnField(name, input) {
    if (!input.dataset.choice || !input.value.trim()) return;
    const { result } = await askAboutVpn(name);
    if (!result.ok || !input.isConnected) return;
    setFieldError(input, result.data.problems.find((p) => p.field === input.dataset.choice)?.message ?? '');
  }

  async function submitConnect(event) {
    event.preventDefault();
    const details = await checkVpnForm('connect');
    if (!details || view !== 'connect') return;
    Object.assign(vpnDraft(), details);
    if (switching) show('confirm-provider');
    else next('services');
  }

  const placesText = ({ serverCities, serverCountries, serverRegions }) => [serverCities, serverCountries, serverRegions]
    .map((s) => (s ?? '').trim()).filter(Boolean).join('; ') || 'Any place';

  /** What was chosen, for either review screen. */
  function vpnSummary(draft) {
    const provider = providerById(draft.provider);
    const given = provider.credentialFields.some((f) => f.required && draft.fields[f.choice]);
    return [
      ['VPN', provider.displayName, 'providers'],
      ['VPN sign-in', given ? 'Details added' : 'No details added', 'connect'],
      ['Incoming connections', draft.incoming, 'connect'],
      ['VPN location', placesText(draft.fields), 'connect'],
    ];
  }

  // ------------------------------------------- Change VPN provider: the review
  function renderSwitch() {
    const from = providerById(savedSettings().provider)?.displayName ?? 'Not recognised';
    $('switch-list').replaceChildren(...[['VPN now', from], ...vpnSummary(switching)].map(([name, value]) => h('div', {},
      h('dt', {}, name === 'VPN' ? 'New VPN' : name), h('dd', {}, h('span', {}, value)))));
    $('switch-warnings').replaceChildren(...switching.warnings.map((w) => notice('warn', w)));
    $('start-switch').textContent = state.demo ? 'Run demo change' : 'Change provider';
  }

  function startSwitch() {
    runOperation({
      name: 'changeProvider', title: 'Changing your VPN provider', request: { vpn: vpnRequest(switching) }, back: 'dashboard', advice: true, message: `Your VPN provider is now ${providerById(switching.provider).displayName}.`,
    });
  }

  // 5 -------------------------------------------------- Choose what to install
  function renderServiceCards() {
    $('service-cards').replaceChildren(...state.services.filter((s) => s.optional && !s.dockerSocketWarning).map((s) => (
      h('label', { class: 'card', for: `service-${s.id}` },
        h('input', { type: 'checkbox', id: `service-${s.id}`, name: 'service', value: s.id }),
        h('span', { class: 'card-title' }, s.plainName),
        h('span', { class: 'card-text' }, s.outcome),
        s.tradeoff ? h('span', { class: 'card-text' }, s.tradeoff) : null,
        h('span', { class: 'card-text' }, `${s.appName} · ${s.port ? `Port ${s.port}` : 'No web page'}`)))));
  }

  const serviceBoxes = () => [...document.querySelectorAll('input[name="service"]')];

  function presetFor(ids) {
    const match = Object.entries(state.presets).find(([, list]) => list.length === ids.length && list.every((id) => ids.includes(id)));
    return match ? match[0] : 'custom';
  }

  function renderServices() {
    const current = changing
      ? (dashboard?.services ?? state.install?.services.map((id) => ({ id })) ?? []).map((s) => s.id).filter((id) => service(id).optional)
      : choices.services;
    const preset = changing ? presetFor(current) : choices.preset;
    $('services-title').textContent = changing ? 'Change your apps' : 'Choose what to install';
    $('services-lead').textContent = changing
      ? 'Apps you remove are stopped. Their settings and your files are kept.'
      : 'You can change this at any time.';
    $('services-submit').textContent = changing ? 'Apply changes' : 'Continue';
    $('services-back').textContent = changing ? 'Cancel' : 'Back';
    $(`preset-${preset}`).checked = true;
    for (const box of serviceBoxes()) box.checked = current.includes(box.value);
    updateServices();
  }

  const chosenPreset = () => document.querySelector('input[name="preset"]:checked').value;
  const chosenServices = () => (chosenPreset() === 'custom'
    ? serviceBoxes().filter((box) => box.checked).map((box) => box.value)
    : [...state.presets[chosenPreset()]]);

  function updateServices(event) {
    const preset = chosenPreset();
    if (event?.target.name === 'preset' && preset !== 'custom') {
      // "Choose myself" then starts from the preset looked at last.
      for (const box of serviceBoxes()) box.checked = state.presets[preset].includes(box.value);
    }
    $('custom-services').hidden = preset !== 'custom';
    const all = [...alwaysOn(), ...chosenServices()];
    $('services-summary').textContent = `${all.length} apps: ${listNames(plainNames(all))}.`;
  }

  function submitServices(event) {
    event.preventDefault();
    const services = chosenServices();
    if (changing) {
      runOperation({ name: 'changeServices', title: 'Changing your apps', request: { services }, back: 'dashboard', message: 'Your apps have been changed.' });
      return;
    }
    choices.preset = chosenPreset();
    choices.services = services;
    next('location');
  }

  // 6 ------------------------------------------------- Choose where files live
  const FOLDER_CHOICES = { install: 'installDir', data: 'dataDir', movies: 'moviesDataDir', tv: 'tvDataDir' };

  function showFolders() {
    for (const name of Object.values(FOLDER_CHOICES)) $(FIELD_INPUTS[name]).value = choices[name];
  }

  function renderLocation() {
    showFolders();
    $('location-drives').open = Boolean(choices.moviesDataDir || choices.tvDataDir);
    $('qbt-port').value = String(choices.qbtPort);
    $('qbt-port').closest('.field').hidden = choices.mode === 'seedbox';
    $('allow-network').checked = choices.allowNetwork;
    $('allow-network-warning').hidden = !choices.allowNetwork;
    clearFormErrors($('location-form'));
    checkFolders();
  }

  const FIELD_INPUTS = {
    installDir: 'install-dir', dataDir: 'data-dir', moviesDataDir: 'movies-data-dir', tvDataDir: 'tv-data-dir', qbtPort: 'qbt-port',
  };

  async function checkFolders() {
    const result = await ask('checkFolders', {
      installDir: choices.installDir, dataDir: choices.dataDir, moviesDataDir: choices.moviesDataDir, tvDataDir: choices.tvDataDir, qbtPort: choices.qbtPort, services: choices.services,
      mode: choices.mode ?? 'vpn', seedbox: choices.mode === 'seedbox' ? seedboxRequest(choices.seedbox) : null,
    });
    if (result.ok) {
      const { freeBytes, isDemo } = result.data;
      $('free-space').textContent = freeBytes === null ? 'Free space could not be read.'
        : `${isDemo ? 'Sample: ' : ''}${gigabytes(freeBytes)} free on this drive. Films and shows can use several GB each.`;
    }
    return result;
  }

  async function pick(kind) {
    const current = choices[FOLDER_CHOICES[kind]] || choices.dataDir;
    const result = await ask('pickFolder', { kind, current });
    if (!result.ok || result.data.cancelled) return;
    if (kind === 'install') {
      choices.installDir = result.data.path;
      if (!choices.customDataDir) choices.dataDir = result.data.dataDir;
    } else {
      choices[FOLDER_CHOICES[kind]] = result.data.path;
      if (kind === 'data') choices.customDataDir = true;
    }
    showFolders();
    clearFormErrors($('location-form'));
    checkFolders();
    announce(`Folder chosen: ${result.data.path}`);
  }

  function clearFolder(kind) {
    choices[FOLDER_CHOICES[kind]] = '';
    showFolders();
    clearFormErrors($('location-form'));
    announce('Folder cleared. The downloads and media folder will be used.');
  }

  function portProblem() {
    if (choices.mode === 'seedbox') return null;
    const text = $('qbt-port').value.trim();
    const number = Number(text);
    if (!/^\d+$/.test(text) || number < 1024 || number > 65535) return 'qBittorrent port: use a number from 1024 to 65535.';
    const { provider, fields, portType } = choices.vpn;
    const entered = providerById(provider)?.needsEnteredPort && portType !== 'later' ? fields.forwardedPort : '';
    if (entered && Number(entered) === number) return 'qBittorrent port: use a different number from your forwarded port.';
    return null;
  }

  async function submitLocation(event) {
    event.preventDefault();
    const form = $('location-form');
    const problem = portProblem();
    if (problem) {
      showFormErrors(form, [{ input: $('qbt-port'), message: problem }]);
      return;
    }
    choices.qbtPort = Number($('qbt-port').value);
    choices.allowNetwork = $('allow-network').checked;
    const result = await checkFolders();
    if (!result.ok) {
      const input = $(FIELD_INPUTS[result.error.field] ?? 'install-dir');
      showFormErrors(form, [{ input, message: `${labelText(input).trim()}: ${result.error.whatHappened}` }]);
      return;
    }
    clearFormErrors(form);
    next('review');
  }

  // 7 ------------------------------------------------------ Review and install
  function renderReview() {
    const seedbox = choices.mode === 'seedbox';
    const rows = [
      ...(seedbox ? [
        ['Downloads happen', 'On your seedbox', 'mode'],
        ['Seedbox', `${state.seedboxProviders.find((p) => p.id === choices.seedbox.provider)?.displayName ?? 'Seedbox'} (${choices.seedbox.host})`, 'seedbox-providers'],
        ['Completed folder', choices.seedbox.remoteDir, 'seedbox'],
        ['Connection test', choices.seedbox.tested ? 'Passed' : 'Not passed yet', 'seedbox'],
      ] : vpnSummary(choices.vpn)),
      ['Apps', listNames(plainNames([...alwaysOn(), ...choices.services])), 'services'],
      ['Install folder', choices.installDir, 'location'],
      ['Downloads and media', choices.dataDir, 'location'],
      ...(choices.moviesDataDir ? [['Film downloads', choices.moviesDataDir, 'location']] : []),
      ...(choices.tvDataDir ? [['TV downloads', choices.tvDataDir, 'location']] : []),
      ['Who can open the apps', choices.allowNetwork ? 'Any device on your network' : 'Only this computer', 'location'],
      ...(seedbox ? [] : [['qBittorrent port', String(choices.qbtPort), 'location']]),
    ];
    $('review-list').replaceChildren(...rows.map(([name, value, target]) => h('div', {},
      h('dt', {}, name),
      h('dd', {}, h('span', {}, value), h('button', {
        type: 'button',
        class: 'button button-quiet',
        onclick() {
          toReview = true;
          show(target);
        },
      }, 'Change', h('span', { class: 'visually-hidden' }, ` ${name}`))))));
    const warnings = choices.mode === 'seedbox' ? [] : choices.vpn.warnings.map((w) => notice('warn', w));
    if (choices.services.some((id) => service(id).dockerSocketWarning)) warnings.push(notice('warn', 'Update checks or automatic restarts are on. That app will have full control of Docker on this computer.'));
    if (choices.allowNetwork) warnings.push(notice('warn', 'Anyone on your network will be able to open these apps. Sonarr, Radarr, Lidarr and Prowlarr will ask for a sign-in. Finish the first-time setup of every other app straight away, or somebody else can.'));
    $('review-warnings').replaceChildren(...warnings);
    $('review-lead').textContent = state.demo ? 'This is the demo, so nothing will be installed.' : 'Nothing is installed until you choose Install.';
    $('start-install').textContent = state.demo ? 'Run demo install' : 'Install';
  }

  function startInstall() {
    const { preset, customDataDir, vpn, seedbox, ...rest } = choices;
    const request = {
      ...rest,
      vpn: choices.mode === 'seedbox' ? null : vpnRequest(vpn),
      seedbox: choices.mode === 'seedbox' ? seedboxRequest(seedbox) : null,
    };
    runOperation({
      name: 'install', title: state.demo ? 'Demo: installing' : 'Installing', request, back: 'review', onDone: finishInstall,
    });
  }

  // --------------------------------------------- Progress, for every operation
  async function runOperation(options) {
    if (running) return;
    const stages = state.stages[options.name].map((s) => ({ ...s, label: state.demo ? `Demo: ${s.label}` : s.label, status: 'pending', detail: '' }));
    running = { ...options, stages };
    const label = state.demo && !options.title.startsWith('Demo') ? `Demo: ${options.title}` : options.title;
    $('progress-title').textContent = label;
    $('progress-lead').textContent = state.stages[options.name].some((s) => s.id === 'download')
      ? 'Keep this window open. Downloading can take several minutes.' : 'Keep this window open until this finishes.';
    $('progress-error').replaceChildren();
    $('progress-log').textContent = '';
    for (const id of ['progress-retry', 'progress-cancel', 'progress-back']) $(id).hidden = true;
    setBusy($('progress-cancel'), false);
    renderStages();
    show('progress');

    const result = await ask(options.name, options.request);
    const finished = running;
    running = null;
    $('progress-cancel').hidden = true;
    // Settings may have changed even if a later stage failed.
    dashboard = null;
    dashboardKey = '';
    await refreshState();
    if (result.ok) {
      if (result.data.cancelled) show(options.back);
      else if (options.onDone) options.onDone(result.data);
      else finishOnDashboard(result.data, options);
      return;
    }
    renderSteps(options.name === 'install' ? stepIndex('review') : -1);
    showOperationError(finished, result.error);
  }

  function renderStages() {
    const { stages } = running;
    $('stage-list').replaceChildren(...stages.map((s) => {
      const row = statusRow(s);
      if (s.status === 'active') row.setAttribute('aria-current', 'step');
      if (s.status === 'active' && Number.isFinite(s.percent)) {
        row.querySelector('.status-main').append(h('progress', { max: '100', value: String(s.percent), 'aria-label': s.label }));
      }
      return row;
    }));
  }

  function onProgress(update) {
    const stage = running?.name === update.operation && running.stages.find((s) => s.id === update.stage);
    if (!stage) return;
    const changed = stage.status !== update.status;
    Object.assign(stage, { status: update.status, detail: update.detail, percent: update.percent });
    renderStages();
    const cancel = $('progress-cancel');
    // Hiding a focused button would drop focus to the top of the page.
    if (!update.cancellable && document.activeElement === cancel) $('progress-title').focus();
    cancel.hidden = !update.cancellable;
    if (changed && update.status === 'active') announce(`${stage.label}: in progress`);
  }

  function onLog({ line }) {
    if (!running) return;
    const pre = $('progress-log');
    const lines = pre.textContent.split('\n').slice(-500);
    pre.textContent = [...lines, line].join('\n').trimStart();
    pre.scrollTop = pre.scrollHeight;
  }

  async function cancel() {
    setBusy($('progress-cancel'), true, 'Cancelling…');
    await ask('cancelInstall');
  }

  function showOperationError(operation, error) {
    const retry = () => runOperation(operation);
    const fix = fixFor(error, retry, { wizard: operation.name === 'install' });
    const isRetry = fix.run === retry;
    const box = problemBox(error, { fixLabel: fix.label, onFix: fix.run });
    $('progress-error').replaceChildren(box);
    if (operation.name === 'changeProvider' && operation.stages.find((s) => s.id === 'settings').status === 'done') {
      box.after(notice('warn', 'Your new VPN details are saved, but the change did not finish.', 'A copy of your earlier settings is in the file listed under “Backing up your settings”. This app cannot put them back for you.'));
    }
    $('progress-retry').hidden = isRetry;
    $('progress-retry').onclick = retry;
    $('progress-back').hidden = false;
    $('progress-back').textContent = operation.back === 'dashboard' ? 'Back to Home' : 'Back';
    $('progress-back').onclick = () => show(operation.back);
    box.focus();
  }

  const HELP = {
    'check-disk-space': 'Empty the bin, or move files to another drive. Docker’s own settings can also remove apps you no longer use. Then try again.',
    'open-permissions-help': 'Open your install folder and make sure your user account owns it and can save files there. If you use Docker without its desktop program, the README has the exact command under Troubleshooting.',
    'open-existing-install-help': 'Another copy of these apps exists. If you set them up from a different folder, open that folder in a terminal and run: docker compose down. Your files are kept. Then try again.',
    'change-port': 'Close the other program that uses this port number, then start your apps again.',
  };

  /** Turn a suggested fix into something this window can do right now. */
  function fixFor(error, retry, { wizard = false } = {}) {
    const go = (target, before) => () => {
      before?.();
      show(target);
    };
    const change = (target, id) => go(target, () => {
      toReview = true;
      if (id) $(id).open = true;
    });
    const doc = checkFixUrl(error.fixAction);
    if (doc) return { label: error.fixLabel, run: () => openPage(doc) };
    const actions = {
      retry,
      'restart-stack': retry,
      'start-docker': startDocker,
      'open-logs': wizard || running === null && view === 'progress' ? openTechnicalLog : go('logs'),
      'open-vpn-settings': wizard ? change('connect') : go('vpn'),
      'update-forwarded-port': wizard ? change('connect') : go('port'),
      'change-provider': wizard ? change('providers') : go('change-provider'),
      'replace-wireguard-key': wizard ? change('connect') : go('vpn'),
      'open-settings': wizard ? change('connect') : go('vpn'),
      'enter-qbt-login': go('login'),
      'choose-folder': wizard ? change('location') : go('dashboard'),
      'change-services': wizard ? change('services') : go('change-services'),
      'go-back': go(wizard ? 'review' : 'dashboard'),
      'go-start': async () => {
        await loadState();
        show('welcome');
      },
      'update-anyway': () => startUpdate(true),
    };
    if (wizard && error.fixAction === 'change-port') return { label: error.fixLabel, run: change('location', 'location-advanced') };
    if (actions[error.fixAction]) return { label: error.fixLabel, run: actions[error.fixAction] };
    const help = HELP[error.fixAction];
    if (!help) return { label: 'Try again', run: retry };
    return {
      label: 'Show me what to do',
      run(event) {
        const box = event.target.closest('.problem');
        if (!box.querySelector('.fix-help')) event.target.closest('.actions').before(h('p', { class: 'fix-help', tabindex: '-1' }, help));
        box.querySelector('.fix-help').focus();
      },
    };
  }

  const checkFixUrl = (action) => ({
    'install-docker': DOCS.install[state.platform] ?? DOCS.install.linux,
    'update-docker': DOCS.update[state.platform] ?? DOCS.update.linux,
    'open-docker-permission-help': DOCS.permission,
  }[action]);

  function openTechnicalLog() {
    $('progress-log-details').open = true;
    $('progress-log').focus();
  }

  // --------------------------------------------------------------------- Done
  /** A port that was typed in has not been tested, so it never says "Passed". */
  function checkStatus({ id, ok }) {
    if (id === 'no-port-forwarding') return 'limited';
    if (!ok) return 'unconfirmed';
    return id === 'entered-port' ? 'entered' : 'passed';
  }

  const checkRows = (verification) => verification.checks.map((c) => statusRow({
    status: checkStatus(c), label: c.label, detail: c.detail, text: c.isDemo ? 'Sample' : undefined,
  }));

  async function finishInstall(data) {
    choices = freshChoices(); // forgets the VPN sign-in
    clearConnect();
    renderDone(data);
    show('done');
  }

  const wiringRows = (wiring = []) => wiring.map((row) => statusRow({
    status: { done: 'passed', already: 'passed', failed: 'failed', manual: 'note' }[row.status] ?? 'note',
    label: `${service(row.app)?.plainName ?? row.app}: ${row.action}`,
    detail: row.detail,
    text: { done: 'Done', already: 'Already set', failed: 'Did not finish', manual: 'Your turn' }[row.status] ?? row.status,
  }));

  async function renderWiring() {
    const settings = await ensureSettings();
    $('wiring-seedbox-password').hidden = (dashboard?.mode ?? state.install?.mode) !== 'seedbox';
    const qbtUser = dashboard?.settings?.seedbox?.qbtUsername || state.install?.settings?.seedbox?.qbtUsername;
    if (qbtUser) $('wiring-qbt-username').textContent = qbtUser;
    setFieldError($('wiring-http-username'));
    setFieldError($('wiring-torrent-cleanup'));
    $('wiring-torrent-cleanup').checked = Boolean(settings.seedbox?.torrentCleanup);
    showSavedDownloadsSignIn(settings.seedbox);
    $('wiring-message').replaceChildren();
  }

  /** Say that a separate downloads password is saved, without showing it. */
  function showSavedDownloadsSignIn({ httpUser, httpPasswordSeparate, qbtUsername, user } = {}) {
    $('wiring-http-username').value = httpUser && httpUser !== (qbtUsername || user) ? httpUser : '';
    $('wiring-http-password').value = '';
    $('wiring-http-password').placeholder = httpPasswordSeparate ? 'Saved. Leave blank to keep it' : '';
  }

  /** Sign-ins this app made. Shown here only; they are also in the .env file. */
  const loginNotices = (logins = []) => logins.map(({ app, username, password }) => notice('muted',
    `Sign-in for ${app}: user ${username}, password ${password}`, 'It is also saved in the .env settings file in your install folder. You can change it in the app itself; save a new qBittorrent sign-in on the Connection page too.'));

  async function startWiring() {
    const button = $('start-wiring');
    setBusy(button, true, 'Connecting…');
    setFieldError($('wiring-http-username'));
    setFieldError($('wiring-torrent-cleanup'));
    const result = await ask('wireApps', {
      seedboxQbtPassword: $('wiring-qbt-password').value,
      rememberSeedboxQbtPassword: $('wiring-qbt-remember').checked,
      seedboxHttpUsername: $('wiring-http-username').value,
      seedboxHttpPassword: $('wiring-http-password').value,
      ...($('wiring-seedbox-password').hidden ? {} : { seedboxTorrentCleanup: $('wiring-torrent-cleanup').checked }),
    });
    setBusy(button, false);
    const wrong = { seedboxHttpUsername: 'wiring-http-username', seedboxTorrentCleanup: 'wiring-torrent-cleanup' }[result.ok ? '' : result.error.field];
    if (wrong) {
      // Keep what was typed: only this field needs putting right.
      $('wiring-message').replaceChildren();
      setFieldError($(wrong), result.error.whatHappened);
      $(wrong).focus();
      return;
    }
    $('wiring-qbt-password').value = '';
    $('wiring-http-password').value = '';
    if (!result.ok) {
      $('wiring-message').replaceChildren(problemBox(result.error, { fixLabel: 'Try again', onFix: startWiring, primary: false }));
      return;
    }
    const { seedbox } = result.data;
    if (seedbox) {
      if (dashboard) dashboard = { ...dashboard, settings: { ...dashboard.settings, seedbox } };
      if (state.install) state = { ...state, install: { ...state.install, settings: { ...state.install.settings, seedbox } } };
      showSavedDownloadsSignIn(seedbox);
    }
    $('wiring-rows').replaceChildren(...wiringRows(result.data.wiring));
    $('wiring-message').replaceChildren(notice('ok', `${state.demo ? 'Demo: ' : ''}Connecting finished. Anything marked “Your turn” needs you; the rest is done.`), ...loginNotices(result.data.logins));
  }

  async function renderTranscoding() {
    const settings = await ensureSettings();
    const on = Boolean(settings.hwTranscoding);
    $('transcoding-state').textContent = on
      ? 'Faster video conversion is on.'
      : 'Faster video conversion is off.';
    $('toggle-transcoding').textContent = on ? 'Turn off' : 'Turn on';
    $('transcoding-message').replaceChildren();
  }

  function startRestore() {
    runOperation({
      name: 'restoreBackup', title: 'Restoring your settings', request: {}, back: 'dashboard',
      message: 'Your settings have been restored.',
    });
  }

  async function toggleTranscoding() {
    const settings = await ensureSettings();
    runOperation({
      name: 'setTranscoding', title: settings.hwTranscoding ? 'Turning off faster video conversion' : 'Turning on faster video conversion',
      request: { on: !settings.hwTranscoding }, back: 'dashboard',
      message: settings.hwTranscoding ? 'Faster video conversion is off.' : 'Faster video conversion is on.',
    });
  }

  function renderDone({ verification, protection, portAdvice, temporaryPassword, warnings = [], mode, seedbox, wiring = [], logins = [] }) {
    const notRunning = verification.verdict === 'not-running';
    if (state.demo) {
      $('done-title').textContent = 'Demo finished — nothing was installed';
      $('done-lead').textContent = 'This is what you would see after a real setup. The results below are samples, and no VPN is in use.';
    } else if (mode === 'seedbox' && protection.confirmed) {
      $('done-title').textContent = 'Your seedbox setup is running';
      $('done-lead').textContent = `${protection.detail} Home repeats these checks whenever you open it.`;
    } else if (protection.confirmed) {
      $('done-title').textContent = 'Your downloads are running and protected';
      $('done-lead').textContent = `${protection.detail} Home repeats these checks, except the one for leaks, whenever you open it.`;
    } else if (protection.limited) {
      $('done-title').textContent = protection.headline;
      $('done-lead').textContent = protection.detail;
    } else {
      $('done-title').textContent = notRunning ? 'Installed, but downloads are not running yet' : protection.headline;
      $('done-lead').textContent = protection.detail;
    }
    $('done-warnings').replaceChildren(...warnings.map((w) => notice('warn', w)), ...loginNotices(logins));
    const signInSet = logins.some((l) => l.app === 'qBittorrent');
    $('todo-password-row').hidden = signInSet;
    $('done-checks').replaceChildren(...checkRows(verification));
    $('done-wiring').hidden = !wiring.length;
    $('done-wiring-rows').replaceChildren(...wiringRows(wiring));
    $('done-next').hidden = state.demo || settled(protection);
    $('done-next-list').replaceChildren(...protection.nextSteps.map((s) => h('li', {}, s)));
    $('todo-qbittorrent').hidden = mode === 'seedbox';
    $('todo-seedbox').hidden = mode !== 'seedbox';
    if (mode === 'seedbox') $('seedbox-wiring').replaceChildren(...seedboxWiringRows(seedbox));
    $('todo-login-row').hidden = signInSet || verification.pfType !== 'auto'; // only an automatic port needs it
    $('todo-port-row').hidden = !portAdvice.task;
    $('todo-port-value').textContent = portAdvice.port ?? '';
    $('todo-port-note').hidden = portAdvice.task;
    $('todo-port-note').textContent = portAdvice.text;
    $('todo-plex').hidden = !state.install?.services.includes('plex');
    if (temporaryPassword) {
      $('done-password-value').textContent = temporaryPassword;
      $('done-password').hidden = false;
    }
    // One main button: the page when it can open, otherwise the dashboard.
    $('done-open').hidden = notRunning || mode === 'seedbox';
    $('done-dashboard').classList.toggle('button-primary', notRunning || mode === 'seedbox');
    $('done-message').replaceChildren();
  }

  function forgetPassword() {
    $('done-password-value').textContent = '';
    $('done-password').hidden = true;
  }

  async function recheck() {
    setBusy($('done-recheck'), true, 'Checking…');
    const result = await ask('getDashboard');
    setBusy($('done-recheck'), false);
    if (view !== 'done') return;
    if (!result.ok) {
      $('done-message').replaceChildren(notice('warn', `${result.error.whatHappened} ${result.error.why}`));
      return;
    }
    renderDone(result.data);
    $('done-title').focus();
  }

  async function openApp(id, messageSlot) {
    const result = await ask('openApp', { service: id });
    const slot = $(messageSlot);
    if (!result.ok) slot.replaceChildren(notice('warn', `${result.error.whatHappened} ${result.error.why}`));
    else if (!result.data.opened) slot.replaceChildren(notice('ok', `Demo: this would open ${result.data.url} in your browser.`));
    else slot.replaceChildren();
  }

  async function copy(text, button, label = 'temporary password', copied = 'Password copied') {
    const result = await ask('copyText', { text });
    announce(result.ok ? copied : 'It could not be copied');
    setBusy(button, true, result.ok ? 'Copied' : 'Not copied');
    setTimeout(() => {
      // Put the original hidden text back too.
      button.replaceChildren('Copy', h('span', { class: 'visually-hidden' }, ` ${label}`));
      delete button.dataset.label;
      button.removeAttribute('aria-disabled');
    }, 2000);
  }

  // -------------------------------------------------------------- Dashboard
  let refreshing = false;
  let acting = false;

  async function refreshDashboard({ byUser = false } = {}) {
    if (refreshing) return;
    refreshing = true;
    if (!dashboard) replace($('verdict'), [icon('spinner', 'active'), h('div', {}, h('h2', {}, 'Checking your apps'), h('p', {}, 'This takes a few seconds.'))]);
    const result = await ask('getDashboard');
    refreshing = false;
    if (!onLivePage()) return;

    const { checkedAt, ...content } = result.ok ? result.data : { error: result.error };
    const key = JSON.stringify(content);
    if (key !== dashboardKey) {
      dashboardKey = key;
      for (const box of document.querySelectorAll('#dashboard-body, [data-live]')) box.hidden = !result.ok;
      if (result.ok) {
        dashboard = result.data;
        $('dashboard-error').replaceChildren();
        renderDashboard(result.data);
      } else {
        const retry = () => refreshDashboard({ byUser: true });
        const fix = fixFor(result.error, retry);
        replace($('dashboard-error'), problemBox(result.error, { fixLabel: fix.label, onFix: fix.run }));
        if (fix.run !== retry) {
          $('dashboard-error').querySelector('.actions').append(h('button', { type: 'button', class: 'button', dataset: { key: 'retry' }, onclick: retry }, 'Check again'));
        }
      }
    }
    if (byUser) announce(result.ok ? `Refreshed. ${spokenStatus(homeStatus(result.data))}` : result.error.title);
  }

  const spokenStatus = ({ label, title }) => `${label}. ${title}`;

  function renderDashboard(data) {
    const top = homeStatus(data);
    const nextSteps = data.health.verdict === 'running' ? data.protection.nextSteps : [];
    replace($('verdict'), [icon(top.icon, top.tone), h('div', {},
      h('p', { class: `status-pill tone-${top.tone}`, id: 'home-status' }, top.label),
      h('h2', {}, top.title), h('p', {}, top.detail), nextSteps.map((s) => h('p', {}, s)))]);
    announce(spokenStatus(top));

    const cards = homeCards(data);
    $('home-downloads-subtitle').textContent = cards.downloads;
    $('home-apps-subtitle').textContent = cards.apps;
    $('home-connection-title').textContent = cards.connectionTitle;
    $('home-connection-subtitle').textContent = cards.connection;
    $('home-connection-summary').textContent = data.mode === 'seedbox' ? renderDashboardSeedbox(data) : renderDashboardVpn(data);
    $('home-downloads-summary').textContent = downloadsSummary(data.downloads);
    $('home-apps-summary').textContent = appsSummary(mediaApps(data.services));
    $('vpn-section').hidden = data.mode === 'seedbox';
    $('seedbox-section').hidden = data.mode !== 'seedbox';
    $('task-seedbox').hidden = data.mode !== 'seedbox';
    $('task-vpn-details').hidden = data.mode === 'seedbox';
    $('task-change-provider').hidden = data.mode === 'seedbox';
    $('task-login').hidden = data.mode === 'seedbox';
    const downloads = data.services.find((s) => s.id === 'qbittorrent');
    const canOpen = data.mode !== 'seedbox' && downloads?.state === 'running';
    const allStopped = data.health.verdict === 'stopped';
    $('dash-open').hidden = !canOpen;
    $('dash-start').hidden = data.services.every((s) => s.state === 'running');
    $('dash-start').classList.toggle('button-primary', !canOpen);
    $('dash-restart').hidden = allStopped;
    $('dash-stop').hidden = allStopped;
    // Stopped downloads do not "keep running", so do not say so.
    $('home-reassurance').hidden = ['stopped', 'downloads-stopped'].includes(data.health.verdict);

    replace($('service-rows'), data.services.map((s) => {
      const isRunning = s.state !== 'stopped';
      const button = (label, onclick, key, off) => h('button', {
        type: 'button', class: 'button', onclick, 'aria-disabled': off ? 'true' : null, dataset: { key: `${s.id}-${key}` },
      }, label, h('span', { class: 'visually-hidden' }, ` ${s.plainName}`));
      const actions = [button(isRunning ? 'Stop' : 'Start', () => act(isRunning ? 'stop' : 'start', s.id), 'toggle')];
      if (isRunning) actions.unshift(button('Restart', () => act('restart', s.id), 'restart'));
      if (s.hasPage && s.state === 'running') actions.unshift(button('Open', () => openApp(s.id, 'dashboard-message'), 'open'));
      return statusRow({ status: s.state, label: s.plainName, detail: s.appName, text: s.statusText, actions });
    }));
    renderDownloads(data.downloads);
    replace($('dashboard-checks'), checkRows(data.verification));
  }


  const formatBytes = (bytes) => {
    if (!bytes) return '';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes; let unit = 0;
    while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit += 1; }
    return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
  };

  const formatTimeleft = (timeleft) => {
    if (!timeleft) return '';
    const [hours, minutes] = String(timeleft).split(':').map(Number);
    if (Number.isNaN(hours)) return '';
    if (hours > 0) return `about ${hours}h ${minutes}m left`;
    if (minutes > 0) return `about ${minutes}m left`;
    return 'nearly done';
  };

  /** Queue items from Sonarr/Radarr, with live progress, plus recent imports. */
  function renderDownloads(downloads) {
    const box = $('download-rows');
    if (!box) return;
    downloadsAt = Date.now();
    downloadsStale = Boolean(downloads?.stale);
    const items = downloads?.items ?? [];
    const recent = downloads?.recent ?? [];
    const errors = downloads?.errors ?? [];
    const badge = $('downloads-badge');
    if (badge) {
      badge.hidden = !items.length;
      badge.textContent = items.length ? (items.length > 9 ? '9+' : String(items.length)) : '';
      badge.closest('button')?.setAttribute('aria-label',
        items.length ? `Downloads, ${items.length} in progress` : 'Downloads');
    }
    const formatSpeed = (bps) => (bps ? `${formatBytes(bps)}/s` : '');
    const formatEta = (seconds) => {
      if (seconds === null || seconds === undefined) return '';
      if (seconds < 60) return 'under a minute';
      if (seconds < 3600) return `about ${Math.round(seconds / 60)}m`;
      return `about ${Math.floor(seconds / 3600)}h ${Math.round((seconds % 3600) / 60)}m`;
    };
    const liveLine = () => h('p', { class: 'live-line' },
      h('span', { class: `live-dot${downloadsStale ? ' live-dot-stale' : ''}`, 'aria-hidden': 'true' }),
      h('span', { dataset: { liveUpdated: '' } },
        downloadsStale ? 'Showing the last known downloads while checking again' : 'Checked just now'));
    if (!items.length && !recent.length) {
      replace(box, [
        h('div', { class: 'downloads-empty' },
          h('p', { class: 'downloads-empty-title' }, 'Nothing downloading right now'),
          h('p', { class: 'hint' }, 'When you add a film or episode in Sonarr or Radarr, it will appear here with its progress, speed and time left. Finished items move to your library by themselves.'),
          h('div', { class: 'actions downloads-empty-actions' }, h('button', { type: 'button', class: 'button', dataset: { go: 'apps' } }, 'Open Apps')),
          liveLine()),
        ...errors.map((e) => h('p', { class: 'hint' }, e)),
      ]);
      return;
    }
    const detailsList = (item) => {
      const d = item.details ?? {};
      const bytes = (value) => (value ? formatBytes(value) : 'Not reported');
      const text = (value) => (value === null || value === undefined || value === '' ? 'Not reported' : String(value));
      const rows = [
        ['Stage', text(d.stage ?? item.label)],
        ['App status', [d.status, d.trackedState].filter(Boolean).join(' / ') || 'Not reported'],
        ['App', text(d.app ?? item.appLabel)],
        ['Download client', text(d.downloadClient ?? item.downloadClient)],
        ['Connection', text(d.connection)],
        ['Copy transport', text(d.transport)],
        ['Parallel copies', d.parallelCopies ? `Up to ${d.parallelCopies} files at once` : 'Not reported'],
        ['Streams', d.streams ? String(d.streams) : 'Not reported'],
        ['Adaptive state', text(d.adaptiveState)],
        ['Category', text(d.category)],
        ['Quality', text(d.quality)],
        ['Indexer', text(d.indexer)],
        ['Protocol', text(d.protocol)],
        ['Total size', bytes(d.size ?? item.size)],
        ['Downloaded / copied', bytes(d.downloadedBytes)],
        ['Import copy', d.importCopiedBytes
          ? `${bytes(d.importCopiedBytes)} of ${bytes(d.importTotalBytes)} into your library` : 'Not reported'],
        ['Import destination', text(d.importPath)],
        ['Remaining', bytes(d.remainingBytes)],
        ['Progress', d.percent === null || d.percent === undefined ? 'Not reported' : `${d.percent}%`],
        ['Speed', d.speedBps ? `${formatSpeed(d.speedBps)}${d.speedSource ? ` (${d.speedSource.toLowerCase()})` : ''}` : 'Not reported yet'],
        ['ETA', formatEta(d.etaSeconds) || text(d.timeleft)],
        ['Estimated completion', text(d.estimatedCompletionTime)],
        ['Added', text(d.added)],
        ['Output path', text(d.outputPath)],
        ['Remote path mapping', text(d.remotePathMapping)],
        ['Status messages', d.statusMessages?.length ? d.statusMessages.join('; ') : 'None'],
        ['Error', text(d.error ?? item.error)],
        ['Download ID', text(d.downloadId)],
      ];
      return h('details', {
        class: 'download-details',
        open: openDownloadDetails.has(item.id) ? '' : null,
        ontoggle: (event) => {
          if (event.target.open) openDownloadDetails.add(item.id);
          else openDownloadDetails.delete(item.id);
        },
      },
      h('summary', {}, 'Show details — size, time left, where it saves'),
      h('dl', { class: 'review download-detail-list' },
        rows.map(([name, value]) => h('div', {}, h('dt', {}, name), h('dd', {}, h('span', {}, value))))));
    };
    const chip = (label, value, datasetKey) => (value
      ? h('span', { class: 'download-chip' }, h('span', { class: 'download-chip-label' }, label),
        h('span', datasetKey ? { dataset: { [datasetKey]: '' } } : {}, value))
      : null);
    const row = (item) => {
      const active = ['copying', 'downloading', 'importing'].includes(item.state);
      const speed = item.details?.speedBps ? formatSpeed(item.details.speedBps) : active ? 'measuring…' : '';
      const eta = formatEta(item.details?.etaSeconds);
      const sizeLine = item.copiedBytes && item.size
        ? `${formatBytes(item.copiedBytes)} of ${formatBytes(item.size)}`
        : item.size ? formatBytes(item.size) : '';
      const fraction = confirmedProgress(item);
      const target = fraction === null ? null : Math.round(fraction * 1000) / 10;
      const from = shownPercent.get(item.id);
      if (target !== null) shownPercent.set(item.id, target);
      const bar = target === null ? null
        : h('progress', {
          class: `download-bar${active ? ' download-bar-active' : ''}`, max: '100',
          value: String(from !== undefined && from < target ? from : target),
          'aria-label': `${item.title}: ${item.percent ?? Math.floor(target)}% complete`,
          dataset: { liveBar: item.id, glideTo: String(target) },
        });
      return h('li', { class: `download-card${item.state === 'attention' ? ' download-card-attention' : ''}` },
        h('div', { class: 'download-card-head' },
          h('div', { class: 'status-main' },
            h('strong', {}, item.title),
            h('p', {}, [item.appLabel, item.downloadClient ? `via ${item.downloadClient}` : ''].filter(Boolean).join(' · '))),
          h('span', { class: 'download-percent', dataset: { livePercent: item.id } },
            item.percent === null || item.percent === undefined ? '' : `${item.percent}%`)),
        h('div', { class: 'download-chips' },
          h('span', { class: `stage-pill stage-${item.state ?? 'waiting'}` }, item.stale ? 'Last known — checking again' : item.label ?? item.state ?? 'Waiting'),
          chip('Speed', speed),
          chip('Time left', eta || (item.state === 'downloading' ? formatTimeleft(item.timeleft).replace(/^about /, '').replace(/ left$/, '') : ''), 'liveEta'),
          chip('Copied', sizeLine, 'liveSize')),
        item.error ? h('p', { class: 'download-error' }, item.error) : null,
        bar,
        detailsList(item));
    };
    const recentRow = (item) => h('li', { class: 'download-recent-row' },
      icon('check-circle', 'ok'),
      h('div', { class: 'status-main' }, h('strong', {}, item.title),
        h('p', {}, [item.label ?? 'In your library', item.size ? formatBytes(item.size) : ''].filter(Boolean).join(' · '))));
    const totalEta = formatEta(downloads?.totalEtaSeconds);
    const summary = h('div', { class: 'downloads-summary' },
      h('div', { class: 'downloads-summary-main' },
        h('strong', {}, items.length ? [
          ['downloading', 'downloading'], ['copying', 'copying home'],
          ['importing', 'copying into your library'], ['attention', 'need attention'],
        ].map(([state, words]) => {
          const n = items.filter((i) => i.state === state).length;
          return n ? `${n} ${words}` : '';
        }).filter(Boolean).join(' \u00b7 ') || `${items.length} in progress` : 'Nothing in progress'),
        h('p', { class: 'hint' }, downloads?.totalSpeedBps
          ? `Total speed ${formatSpeed(downloads.totalSpeedBps)}${totalEta ? ` · about ${totalEta.replace(/^about /, '')} left in total` : ''}`
          : downloads?.measuringSpeed ? 'Measuring speed…'
            : downloads?.copyingBytes ? `Copying home: ${formatBytes(downloads.copyingBytes)} copied so far in the current file.`
              : 'Progress updates by itself — no need to refresh.')),
      liveLine());
    replace(box, [
      summary,
      items.length ? h('ul', { class: 'download-cards', 'aria-label': 'Downloads in progress' }, items.map(row)) : null,
      recent.length ? h('h3', {}, 'Recently added to your library') : null,
      recent.length ? h('ul', { class: 'status-list', 'aria-label': 'Recently added to your library' }, recent.map(recentRow)) : null,
      ...errors.map((e) => h('p', { class: 'hint' }, e)),
    ].filter(Boolean));
    // Glide each bar from its last confirmed position to the newest one,
    // then stop. Nothing moves ahead of a real check.
    requestAnimationFrame(() => {
      for (const bar of box.querySelectorAll('[data-glide-to]')) bar.value = bar.dataset.glideTo;
    });
  }

  /** Once a second, age the "checked" line. Bars glide between confirmed
   * values on each check and then stop; nothing is predicted. */
  function tickDownloads() {
    const box = $('download-rows');
    if (!box || !downloadsAt || document.hidden) return;
    const seconds = Math.round((Date.now() - downloadsAt) / 1000);
    for (const node of box.querySelectorAll('[data-live-updated]')) {
      node.textContent = downloadsStale
        ? 'Showing the last known downloads while checking again'
        : seconds < 2 ? 'Checked just now' : `Checked ${seconds} seconds ago`;
    }
  }

  /** Draws the seedbox rows and returns one line about them for Home. */
  function renderDashboardSeedbox({ seedbox, pullStatus, isDemo }) {
    // The main process decides what may be claimed; see describePull.
    const live = pullStatus?.live;
    const view = pullStatus?.view ?? { state: 'none', text: 'Not confirmed', detail: 'No copy check has finished yet.' };
    const rowStatus = { copying: 'passed', ok: 'passed', failed: 'failed' }[view.state] ?? 'unconfirmed';
    const detail = live?.copying ? `${view.detail} ${formatBytes(live.copyingBytes)} of the current file is here.` : view.detail;
    const { text } = view;
    replace($('seedbox-rows'), [
      statusRow({
        status: rowStatus,
        label: seedbox ? `${seedbox.user}@${seedbox.host}` : 'Seedbox',
        detail,
        text: isDemo ? 'Sample' : text,
      }),
    ]);
    $('seedbox-wiring-dashboard').replaceChildren(...seedboxWiringRows(seedbox));
    return `Seedbox: ${isDemo ? 'Sample' : text}.`;
  }

  /** Draws the VPN rows and returns one line about them for Home. */
  function renderDashboardVpn({ vpn, isDemo }) {
    const portButton = (key, label) => h('button', { type: 'button', class: 'button', dataset: { key }, onclick: () => show('port') }, label);
    replace($('vpn-alert'), vpn.alert ? h('div', { class: 'notice notice-warn' },
      h('p', {}, h('strong', {}, `${isDemo ? 'Sample: ' : ''}${vpn.alert.title}`)), h('p', {}, vpn.alert.detail),
      h('div', { class: 'actions' }, portButton('new-port', 'Enter a new port'))) : []);
    let connection = vpn.connected ? 'Connected' : undefined;
    if (isDemo) connection = 'Sample';
    replace($('vpn-rows'), [
      statusRow({ status: vpn.connected ? 'passed' : 'unconfirmed', label: vpn.name, detail: vpn.words, text: connection }),
      statusRow({
        ...vpn.port, label: 'Incoming connections', text: isDemo ? 'Sample' : vpn.port.text, actions: vpn.canUpdatePort && !vpn.alert ? [portButton('port', 'Update port')] : [],
      }),
    ]);
    $('task-port').hidden = !vpn.canUpdatePort;
    $('task-login-text').textContent = usesPortSync(vpn.pfType)
      ? 'Lets the VPN pass its port number to your downloads.' : 'Not needed with your VPN, but you can look up the temporary password here.';
    const words = `VPN, ${vpn.name}: ${connection ?? 'Not confirmed'}.`;
    return vpn.alert ? `${words} ${vpn.alert.title}` : words;
  }

  // Unknown providers are treated as if they might.
  const usesPortSync = (pfType) => !pfType || pfType === 'auto';

  async function act(action, id) {
    if (acting) return;
    acting = true;
    const words = { start: ['Starting', 'Started'], stop: ['Stopping', 'Stopped'], restart: ['Restarting', 'Restarted'] }[action];
    const name = id === 'all' ? 'your apps' : service(id).plainName;
    const buttons = document.querySelectorAll('#dashboard-actions .button, #service-rows .button');
    buttons.forEach((b) => b.setAttribute('aria-disabled', 'true'));
    $('dashboard-message').replaceChildren(notice('ok', `${words[0]} ${name}. This can take a minute.`));
    const result = await ask('serviceAction', { action, service: id });
    acting = false;
    $('dashboard-actions').querySelectorAll('.button').forEach((b) => b.removeAttribute('aria-disabled'));
    dashboardKey = '';
    if (!onLivePage()) return;
    if (result.ok) {
      const both = id === 'gluetun' ? ' Downloads always follow the VPN.' : '';
      $('dashboard-message').replaceChildren(notice('ok', `${result.isDemo ? 'Demo: ' : ''}${words[1]} ${name}.${both}`));
    } else {
      showDashboardProblem(result.error, () => act(action, id));
    }
    await refreshDashboard();
  }

  function showDashboardProblem(error, retry) {
    const fix = fixFor(error, retry);
    const box = problemBox(error, { fixLabel: fix.label, onFix: fix.run, primary: false });
    $('dashboard-message').replaceChildren(box);
    box.focus();
  }

  function finishOnDashboard(data, { message, advice }) {
    const parts = [`${state.demo ? 'Demo: ' : ''}${message}`];
    if (data.backupPath) parts.push(`Backup: ${data.backupPath}`);
    if (data.protection && !data.protection.confirmed && !state.demo) parts.push(`${protectionTitle(data.protection)}.`);
    if (advice) parts.push(data.portAdvice.text);
    $('dashboard-message').replaceChildren(notice(state.demo || (data.protection && settled(data.protection)) ? 'ok' : 'warn', ...parts));
    show('dashboard');
  }

  async function backUp() {
    const button = $('dash-backup');
    setBusy(button, true, 'Backing up…');
    const result = await ask('backup');
    setBusy(button, false);
    if (!result.ok) {
      showDashboardProblem(result.error, backUp);
      return;
    }
    if (result.data.cancelled) return;
    const { path, complete, skipped } = result.data;
    $('dashboard-message').replaceChildren(complete
      ? notice('ok', state.demo ? 'Demo: no backup was made.' : `Backup saved to ${path}`, 'A real backup holds your VPN key and passwords, so keep it private. Downloads are not included.')
      : notice('warn', `The backup is not complete. ${skipped.length} items could not be copied, starting with ${skipped[0]?.path ?? 'the settings folder'}.`, `What could be copied is in ${path}`));
    $('dashboard-message').scrollIntoView({ block: 'nearest' });
  }

  function startUpdate(allowIncompleteBackup = false) {
    runOperation({
      name: 'update', title: 'Updating your apps', request: { allowIncompleteBackup }, back: 'dashboard', message: 'Your apps have been updated.',
    });
  }

  // -------------------------------------------------------- VPN and sign-in
  const savedSettings = () => dashboard?.settings ?? state.install?.settings ?? {};

  /** Settings of the install in use, asked for if no screen has needed them yet. */
  async function ensureSettings() {
    if (!savedSettings().qbtPort) {
      const result = await ask('getDashboard');
      if (result.ok) dashboard = result.data;
    }
    return savedSettings();
  }

  async function renderVpn() {
    clearFormErrors($('vpn-form'));
    $('vpn-fields').replaceChildren();
    const saved = await ensureSettings();
    if (view !== 'vpn') return;
    const provider = providerById(saved.provider);
    if (!provider) {
      show('change-provider');
      return;
    }
    $('vpn-lead').textContent = `You use ${provider.displayName}. Downloads pause while the VPN reconnects.`;
    $('vpn-steps').replaceChildren(...VPN.steps(provider, (s) => !s.port));
    $('vpn-fields').replaceChildren(...VPN.editFields(provider, { prefix: 'vpn', values: saved }));
  }

  async function submitVpn(event) {
    event.preventDefault();
    const details = await checkVpnForm('vpn');
    if (!details || view !== 'vpn') return;
    $('vpn-fields').replaceChildren();
    runOperation({ name: 'changeVpn', title: 'Reconnecting the VPN', request: { vpn: vpnRequest(details) }, back: 'dashboard', message: 'Your VPN details are saved.' });
  }

  async function renderPort() {
    clearFormErrors($('port-form'));
    $('port-fields').replaceChildren();
    const saved = await ensureSettings();
    if (view !== 'port') return;
    const provider = providerById(saved.provider);
    if (!provider?.needsEnteredPort) {
      show('vpn');
      return;
    }
    $('port-lead').textContent = `${saved.forwardedPort ? `You use port ${saved.forwardedPort} from` : 'You have not entered a port from'} ${provider.displayName}. Downloads pause while the VPN reconnects.`;
    $('port-steps').replaceChildren(...VPN.steps(provider, (s) => s.port));
    $('port-fields').replaceChildren(...VPN.portFields(provider, {
      prefix: 'port', values: {}, portType: saved.forwardedPort && !saved.forwardedPortExpires ? 'static' : 'ephemeral', canWait: false,
    }));
    VPN.updatePortFields($('port-fields'));
  }

  async function submitPort(event) {
    event.preventDefault();
    const details = await checkVpnForm('port');
    if (!details || view !== 'port') return;
    runOperation({
      name: 'changePort', title: 'Saving your new port', request: { vpn: vpnRequest(details) }, back: 'dashboard', advice: true, message: 'Your forwarded port is saved.',
    });
  }

  function renderLogin() {
    clearFormErrors($('login-form'));
    $('login-form').reset();
    $('found-password').replaceChildren();
    const provider = providerById(savedSettings().provider);
    const synced = usesPortSync(provider?.pfType);
    $('login-purpose').textContent = synced
      ? 'The VPN uses them to pass on its port number, which keeps your connection open.'
      : `With ${provider.displayName} you do not need to save them. There is no port number to pass on.`;
    $('login-skip').hidden = !synced;
  }

  function submitLogin(event) {
    event.preventDefault();
    const problems = [$('qbt-username'), $('qbt-password')].filter((input) => !input.value.trim())
      .map((input) => ({ input, message: `${labelText(input)}: enter the one you set in qBittorrent.` }));
    if (problems.length) {
      showFormErrors($('login-form'), problems);
      return;
    }
    const request = { username: $('qbt-username').value, password: $('qbt-password').value };
    $('login-form').reset();
    runOperation({ name: 'changeLogin', title: 'Saving your sign-in', request, back: 'dashboard', message: 'Your qBittorrent sign-in is saved.' });
  }

  async function findPassword() {
    const result = await ask('getTemporaryPassword');
    const slot = $('found-password');
    if (!result.ok) slot.replaceChildren(notice('warn', `${result.error.whatHappened} ${result.error.why}`));
    else if (!result.data.password) slot.replaceChildren(notice('warn', 'No temporary password was found. If you have not set your own yet, restart Downloads from the Apps page and look again.'));
    else {
      const { password } = result.data;
      const button = h('button', { type: 'button', class: 'button' }, 'Copy', h('span', { class: 'visually-hidden' }, ' temporary password'));
      button.addEventListener('click', () => copy(password, button));
      slot.replaceChildren(h('dl', { class: 'review' }, h('div', {}, h('dt', {}, 'Password'), h('dd', {}, h('code', {}, password), button))));
    }
  }

  // ----------------------------------------------------------- Activity log
  function renderLogs() {
    const ids = dashboard?.services.map((s) => s.id) ?? state.install?.services ?? alwaysOn();
    const current = $('log-service').value;
    $('log-service').replaceChildren(...ids.map((id) => h('option', { value: id }, `${service(id).plainName} (${service(id).appName})`)));
    $('log-service').value = ids.includes(current) ? current : ids.includes('gluetun') ? 'gluetun' : ids[0];
    return loadLog();
  }

  async function loadLog() {
    const id = $('log-service').value;
    setBusy($('load-log'), true, 'Loading…');
    const result = await ask('getLogs', { service: id });
    setBusy($('load-log'), false);
    if (view !== 'logs') return;
    $('log-details').hidden = !result.ok;
    if (!result.ok) {
      const fix = fixFor(result.error, loadLog);
      const useful = result.error.fixAction !== 'open-logs';
      $('log-results').replaceChildren(problemBox(result.error, { fixLabel: useful ? fix.label : 'Try again', onFix: useful ? fix.run : loadLog, primary: false }));
      return;
    }
    const { problems, lines } = result.data;
    const name = service(id).plainName;
    $('log-lines').textContent = lines.join('\n') || 'Nothing has been recorded yet.';
    $('log-results').replaceChildren(
      h('h2', {}, problems.length ? `Possible problems with ${name}` : `No known problems found for ${name}`),
      h('p', { class: 'hint' }, problems.length
        ? 'Found in recent activity. Some of these may already be fixed.'
        : 'Nothing in the recent activity matches a problem this app recognises.'),
      ...problems.map((p) => h('div', { class: 'notice notice-warn' }, h('p', {}, h('strong', {}, p.title)), h('p', {}, p.whatHappened), h('p', {}, p.why))),
    );
  }

  // ------------------------------------------------ New version of this app
  async function checkAppUpdate() {
    $('task-install-app-update').hidden = true;
    $('app-update-message').replaceChildren();
    setBusy($('check-app-update'), true, 'Checking…');
    const result = await ask('checkAppUpdate');
    setBusy($('check-app-update'), false);
    if (!result.ok) {
      $('app-update-message').replaceChildren(problemBox(result.error, { onFix: checkAppUpdate, primary: false }));
      return;
    }
    $('app-update-message').replaceChildren(notice(...appUpdateWords(result.data)));
    $('task-install-app-update').hidden = !result.data.canInstall;
  }

  async function installAppUpdate() {
    $('app-update-message').replaceChildren(notice('muted', 'Downloading the new version. This can take a few minutes.'));
    setBusy($('check-app-update'), true);
    setBusy($('install-app-update'), true, 'Downloading…');
    const result = await ask('installAppUpdate');
    setBusy($('install-app-update'), false);
    setBusy($('check-app-update'), false);
    if (result.ok && result.data.cancelled) {
      $('app-update-message').replaceChildren();
      return;
    }
    if (!result.ok) {
      $('app-update-message').replaceChildren(problemBox(result.error, { onFix: installAppUpdate, primary: false }));
      return;
    }
    $('task-install-app-update').hidden = true;
    $('app-update-message').replaceChildren(notice('ok', ...appUpdateNextSteps(result.data, state.platform)));
  }

  function onAppUpdateProgress({ percent }) {
    const button = $('install-app-update');
    if (button.getAttribute('aria-disabled')) button.textContent = `Downloading… ${percent}%`;
  }

  // --------------------------------------------- What a new version cleans up
  async function showCleanup() {
    if (!$('cleanup-details').open) return;
    const result = await ask('getCleanup');
    const lines = result.ok ? result.data.lines : ['This could not be checked. Close this list and open it to try again.'];
    $('cleanup-rows').replaceChildren(...lines.map((line) => h('li', {}, line)));
    $('cleanup-kept').textContent = result.ok ? result.data.kept : '';
    const acc = await ask('getAccumulation');
    $('accumulation-rows').replaceChildren(...(acc.ok && acc.data.lines.length ? acc.data.lines.map((l)=>h('li',{},l)) : [h('li',{},'Nothing accumulated.') ]));
  }

  // -------------------------------------------------------------- Uninstall
  function renderUninstall() {
    $('uninstall-form').reset();
    clearFormErrors($('uninstall-form'));
    const dir = dashboard?.installDir ?? state.install?.installDir ?? state.defaults.installDir;
    $('uninstall-path').textContent = dir;
    updateUninstall();
  }

  function updateUninstall() {
    const deleting = $('delete-data').checked;
    const { configDir, dataDir, stagingDirs = [] } = savedSettings();
    const folders = [configDir, dataDir, ...stagingDirs];
    const dir = $('uninstall-path').textContent;
    // The character after the folder must be a separator: /a/b does not hold /a/bc.
    const inside = (folder) => Boolean(folder) && folder.startsWith(dir) && /^[\\/]/.test(folder.slice(dir.length));
    $('delete-warning').hidden = !deleting;
    $('delete-path').textContent = folders.filter(inside).join('\n') || dir;
    $('delete-outside').textContent = folders.some((d) => d && !inside(d))
      ? `Not deleted, because it is outside the install folder: ${folders.filter((d) => d && !inside(d)).join(', ')}` : '';
    $('uninstall-confirm-label').textContent = deleting
      ? 'I understand my downloads, media and settings will be deleted for good' : 'I want to remove these apps';
    $('uninstall-submit').textContent = deleting ? 'Uninstall and delete everything' : 'Uninstall';
  }

  function submitUninstall(event) {
    event.preventDefault();
    if (!$('uninstall-confirm').checked) {
      showFormErrors($('uninstall-form'), [{ input: $('uninstall-confirm'), message: 'Tick the box to confirm you want to uninstall.' }]);
      return;
    }
    runOperation({
      name: 'uninstall',
      title: 'Uninstalling',
      request: { keepData: $('keep-data').checked },
      back: 'dashboard',
      async onDone({ kept }) {
        await loadState();
        await show('welcome');
        const lines = state.demo ? ['Demo: nothing was really removed.'] : ['The apps have been removed.'];
        if (kept.length) lines.push(`Still on your computer: ${kept.join(', ')}`);
        const box = notice('ok', ...lines);
        box.setAttribute('role', 'status');
        box.id = 'uninstall-result';
        $('uninstall-result')?.remove();
        document.querySelector('[data-view="welcome"] .lead').after(box);
      },
    });
  }

  // ----------------------------------------------------------------- Wiring
  const click = (id, action) => $(id).addEventListener('click', () => action());

  function wire() {
    // Buttons that look unavailable must also do nothing.
    document.addEventListener('click', (event) => {
      if (event.target.closest('[aria-disabled="true"]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }, true);
    document.addEventListener('click', (event) => {
      const go = event.target.closest('[data-go]');
      if (go) show(go.dataset.go);
    });
    document.querySelector('.skip-link').addEventListener('click', (event) => {
      event.preventDefault();
      document.querySelector(`[data-view="${view}"] h1`).focus();
    });
    // Some of these are made later, so one listener covers them all.
    document.addEventListener('click', (event) => {
      const button = event.target.closest('[data-reveal]');
      if (!button) return;
      const input = $(button.dataset.reveal);
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(reveal));
    });

    click('try-demo', () => setDemo(true));
    click('leave-demo', () => setDemo(false));
    click('check-again', runChecks);
    click('check-continue', () => next('mode'));
    $('mode-form').addEventListener('submit', submitMode);
    $('seedbox-providers-form').addEventListener('submit', submitSeedboxProviders);
    $('seedbox-form').addEventListener('submit', submitSeedbox);
    $('seedbox-form').addEventListener('change', (event) => {
      if (event.target.name === 'seedbox-key') {
        seedboxDraft().tested = false;
        updateSeedboxKeyBoxes();
        if (event.target.value === 'generated' && !seedboxDraft().publicKey) generateKey();
      }
    });
    $('seedbox-form').addEventListener('input', (event) => {
      if (['seedbox-host', 'seedbox-port', 'seedbox-user', 'seedbox-remote-dir'].includes(event.target.id)) {
        seedboxDraft().tested = false;
      }
    });
    click('test-seedbox', testSeedbox);
    click('pick-key-file', pickKeyFile);
    click('copy-public-key', () => copy($('seedbox-public-key').value, $('copy-public-key'), 'public key', 'Public key copied'));
    click('seedbox-back', () => show(changingSeedbox ? 'connection' : 'seedbox-providers'));
    $('providers-form').addEventListener('submit', submitProviders);
    $('providers-form').addEventListener('change', () => clearFormErrors($('providers-form')));
    click('providers-back', () => show(switching ? 'connection' : 'mode'));
    $('connect-form').addEventListener('submit', submitConnect);
    click('connect-back', () => show('providers'));
    click('start-switch', startSwitch);
    for (const name of Object.keys(VPN_FORMS)) {
      $(`${name}-form`).addEventListener('focusout', (event) => checkVpnField(name, event.target));
      $(`${name}-form`).addEventListener('change', () => VPN.updatePortFields($(`${name}-fields`)));
    }
    $('services-form').addEventListener('submit', submitServices);
    $('services-form').addEventListener('change', updateServices);
    click('services-back', () => show(changing ? 'apps' : choices.mode === 'seedbox' ? 'seedbox' : 'connect'));
    $('location-form').addEventListener('submit', submitLocation);
    click('pick-install', () => pick('install'));
    click('pick-data', () => pick('data'));
    for (const kind of ['movies', 'tv']) {
      click(`pick-${kind}`, () => pick(kind));
      click(`clear-${kind}`, () => clearFolder(kind));
    }
    $('allow-network').addEventListener('change', () => { $('allow-network-warning').hidden = !$('allow-network').checked; });
    click('start-install', startInstall);
    click('progress-cancel', cancel);
    click('copy-password', () => copy($('done-password-value').textContent, $('copy-password')));
    click('done-open', () => openApp('qbittorrent', 'done-message'));
    click('done-recheck', recheck);
    click('dash-open', () => openApp('qbittorrent', 'dashboard-message'));
    click('dash-refresh', () => refreshDashboard({ byUser: true }));
    for (const button of document.querySelectorAll('[data-service-action]')) {
      button.addEventListener('click', () => act(button.dataset.serviceAction, 'all'));
    }
    click('dash-backup', backUp);
    click('clean-accumulation', async () => { const r=await ask('cleanAccumulation'); $('accumulation-result').textContent=r.ok&&r.data.cancelled?'Nothing was removed.':r.ok?`Removed ${r.data.removed.length} item(s), freed ${r.data.freedBytes} bytes. Newest backup kept.`:'Cleanup failed.'; showCleanup(); });
    click('check-app-update', checkAppUpdate);
    click('install-app-update', installAppUpdate);
    click('start-wiring', startWiring);
    click('wiring-open-prowlarr', () => openApp('prowlarr', 'wiring-message'));
    click('start-restore', startRestore);
    click('toggle-transcoding', toggleTranscoding);
    click('start-update', () => startUpdate());
    $('vpn-form').addEventListener('submit', submitVpn);
    $('port-form').addEventListener('submit', submitPort);
    $('login-form').addEventListener('submit', submitLogin);
    click('find-password', findPassword);
    click('load-log', loadLog);
    $('cleanup-details').addEventListener('toggle', showCleanup);
    $('uninstall-form').addEventListener('submit', submitUninstall);
    $('uninstall-form').addEventListener('change', updateUninstall);

    // Check a field once it has been filled in, and clear its error on typing.
    $('qbt-port').addEventListener('blur', () => setFieldError($('qbt-port'), portProblem() ?? ''));
    document.addEventListener('input', (event) => {
      if (event.target.getAttribute('aria-invalid')) setFieldError(event.target);
    });

    api.onProgress(onProgress);
    api.onLog(onLog);
    api.onAppUpdateProgress(onAppUpdateProgress);
    setInterval(() => {
      if (onLivePage() && !document.hidden && !acting && !running) refreshDashboard();
    }, REFRESH_MS);
    setInterval(tickDownloads, 1000);
    window.addEventListener('hashchange', followHash);
  }

  /** In the demo any screen can be opened directly, for example #/dashboard. */
  async function followHash() {
    const name = /^#\/([a-z-]+)$/.exec(location.hash)?.[1];
    if (!name || !state.demo || running) return false;
    if (name === 'done') {
      const sample = await ask('getDashboard');
      if (!sample.ok) return false;
      renderDone({ ...sample.data, temporaryPassword: 'demo-only' });
    }
    if (name === 'progress' || (!['change-services', 'change-provider'].includes(name) && !document.querySelector(`[data-view="${name}"]`))) return false;
    await show(name);
    return true;
  }

  async function begin() {
    const loaded = await loadState();
    if (!loaded.ok) {
      const box = problemBox(loaded.error, { fixLabel: 'Try again', onFix: () => window.location.reload() });
      $('main').replaceChildren(h('h1', { tabindex: '-1' }, 'The app could not start'), box);
      $('steps').hidden = true;
      return;
    }
    wire();
    if (!(await followHash())) await show('welcome', { focus: false });
  }

  begin();
})();

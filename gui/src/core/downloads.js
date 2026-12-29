'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ARR, appApiKey, httpClient } = require('./wiring');

/**
 * What is downloading right now, for the dashboard.
 *
 * Sonarr and Radarr already know: their queues carry title, size, bytes
 * left, time left and state, whether the download happens on a seedbox or
 * on this computer. This reads those queues with the API keys from the
 * apps' own config files (the same way wiring does), plus seedbox-pull's
 * ledger and partial files, so a finished seedbox download can be shown as
 * "Copying home" instead of vanishing. Nothing here throws: an app that
 * does not answer becomes a note, not a broken dashboard.
 */

const APPS = Object.freeze({
  sonarr: { ...ARR.sonarr, label: 'TV shows' },
  radarr: { ...ARR.radarr, label: 'Films' },
});

/**
 * Speed from two progress samples. Pure and testable: a first sample, a
 * clock that did not move, or progress going backwards (a restarted copy)
 * all report no speed rather than inventing one.
 */
function sampleSpeed(previous, { bytes, at }) {
  const sample = { bytes, at };
  if (!previous || !Number.isFinite(bytes) || !Number.isFinite(previous.bytes)
    || !(at > previous.at) || bytes < previous.bytes) {
    return { speedBps: null, sample };
  }
  return { speedBps: (bytes - previous.bytes) / ((at - previous.at) / 1000), sample };
}

const parseTimeleft = (timeleft) => {
  const parts = String(timeleft ?? '').split(':').map(Number);
  if (parts.length < 2 || parts.some(Number.isNaN)) return null;
  const [a, b, c] = parts;
  return parts.length === 3 ? a * 3600 + b * 60 + c : a * 60 + b;
};

/** How this download is connected, in words, from settings only. */
function connectionWords(mode, seedbox = {}) {
  if (mode !== 'seedbox') return { connection: 'On this computer, through the VPN', transport: null };
  const qbt = seedbox.qbtUrl || (seedbox.host ? `https://${seedbox.host}` : null);
  const connection = qbt ? `Seedbox qBittorrent at ${qbt}` : 'Seedbox qBittorrent (address not recorded)';
  const parallel = Math.min(4, Math.max(1, seedbox.pullParallel || 2));
  const adaptive = seedbox.adaptiveStreams
    ? `adaptive, currently ${seedbox.adaptiveStreams} streams (ceiling ${seedbox.httpStreams || 16})`
    : `adaptive streams, ceiling ${seedbox.httpStreams || 16}`;
  const transport = seedbox.httpConfigured
    ? `Copy home: segmented HTTPS, ${adaptive}, up to ${parallel} files at once, SFTP fallback (${seedbox.host || 'seedbox'})`
    : `Copy home: SFTP, single stream per file, up to ${Math.min(2, parallel)} files at once (${seedbox.user ? `${seedbox.user}@` : ''}${seedbox.host || 'seedbox'}:${seedbox.port || 22})`;
  return { connection, transport };
}

const percentOf = (size, sizeleft) => {
  if (!Number.isFinite(size) || size <= 0) return null;
  const left = Number.isFinite(sizeleft) ? Math.min(Math.max(sizeleft, 0), size) : size;
  return Math.round(((size - left) / size) * 100);
};

/** Plain-words state for one queue record. */
function stateLabel(record, { mode, copied }) {
  const status = String(record.status ?? '').toLowerCase();
  const tracked = String(record.trackedDownloadState ?? '').toLowerCase();
  if (status === 'warning' || status === 'error' || tracked === 'importfailed' || tracked === 'failed') {
    return { state: 'attention', label: 'Needs attention' };
  }
  // Sonarr/Radarr call a finished seedbox torrent importPending as soon as
  // qBittorrent completes, long before seedbox-pull has copied it home.
  // Until the ledger shows the copy landed, it is still copying, whatever
  // the app calls it. Only a copied file can be importing.
  const finished = status === 'completed' || status === 'importing'
    || tracked === 'importing' || tracked === 'importpending' || record.sizeleft === 0;
  if (finished) {
    if (mode === 'seedbox' && !copied) return { state: 'copying', label: 'Copying home from the seedbox' };
    return { state: 'importing', label: 'Importing into your library' };
  }
  if (status === 'paused') return { state: 'paused', label: 'Paused' };
  if (status === 'queued' || status === 'delay') return { state: 'queued', label: 'Waiting to download' };
  return {
    state: 'downloading',
    label: mode === 'seedbox' ? 'Downloading on the seedbox' : 'Downloading',
  };
}

function queueItem(app, record, context) {
  const size = Number(record.size) || 0;
  const sizeleft = Number(record.sizeleft) || 0;
  const title = record.title || record.series?.title || record.movie?.title || 'Download';
  const outputName = String(record.outputPath ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
  const copied = context.copiedTitles.has(title)
    || [...context.copiedPaths].some((p) => p.includes(title) || (outputName && p.includes(outputName)));
  const { state, label } = stateLabel(record, { mode: context.mode, copied });
  const norm = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const partialsForItem = (context.partials ?? []).filter((f) => {
    const p = norm(f.path);
    return (title && p.includes(norm(title))) || (outputName && p.includes(norm(outputName)));
  });
  const partial = partialsForItem.length
    ? { path: partialsForItem[0].path, size: partialsForItem.reduce((sum, f) => sum + f.size, 0) }
    : null;
  const id = `${app}-${record.id ?? title}`;
  const copiedBytes = state === 'copying' && partial ? partial.size : null;
  const downloadedBytes = state === 'copying' ? copiedBytes
    : size > 0 ? Math.max(0, size - sizeleft) : null;
  const remainingBytes = state === 'copying'
    ? (partial && size > 0 ? Math.max(0, size - partial.size) : null)
    : size > 0 ? sizeleft : null;
  // Speed: an app-reported rate if there is one, else measured progress
  // between dashboard polls (partial growth while copying, sizeleft
  // shrinking while downloading). Samples live in the backend.
  let speedBps = Number(record.downloadSpeed ?? record.speed) || null;
  let speedSource = speedBps ? 'Reported by the app' : null;
  if (!speedBps && downloadedBytes !== null && context.samples) {
    const measured = sampleSpeed(context.samples.get(id), { bytes: downloadedBytes, at: context.now });
    context.samples.set(id, measured.sample);
    speedBps = measured.speedBps;
    speedSource = speedBps ? (state === 'copying' ? 'Measured from the copy home' : 'Measured between checks') : null;
  }
  const etaSeconds = speedBps && remainingBytes !== null
    ? Math.round(remainingBytes / speedBps)
    : state === 'copying' ? null // app timeleft is for the seedbox download, already done
    : parseTimeleft(record.timeleft)
      ?? (record.estimatedCompletionTime
        ? Math.max(0, Math.round((Date.parse(record.estimatedCompletionTime) - context.now) / 1000)) || null
        : null);
  const { connection, transport } = connectionWords(context.mode, context.seedbox);
  const messages = (record.statusMessages ?? [])
    .flatMap((m) => [m.title, ...(m.messages ?? [])]).filter(Boolean);
  const percent = state === 'copying'
    ? (partial && size > 0 ? Math.min(99, Math.floor((partial.size / size) * 100)) : null)
    : state === 'importing' ? 100 : percentOf(size, sizeleft);
  return {
    id,
    app,
    appLabel: APPS[app].label,
    title,
    state,
    label,
    percent,
    copiedBytes,
    size,
    sizeleft,
    timeleft: record.timeleft || null,
    downloadClient: record.downloadClient || null,
    error: record.errorMessage || null,
    details: {
      stage: label,
      status: record.status || null,
      trackedState: record.trackedDownloadState || null,
      app: APPS[app].label,
      downloadClient: record.downloadClient || null,
      connection,
      transport,
      parallelCopies: context.mode === 'seedbox' ? Math.min(4, Math.max(1, context.seedbox.pullParallel || 2)) : null,
      streams: context.mode === 'seedbox' && context.seedbox.httpConfigured
        ? (context.seedbox.adaptiveStreams || null) : null,
      adaptiveState: context.mode === 'seedbox'
        ? (context.seedbox.httpConfigured
          ? `Adaptive HTTPS streams: ${context.seedbox.adaptiveStreams || 'starting at 4'}, ceiling ${context.seedbox.httpStreams || 16}`
            + (context.seedbox.adaptiveRateBps ? `, last measured ${context.seedbox.adaptiveRateBps} B/s` : '')
          : 'SFTP: single stream per file, parallel files capped at 2')
        : null,
      category: record.category || null,
      quality: record.quality?.quality?.name || record.quality?.name || null,
      indexer: record.indexer || null,
      protocol: record.protocol || null,
      size: size || null,
      downloadedBytes,
      copiedBytes,
      remainingBytes,
      percent,
      speedBps,
      speedSource,
      etaSeconds,
      timeleft: record.timeleft || null,
      estimatedCompletionTime: record.estimatedCompletionTime || null,
      added: record.added || record.date || null,
      outputPath: record.outputPath || null,
      remotePathMapping: context.mode === 'seedbox' && context.seedbox?.remoteDir
        ? `${context.seedbox.remoteDir}/ \u2192 /data/torrents/` : null,
      statusMessages: messages,
      error: record.errorMessage || null,
      downloadId: record.downloadId || null,
    },
  };
}

/** Paths seedbox-pull has finished copying, from its ledger. */
async function copiedPaths(configDir, fsImpl) {
  try {
    const text = await fsImpl.readFile(path.join(configDir, 'seedbox-pull', 'ledger.tsv'), 'utf8');
    return new Set(text.split('\n').map((line) => line.split('\t')[0]).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** seedbox-pull partial files in data/torrents and any separate download folders: [{path, size}]. */
async function partialFiles(dataDir, stagingDirs, fsImpl) {
  if (!dataDir) return [];
  const found = [];
  const walk = async (dir, depth) => {
    if (depth > 4) return;
    let entries;
    try {
      entries = await fsImpl.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.name.startsWith('.seedbox-pull.partial-')) {
        found.push({ path: full, size: (await fsImpl.stat(full).catch(() => ({ size: 0 }))).size });
      }
    }
  };
  const torrents = path.join(dataDir, 'torrents');
  await walk(torrents, 0);
  for (const folder of stagingDirs) if (!folder.startsWith(torrents + path.sep)) await walk(folder, 1);
  return found;
}

async function appDownloads(app, { configDir, http, context, fsImpl }) {
  const key = await appApiKey(configDir, app, fsImpl);
  if (!key) return { items: [], recent: [], error: `${APPS[app].label} has not created its settings yet.` };
  const base = `http://127.0.0.1:${APPS[app].port}`;
  const headers = { 'X-Api-Key': key };
  const queue = await http.request(`${base}/api/${APPS[app].api}/queue?pageSize=50`, { headers });
  if (!queue.ok) throw new Error(`${APPS[app].label} did not answer.`);
  const records = queue.body?.records ?? (Array.isArray(queue.body) ? queue.body : []);
  const items = records.map((record) => queueItem(app, record, context));

  let recent = [];
  try {
    const history = await http.request(
      `${base}/api/${APPS[app].api}/history?pageSize=10&sortKey=date&sortDirection=descending`, { headers });
    if (history.ok) {
      recent = (history.body?.records ?? [])
        .filter((r) => /imported/i.test(r.eventType ?? ''))
        .slice(0, 3)
        .map((r) => ({
          id: `${app}-done-${r.id ?? r.sourceTitle}`,
          app,
          appLabel: APPS[app].label,
          title: r.sourceTitle || r.series?.title || r.movie?.title || 'Download',
          state: 'done',
          label: 'In your library',
          percent: 100,
          size: 0,
          sizeleft: 0,
          timeleft: null,
          downloadClient: null,
          error: null,
        }));
    }
  } catch { /* history is a nicety; the queue is the point */ }
  return { items, recent, error: null };
}

/**
 * @returns {{items: object[], recent: object[], errors: string[],
 *   copyingBytes: number|null}} Never throws.
 */
async function fetchDownloads({
  configDir, dataDir = null, stagingDirs = [], services = [], mode = 'vpn', fetchImpl = fetch, fsImpl = fs.promises,
  seedbox = {}, samples = new Map(), now = Date.now(),
} = {}) {
  const http = httpClient(fetchImpl, 5000);
  const paths = mode === 'seedbox' ? await copiedPaths(configDir, fsImpl) : new Set();
  if (mode === 'seedbox' && seedbox.adaptiveStreams === undefined) {
    try {
      const text = await fsImpl.readFile(path.join(configDir, 'seedbox-pull', 'adaptive.tsv'), 'utf8');
      const row = text.split('\n').map((line) => line.split('\t')).find(([name]) => name === 'https');
      if (row) seedbox = { ...seedbox, adaptiveStreams: Number(row[1]) || null, adaptiveRateBps: Number(row[2]) || null };
    } catch { /* no adaptive state yet: streams start at 4 */ }
  }
  const partials = mode === 'seedbox' ? await partialFiles(dataDir, stagingDirs, fsImpl) : [];
  const context = { mode, copiedPaths: paths, copiedTitles: new Set(), partials, seedbox, samples, now };
  const wanted = Object.keys(APPS).filter((app) => services.includes(app));
  const results = await Promise.all(wanted.map(async (app) => {
    try {
      return { app, ...(await appDownloads(app, { configDir, http, context, fsImpl })) };
    } catch {
      return { app, items: [], recent: [], error: `${APPS[app].label} could not be reached, so its downloads are not shown.` };
    }
  }));
  const activeTitles = new Set(results.flatMap((r) => r.items.map((i) => i.title)));
  // Keep speed samples through a flickering poll (an app erroring or a queue
  // briefly returning empty); only forget samples that are plainly old.
  for (const [key, sample] of samples) if (!(now - (sample?.at ?? 0) < 120000)) samples.delete(key);
  const items = results.flatMap((r) => r.items);
  const active = items.filter((i) => ['copying', 'downloading'].includes(i.state));
  const totalSpeedBps = active.reduce((sum, i) => sum + (i.details?.speedBps || 0), 0) || null;
  const totalRemaining = active.every((i) => i.details?.remainingBytes !== null && i.details?.remainingBytes !== undefined)
    ? active.reduce((sum, i) => sum + i.details.remainingBytes, 0) : null;
  return {
    items,
    totalSpeedBps,
    totalEtaSeconds: totalSpeedBps && totalRemaining !== null ? Math.round(totalRemaining / totalSpeedBps) : null,
    measuringSpeed: active.length > 0 && !totalSpeedBps,
    recent: [...new Map(results.flatMap((r) => r.recent)
      .filter((r) => !activeTitles.has(r.title)).map((r) => [r.title, r])).values()].slice(0, 3),
    errors: results.map((r) => r.error).filter(Boolean),
    apps: Object.fromEntries(results.map((r) => [r.app, { ok: !r.error, error: r.error ?? null }])),
    copyingBytes: partials.length ? partials.reduce((sum, f) => sum + f.size, 0) : null,
  };
}


/**
 * Stop the Downloads list flickering between polls. Live seedbox copies
 * showed downloads coming and going: a queue request timing out, or an app
 * briefly returning an empty queue, wiped the list for one 5-second poll.
 *
 * Rules: an error is not evidence a download finished, so that app's last
 * known items stay (marked stale). An item missing from successful polls is
 * removed only after `missesRequired` of them in a row; reappearing resets
 * the count. An item that shows up in recent imports is removed at once.
 * A first error with last-known items to show is not surfaced; a repeated
 * one is. Order is preserved so rows do not jump around.
 */
function createDownloadStabiliser({ missesRequired = 3 } = {}) {
  let lastItems = [];
  let lastRecent = [];
  let lastTotals = { totalSpeedBps: null, totalEtaSeconds: null, copyingBytes: null };
  const misses = new Map();
  const errorStreak = new Map();
  return function stabilise(next = {}) {
    const items = next.items ?? [];
    const recent = next.recent ?? [];
    const apps = next.apps ?? {};
    const recentTitles = new Set(recent.map((r) => r.title));
    const byId = new Map(items.map((i) => [i.id, i]));
    const retained = [];
    for (const previous of lastItems) {
      if (byId.has(previous.id)) { misses.delete(previous.id); continue; }
      if (recentTitles.has(previous.title)) { misses.delete(previous.id); continue; }
      const appOk = apps[previous.app]?.ok;
      if (appOk === false) {
        retained.push({ ...previous, stale: true });
      } else {
        const count = (misses.get(previous.id) ?? 0) + 1;
        if (count < missesRequired) { misses.set(previous.id, count); retained.push({ ...previous, stale: true }); }
        else misses.delete(previous.id);
      }
    }
    // Previous order first (updated values in place), then anything new.
    const retainedById = new Map(retained.map((i) => [i.id, i]));
    const ordered = [];
    for (const previous of lastItems) {
      const current = byId.get(previous.id) ?? retainedById.get(previous.id);
      if (current) ordered.push(current);
    }
    for (const item of items) if (!lastItems.some((p) => p.id === item.id)) ordered.push(item);
    lastItems = ordered;

    const errors = [];
    for (const [app, status] of Object.entries(apps)) {
      if (status?.ok === false) {
        const streak = (errorStreak.get(app) ?? 0) + 1;
        errorStreak.set(app, streak);
        const showingLastKnown = retained.some((i) => i.app === app);
        if (status.error && (streak >= 2 || !showingLastKnown)) errors.push(status.error);
      } else errorStreak.delete(app);
    }
    if (!Object.keys(apps).length) errors.push(...(next.errors ?? []));

    const anyError = Object.values(apps).some((a) => a?.ok === false);
    const shownRecent = recent.length || !anyError ? recent : lastRecent;
    if (recent.length) lastRecent = recent;
    else if (!anyError) lastRecent = [];

    const totals = {
      totalSpeedBps: next.totalSpeedBps ?? (retained.length ? lastTotals.totalSpeedBps : null),
      totalEtaSeconds: next.totalEtaSeconds ?? (retained.length ? lastTotals.totalEtaSeconds : null),
      copyingBytes: next.copyingBytes ?? (retained.length ? lastTotals.copyingBytes : null),
    };
    if (next.totalSpeedBps || next.copyingBytes) lastTotals = totals;
    return {
      ...next,
      items: ordered,
      recent: shownRecent,
      errors,
      ...totals,
      measuringSpeed: Boolean(next.measuringSpeed) && !totals.totalSpeedBps,
      stale: retained.length > 0,
    };
  };
}

module.exports = { fetchDownloads, createDownloadStabiliser, percentOf, stateLabel, sampleSpeed, parseTimeleft, connectionWords };

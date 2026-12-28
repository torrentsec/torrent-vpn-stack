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
  const partial = (context.partials ?? []).find((f) => f.path.includes(title) || (outputName && f.path.includes(outputName)));
  return {
    id: `${app}-${record.id ?? title}`,
    app,
    appLabel: APPS[app].label,
    title,
    state,
    label,
    percent: state === 'copying'
      ? (partial && size > 0 ? Math.min(99, Math.floor((partial.size / size) * 100)) : null)
      : state === 'importing' ? 100 : percentOf(size, sizeleft),
    copiedBytes: state === 'copying' && partial ? partial.size : null,
    size,
    sizeleft,
    timeleft: record.timeleft || null,
    downloadClient: record.downloadClient || null,
    error: record.errorMessage || null,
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

/** seedbox-pull partial files under data/torrents: [{path, size}]. */
async function partialFiles(dataDir, fsImpl) {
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
  await walk(path.join(dataDir, 'torrents'), 0);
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
  configDir, dataDir = null, services = [], mode = 'vpn', fetchImpl = fetch, fsImpl = fs.promises,
} = {}) {
  const http = httpClient(fetchImpl, 5000);
  const paths = mode === 'seedbox' ? await copiedPaths(configDir, fsImpl) : new Set();
  const partials = mode === 'seedbox' ? await partialFiles(dataDir, fsImpl) : [];
  const context = { mode, copiedPaths: paths, copiedTitles: new Set(), partials };
  const wanted = Object.keys(APPS).filter((app) => services.includes(app));
  const results = await Promise.all(wanted.map(async (app) => {
    try {
      return await appDownloads(app, { configDir, http, context, fsImpl });
    } catch {
      return { items: [], recent: [], error: `${APPS[app].label} could not be reached, so its downloads are not shown.` };
    }
  }));
  const activeTitles = new Set(results.flatMap((r) => r.items.map((i) => i.title)));
  return {
    items: results.flatMap((r) => r.items),
    recent: [...new Map(results.flatMap((r) => r.recent)
      .filter((r) => !activeTitles.has(r.title)).map((r) => [r.title, r])).values()].slice(0, 3),
    errors: results.map((r) => r.error).filter(Boolean),
    copyingBytes: partials.length ? partials.reduce((sum, f) => sum + f.size, 0) : null,
  };
}

module.exports = { fetchDownloads, percentOf, stateLabel };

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

const normName = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Turn a path inside a container (/movies/Film (2026), /data/torrents/…)
 * into the host folder mounted there, using the mount list from the
 * install (base /data plus compose.override.yaml mounts). Longest target
 * wins; a later mount wins a tie, matching compose override order.
 */
function mapContainerPath(containerPath, mounts = []) {
  const target = String(containerPath ?? '').replace(/\\/g, '/');
  if (!target.startsWith('/') || target.split('/').includes('..')) return null;
  let best = null;
  for (const mount of mounts) {
    const t = String(mount.target ?? '').replace(/\/+$/, '') || '/';
    if (target === t || target.startsWith(`${t}/`)) {
      if (!best || t.length >= best.target.length) best = { source: mount.source, target: t };
    }
  }
  if (!best) return null;
  const rest = target.slice(best.target.length).split('/').filter(Boolean);
  return rest.length ? path.join(best.source, ...rest) : best.source;
}

const VIDEO_FILE = /\.(mkv|mp4|m4v|avi|mov|webm|ts|m2ts|wmv)(\.partial)?$/i;

/** Largest video file at a host path (a file, or a folder searched 2 deep). */
async function largestVideoFile(hostPath, fsImpl) {
  if (!hostPath) return null;
  let best = null;
  const consider = async (full) => {
    const stat = await fsImpl.stat(full).catch(() => null);
    if (stat?.isFile() && (!best || stat.size > best.size)) {
      best = { path: full, size: stat.size, mtimeMs: stat.mtimeMs };
    }
  };
  const walk = async (dir, depth) => {
    let entries;
    try { entries = await fsImpl.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 2) await walk(full, depth + 1);
      else if (entry.isFile() && VIDEO_FILE.test(entry.name)) await consider(full);
    }
  };
  const stat = await fsImpl.stat(hostPath).catch(() => null);
  if (!stat) return null;
  if (stat.isFile()) { await consider(hostPath); return best; }
  await walk(hostPath, 0);
  return best;
}

/**
 * The file an import is copying into the library right now, if it can be
 * seen. When staging and the library are on different drives a hardlink
 * is impossible, so Sonarr/Radarr copy instead — and neither app reports
 * that copy's progress. The destination file growing in the library
 * folder is the progress: its size against the source file's size.
 * Only folders matching the film/show name are looked inside, and a
 * file only counts if it was touched recently or has grown since the
 * last check, so an old complete copy is never shown as copying.
 */
async function findImportCopy(app, record, libraryDirs, context) {
  const names = [record.movie?.title, record.series?.title, record.title]
    .filter(Boolean).map(normName).filter(Boolean);
  if (!names.length || !libraryDirs.length) return null;
  const episode = /s(\d{1,2})e(\d{1,3})/i.exec(record.title ?? '');
  const episodeTag = episode
    ? `s${episode[1].padStart(2, '0')}e${episode[2].padStart(2, '0')}` : null;
  const source = await largestVideoFile(
    mapContainerPath(record.outputPath, context.mounts), context.fsImpl);
  const total = source?.size || Number(record.size) || null;
  const id = `${app}-${record.id ?? record.title}`;
  const candidates = [];
  const consider = async (full) => {
    const stat = await context.fsImpl.stat(full).catch(() => null);
    if (!stat?.isFile() || stat.size <= 0) return;
    if (total && stat.size > total * 1.05) return;
    const previous = context.samples?.get(`${id}-import:${full}`);
    const grown = previous && stat.size > previous.bytes;
    const recent = context.now - stat.mtimeMs < 90 * 60 * 1000;
    if (!grown && !recent) return;
    candidates.push({ path: full, size: stat.size, mtimeMs: stat.mtimeMs, grown: Boolean(grown) });
  };
  const walk = async (dir, depth) => {
    let entries;
    try { entries = await context.fsImpl.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && depth < 2) await walk(full, depth + 1);
      else if (entry.isFile() && VIDEO_FILE.test(entry.name)) await consider(full);
    }
  };
  for (const libraryDir of libraryDirs) {
    let entries;
    try { entries = await context.fsImpl.readdir(libraryDir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const entryNorm = normName(entry.name);
      // Library folders are "Title (Year)"; queue titles are release names
      // ("Title.2026.1080p…", "Show S01E01…"). Match on a shared token
      // prefix, allowing a trailing year on the folder side.
      const matches = names.some((name) => {
        if (entryNorm.startsWith(name) || name.startsWith(entryNorm)) return true;
        const a = entryNorm.split(' '); const b = name.split(' ');
        let common = 0;
        while (common < a.length && common < b.length && a[common] === b[common]) common += 1;
        return common >= 2 && a.slice(common).every((token) => /^\d{4}$/.test(token));
      });
      if (!matches) continue;
      const full = path.join(libraryDir, entry.name);
      if (entry.isDirectory()) await walk(full, 0);
      else if (VIDEO_FILE.test(entry.name)) await consider(full);
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const tag = (c) => (episodeTag && normName(path.basename(c.path)).replace(/ /g, '').includes(episodeTag) ? 1 : 0);
    return tag(b) - tag(a) || Number(b.grown) - Number(a.grown)
      || b.mtimeMs - a.mtimeMs || b.size - a.size;
  });
  const chosen = candidates[0];
  return { path: chosen.path, size: chosen.size, total };
}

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
  const { state, label: baseLabel } = stateLabel(record, { mode: context.mode, copied });
  const importCopy = state === 'importing' ? context.importCopies?.get(`${app}-${record.id ?? title}`) ?? null : null;
  const label = importCopy ? 'Copying into your library' : baseLabel;
  const norm = (v) => String(v).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const partialsForItem = (context.partials ?? []).filter((f) => {
    const p = norm(f.path);
    return (title && p.includes(norm(title))) || (outputName && p.includes(norm(outputName)));
  });
  const partial = partialsForItem.length
    ? { path: partialsForItem[0].path, size: partialsForItem.reduce((sum, f) => sum + f.size, 0) }
    : null;
  const id = `${app}-${record.id ?? title}`;
  const copiedBytes = state === 'copying' && partial ? partial.size
    : importCopy ? importCopy.size : null;
  const importTotal = importCopy?.total || size || null;
  const downloadedBytes = state === 'copying' || importCopy ? copiedBytes
    : size > 0 ? Math.max(0, size - sizeleft) : null;
  const remainingBytes = state === 'copying'
    ? (partial && size > 0 ? Math.max(0, size - partial.size) : null)
    : importCopy
      ? (importTotal ? Math.max(0, importTotal - importCopy.size) : null)
      : size > 0 ? sizeleft : null;
  // Speed: an app-reported rate if there is one, else measured progress
  // between dashboard polls (partial growth while copying, sizeleft
  // shrinking while downloading). Samples live in the backend.
  let speedBps = Number(record.downloadSpeed ?? record.speed) || null;
  let speedSource = speedBps ? 'Reported by the app' : null;
  if (!speedBps && downloadedBytes !== null && context.samples) {
    const sampleKey = importCopy ? `${id}-import:${importCopy.path}` : id;
    const measured = sampleSpeed(context.samples.get(sampleKey), { bytes: downloadedBytes, at: context.now });
    context.samples.set(sampleKey, measured.sample);
    speedBps = measured.speedBps;
    speedSource = speedBps
      ? (importCopy ? 'Measured from the copy into your library'
        : state === 'copying' ? 'Measured from the copy home' : 'Measured between checks')
      : null;
  }
  const etaSeconds = speedBps && remainingBytes !== null
    ? Math.round(remainingBytes / speedBps)
    : state === 'copying' || state === 'importing' ? null // app timeleft is for the download, already done
    : parseTimeleft(record.timeleft)
      ?? (record.estimatedCompletionTime
        ? Math.max(0, Math.round((Date.parse(record.estimatedCompletionTime) - context.now) / 1000)) || null
        : null);
  const { connection, transport } = connectionWords(context.mode, context.seedbox);
  const messages = (record.statusMessages ?? [])
    .flatMap((m) => [m.title, ...(m.messages ?? [])]).filter(Boolean);
  // Importing used to show a flat 100% for the whole cross-drive copy.
  // Now it shows the destination file's real progress when that file can
  // be seen, and no percentage at all when it cannot — never a guess.
  const percent = state === 'copying'
    ? (partial && size > 0 ? Math.min(99, Math.floor((partial.size / size) * 100)) : null)
    : state === 'importing'
      ? (importCopy && importTotal ? Math.min(99, Math.floor((importCopy.size / importTotal) * 100)) : null)
      : percentOf(size, sizeleft);
  return {
    id,
    app,
    appLabel: APPS[app].label,
    title,
    state,
    label,
    percent,
    copiedBytes,
    size: importCopy && importTotal ? importTotal : size,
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
      importCopiedBytes: importCopy?.size ?? null,
      importTotalBytes: importCopy ? importTotal : null,
      importPath: importCopy?.path ?? null,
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
    if (depth > 6) return;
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
  const include = app === 'radarr' ? 'includeMovie=true' : 'includeSeries=true&includeEpisode=true';
  const queue = await http.request(`${base}/api/${APPS[app].api}/queue?pageSize=50&${include}`, { headers });
  if (!queue.ok) throw new Error(`${APPS[app].label} did not answer.`);
  const records = queue.body?.records ?? (Array.isArray(queue.body) ? queue.body : []);
  // For anything importing, look for the destination file growing in the
  // library (the cross-drive copy neither app reports). Library folders
  // come from the app's own root folders mapped through the install's
  // mounts, with the standard data/media folder as a fallback.
  const importing = records.filter((record) => {
    const title = record.title || record.series?.title || record.movie?.title || 'Download';
    const outputName = String(record.outputPath ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
    const copied = [...context.copiedPaths].some((p) => p.includes(title) || (outputName && p.includes(outputName)));
    return stateLabel(record, { mode: context.mode, copied }).state === 'importing';
  });
  if (importing.length) {
    const libraryDirs = [...(context.libraryDirs?.[app] ?? [])];
    try {
      const roots = await http.request(`${base}/api/${APPS[app].api}/rootfolder`, { headers });
      if (roots.ok && Array.isArray(roots.body)) {
        for (const root of roots.body) {
          const host = mapContainerPath(root.path, context.mounts);
          if (host && !libraryDirs.includes(host)) libraryDirs.push(host);
        }
      }
    } catch { /* root folders are a nicety; the fallback below may still work */ }
    if (context.dataDir) {
      const fallback = path.join(context.dataDir, 'media', app === 'radarr' ? 'movies' : 'tv');
      if (!libraryDirs.includes(fallback)) libraryDirs.push(fallback);
    }
    for (const record of importing) {
      const found = await findImportCopy(app, record, libraryDirs, context).catch(() => null);
      if (found) context.importCopies.set(`${app}-${record.id ?? record.title}`, found);
    }
  }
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
  configDir, dataDir = null, stagingDirs = [], mounts = [], libraryDirs = null,
  services = [], mode = 'vpn', fetchImpl = fetch, fsImpl = fs.promises,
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
  const context = {
    mode, copiedPaths: paths, copiedTitles: new Set(), partials, seedbox, samples, now,
    mounts: mounts.length ? mounts : (dataDir ? [{ source: dataDir, target: '/data' }] : []),
    libraryDirs: Array.isArray(libraryDirs)
      ? { sonarr: libraryDirs, radarr: libraryDirs } : (libraryDirs ?? {}),
    dataDir, fsImpl, importCopies: new Map(),
  };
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
  const active = items.filter((i) => ['copying', 'downloading', 'importing'].includes(i.state));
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

module.exports = { fetchDownloads, createDownloadStabiliser, percentOf, stateLabel, sampleSpeed, parseTimeleft, connectionWords, mapContainerPath, findImportCopy };

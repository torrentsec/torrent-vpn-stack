'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { fetchDownloads, percentOf, stateLabel } = require('../src/core/downloads');
const { tempDir } = require('./helpers');

function configWithKeys(t, apps = ['sonarr', 'radarr']) {
  const dir = tempDir(t);
  for (const app of apps) {
    fs.mkdirSync(path.join(dir, app), { recursive: true });
    fs.writeFileSync(path.join(dir, app, 'config.xml'), `<Config><ApiKey>${app}-key</ApiKey></Config>`);
  }
  return dir;
}

const jsonResponse = (body, status = 200) => ({
  status,
  headers: { get: () => null, getSetCookie: () => [] },
  text: async () => JSON.stringify(body),
});

test('progress percent is clamped and handles unknown sizes', () => {
  assert.equal(percentOf(1000, 250), 75);
  assert.equal(percentOf(1000, 0), 100);
  assert.equal(percentOf(1000, 2000), 0);
  assert.equal(percentOf(0, 0), null);
});

test('state labels cover seedbox stages', () => {
  assert.equal(stateLabel({ status: 'downloading' }, { mode: 'seedbox', copied: false }).label,
    'Downloading on the seedbox');
  assert.equal(stateLabel({ status: 'completed', sizeleft: 0 }, { mode: 'seedbox', copied: false }).label,
    'Copying home from the seedbox');
  assert.equal(stateLabel({ status: 'completed', sizeleft: 0 }, { mode: 'seedbox', copied: true }).label,
    'Importing into your library');
  assert.equal(stateLabel({ status: 'warning' }, { mode: 'vpn', copied: false }).state, 'attention');
});

test('queue items aggregate Sonarr and Radarr with progress and recent imports', async (t) => {
  const configDir = configWithKeys(t);
  fs.mkdirSync(path.join(configDir, 'seedbox-pull'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'seedbox-pull', 'ledger.tsv'),
    'tv/Other Show S01E01/Other Show S01E01.mkv\t100\t1\n');
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push([url, init.headers['X-Api-Key']]);
    if (url.includes(':8989') && url.includes('/queue')) {
      return jsonResponse({ records: [{
        id: 1, title: 'Harry Potter S01E01 2160p WEB-DL', status: 'downloading',
        size: 7200000000, sizeleft: 1800000000, timeleft: '00:03:00', downloadClient: 'qBittorrent',
      }, {
        id: 2, title: 'Harry Potter S01E02 2160p WEB-DL', status: 'completed',
        size: 7400000000, sizeleft: 0, downloadClient: 'qBittorrent',
      }] });
    }
    if (url.includes(':7878') && url.includes('/queue')) return jsonResponse({ records: [] });
    if (url.includes('/history')) {
      return jsonResponse({ records: [
        { id: 9, eventType: 'downloadFolderImported', sourceTitle: 'Other Show S01E01' },
        { id: 8, eventType: 'grabbed', sourceTitle: 'Ignored' },
      ] });
    }
    return jsonResponse({}, 404);
  };
  const result = await fetchDownloads({
    configDir, services: ['sonarr', 'radarr'], mode: 'seedbox', fetchImpl,
  });
  assert.equal(result.items.length, 2);
  assert.equal(result.items[0].percent, 75);
  assert.equal(result.items[0].label, 'Downloading on the seedbox');
  assert.equal(result.items[0].timeleft, '00:03:00');
  assert.equal(result.items[1].label, 'Copying home from the seedbox');
  assert.equal(result.items[1].percent, null); // copying, no partial yet: no fake 100%
  assert.deepEqual(result.recent.map((r) => r.title), ['Other Show S01E01']);
  assert.deepEqual(result.errors, []);
  assert.ok(seen.every(([, key]) => key.endsWith('-key')));
});

test('empty queues and unreachable apps degrade gracefully', async (t) => {
  const configDir = configWithKeys(t, ['sonarr']);
  const empty = await fetchDownloads({
    configDir, services: ['sonarr'], mode: 'vpn',
    fetchImpl: async () => jsonResponse({ records: [] }),
  });
  assert.deepEqual(empty.items, []);
  assert.deepEqual(empty.errors, []);

  const down = await fetchDownloads({
    configDir, services: ['sonarr', 'radarr'], mode: 'vpn',
    fetchImpl: async () => { throw new Error('offline'); },
  });
  assert.deepEqual(down.items, []);
  assert.equal(down.errors.length, 2);
  assert.match(down.errors[0], /could not be reached|has not created/);
});

test('partial copy bytes are reported in seedbox mode', async (t) => {
  const configDir = configWithKeys(t, ['sonarr']);
  const dataDir = tempDir(t);
  const folder = path.join(dataDir, 'torrents', 'tv', 'Show S01E01');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, '.seedbox-pull.partial-1'), Buffer.alloc(1234));
  const result = await fetchDownloads({
    configDir, dataDir, services: ['sonarr'], mode: 'seedbox',
    fetchImpl: async () => jsonResponse({ records: [] }),
  });
  assert.equal(result.copyingBytes, 1234);
});

test('importPending while still copying home is copying, not importing', async (t) => {
  const configDir = configWithKeys(t, ['sonarr']);
  fs.mkdirSync(path.join(configDir, 'seedbox-pull'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'seedbox-pull', 'ledger.tsv'), '');
  const dataDir = tempDir(t);
  const folder = path.join(dataDir, 'torrents', 'tv', 'Harry Potter S01E01 2160p WEB-DL');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, '.seedbox-pull.partial-1'), Buffer.alloc(3600000));
  const record = {
    id: 1, title: 'Harry Potter S01E01 2160p WEB-DL', status: 'completed',
    trackedDownloadState: 'importPending', outputPath: '/data/torrents/tv/Harry Potter S01E01 2160p WEB-DL',
    size: 7200000, sizeleft: 0, downloadClient: 'qBittorrent',
  };
  const result = await fetchDownloads({
    configDir, dataDir, services: ['sonarr'], mode: 'seedbox',
    fetchImpl: async (url) => jsonResponse(url.includes('/queue') ? { records: [record] } : { records: [] }),
  });
  assert.equal(result.items[0].label, 'Copying home from the seedbox');
  assert.equal(result.items[0].percent, 50);
  assert.equal(result.items[0].copiedBytes, 3600000);
  // Once the ledger shows it landed, importPending really is importing.
  fs.writeFileSync(path.join(configDir, 'seedbox-pull', 'ledger.tsv'),
    'tv/Harry Potter S01E01 2160p WEB-DL/episode.mkv\t7200000\t1\n');
  const landed = await fetchDownloads({
    configDir, dataDir, services: ['sonarr'], mode: 'seedbox',
    fetchImpl: async (url) => jsonResponse(url.includes('/queue') ? { records: [record] } : { records: [] }),
  });
  assert.equal(landed.items[0].label, 'Importing into your library');
});

test('speed sampling is pure and never invents a rate', () => {
  const { sampleSpeed, parseTimeleft, connectionWords } = require('../src/core/downloads');
  assert.equal(sampleSpeed(null, { bytes: 100, at: 1000 }).speedBps, null);
  assert.equal(sampleSpeed({ bytes: 100, at: 1000 }, { bytes: 1100, at: 2000 }).speedBps, 1000);
  assert.equal(sampleSpeed({ bytes: 1100, at: 2000 }, { bytes: 100, at: 3000 }).speedBps, null); // restarted
  assert.equal(sampleSpeed({ bytes: 100, at: 1000 }, { bytes: 200, at: 1000 }).speedBps, null); // no time passed
  assert.equal(parseTimeleft('01:02:03'), 3723);
  assert.equal(parseTimeleft(''), null);
  assert.match(connectionWords('seedbox', { host: 'seedbox.example.com', user: 'exampleuser', port: 22 }).transport,
    /SFTP, single stream per file, up to 2 files at once \(exampleuser@seedbox\.example\.com:22\)/);
  assert.match(connectionWords('seedbox', {
    host: 'h', httpConfigured: true, httpStreams: 16, pullParallel: 3, adaptiveStreams: 6,
  }).transport, /segmented HTTPS, adaptive, currently 6 streams \(ceiling 16\), up to 3 files at once/);
});

test('download details carry every reported data point, unknowns stay null', async (t) => {
  const configDir = configWithKeys(t, ['sonarr']);
  const dataDir = tempDir(t);
  const folder = path.join(dataDir, 'torrents', 'tv', 'Show S01E01');
  fs.mkdirSync(folder, { recursive: true });
  const partial = path.join(folder, '.seedbox-pull.partial-1');
  fs.writeFileSync(partial, Buffer.alloc(1000000));
  const record = {
    id: 7, title: 'Show S01E01', status: 'completed', trackedDownloadState: 'importPending',
    size: 4000000, sizeleft: 0, downloadClient: 'qBittorrent', downloadId: 'ABC123',
    protocol: 'torrent', indexer: 'TorrentDay', quality: { quality: { name: 'WEBDL-2160p' } },
    outputPath: '/data/torrents/tv/Show S01E01',
    statusMessages: [{ title: 'Show S01E01', messages: ['No files found are eligible for import'] }],
    estimatedCompletionTime: '2026-12-28T19:30:00Z',
  };
  const samples = new Map();
  const seedbox = {
    host: 'seedbox.example.com', port: 22, user: 'exampleuser', remoteDir: '/home1/exampleuser/downloads',
    qbtUrl: 'https://seedbox.example.com/exampleuser/qbittorrent/', httpConfigured: false,
  };
  const fetchImpl = async (url) => jsonResponse(url.includes('/queue') ? { records: [record] } : { records: [] });
  const first = await fetchDownloads({
    configDir, dataDir, services: ['sonarr'], mode: 'seedbox', fetchImpl, seedbox, samples, now: 100000,
  });
  const d = first.items[0].details;
  assert.equal(d.stage, 'Copying home from the seedbox');
  assert.equal(d.connection, 'Seedbox qBittorrent at https://seedbox.example.com/exampleuser/qbittorrent/');
  assert.match(d.transport, /SFTP, single stream/);
  assert.equal(d.quality, 'WEBDL-2160p');
  assert.equal(d.indexer, 'TorrentDay');
  assert.equal(d.protocol, 'torrent');
  assert.equal(d.category, null); // not reported by the queue: never invented
  assert.equal(d.copiedBytes, 1000000);
  assert.equal(d.remainingBytes, 3000000);
  assert.equal(d.speedBps, null); // first sample
  assert.equal(d.downloadId, 'ABC123');
  assert.match(d.remotePathMapping, /\/home1\/exampleuser\/downloads\/ → \/data\/torrents\//);
  assert.ok(d.statusMessages.some((m) => /No files found/.test(m)));

  fs.writeFileSync(partial, Buffer.alloc(3000000));
  const second = await fetchDownloads({
    configDir, dataDir, services: ['sonarr'], mode: 'seedbox', fetchImpl, seedbox, samples, now: 102000,
  });
  assert.equal(second.items[0].details.speedBps, 1000000); // 2MB in 2s
  assert.equal(second.items[0].details.etaSeconds, 1); // 1MB left at 1MB/s
  assert.equal(second.items[0].percent, 75);
});

test('override staging mounts are discovered, including Windows drives', () => {
  const { parseOverrideMounts, overrideStagingDirs } = require('../src/core/staging');
  const text = [
    'services:',
    '  seedbox-pull:',
    '    volumes:',
    '      - F:/stack-data/torrents:/data/torrents',
    '      - D:/Movies:/movies',
    '  radarr:',
    '    volumes:',
    '      - type: bind',
    '        source: /mnt/films',
    '        target: /data/torrents/movies',
  ].join('\n');
  assert.deepEqual(parseOverrideMounts(text).map((m) => m.source), ['F:/stack-data/torrents', '/mnt/films']);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'override-'));
  fs.writeFileSync(path.join(dir, 'compose.override.yaml'), text);
  assert.ok(overrideStagingDirs(dir, {}).some((d) => d.includes('stack-data')));
});

test('total copy speed and ETA sum the active downloads', async (t) => {
  const configDir = configWithKeys(t, ['radarr']);
  const dataDir = tempDir(t);
  const staging = tempDir(t);
  const folder = path.join(staging, 'movies', 'Gunche.2026.1080p');
  fs.mkdirSync(folder, { recursive: true });
  const partial = path.join(folder, '.seedbox-pull.partial-1');
  fs.writeFileSync(partial, Buffer.alloc(1000000));
  const record = {
    id: 1, title: 'Gunche 2026 1080p', status: 'completed', trackedDownloadState: 'importPending',
    size: 5000000, sizeleft: 0, outputPath: '/data/torrents/movies/Gunche.2026.1080p',
  };
  const fetchImpl = async (url) => jsonResponse(url.includes('/queue') ? { records: [record] } : { records: [] });
  const samples = new Map();
  const first = await fetchDownloads({
    configDir, dataDir, stagingDirs: [staging], services: ['radarr'], mode: 'seedbox', fetchImpl, samples, now: 0,
  });
  assert.equal(first.measuringSpeed, true);
  assert.equal(first.items[0].copiedBytes, 1000000);
  fs.writeFileSync(partial, Buffer.alloc(3000000));
  const second = await fetchDownloads({
    configDir, dataDir, stagingDirs: [staging], services: ['radarr'], mode: 'seedbox', fetchImpl, samples, now: 2000,
  });
  assert.equal(second.totalSpeedBps, 1000000);
  assert.equal(second.totalEtaSeconds, 2);
  assert.equal(second.items[0].percent, 60);
});

test('stabiliser keeps last known downloads through errors and empty polls', () => {
  const { createDownloadStabiliser } = require('../src/core/downloads');
  const stabilise = createDownloadStabiliser();
  const item = { id: 'radarr-1', app: 'radarr', title: 'Hope', state: 'copying', percent: 40 };
  const ok = { sonarr: { ok: true }, radarr: { ok: true } };
  let r = stabilise({ items: [item], recent: [], errors: [], apps: ok, totalSpeedBps: 1000, copyingBytes: 10 });
  assert.deepEqual(r.items.map((i) => i.id), ['radarr-1']);
  // App errors: item stays, first error not surfaced, totals kept.
  r = stabilise({ items: [], recent: [], errors: ['Films could not be reached'], apps: { sonarr: { ok: true }, radarr: { ok: false, error: 'Films could not be reached' } } });
  assert.deepEqual(r.items.map((i) => i.id), ['radarr-1']);
  assert.equal(r.stale, true);
  assert.deepEqual(r.errors, []);
  assert.equal(r.totalSpeedBps, 1000);
  // Repeated error is surfaced, item still shown.
  r = stabilise({ items: [], recent: [], errors: ['Films could not be reached'], apps: { sonarr: { ok: true }, radarr: { ok: false, error: 'Films could not be reached' } } });
  assert.deepEqual(r.items.map((i) => i.id), ['radarr-1']);
  assert.deepEqual(r.errors, ['Films could not be reached']);
  // Back again: fresh values, no stale flag.
  r = stabilise({ items: [{ ...item, percent: 55 }], recent: [], errors: [], apps: ok });
  assert.equal(r.items[0].percent, 55);
  assert.equal(r.stale, false);
});

test('stabiliser debounces empty successful polls and removes after three', () => {
  const { createDownloadStabiliser } = require('../src/core/downloads');
  const stabilise = createDownloadStabiliser();
  const item = { id: 'sonarr-1', app: 'sonarr', title: 'Show', state: 'downloading', percent: 10 };
  const ok = { sonarr: { ok: true }, radarr: { ok: true } };
  const empty = { items: [], recent: [], errors: [], apps: ok };
  stabilise({ items: [item], recent: [], errors: [], apps: ok });
  assert.equal(stabilise(empty).items.length, 1); // flicker
  assert.equal(stabilise(empty).items.length, 1);
  // Reappearing resets the count.
  stabilise({ items: [item], recent: [], errors: [], apps: ok });
  assert.equal(stabilise(empty).items.length, 1);
  assert.equal(stabilise(empty).items.length, 1);
  assert.equal(stabilise(empty).items.length, 0); // genuinely gone
});

test('stabiliser removes imported items at once and keeps order', () => {
  const { createDownloadStabiliser } = require('../src/core/downloads');
  const stabilise = createDownloadStabiliser();
  const a = { id: 'radarr-1', app: 'radarr', title: 'Hope', state: 'copying' };
  const b = { id: 'radarr-2', app: 'radarr', title: 'Gunche', state: 'copying' };
  const ok = { radarr: { ok: true } };
  stabilise({ items: [a, b], recent: [], errors: [], apps: ok });
  // Queue returns reversed plus Hope imported: Gunche stays first, Hope goes now.
  const r = stabilise({
    items: [b], recent: [{ id: 'radarr-done-1', app: 'radarr', title: 'Hope', state: 'done' }],
    errors: [], apps: ok,
  });
  assert.deepEqual(r.items.map((i) => i.id), ['radarr-2']);
  assert.equal(r.stale, false);
});

test('import copy into the library shows real progress, speed and ETA', async (t) => {
  const configDir = configWithKeys(t, ['radarr']);
  const dataDir = tempDir(t);
  const staging = tempDir(t);
  const library = tempDir(t);
  // Source on staging (another drive), destination growing in the library:
  // the hardlink-fallback copy Radarr does not report.
  const sourceFolder = path.join(staging, 'movies', 'Humint.2026.1080p');
  fs.mkdirSync(sourceFolder, { recursive: true });
  fs.writeFileSync(path.join(sourceFolder, 'Humint.2026.1080p.mkv'), Buffer.alloc(4000000));
  const destFolder = path.join(library, 'Humint (2026)');
  fs.mkdirSync(destFolder, { recursive: true });
  const dest = path.join(destFolder, 'Humint (2026) [WEBDL-1080p].mkv');
  fs.writeFileSync(dest, Buffer.alloc(1000000));
  fs.mkdirSync(path.join(configDir, 'seedbox-pull'), { recursive: true });
  fs.writeFileSync(path.join(configDir, 'seedbox-pull', 'ledger.tsv'),
    'movies/Humint.2026.1080p/Humint.2026.1080p.mkv\t4000000\t1\n');
  const record = {
    id: 3, title: 'Humint.2026.1080p.WEB-DL', status: 'completed',
    trackedDownloadState: 'importing', size: 4100000, sizeleft: 0,
    outputPath: '/data/torrents/movies/Humint.2026.1080p',
    movie: { title: 'Humint' }, downloadClient: 'qBittorrent',
  };
  const fetchImpl = async (url) => {
    if (url.includes('/queue')) return jsonResponse({ records: [record] });
    if (url.includes('/rootfolder')) return jsonResponse([{ path: '/movies' }]);
    return jsonResponse({ records: [] });
  };
  const mounts = [
    { source: dataDir, target: '/data' },
    { source: staging, target: '/data/torrents' },
    { source: library, target: '/movies' },
  ];
  const samples = new Map();
  const first = await fetchDownloads({
    configDir, dataDir, mounts, services: ['radarr'], mode: 'seedbox', fetchImpl, samples, now: Date.now(),
  });
  assert.equal(first.items[0].state, 'importing');
  assert.equal(first.items[0].label, 'Copying into your library');
  assert.equal(first.items[0].percent, 25); // 1MB of the 4MB source file, not the queue size
  assert.equal(first.items[0].copiedBytes, 1000000);
  assert.equal(first.items[0].size, 4000000);
  assert.equal(first.items[0].details.importPath, dest);
  assert.equal(first.items[0].details.speedBps, null); // first sample: measuring
  assert.equal(first.measuringSpeed, true);

  fs.writeFileSync(dest, Buffer.alloc(3000000));
  const second = await fetchDownloads({
    configDir, dataDir, mounts, services: ['radarr'], mode: 'seedbox', fetchImpl, samples,
    now: Date.now() + 2000,
  });
  assert.equal(second.items[0].percent, 75);
  assert.ok(second.items[0].details.speedBps > 0);
  assert.match(second.items[0].details.speedSource, /copy into your library/);
  assert.ok(second.items[0].details.etaSeconds >= 1);
  assert.equal(second.totalSpeedBps, second.items[0].details.speedBps);
});

test('importing with no visible destination shows no invented percentage', async (t) => {
  const configDir = configWithKeys(t, ['radarr']);
  const library = tempDir(t);
  // An old, complete copy from an earlier import must not read as copying.
  const destFolder = path.join(library, 'Humint (2026)');
  fs.mkdirSync(destFolder, { recursive: true });
  const dest = path.join(destFolder, 'Humint (2026) [WEBDL-1080p].mkv');
  fs.writeFileSync(dest, Buffer.alloc(2000000));
  const old = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  fs.utimesSync(dest, old, old);
  const record = {
    id: 4, title: 'Humint.2026.1080p.WEB-DL', status: 'completed',
    trackedDownloadState: 'importing', size: 4000000, sizeleft: 0,
    movie: { title: 'Humint' },
  };
  const result = await fetchDownloads({
    configDir, libraryDirs: { radarr: [library] }, services: ['radarr'], mode: 'vpn',
    fetchImpl: async (url) => jsonResponse(url.includes('/queue') ? { records: [record] } : []),
  });
  assert.equal(result.items[0].label, 'Importing into your library');
  assert.equal(result.items[0].percent, null); // was a flat, misleading 100%
  assert.equal(result.items[0].copiedBytes, null);
});

test('container paths map through mounts, longest target wins', () => {
  const { mapContainerPath, parseOverrideVolumeMounts } = (() => {
    const downloads = require('../src/core/downloads');
    const staging = require('../src/core/staging');
    return { ...downloads, ...staging };
  })();
  const mounts = [
    { source: '/data-host', target: '/data' },
    { source: 'F:/stack-data/torrents', target: '/data/torrents' },
    { source: 'D:/Movies', target: '/movies' },
  ];
  assert.equal(mapContainerPath('/movies/Humint (2026)', mounts),
    path.join('D:/Movies', 'Humint (2026)'));
  assert.equal(mapContainerPath('/data/torrents/movies/X', mounts),
    path.join('F:/stack-data/torrents', 'movies', 'X'));
  assert.equal(mapContainerPath('/data/media/movies', mounts),
    path.join('/data-host', 'media', 'movies'));
  assert.equal(mapContainerPath('/elsewhere', mounts), null);
  assert.equal(mapContainerPath('/movies/../../etc/passwd', mounts), null, 'never out of the mounted folder');
  const parsed = parseOverrideVolumeMounts([
    'services:', '  radarr:', '    volumes:',
    '      - D:/Movies:/movies',
    '      - E:/TV Shows:/tv:ro',
    '      - named-volume:/config',
  ].join('\n'));
  assert.deepEqual(parsed, [
    { source: 'D:/Movies', target: '/movies' },
    { source: 'E:/TV Shows', target: '/tv' },
  ]);
});

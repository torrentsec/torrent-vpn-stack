'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {
  LATEST_RELEASE_URL, compareVersions, downloadedVersion, isDownloadHop, isReleaseAssetUrl, parseRelease,
} = require('../core/updates');
const { problem } = require('./problems');

const CHECK_TIMEOUT_MS = 15_000;
const STALL_TIMEOUT_MS = 60_000;
const MAX_HOPS = 5;
const HEADERS = Object.freeze({ 'User-Agent': 'stack-setup' });

const checkFailed = (message, cause) => problem('UPDATE_CHECK_FAILED', message, { stderr: cause ? String(cause.message ?? cause) : '' });
const downloadFailed = (message, cause) => problem('UPDATE_DOWNLOAD_FAILED', message, { stderr: cause ? String(cause.message ?? cause) : '' });

async function fetchLatest({ fetchImpl, platform, arch, timeoutMs = CHECK_TIMEOUT_MS }) {
  let response;
  try {
    response = await fetchImpl(LATEST_RELEASE_URL, {
      headers: { ...HEADERS, Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw checkFailed('GitHub could not be reached. Check your internet connection, then try again.', error);
  }
  if (response.status === 404) return null;
  if (response.status === 403 || response.status === 429) {
    throw checkFailed('GitHub is limiting how often this connection can check. Wait an hour, then try again.');
  }
  if (response.status !== 200) throw checkFailed('GitHub did not answer as expected. Try again later.', `Status ${response.status}`);
  try {
    return parseRelease(await response.json(), { platform, arch });
  } catch (error) {
    throw checkFailed('GitHub’s answer could not be used. Try again later.', error);
  }
}

async function openDownload(address, { fetchImpl, signal }) {
  let url = address;
  for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
    const response = await fetchImpl(url, { headers: HEADERS, redirect: 'manual', signal });
    if (response.status === 200) return response;
    await response.body?.cancel?.();
    const next = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!next) throw new Error(`Status ${response.status}`);
    url = new URL(next, url).href;
    if (!isDownloadHop(url)) throw new Error('The download was sent to an address this app does not trust.');
  }
  throw new Error('The download was sent on too many times.');
}

function downloads(folder, running) {
  let names = [];
  try { names = fs.readdirSync(folder); } catch { /* nothing yet */ }
  return names
    .map((name) => ({ name, file: path.join(folder, name), version: downloadedVersion(name.replace(/\.part$/, '')) }))
    .filter(({ version, file }) => version && file !== running);
}

function clearOldDownloads({ folder, version, running = null }) {
  for (const item of downloads(folder, running)) {
    if (!item.name.endsWith('.part') && compareVersions(item.version, version) > 0) continue;
    try { fs.rmSync(item.file, { force: true }); } catch { /* next start retries */ }
  }
}

async function downloadUpdate({
  asset, folder, fetchImpl, signal, running = null, onProgress = () => {}, stallMs = STALL_TIMEOUT_MS,
}) {
  if (!isReleaseAssetUrl(asset.url) || !downloadedVersion(asset.name)) {
    throw downloadFailed('The download address is not one this app trusts.');
  }
  const target = path.join(folder, asset.name);
  if (target === running) throw downloadFailed('That version is the one already open.');
  const part = `${target}.part`;
  const stalled = new AbortController();
  let timer;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(new Error('The download stopped part-way.')), stallMs);
  };
  let handle = null;
  try {
    await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 });
    for (const old of downloads(folder, running)) await fs.promises.rm(old.file, { force: true });
    alive();
    const response = await openDownload(asset.url, { fetchImpl, signal: AbortSignal.any([stalled.signal, ...(signal ? [signal] : [])]) });
    const expected = asset.size ?? (Number(response.headers.get('content-length')) || null);
    const hash = crypto.createHash('sha256');
    let received = 0;
    let shown = -1;
    handle = await fs.promises.open(part, 'wx', 0o600);
    for await (const chunk of response.body) {
      alive();
      received += chunk.length;
      if (expected && received > expected) break;
      hash.update(chunk);
      await handle.appendFile(chunk);
      const percent = expected ? Math.floor((received / expected) * 100) : null;
      if (percent !== null && percent !== shown) { shown = percent; onProgress(percent); }
    }
    await handle.close();
    handle = null;
    if (!received || (expected && received !== expected)) {
      throw downloadFailed('The download is not the right size, so it was deleted.', `Expected ${expected} bytes, received ${received}`);
    }
    if (asset.sha256 && hash.digest('hex') !== asset.sha256) {
      throw downloadFailed('The download does not match the file on GitHub, so it was deleted.', 'SHA-256 mismatch');
    }
    if (asset.name.endsWith('.AppImage')) await fs.promises.chmod(part, 0o755);
    await fs.promises.rename(part, target);
    return target;
  } catch (error) {
    await handle?.close().catch(() => {});
    await fs.promises.rm(part, { force: true }).catch(() => {});
    if (error.code === 'UPDATE_DOWNLOAD_FAILED') throw error;
    if (error.code === 'ENOSPC') throw downloadFailed('There is not enough free space on this computer.', error);
    throw downloadFailed('The download did not finish. Check your internet connection, then try again.', stalled.signal.aborted ? stalled.signal.reason : error);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { clearOldDownloads, downloadUpdate, fetchLatest };

'use strict';

// Rules for finding a newer version of this app. Nothing here uses the network
// or the disk; src/main/updates.js does that.

const REPO = 'torrentsec/torrent-vpn-stack';
const LATEST_RELEASE_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;

/** "v1.2.3" or "1.2.3-beta.1" → its parts, or null if it is not a version. */
function parseVersion(value) {
  const match = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  return { numbers: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? [] };
}

function comparePre(a, b) {
  if (!a.length || !b.length) return Math.sign(b.length - a.length);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] === undefined) return -1;
    if (b[i] === undefined) return 1;
    if (a[i] === b[i]) continue;
    const [x, y] = [a[i], b[i]].map((part) => (/^\d+$/.test(part) ? Number(part) : null));
    if (x !== null && y !== null) return Math.sign(x - y);
    if (x !== null) return -1;
    if (y !== null) return 1;
    return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/** 1 if `a` is newer, -1 if it is older, 0 if they are the same. */
function compareVersions(a, b) {
  const [left, right] = [parseVersion(a), parseVersion(b)];
  if (!left || !right) throw new Error(`Not a version number: ${left ? b : a}`);
  for (let i = 0; i < 3; i += 1) {
    if (left.numbers[i] !== right.numbers[i]) return Math.sign(left.numbers[i] - right.numbers[i]);
  }
  return comparePre(left.pre, right.pre);
}

/** Only files attached to this project's own releases may be downloaded. */
function isReleaseAssetUrl(value) {
  if (typeof value !== 'string' || !value.startsWith(DOWNLOAD_PREFIX)) return false;
  return /^[\w.+-]+\/[\w.+-]+$/.test(value.slice(DOWNLOAD_PREFIX.length)) && new URL(value).href === value;
}

/** GitHub sends downloads on to its own storage. Nowhere else is followed. */
function isDownloadHop(value) {
  if (isReleaseAssetUrl(value)) return true;
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.port && !url.username && !url.password
    && /^[a-z0-9-]+\.githubusercontent\.com$/.test(url.hostname);
}

const BUILDS = {
  win32: { ext: 'exe', x64: ['x64'], arm64: ['arm64', 'x64'] },
  darwin: { ext: 'dmg', x64: ['x64'], arm64: ['arm64'] },
  linux: { ext: 'AppImage', x64: ['x86_64', 'x64'], arm64: ['arm64', 'aarch64'] },
};

function assetNames(version, platform, arch) {
  const build = Object.hasOwn(BUILDS, platform) ? BUILDS[platform] : null;
  return (build?.[arch] ?? []).map((name) => `Stack-Setup-${version}-${name}.${build.ext}`);
}

function parseRelease(release, { platform, arch }) {
  const tag = release?.tag_name;
  if (typeof tag !== 'string' || !parseVersion(tag) || release.draft === true || release.prerelease === true) {
    throw new Error('GitHub sent an answer without a usable version.');
  }
  const version = tag.trim().replace(/^v/, '');
  const assets = Array.isArray(release.assets) ? release.assets : [];
  for (const name of assetNames(version, platform, arch)) {
    const asset = assets.find((a) => a?.name === name && (a.state === undefined || a.state === 'uploaded'));
    if (!asset) continue;
    const url = asset.browser_download_url;
    if (!isReleaseAssetUrl(url) || url !== `${DOWNLOAD_PREFIX}${tag}/${name}`) throw new Error('The download address is not one this app trusts.');
    return {
      version,
      asset: {
        name,
        url,
        size: Number.isSafeInteger(asset.size) && asset.size > 0 ? asset.size : null,
        sha256: /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1].toLowerCase() ?? null,
      },
    };
  }
  return { version, asset: null };
}

function downloadedVersion(name) {
  const version = /^Stack-Setup-(.+)-(?:x64|arm64|x86_64|aarch64)\.(?:exe|dmg|AppImage)$/.exec(name)?.[1];
  return version && parseVersion(version) ? version : null;
}

/**
 * What a pending in-place update means for the version now starting:
 * 'succeeded' (new version is running), 'rolled-back' (old version is
 * running again, so the update did not take), or 'none'.
 */
function pendingUpdateState(pending, currentVersion) {
  if (!pending || !parseVersion(pending.to) || !parseVersion(pending.from) || !parseVersion(currentVersion)) return 'none';
  if (compareVersions(currentVersion, pending.to) >= 0) return 'succeeded';
  if (compareVersions(currentVersion, pending.from) <= 0) return 'rolled-back';
  return 'none';
}

module.exports = {
  DOWNLOAD_PREFIX, LATEST_RELEASE_URL, assetNames, compareVersions, downloadedVersion, isDownloadHop, isReleaseAssetUrl, parseRelease, parseVersion, pendingUpdateState,
};

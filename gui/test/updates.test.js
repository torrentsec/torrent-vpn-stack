'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { assetNames, compareVersions, isDownloadHop, isReleaseAssetUrl, parseRelease, pendingUpdateState } = require('../src/core/updates');
const { beginPendingUpdate, clearOldDownloads, downloadUpdate, fetchLatest, replaceAppImage, settlePendingUpdate } = require('../src/main/updates');

const release = (version, names) => ({
  tag_name: `v${version}`,
  assets: names.map((name) => ({
    name, size: 4, state: 'uploaded',
    browser_download_url: `https://github.com/torrentsec/torrent-vpn-stack/releases/download/v${version}/${name}`,
  })),
});

test('versions compare in order, prereleases first', () => {
  assert.equal(compareVersions('1.0.8', '1.0.7'), 1);
  assert.equal(compareVersions('v1.0.7', '1.0.7'), 0);
  assert.equal(compareVersions('1.0.7-beta.1', '1.0.7'), -1);
  assert.equal(compareVersions('2.0.0', '10.0.0'), -1);
});

test('asset names match each platform', () => {
  assert.deepEqual(assetNames('1.0.8', 'win32', 'x64'), ['Stack-Setup-1.0.8-x64.exe']);
  assert.deepEqual(assetNames('1.0.8', 'win32', 'arm64'), ['Stack-Setup-1.0.8-arm64.exe', 'Stack-Setup-1.0.8-x64.exe']);
  assert.deepEqual(assetNames('1.0.8', 'darwin', 'arm64'), ['Stack-Setup-1.0.8-arm64.dmg']);
  assert.deepEqual(assetNames('1.0.8', 'linux', 'x64'), ['Stack-Setup-1.0.8-x86_64.AppImage', 'Stack-Setup-1.0.8-x64.AppImage']);
});

test('only this project release URLs are trusted', () => {
  assert.ok(isReleaseAssetUrl('https://github.com/torrentsec/torrent-vpn-stack/releases/download/v1.0.8/Stack-Setup-1.0.8-x64.exe'));
  assert.equal(isReleaseAssetUrl('https://github.com/other/repo/releases/download/v1/a.exe'), false);
  assert.equal(isReleaseAssetUrl('http://github.com/torrentsec/torrent-vpn-stack/releases/download/v1/a.exe'), false);
  assert.equal(isReleaseAssetUrl('https://github.com/torrentsec/torrent-vpn-stack/releases/download/v1/../a.exe'), false);
  assert.ok(isDownloadHop('https://objects.githubusercontent.com/x?y=1'));
  assert.equal(isDownloadHop('https://evil.example.com/x'), false);
});

test('parseRelease picks the right asset and rejects foreign URLs', () => {
  const parsed = parseRelease(release('1.0.8', ['Stack-Setup-1.0.8-arm64.dmg', 'Stack-Setup-1.0.8-x64.exe']), { platform: 'win32', arch: 'x64' });
  assert.equal(parsed.version, '1.0.8');
  assert.equal(parsed.asset.name, 'Stack-Setup-1.0.8-x64.exe');
  const bad = release('1.0.8', ['Stack-Setup-1.0.8-x64.exe']);
  bad.assets[0].browser_download_url = 'https://evil.example.com/Stack-Setup-1.0.8-x64.exe';
  assert.throws(() => parseRelease(bad, { platform: 'win32', arch: 'x64' }));
  assert.equal(parseRelease(release('1.0.8', []), { platform: 'win32', arch: 'x64' }).asset, null);
});

test('fetchLatest handles no release and rate limit', async () => {
  assert.equal(await fetchLatest({ fetchImpl: async () => ({ status: 404 }), platform: 'win32', arch: 'x64' }), null);
  await assert.rejects(
    fetchLatest({ fetchImpl: async () => ({ status: 403 }), platform: 'win32', arch: 'x64' }),
    (e) => e.code === 'UPDATE_CHECK_FAILED',
  );
});

test('downloadUpdate verifies size and hash, clears old downloads', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-updates-'));
  fs.writeFileSync(path.join(folder, 'Stack-Setup-1.0.7-x64.exe'), 'old');
  const body = Buffer.from('new!');
  const asset = {
    name: 'Stack-Setup-1.0.8-x64.exe',
    url: 'https://github.com/torrentsec/torrent-vpn-stack/releases/download/v1.0.8/Stack-Setup-1.0.8-x64.exe',
    size: body.length,
    sha256: crypto.createHash('sha256').update(body).digest('hex'),
  };
  const fetchImpl = async () => new Response(body, { status: 200 });
  const file = await downloadUpdate({ asset, folder, fetchImpl });
  assert.equal(fs.readFileSync(file, 'utf8'), 'new!');
  assert.equal(fs.existsSync(path.join(folder, 'Stack-Setup-1.0.7-x64.exe')), false);
  clearOldDownloads({ folder, version: '1.0.8' });
  assert.equal(fs.existsSync(file), false);
  fs.rmSync(folder, { recursive: true, force: true });
});

test('installer creates desktop shortcut with opt-out and update UI exists', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
  assert.equal(pkg.build.nsis.createDesktopShortcut, true);
  assert.equal(pkg.build.nsis.createStartMenuShortcut, true);
  assert.equal(pkg.build.nsis.oneClick, false); // assisted: shortcut checkbox is the opt-out
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  assert.match(html, /id="check-app-update"/);
  assert.match(html, /id="install-app-update"/);
  assert.match(html, /id="app-version"/);
});

test('in-place update settles clean, or rolls settings back', () => {
  assert.equal(pendingUpdateState({ from: '1.0.10', to: '1.1.0' }, '1.1.0'), 'succeeded');
  assert.equal(pendingUpdateState({ from: '1.0.10', to: '1.1.0' }, '1.0.10'), 'rolled-back');
  assert.equal(pendingUpdateState(null, '1.1.0'), 'none');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-pending-'));
  const settingsFile = path.join(folder, 'settings.json');
  const installer = path.join(folder, 'Stack-Setup-1.1.0-x64.exe');
  fs.writeFileSync(installer, 'new');
  fs.writeFileSync(settingsFile, '{"installDir":"/kept"}');
  beginPendingUpdate({ folder, from: '1.0.10', to: '1.1.0', settings: { installDir: '/kept', demo: false, provider: 'mullvad' }, file: installer });
  // Update did not take: old version starts, settings restored, no clutter.
  fs.writeFileSync(settingsFile, '{"installDir":"/changed"}');
  assert.equal(settlePendingUpdate({ folder, currentVersion: '1.0.10', settingsFile }).state, 'rolled-back');
  assert.match(fs.readFileSync(settingsFile, 'utf8'), /\/kept/);
  assert.deepEqual(fs.readdirSync(folder).sort(), ['Stack-Setup-1.1.0-x64.exe', 'settings.json']);
  // Update took: record, snapshot and downloaded installer all cleared.
  beginPendingUpdate({ folder, from: '1.0.10', to: '1.1.0', settings: { installDir: '/kept' }, file: installer });
  assert.equal(settlePendingUpdate({ folder, currentVersion: '1.1.0', settingsFile }).state, 'succeeded');
  assert.deepEqual(fs.readdirSync(folder), ['settings.json']);
  fs.rmSync(folder, { recursive: true, force: true });
});

test('AppImage replaces in place and rolls back on failure', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'stack-appimage-'));
  const running = path.join(folder, 'Stack-Setup.AppImage');
  const downloaded = path.join(folder, 'Stack-Setup-1.1.0-x86_64.AppImage');
  fs.writeFileSync(running, 'old');
  fs.writeFileSync(downloaded, 'new');
  const replaced = replaceAppImage({ downloaded, running });
  assert.equal(fs.readFileSync(running, 'utf8'), 'new');
  assert.equal(fs.readFileSync(replaced.previous, 'utf8'), 'old');
  assert.throws(() => replaceAppImage({ downloaded: path.join(folder, 'missing.AppImage'), running }));
  assert.equal(fs.readFileSync(running, 'utf8'), 'new'); // old app put back
  fs.rmSync(folder, { recursive: true, force: true });
});

test('installer update mode skips quarantine and clean-install scans', () => {
  const nsh = fs.readFileSync(path.join(__dirname, '../build/installer.nsh'), 'utf8');
  assert.match(nsh, /\/STACKSETUPUPDATE/);
  assert.match(nsh, /csUpdate != "1"[\s\S]*csSearchFolders/);
  const main = fs.readFileSync(path.join(__dirname, '../src/main/main.js'), 'utf8');
  assert.match(main, /STACKSETUPUPDATE/);
  assert.match(main, /settlePendingUpdate/);
});

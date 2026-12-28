'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  KEPT, PUBLISHER, QUARANTINE_FOLDER, STACK_SIGNS, UNINSTALLER,
  describePlan, findCleanInstall, installerVersion, parseRegistry, planCleanInstall, quarantinePath, versionLabel,
} = require('../src/core/cleaninstall');
const pkg = require('../package.json');
const lock = require('../package-lock.json');

const nsh = fs.readFileSync(path.join(__dirname, '../build/installer.nsh'), 'utf8');
const HOME = 'C:\\Users\\Sam';
const APP = `${HOME}\\AppData\\Local\\Programs\\stack-setup`;
const STACK = `${HOME}\\stack-setup`;
const DOWNLOADS = `${HOME}\\Downloads`;
const NOW = new Date(2026, 11, 28, 12);
const USER_KEY = 'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\';
const MACHINE_KEY = 'HKEY_LOCAL_MACHINE\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\';

const entry = (version, more = {}) => ({
  key: `${USER_KEY}${version}`, DisplayName: `Stack Setup ${version}`, DisplayVersion: version, Publisher: 'torrentsec', UninstallString: `"${APP}\\Uninstall Stack Setup.exe" /currentuser`, ...more,
});
const plan = (options) => planCleanInstall({ version: '1.0.3', now: NOW, protectedDirs: [STACK], ...options });
const touched = ({ remove, move }) => [...remove.map((r) => r.folder), ...move.map((m) => m.from)];

test('a plan removes earlier copies and moves old installers', () => {
  const machine = entry('0.4.1', { key: `${MACHINE_KEY}x`, UninstallString: '"C:\\Program Files\\Stack Setup\\Uninstall Stack Setup.exe" /allusers' });
  const result = plan({
    entries: [entry('1.0.2'), machine],
    installers: [`${DOWNLOADS}\\Stack-Setup-1.0.2-x64.exe`, `${DOWNLOADS}\\Stack-Setup-1.0.3-x64.exe`, `${DOWNLOADS}\\Stack-Setup-1.0.10-x64.exe`],
  });
  assert.deepEqual(result.remove.map((r) => [r.label, r.scope]), [['Stack Setup 1.0.2', 'user'], ['Stack Setup 0.4.1', 'everyone']]);
  assert.deepEqual(result.move.map((m) => m.from), [`${DOWNLOADS}\\Stack-Setup-1.0.2-x64.exe`]);
  const lines = describePlan(result);
  assert.equal(lines.length, 3);
  assert.match(lines[1], /installed for everyone/);
  assert.match(lines[2], /not deleted/);
  assert.deepEqual(describePlan(plan({ entries: [entry('1.0.3')] })), ['Nothing to clean up. Stack Setup 1.0.3 is the only copy found.']);
});

test('only certain matches count as this app', () => {
  const others = [
    { DisplayName: 'Stack Setup Pro 1.0' }, { DisplayName: 'My Stack Setup 1.0.2' }, { DisplayName: undefined },
    { Publisher: 'someone else' }, { UninstallString: `${APP}\\Uninstall Stack Setup.exe` }, { UninstallString: '"C:\\Windows\\System32\\cmd.exe" /c x' }, { UninstallString: undefined },
  ];
  for (const change of others) assert.deepEqual(plan({ entries: [entry('1.0.2', change)] }).remove, [], JSON.stringify(change));

  assert.equal(installerVersion('Stack-Setup-1.0.2-x64.exe'), '1.0.2');
  assert.equal(installerVersion('Stack-Setup-1.0.2-x64 (1).exe'), '1.0.2');
  for (const name of ['Stack-Setup-notes.exe', 'Stack-Setup-1.0.2-x64.exe.part', 'Stack-Setup-1.0.2.exe', 'Stack-Setup-1.0.2-x64.zip', 'my Stack-Setup-1.0.2-x64.exe', 'setup.exe', '.env']) {
    assert.equal(installerVersion(name), null, name);
  }
});

test('setup, settings and media are never removed or moved', () => {
  const media = 'D:\\Media';
  const protectedDirs = [STACK, `${STACK}\\config`, media, '', null];
  const own = [`${STACK}\\.env`, `${STACK}\\config\\sonarr\\config.xml`, `${STACK}\\compose.yaml`, `${media}\\movies\\Film (2020)\\Film.mkv`];
  const result = plan({ entries: [entry('1.0.2')], installers: [...own, `${media}\\Stack-Setup-1.0.0-x64.exe`, `${STACK}\\Stack-Setup-1.0.0-x64.exe`], protectedDirs });
  assert.deepEqual(touched(result), [APP]);
  assert.deepEqual(result.left.map((l) => l.from), [`${media}\\Stack-Setup-1.0.0-x64.exe`, `${STACK}\\Stack-Setup-1.0.0-x64.exe`]);
  assert.deepEqual(result.kept, [STACK, `${STACK}\\config`, media]);

  // The app and the files share a folder, whichever holds the other, in any case.
  for (const dir of [APP, APP.toUpperCase(), `${APP}\\data`, path.win32.dirname(APP)]) {
    const shared = plan({ entries: [entry('1.0.2')], protectedDirs: [dir] });
    assert.deepEqual(shared.remove, [], dir);
    assert.equal(shared.left.length, 1, dir);
    assert.match(describePlan(shared)[0], /^Leave Stack Setup 1\.0\.2 alone/);
  }
  // A similar name is a different folder.
  assert.equal(plan({ entries: [entry('1.0.2')], protectedDirs: [`${APP}-data`] }).remove.length, 1);
  for (const word of ['setup folder', 'settings', '.env', 'downloads', 'media']) assert.ok(KEPT.includes(word), word);
});

test('one entry stays, labelled with the current version', () => {
  assert.equal(versionLabel(), `Stack Setup ${pkg.version}`);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(pkg.build.nsis.uninstallDisplayName, '${productName} ${version}');
  assert.equal(planCleanInstall().label, `Stack Setup ${pkg.version}`);

  const everyone = entry('1.0.3', { key: `${MACHINE_KEY}x` });
  const result = plan({ entries: [everyone, entry('1.0.2'), entry('1.0.3')] });
  assert.deepEqual(result.remove.map((r) => [r.version, r.scope]), [['1.0.3', 'everyone'], ['1.0.2', 'user']]);
});

test('old installers move to a dated folder beside them', () => {
  assert.equal(quarantinePath(`${DOWNLOADS}\\Stack-Setup-1.0.2-x64 (1).exe`, new Date(2027, 0, 5)), `${DOWNLOADS}\\Old Stack Setup installers\\2027-01-05\\Stack-Setup-1.0.2-x64 (1).exe`);
  const [move] = plan({ installers: ['C:\\Users\\Public\\[a] & $(b)\\Stack-Setup-1.0.0-x64.exe'] }).move;
  assert.equal(move.to, 'C:\\Users\\Public\\[a] & $(b)\\Old Stack Setup installers\\2026-12-28\\Stack-Setup-1.0.0-x64.exe');
});

test('looking reads the registry and folders, and skips setup folders', async () => {
  const output = (version) => `\r\n${USER_KEY}{1}\r\n    DisplayName    REG_SZ    Stack Setup ${version}\r\n    Publisher    REG_SZ    torrentsec\r\n    UninstallString    REG_SZ    "${APP}\\Uninstall Stack Setup.exe" /currentuser\r\n    NoModify    REG_DWORD    0x1\r\n\r\n${USER_KEY}Other\r\n    DisplayName    REG_SZ    \r\n`;
  assert.deepEqual(parseRegistry(output('1.0.2')).map((e) => e.DisplayName), ['Stack Setup 1.0.2', '']);

  const files = {
    [DOWNLOADS]: ['Stack-Setup-1.0.2-x64.exe', 'holiday.jpg'], [`${HOME}\\Desktop`]: ['Stack-Setup-1.0.1-x64.exe'],
  };
  const fsImpl = {
    existsSync: (file) => file === `${HOME}\\Desktop\\.env`,
    readdirSync(folder) {
      if (!files[folder]) throw new Error('ENOENT');
      return [...files[folder].map((name) => ({ name, isFile: () => true })), { name: 'Stack-Setup-1.0.0-x64.exe', isFile: () => false }];
    },
  };
  const options = {
    platform: 'win32', version: '1.0.3', now: NOW, folders: [DOWNLOADS, DOWNLOADS, `${HOME}\\Desktop`, 'C:\\missing'], fsImpl, query: async (key) => (key.startsWith('HKCU') ? output('1.0.2') : ''),
  };
  const found = await findCleanInstall(options);
  assert.equal(found.supported, true);
  assert.deepEqual(touched(found), [APP, `${DOWNLOADS}\\Stack-Setup-1.0.2-x64.exe`]);

  const never = () => assert.fail('nothing is read on other systems');
  const other = await findCleanInstall({ ...options, platform: 'linux', query: never, fsImpl: { existsSync: never, readdirSync: never } });
  assert.equal(other.supported, false);
  assert.deepEqual(touched(other), []);
});

test('the Windows installer follows the same rules', () => {
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  assert.equal(pkg.build.nsis.deleteAppDataOnUninstall, false);
  assert.equal(pkg.build.artifactName, 'Stack-Setup-${version}-${arch}.${ext}');
  const defined = (name) => new RegExp(`^!define ${name} "(.*)"$`, 'm').exec(nsh)?.[1];
  assert.equal(defined('CS_NAME'), pkg.productName);
  assert.equal(defined('CS_PUBLISHER'), PUBLISHER);
  assert.equal(defined('CS_UNINSTALLER'), UNINSTALLER);
  assert.equal(defined('CS_QUARANTINE'), QUARANTINE_FOLDER);
  assert.equal(defined('CS_KEPT'), KEPT);
  assert.deepEqual([...nsh.matchAll(/^ {2}!insertmacro csSign "(.*)"$/gm)].map((m) => m[1]), [...STACK_SIGNS]);

  const code = nsh.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith(';'));
  // Nothing recursive, and the only files deleted are dead shortcuts and our own temporary copy.
  assert.ok(!code.some((line) => /^RMDir\s+\//i.test(line)));
  for (const line of code.filter((l) => /^Delete\b/.test(l))) assert.match(line, /^Delete "(?:\$DESKTOP\\\$\{CS_NAME\}\.lnk|\$SMPROGRAMS\\\$\{CS_NAME\}\.lnk|\$PLUGINSDIR\\cs-old-uninstaller\.exe)"$/);
  // It looks and asks before it acts.
  const init = nsh.slice(nsh.indexOf('!macro customInit'));
  assert.ok(init.indexOf('$csBlocked != ""') < init.indexOf('MB_OKCANCEL'));
  assert.ok(init.indexOf('MB_OKCANCEL') < init.indexOf('csActUser'));
  assert.match(nsh, /^[\x00-\x7f]*$/);
});

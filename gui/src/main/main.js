'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {
  app, BrowserWindow, Menu, clipboard, dialog, ipcMain, session, shell,
} = require('electron');
const { APP_NAME, APP_VERSION } = require('../core/config');
const { createBackend } = require('./backend');
const { createMuseApi } = require('./muse-api');
const { isAllowedExternal } = require('./links');
const { createSettings } = require('./settings');
const { clearOldDownloads, removePreviousAppImage, settlePendingUpdate, startDetached } = require('./updates');
const { VALIDATORS } = require('./validate');

const INDEX = path.join(__dirname, '../renderer/index.html');
const INDEX_URL = pathToFileURL(INDEX).href;
const SCREENSHOT_VIEWS = ['welcome', 'mode', 'providers', 'seedbox-providers', 'seedbox', 'services', 'dashboard', 'downloads', 'apps', 'connection', 'settings', 'logs', 'help', 'done'];

// For development only: an installed app must not write pictures to any folder
// it is told to, or show sample data as if it were real.
const screenshotDir = app.isPackaged ? '' : app.commandLine.getSwitchValue('screenshot');
const forcedDemo = !app.isPackaged && (Boolean(screenshotDir) || process.env.STACK_SETUP_DEMO === '1' || app.commandLine.hasSwitch('demo'));

let mainWindow = null;
let backend = null;

function openExternal(url) {
  if (isAllowedExternal(url)) shell.openExternal(url).catch(() => {});
}

// The window only ever shows its own page. Links to a few known sites open in
// the browser; everything else is refused.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

const ui = {
  async pickFolder({ kind, current }) {
    const title = {
      install: 'Choose where to install', data: 'Choose a folder for downloads and media', backup: 'Choose where to save the backup',
      movies: 'Choose a folder for film downloads', tv: 'Choose a folder for TV downloads',
    }[kind];
    let start = current;
    while (!fs.existsSync(start) && path.dirname(start) !== start) start = path.dirname(start);
    const result = await dialog.showOpenDialog(mainWindow, {
      title, defaultPath: start, buttonLabel: 'Choose this folder', properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  },
  async pickFile() {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Choose your SSH key file', buttonLabel: 'Choose this key', properties: ['openFile'],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  },
  // A dialog of the system, so the page can neither answer nor fake it. Cancel is
  // the default for the Enter and Escape keys.
  async confirm({ message, detail, confirmLabel }) {
    if (!mainWindow) return false;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning', title: APP_NAME, message, detail, buttons: ['Cancel', confirmLabel], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  },
  // Only the backend calls this, with addresses it builds itself.
  async openUrl(url) {
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/web)?$/.test(url)) throw new Error('Address not allowed');
    await shell.openExternal(url);
  },
  async openDocker() {
    const candidates = {
      darwin: ['/Applications/Docker.app'],
      win32: [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Docker\\Docker\\Docker Desktop.exe')],
    }[process.platform] ?? [];
    const found = candidates.find((file) => fs.existsSync(file));
    return Boolean(found) && (await shell.openPath(found)) === '';
  },
  async copyText(text) {
    clipboard.writeText(text);
  },
  async openUpdate(file) {
    if (process.platform === 'win32') {
      // Update mode: replace this app in place, keep settings and shortcuts,
      // and do not archive old installers into a quarantine folder.
      return await startDetached(file, ['/STACKSETUPUPDATE']) || (await shell.openPath(file)) === '';
    }
    if (process.platform === 'darwin') return (await shell.openPath(file)) === '';
    shell.showItemInFolder(file);
    return true;
  },
  quitForUpdate() {
    setTimeout(() => app.quit(), 2000);
  },
  // The same folders as build/installer.nsh. Folders inside them are not searched.
  installerFolders() {
    const shared = process.env.PUBLIC;
    return [
      app.getPath('downloads'), app.getPath('desktop'),
      ...(shared ? [shared, path.join(shared, 'Downloads'), path.join(shared, 'Desktop')] : []),
    ];
  },
};

function fromOurPage(event) {
  const frame = event.senderFrame;
  return Boolean(frame) && event.sender === mainWindow?.webContents && frame.parent === null
    && frame.url.split('#')[0] === INDEX_URL;
}

function registerHandlers() {
  for (const name of Object.keys(VALIDATORS)) {
    ipcMain.handle(`stack:${name}`, (event, request) => {
      if (!fromOurPage(event)) throw new Error('Request refused');
      return backend.call(name, request);
    });
  }
}

function buildMenu() {
  const view = {
    label: 'View',
    submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
  };
  const mac = process.platform === 'darwin';
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []), { role: 'editMenu' }, view, ...(mac ? [{ role: 'windowMenu' }] : []),
  ]));
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 860,
    minHeight: 600,
    useContentSize: Boolean(screenshotDir),
    title: APP_NAME,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged,
    },
  });
  window.on('close', (event) => {
    if (!backend.isBusy()) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'A change is still running',
      detail: 'Closing now stops it part-way. You can finish it later by opening this app again.',
      buttons: ['Keep going', 'Close anyway'],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice === 0) event.preventDefault();
    else backend.abort();
  });
  window.on('closed', () => { mainWindow = null; });
  return window;
}

async function takeScreenshots() {
  const target = path.resolve(screenshotDir);
  fs.mkdirSync(target, { recursive: true });
  for (const view of SCREENSHOT_VIEWS) {
    await mainWindow.webContents.executeJavaScript(`new Promise((resolve, reject) => {
      const deadline = Date.now() + 15000;
      location.hash = '#/${view}';
      (function check() {
        if (document.body.dataset.ready === '${view}') requestAnimationFrame(() => requestAnimationFrame(resolve));
        else if (Date.now() > deadline) reject(new Error('The ${view} screen did not load'));
        else setTimeout(check, 50);
      })();
    })`);
    const image = await mainWindow.webContents.capturePage();
    const file = path.join(target, `${view}.png`);
    fs.writeFileSync(file, image.toPNG());
    console.log(file);
  }
}

async function start() {
  await app.whenReady();
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, allow) => allow(false));
  buildMenu();
  const updatesDir = path.join(app.getPath('userData'), 'updates');
  const runningFile = process.env.APPIMAGE || null;
  if (!forcedDemo) {
    // Settle an in-place update from last time, then tidy.
    settlePendingUpdate({
      folder: updatesDir,
      currentVersion: APP_VERSION,
      settingsFile: path.join(app.getPath('userData'), 'settings.json'),
    });
    clearOldDownloads({ folder: updatesDir, version: APP_VERSION, running: runningFile });
  }
  backend = createBackend({
    updatesDir,
    runningFile,
    templateDir: app.isPackaged ? path.join(process.resourcesPath, 'stack') : path.resolve(__dirname, '../../..'),
    settings: createSettings(forcedDemo ? null : path.join(app.getPath('userData'), 'settings.json')),
    forcedDemo,
    demoDelayMs: screenshotDir ? 0 : undefined,
    ui,
    emit(channel, data) {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
    },
  });
  registerHandlers();
  // Optional localhost API for a personal agent; off unless a token is set.
  createMuseApi({
    backend,
    token: process.env.STACK_SETUP_MUSE_TOKEN,
    port: process.env.STACK_SETUP_MUSE_PORT,
    version: APP_VERSION,
  });
  mainWindow = createWindow();
  await mainWindow.loadFile(INDEX);
  if (!forcedDemo) removePreviousAppImage({ running: runningFile }); // this version works
  if (screenshotDir) await takeScreenshots();
}

if (screenshotDir) {
  // No single-instance lock: scripts/screenshot.js gives this its own profile folder.
  start().then(() => app.exit(0), (error) => {
    console.error(error);
    app.exit(1);
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => app.quit());
  start().catch((error) => {
    dialog.showErrorBox(`${APP_NAME} could not start`, String(error?.message ?? error));
    app.exit(1);
  });
}

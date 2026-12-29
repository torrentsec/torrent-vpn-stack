'use strict';

// Runs sandboxed: only the electron module can be loaded here, so the list of
// requests is repeated from validate.js. A test keeps the two in step.
const { contextBridge, ipcRenderer } = require('electron');

const METHODS = [
  'getState', 'setDemo', 'checkComputer', 'checkFolders', 'pickFolder', 'checkVpn', 'install', 'cancelInstall',
  'getDashboard', 'serviceAction', 'update', 'changeServices', 'changeVpn', 'changePort', 'changeProvider', 'changeLogin', 'getTemporaryPassword',
  'getLogs', 'openApp', 'openDocker', 'getCleanup', 'backup', 'restoreBackup', 'setTranscoding', 'wireApps', 'uninstall', 'copyText',
  'checkSeedbox', 'generateSeedboxKey', 'pickKeyFile', 'testSeedbox', 'changeSeedbox',
  'getAccumulation', 'cleanAccumulation', 'checkAppUpdate', 'installAppUpdate',
];

const api = {};
for (const name of METHODS) api[name] = (request) => ipcRenderer.invoke(`stack:${name}`, request);

const subscribe = (channel) => (callback) => {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};
api.onProgress = subscribe('install:progress');
api.onLog = subscribe('install:log');
api.onAppUpdateProgress = subscribe('app-update:progress');

contextBridge.exposeInMainWorld('api', api);

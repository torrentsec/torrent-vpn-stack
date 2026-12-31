'use strict';

const LABELS = Object.freeze({
  check: 'Checking this computer',
  files: 'Saving your settings',
  folders: 'Creating folders',
  settings: 'Saving your changes',
  backup: 'Backing up your settings',
  download: 'Downloading apps',
  start: 'Starting apps',
  verify: 'Checking everything works',
  connect: 'Connecting your apps',
  restore: 'Restoring your settings',
  stop: 'Stopping apps',
  remove: 'Removing files',
});

const ORDER = {
  install: ['check', 'files', 'folders', 'download', 'start', 'verify', 'connect'],
  update: ['backup', 'download', 'start', 'verify'],
  changeServices: ['settings', 'download', 'start', 'verify', 'connect'],
  wireApps: ['connect'],
  restoreBackup: ['backup', 'stop', 'restore', 'start', 'verify'],
  setTranscoding: ['settings', 'start', 'verify'],
  changeVpn: ['settings', 'start', 'verify'],
  changePort: ['settings', 'start', 'verify'],
  changeProvider: ['backup', 'settings', 'start', 'verify'],
  changeLogin: ['settings', 'start', 'verify', 'connect'],
  changeSeedbox: ['settings', 'start', 'verify'],
  uninstall: ['stop', 'remove'],
};

const STAGES = Object.freeze(Object.fromEntries(
  Object.entries(ORDER).map(([name, ids]) => [name, ids.map((id) => ({ id, label: LABELS[id] }))]),
));

const stageLabel = (id) => LABELS[id] ?? id;

module.exports = { STAGES, stageLabel };

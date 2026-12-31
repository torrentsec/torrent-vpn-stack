'use strict';

const { version: APP_VERSION } = require('../../package.json');

// The one place the product name is defined. package.json mirrors it because
// electron-builder needs it there; a test keeps the two in step.
const APP_NAME = 'Stack Setup';
const MARKER_FILENAME = '.stack-setup.json';

// `plainName` and `outcome` are what people see first. `appName` is the real
// name of the software, for secondary text. `port` is null when there is no
// page to open in a browser, and `path` is set when that page is not at "/".
// `tradeoff` helps people choose between apps that do the same job.
const SERVICES = Object.freeze([
  {
    id: 'qbittorrent',
    appName: 'qBittorrent',
    plainName: 'Downloads',
    outcome: 'Downloads your files, always through the VPN.',
    port: 8080,
    optional: false,
  },
  {
    id: 'gluetun',
    appName: 'Gluetun',
    plainName: 'VPN protection',
    outcome: 'Keeps downloads private and blocks them if the VPN drops.',
    port: null,
    optional: false,
  },
  {
    id: 'seedbox-pull',
    appName: 'seedbox-pull',
    plainName: 'Copy from seedbox',
    outcome: 'Copies finished downloads from your seedbox to this computer.',
    port: null,
    optional: false,
    seedboxOnly: true,
  },
  {
    id: 'prowlarr',
    appName: 'Prowlarr',
    plainName: 'Search sources',
    outcome: 'Manages the sites your other apps search, all in one place.',
    port: 9696,
    optional: true,
  },
  {
    id: 'byparr',
    appName: 'Byparr',
    plainName: 'Search helper',
    outcome: 'Helps search work on sites that check for robots.',
    port: null,
    internal: true,
    optional: true,
  },
  {
    id: 'sonarr',
    appName: 'Sonarr',
    plainName: 'TV shows',
    outcome: 'Finds, downloads and organises TV series.',
    port: 8989,
    optional: true,
  },
  {
    id: 'radarr',
    appName: 'Radarr',
    plainName: 'Films',
    outcome: 'Finds, downloads and organises films.',
    port: 7878,
    optional: true,
  },
  {
    id: 'lidarr',
    appName: 'Lidarr',
    plainName: 'Music',
    outcome: 'Finds, downloads and organises music.',
    port: 8686,
    optional: true,
  },
  {
    id: 'bazarr',
    appName: 'Bazarr',
    plainName: 'Subtitles',
    outcome: 'Adds subtitles to your TV shows and films.',
    port: 6767,
    optional: true,
  },
  {
    id: 'media-gateway',
    appName: 'Media gateway',
    plainName: 'Agent requests',
    outcome: 'Lets your personal agent request films and shows and check the queue.',
    port: null,
    internal: true,
    optional: true,
  },
  {
    id: 'jellyfin',
    appName: 'Jellyfin',
    plainName: 'Jellyfin player',
    outcome: 'Plays your library on your TV, phone or computer.',
    tradeoff: 'Free and open source, with no account needed. Its apps are less polished than Plex’s on some devices.',
    port: 8096,
    optional: true,
  },
  {
    id: 'plex',
    appName: 'Plex',
    plainName: 'Plex player',
    outcome: 'Plays your library on your TV, phone or computer.',
    tradeoff: 'Polished apps on almost every device. Needs a Plex account, is not open source, and some features cost money.',
    port: 32400,
    path: '/web',
    optional: true,
  },
  {
    id: 'seerr',
    appName: 'Seerr',
    plainName: 'Requests',
    outcome: 'Lets people in your home ask for films and shows.',
    port: 5055,
    optional: true,
  },
  {
    id: 'sabnzbd',
    appName: 'SABnzbd',
    plainName: 'Usenet downloads',
    outcome: 'Downloads from Usenet instead of torrents.',
    tradeoff: 'Needs a paid Usenet provider and an indexer. Usenet is encrypted to the provider, so it does not use the VPN.',
    port: 8085,
    optional: true,
  },
  {
    id: 'recyclarr',
    appName: 'Recyclarr',
    plainName: 'Recommended quality',
    outcome: 'Keeps TV and film quality settings at the recommended levels.',
    tradeoff: 'Overwrites the quality profiles it manages in Sonarr and Radarr. Edits you make to them will be undone.',
    port: null,
    optional: true,
  },
  {
    id: 'autoheal',
    appName: 'Autoheal',
    plainName: 'Automatic restarts',
    outcome: 'Restarts an app automatically if it stops responding.',
    port: null,
    optional: true,
    dockerSocketWarning: true,
  },
  {
    id: 'watchtower',
    appName: 'Watchtower',
    plainName: 'Update checks',
    outcome: 'Looks for newer versions every night and lists them in its log. It never installs them.',
    port: null,
    optional: true,
    dockerSocketWarning: true,
  },
].map((s) => Object.freeze({
  internal: false,
  dockerSocketWarning: false,
  seedboxOnly: false,
  ...s,
  profile: s.optional ? s.id : null,
})));

// The always-on apps differ by download mode: qBittorrent behind the VPN here,
// or the pull service copying from a seedbox where qBittorrent runs instead.
const ALWAYS_ON = Object.freeze(['qbittorrent', 'gluetun']);
const SEEDBOX_ALWAYS_ON = Object.freeze(['seedbox-pull']);
const alwaysOnFor = (mode) => (mode === 'seedbox' ? SEEDBOX_ALWAYS_ON : ALWAYS_ON);
const OPTIONAL = Object.freeze(SERVICES.filter((s) => s.optional).map((s) => s.id));
// Same meaning as the "all" profile in the compose files: never the
// Docker-socket apps, not plex (jellyfin already does that job), not sabnzbd
// (useless without a paid Usenet provider), not recyclarr (it overwrites
// quality profiles) and not media-gateway (only useful with a personal agent).
const ALL_PROFILE = Object.freeze(OPTIONAL.filter((id) => !['plex', 'sabnzbd', 'recyclarr', 'autoheal', 'watchtower', 'media-gateway'].includes(id)));

const PRESETS = Object.freeze({
  'just-downloads': Object.freeze([]),
  'tv-and-films': Object.freeze(['prowlarr', 'byparr', 'sonarr', 'radarr', 'bazarr', 'jellyfin']),
  everything: ALL_PROFILE,
});

function getService(id) {
  return SERVICES.find((s) => s.id === id) || null;
}

function getPreset(id) {
  if (!Object.hasOwn(PRESETS, id)) throw new Error(`Unknown preset: ${id}`);
  return [...PRESETS[id]];
}

/** Validate optional service ids; returns them de-duplicated in catalogue order. */
function normaliseSelection(ids = []) {
  for (const id of ids) {
    if (!getService(id)) throw new Error(`Unknown service: ${id}`);
  }
  return OPTIONAL.filter((id) => ids.includes(id));
}

/** Turn a COMPOSE_PROFILES value into known optional service ids. */
function parseProfiles(value = '') {
  const names = value.split(',').map((s) => s.trim());
  return OPTIONAL.filter((id) => names.includes(id) || (names.includes('all') && ALL_PROFILE.includes(id)));
}

// Anyone who can open these before their owner has can finish their setup.
const FIRST_RUN_APPS = Object.freeze(['bazarr', 'jellyfin', 'plex', 'seerr', 'sabnzbd']);

/** True when only this computer can reach pages published on this address. */
function isLoopback(address) {
  return !address || address === 'localhost' || address === '::1' || address === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(address);
}

function serviceUrl(id, { host = '127.0.0.1', qbtPort } = {}) {
  const service = getService(id);
  if (!service || service.port === null) return null;
  const port = id === 'qbittorrent' && qbtPort ? qbtPort : service.port;
  return `http://${host}:${port}${service.path ?? ''}`;
}

module.exports = {
  APP_NAME,
  APP_VERSION,
  MARKER_FILENAME,
  SERVICES,
  ALWAYS_ON,
  SEEDBOX_ALWAYS_ON,
  alwaysOnFor,
  OPTIONAL,
  PRESETS,
  getService,
  getPreset,
  normaliseSelection,
  parseProfiles,
  FIRST_RUN_APPS,
  isLoopback,
  serviceUrl,
};

'use strict';

const { redactSecrets } = require('../core/env');
const { translateError } = require('../core/errors');

// Problems this app raises itself. Their messages are already plain words, so
// they are shown as they are.
const OWN = Object.freeze({
  INVALID_REQUEST: ['Check what you entered', 'Nothing was changed.', 'Go back', 'go-back'],
  INVALID_CHOICES: ['Check your choices', 'Nothing was changed.', 'Go back', 'go-back'],
  INVALID_WIREGUARD_KEY: ['The VPN key is not right', 'Nothing can start without a working key.', 'Check VPN settings', 'open-vpn-settings'],
  UNSAFE_PATH: ['Choose a different folder', 'Using it could put your other files at risk.', 'Choose another folder', 'choose-folder'],
  UNKNOWN_PROVIDER: ['This VPN provider is not recognised', 'The settings name a provider this app cannot set up.', 'Choose a VPN provider', 'change-provider'],
  FOLDER_IN_USE: ['This folder is already used', 'Nothing in it was changed.', 'Choose another folder', 'choose-folder'],
  FOLDER_NOT_EMPTY: ['This folder has other files in it', 'Keeping this setup in its own folder protects your other files.', 'Choose another folder', 'choose-folder'],
  PORT_BUSY: ['Another program is using the same port', 'Only one program can use a port number at a time.', 'Choose another port', 'change-port'],
  APP_PORT_BUSY: ['Another program is using the same port', 'Close the other program, or leave this app out.', 'Change your apps', 'change-services'],
  BACKUP_INCOMPLETE: ['The backup is not complete', 'The update has not started. The technical details list what was missed.', 'Update without a complete backup', 'update-anyway'],
  NOTHING_TO_BACK_UP: ['Nothing to back up', 'No settings were found.', 'Try again', 'retry'],
  NOT_MANAGED: ['This folder was not set up by this app', 'Only folders this app created can be removed.', 'Go back', 'go-back'],
  NOT_INSTALLED: ['Nothing is set up yet', 'The install folder is missing or was moved.', 'Go to the start', 'go-start'],
  BUSY: ['Something else is still running', 'Only one change can run at a time.', 'Try again', 'retry'],
  UPDATE_CHECK_FAILED: ['Could not check for a new version', 'This version keeps working. Nothing was changed.', 'Try again', 'retry'],
  UPDATE_DOWNLOAD_FAILED: ['The new version was not downloaded', 'This version keeps working. Nothing was changed.', 'Try again', 'retry'],
  UPDATE_NOT_OPENED: ['The installer did not open', 'This version keeps working. Your system may have blocked the installer.', 'Try again', 'retry'],
  CANCELLED: ['Cancelled', 'You can start again whenever you like.', 'Try again', 'retry'],
});

const problem = (code, message, extra) => Object.assign(new Error(message), { code, ...extra });

const technicalText = (error) => [error?.message, error?.stderr].filter(Boolean).join('\n').slice(-4000);

/**
 * Explain any error in the shape the window shows, with secrets removed.
 * `provider` is the id of the VPN provider in use, for advice that fits it.
 */
function describeProblem(error, secrets = [], { provider } = {}) {
  const known = Object.hasOwn(OWN, String(error?.code)) ? OWN[error.code] : null;
  if (known) {
    const [title, why, fixLabel, fixAction] = known;
    return {
      id: error.code.toLowerCase().replaceAll('_', '-'),
      title,
      whatHappened: redactSecrets(error.message, secrets),
      why,
      fixLabel,
      fixAction,
      field: error.field ?? null,
      technical: redactSecrets(error.stderr ?? '', secrets),
    };
  }
  return { ...translateError(error, { provider }), field: null, technical: redactSecrets(technicalText(error), secrets) };
}

module.exports = { describeProblem, problem, technicalText };

# Stack Setup

A desktop app that installs and looks after the qBittorrent + ProtonVPN stack
in this repository, without using a terminal.

> **Status: in development.** There is nothing to download yet. The core
> library and its tests are in place; the app window (`src/main/`, and the
> interface it opens) has not been added, so `npm start` does not work yet.

This page is for developers. **Installation instructions for users will be
added in a later step.** Until then, follow the [main README](../README.md).

## Developer quick start

You need Node.js 20 or newer. The core library has no runtime dependencies, so
the tests run without installing anything:

```sh
cd gui
npm test
```

Once the app window exists:

```sh
npm install                      # downloads Electron, which is large
npm start
STACK_SETUP_DEMO=1 npm start     # demo mode
```

Demo mode will use sample data from `src/core/mock.js`. It runs no commands and
changes no files. Every result is marked `isDemo: true`, and the interface must
show the "Demo — nothing is installed" banner.

`npm run dist` builds an installer for the current system: NSIS on Windows, DMG
on macOS, AppImage on Linux. `compose.yaml` and `services/` are bundled from the
repository root, so there is only one copy to maintain.

## Architecture

Plain JavaScript (CommonJS) with no build step.

```text
src/core/        no Electron code; usable from Node directly
  config.js      product name, services, presets
  env.js         reading and writing .env, key checks, hiding secrets
  docker.js      Docker checks, running Compose, ports, disk space
  install.js     install, verify, back up, uninstall
  health.js      container states → plain-language status
  errors.js      error text → explanation and suggested fix
  mock.js        demo backend
src/main/        Electron main process (planned)
test/            node:test suites
```

Rules the core keeps:

- **No shell.** Docker is always run with an argument array, and only the
  Compose subcommands on an allowlist are accepted.
- **Secrets stay put.** `.env` is written with mode `0600`, `readInstall`
  returns only whether a secret is set, and `redactSecrets` must be applied to
  any log text before it is shown or exported. Pass it the secret values too.
- **"Protected" needs proof.** `verifyInstall` says so only when Gluetun is
  healthy, a forwarded port is in its logs, and qBittorrent is running.
- **Careful deletion.** Uninstalling needs the `.stack-setup.json` marker,
  refuses home and root folders, and never deletes outside the install folder.
  Run `docker compose down` first; `uninstall` only removes files.

The product name is defined in `src/core/config.js` and mirrored in
`package.json`. A test checks that they match.

# Stack Setup

A desktop app that installs and looks after the qBittorrent + ProtonVPN stack
in this repository, without using a terminal.

> **No longer maintained.** Like the rest of this repository, the app is provided
> as is. It will not receive updates, fixes or support, and there is no ready-made
> download. You are welcome to fork it and build it yourself.

This page is for people who want to run or change the app from source. To set up
the stack without it, follow the [main README](../README.md).

## Developer quick start

You need Node.js 20 or newer. The core library has no runtime dependencies, so
the tests run without installing anything:

```sh
cd gui
npm test
```

To open the app:

```sh
npm install                      # downloads Electron, which is large
npm start
STACK_SETUP_DEMO=1 npm start     # demo mode; or: npm start -- --demo
```

Demo mode uses sample data. It runs no commands, changes no files and shows
"Demo — nothing is installed" on every screen. It can also be started from the
first screen. In the demo, any screen can be opened directly by its address, for
example `#/dashboard`.

To save pictures of the demo screens to `out/screenshots/`:

```sh
node scripts/screenshot.js
xvfb-run -a node scripts/screenshot.js out/screenshots -- --disable-gpu   # no display
```

In a container running as root, Electron also needs `--no-sandbox` after the `--`.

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
src/main/
  main.js        window, permissions, links, desktop dialogs
  preload.js     the fixed list of requests the window may make
  validate.js    checks every request before anything acts on it
  backend.js     what each request does; no Electron code
  demo.js        the same requests answered with sample data
  protection.js  decides when "protected" may be said
  problems.js    errors → what the window shows, secrets removed
  stages.js      progress steps and their names
  settings.js    remembers the install folder and demo choice, nothing else
  links.js       websites that may open in the browser
src/renderer/    the window: one HTML page, one stylesheet, two scripts
scripts/         screenshot.js
test/            node:test suites
```

Rules the core keeps:

- **No shell.** Docker is always run with an argument array, and only the
  Compose subcommands on an allowlist are accepted.
- **Secrets stay put.** `.env` is written with mode `0600`, `readInstall`
  returns only whether a secret is set, and `redactSecrets` must be applied to
  any log text before it is shown or exported. Pass it the secret values too.
- **"Protected" needs proof.** `verifyInstall` says so only when Gluetun is
  healthy, a forwarded port is in its logs, and qBittorrent is running. The app
  also needs the qBittorrent page to answer before it says so on screen.
- **Careful deletion.** Uninstalling needs the `.stack-setup.json` marker,
  refuses home and root folders, and never deletes outside the install folder.
  The app runs `docker compose down` first and deletes nothing if that fails.
- **The window is untrusted.** It is sandboxed, has no Node access, loads nothing
  from the internet, and every request it makes is checked.

The product name is defined in `src/core/config.js` and mirrored in
`package.json`. A test checks that they match.

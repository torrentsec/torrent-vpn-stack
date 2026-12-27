# Stack Setup

A desktop app that installs and looks after the qBittorrent + ProtonVPN stack
in this repository, without using a terminal.

> **No longer maintained.** Like the rest of this repository, the app is provided
> as-is and will not receive updates, fixes or support. You're welcome to fork it
> and adapt it to your needs.

- [Using the app](#using-the-app)
- [Limitations](#limitations)
- [Developing the app](#developing-the-app)

## Using the app

### What it does

- Checks that Docker is ready.
- Asks for your ProtonVPN key, the apps you want and where to keep files.
- Downloads and starts the apps, then checks the VPN connection.
- Gives you a dashboard to start, stop, update, back up and uninstall them.

Downloads can only reach the internet through the VPN. The other apps use your
normal connection.

### What you need

- **A paid ProtonVPN plan.** Port forwarding isn't available on the free plan.
- **Docker** with Compose 2.24 or newer. Docker Desktop includes Compose. The app
  links to Docker's instructions but does not install it for you.
- **Free disk space.** The app warns below 10 GB. Media needs much more.

### Get the app

Look for an installer on the [Releases page](../../../releases). There may not be
one: none had been published when this was written. If so,
[build it yourself](#build-an-installer), or use the
[main README](../README.md#quick-start) to set up the stack without the app.

Installers are **not signed or notarised**, so your system may warn you or refuse
to open them. Only go past a warning if you trust where the file came from.

| System | Install | If a warning appears |
|---|---|---|
| Windows | Run the `.exe`. | In the SmartScreen window, choose **More info**, then **Run anyway**. |
| macOS | Open the `.dmg` and drag the app to **Applications**. | Try to open it once, then go to **System Settings → Privacy & Security** and choose **Open Anyway**. If that isn't offered, build the app yourself. |
| Linux | Make the `.AppImage` executable (`chmod +x`), then run it. | If it doesn't start, your system may need FUSE, which AppImages use. |

### First run

1. **Welcome.** Choose **Get started**, or **Try the demo** to look around first.
2. **Check this computer.** You can continue once Docker is installed, running and
   up to date. Busy port numbers and low disk space are only pointed out.
3. **Connect ProtonVPN.** Create a key on the ProtonVPN website with **NAT-PMP
   (Port Forwarding)** turned on, then paste its `PrivateKey` value. You can also
   choose countries or cities. Most people leave those empty.
4. **Choose what to install.** Pick *Just downloads*, *Downloads + TV & films* or
   *Everything*, or choose each app. Nightly automatic updates are only under
   *Choose myself*, because they need full control of Docker.
5. **Choose where files live.** The suggested folders suit most people. Under
   Advanced you can change the qBittorrent port, or let other devices on your
   network open the apps. Both are easiest to set now: the app can't change them
   later.
6. **Review and install.** Nothing is installed until you choose **Install**.

At the end the app lists what it checked. It says you are protected only if the
VPN is connected, ProtonVPN has opened a port, and the qBittorrent page opens. If
a check fails, it says so and suggests what to try.

#### Finish in qBittorrent

The app can't do these steps for you. It shows a temporary password for the user
`admin` if it finds one. Sign in with it, then open **Tools → Options**:

- **Web UI:** set your own password. Then either turn on **Bypass authentication
  for clients on localhost**, or save your new sign-in from the app's dashboard.
- **Downloads:** set **Default Save Path** to `/data/torrents`. Turn on **Keep
  incomplete torrents in** and enter `/data/torrents/incomplete`.

If you missed the password, choose **Save qBittorrent sign-in** on the dashboard,
then **Show temporary password**.

If you added apps such as Sonarr, Radarr or Prowlarr, connect them to each other
yourself using
[Wiring the apps together](../README.md#wiring-the-apps-together).

### Dashboard

The top line sums up your setup, and each app has its own **Open**, **Restart**
and **Stop** or **Start** buttons. The dashboard refreshes every 15 seconds while
it is open.

| Task | What happens |
|---|---|
| Change your apps | Adds or removes apps. Settings of removed apps are kept. |
| Change VPN key or country | Saves the change and reconnects. Downloads pause meanwhile. |
| Save qBittorrent sign-in | Lets the VPN's port number be passed on to qBittorrent. |
| Update your apps | Backs up settings, then downloads the newest images and restarts. Stop your apps first for the safest backup. |
| Back up settings | Copies `.env` and the app settings to a folder you choose. Downloads are not included. |
| View activity log | Lists problems the app recognises, then the newest 300 log lines with keys and passwords hidden. |
| Uninstall | See [Uninstall](#uninstall). |

"Update your apps" updates qBittorrent, Sonarr and so on. It does not update this
app, which never updates itself.

There is no restore button. To go back to a backup, stop your apps, then copy its
`.env` and `config` folder over the ones in use.

### Where files live

The install folder is `stack-setup` in your home folder unless you chose another.

| Item | Contents |
|---|---|
| `.env` | Your settings, **including the VPN key and any saved password, as plain text** |
| `config/` | Each app's own settings |
| `data/torrents/`, `data/media/` | Downloads and your library, unless you chose another folder |
| `backups/` | Copies made before each update |
| `compose.yaml`, `services/` | Files Docker uses to run the apps |
| `.stack-setup.json` | Marks the folder as created by this app |

Backups also contain your key and passwords, so keep them private.

You can edit `.env` by hand, for example to change `QBT_WEBUI_PORT` or
`BIND_ADDRESS`. Run `docker compose up -d` in the install folder afterwards. Don't
edit `compose.yaml` or the supplied files in `services/`: the app replaces them
when you change your apps, VPN or sign-in.

The app itself remembers only the install folder and whether the demo is on. That
is in `settings.json`, in your system's usual place for app settings.

### Uninstall

Choose **Uninstall** on the dashboard, then one of:

- **Keep my downloads and settings** (the default). Removes the apps and leaves
  `.env`, `config/` and `data/`. Installing to the same folder again picks up from
  there.
- **Delete everything.** Also deletes `.env`, `config/` and `data/`, including your
  media library. **This can't be undone.**

Either way, these stay:

- anything outside the install folder, such as a data folder on another drive
- `backups/`, and any files you added
- Docker, and the app images it downloaded

If the apps can't be stopped, nothing is deleted. Removing the desktop app from
your computer does not remove the stack, so uninstall here first.

### Troubleshooting

When something fails, the app shows one of these titles with a button that helps.
**Technical details** has the original error when there is one.

| Message | What to do |
|---|---|
| Docker is not installed | Install Docker, then choose **Check again**. |
| Docker is not running | Open Docker Desktop and wait a minute. On Linux, run `sudo systemctl start docker`. |
| Docker needs permission | On Linux, add your user to the `docker` group. The button opens Docker's guide. |
| Docker needs an update | Install Docker Compose 2.24 or newer. |
| The ProtonVPN key is not right | Copy the whole `PrivateKey` value: 44 characters ending in `=`. |
| A setting is missing | Enter your ProtonVPN key again. |
| The VPN is not connecting | Clear the country and city, or create a new key. |
| Incoming connections are not set up | Create a new key with **NAT-PMP (Port Forwarding)** on, using a paid plan. |
| Running, but protection could not be confirmed yet | Wait a few minutes and check again, then follow the suggestions shown. |
| Port syncing cannot sign in to downloads | Choose **Save qBittorrent sign-in**, or turn on the localhost bypass in qBittorrent. |
| The internal access key does not match | Open **Change VPN key or country** and choose **Save and reconnect** without changing anything. That applies the key to both sides. |
| Another program is using the same port | Close the other program. During setup you can also pick another qBittorrent port or leave that app out. |
| Another copy is already set up | Run `docker compose down` in the other copy's folder. Its files are kept. |
| Choose a different folder, This folder is already used, or This folder has other files in it | Choose an empty folder. |
| A folder cannot be opened | Make sure your user owns the folder. The [main README](../README.md#troubleshooting) has the Linux command. |
| The disk is full | Free up space, then try again. |
| An app could not be downloaded, or Connection problem | Check your internet connection, wait a little, then try again. |
| The backup is not complete | The update has not started. **Technical details** lists what was missed. You can fix it, or update anyway. |
| Nothing is set up yet | The install folder was moved or deleted. Put it back, or set up again. |
| Something else is still running | Wait for the current change to finish. |
| Something did not work | Open the log. The [main README](../README.md#troubleshooting) covers more cases. |

### Demo mode

**Try the demo** on the first screen shows the app with sample data. It runs no
Docker commands, installs nothing and opens no app pages. "Demo — nothing is
installed" stays at the top of every screen. Choose **Leave the demo** to stop.

## Limitations

- The app has not been tested against a live stack. Its tests use a simulated
  Docker.
- Installers are not signed or notarised.
- Setting up qBittorrent after the first sign-in is partly manual.
- Connecting the *arr apps to each other is manual.
- The protection check relies on what the VPN container and qBittorrent report. It
  does not compare IP addresses. The main README shows
  [how to check that yourself](../README.md#everyday-commands).
- The app is in English only.

[docs/UX.md](docs/UX.md) lists the design rules behind the app and which are not
fully met.

## Developing the app

### Commands

The tests need Node.js 20 or newer and nothing else. Opening or packaging the app
needs Node.js 22.12 or newer, because Electron does. Run everything from `gui/`:

```sh
npm test                         # works without npm install
npm install                      # needed for the commands below
npm start                        # open the app; Electron is a large download
STACK_SETUP_DEMO=1 npm start     # always in demo mode; or: npm start -- --demo
node scripts/make-icon.js        # redraw build/icon.png
```

In the demo, any screen can be opened by its address, for example `#/dashboard`.

To save pictures of four demo screens to `out/screenshots/`:

```sh
node scripts/screenshot.js
xvfb-run -a node scripts/screenshot.js out/screenshots -- --disable-gpu   # no display
```

In a container running as root, Electron also needs `--no-sandbox` after the `--`.

### Build an installer

After `npm install`, run the command for the system you are on. The result is in
`dist/`.

```sh
npm run dist:win      # Windows: NSIS installer (.exe)
npm run dist:mac      # macOS: .dmg
npm run dist:linux    # Linux: AppImage
```

`npm run dist` picks the current system. Nothing is uploaded. `compose.yaml` and
`services/` are bundled from the repository root, so there is only one copy.

### CI

[`gui.yml`](../.github/workflows/gui.yml) runs when something in `gui/` changes, or
when started by hand. It runs the tests on Node.js 22 and 24, then builds a Linux
AppImage and attaches it to the run. It does not build for Windows or macOS, sign
anything or publish releases.

The tests also compare the app with `compose.yaml`, `services/` and `.env.example`.
Changing only those does not start this workflow, so run `npm test` yourself.

### Architecture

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
build/           app icon
docs/            UX.md
scripts/         screenshot.js, make-icon.js
test/            node:test suites
```

Rules the code keeps:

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

### Why Electron and not Tauri

- **The same browser everywhere.** Electron ships its own Chromium, so layout and
  accessibility behave alike on every system. Tauri uses each system's web view.
- **Node does the work.** Running `docker compose`, handling files and opening
  folder dialogs need no second language. Electron also offers `safeStorage` for
  encrypting secrets, though **the app does not use it**: Compose has to read the
  key from `.env`.
- **No Rust toolchain.** Node.js is enough to build it.

The cost is a much larger download and more memory use.

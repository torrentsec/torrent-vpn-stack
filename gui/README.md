# Stack Setup

![Stack Setup](docs/images/hero.svg)

A desktop app that installs and looks after the qBittorrent and media stack in
this repository, with downloads either behind a VPN on this computer or on a
seedbox, without using a terminal.

> **Maintained ad hoc, as and when I feel the need.** Like the rest of this
> repository, updates land when I need them; there is no schedule and no
> support promise. You're welcome to fork it and adapt it to your needs.

- [Using the app](#using-the-app)
- [VPN providers](#vpn-providers)
- [Seedbox providers](#seedbox-providers)
- [Limitations](#limitations)
- [Developing the app](#developing-the-app)

## Using the app

### What it does

- Checks that Docker is ready.
- Helps you choose where downloads happen: on this computer through a VPN, or
  on a seedbox. It shows the trade-offs before you choose.
- Helps you choose one of six VPN providers or six seedbox providers and enter
  its details, then asks which apps you want and where to keep files.
- Downloads and starts the apps, then checks what it can honestly check.
- Gives you a multi-page app — Home, Downloads, Apps, Connection, Settings,
  Activity and Help — to start, stop, update, back up and uninstall them.

In VPN mode, downloads can only reach the internet through the VPN. In seedbox
mode, qBittorrent runs on the seedbox and finished files are copied here over an
encrypted SSH connection; the app never calls that VPN protection. The other
apps use your normal connection.

![Choosing a VPN provider](docs/images/providers.png)

![The Home page](../docs/images/home.png)

### What you need

- **A paid VPN plan** from one of six [VPN providers](#vpn-providers), **or a
  seedbox** from one of six [seedbox providers](#seedbox-providers) (or another
  seedbox with SSH key sign-in, qBittorrent and a qBittorrent address you can
  reach from home). No free privacy-first VPN offers the incoming connections
  that seeding needs.
- **Docker** with Compose 2.24 or newer. Docker Desktop includes Compose. The app
  links to Docker's instructions but does not install it for you.
- **Free disk space.** The app warns below 10 GB. Media needs much more.

### Get the app

Download an installer from the [Releases page](../../../releases): a Windows
`.exe`, a macOS `.dmg` (separate builds for Apple Silicon and Intel), or a Linux
`.AppImage`. [Which systems have a build](#systems) lists what is and is not
covered. You can also [build it yourself](#build-an-installer), or use the
[main README](../README.md#quick-start-terminal) to set up the stack without the app.

Installers are **not signed or notarised**, so your system may warn you or refuse
to open them. Only go past a warning if you trust where the file came from.
Signing is planned but not set up. Until then the checksum on the Releases page
shows that a file arrived unchanged, not who made it.

#### Systems

| System | Build | How far it is tested |
|---|---|---|
| Windows, x64 | `Stack-Setup-<version>-x64.exe` | Installed, started and uninstalled in CI for every release |
| Windows on ARM | None | Not tested |
| macOS, Apple Silicon | `Stack-Setup-<version>-arm64.dmg` | Built in CI, never started there. Not signed or notarised |
| macOS, Intel | `Stack-Setup-<version>-x64.dmg` | The same |
| Linux, x64 | `Stack-Setup-<version>-x86_64.AppImage` | Built in CI, never started there |
| Linux, ARM | None; [build it yourself](#build-an-installer) or use the terminal | Not tested, and **Check for updates** finds nothing to install |

| System | Install | If a warning appears |
|---|---|---|
| Windows | Run the `.exe`. | In the SmartScreen window, choose **More info**, then **Run anyway**. |
| macOS | Open the `.dmg` and drag the app to **Applications**. | Try to open it once, then go to **System Settings → Privacy & Security** and choose **Open Anyway**. If that isn't offered, build the app yourself. |
| Linux | Make the `.AppImage` executable (`chmod +x`), then run it. | If it doesn't start, your system may need FUSE, which AppImages use. |

### Clean install on Windows

Run the new installer over the old version; there is no need to uninstall first.
If it finds anything to clean up, it shows a list. **Cancel** changes nothing.

| Found | What happens | Undo |
|---|---|---|
| An earlier copy of the app for your user | Its own uninstaller runs silently. Only the app is removed. | Run its installer again. |
| A copy installed for everyone on the PC | The same, after Windows asks for permission. If you refuse, it stays and the installer says so. | Run its installer again. |
| An entry in Windows Settings whose uninstaller is gone, with its dead shortcuts | The entry is removed. | Not needed: it pointed at nothing. |
| Older `Stack-Setup-<version>-<arch>.exe` files in Downloads, Desktop and Public | Moved to `Old Stack Setup installers\<date>` in the same place, once the new version is installed. | Move them back. |

Afterwards Windows Settings has one entry, with the new version number. The
installer leaves a desktop shortcut and a Start Menu shortcut; untick the
shortcut box in the installer if you do not want the desktop one.

### Updating the app itself

Settings shows your version. **Check for updates** asks GitHub Releases for
the newest Stack Setup. Nothing is downloaded until you choose **Download and
install** and confirm it. The file goes into the app's own updates folder (not
Downloads) and is used only if its size and SHA-256 match what GitHub publishes;
they are checked again right before it is opened. A release without a checksum,
or a file over 500 MB, is refused. The checksum comes from the same place as the
file, so it does not replace a signature. From v1.4.0, each installer also has a build
attestation, which shows that this repository's release workflow made it. The app does
not check it; with the GitHub CLI you can:
`gh attestation verify <file> --repo torrentsec/torrent-vpn-stack`.

- **Windows:** the app closes so the installer can replace it. The clean-install
  list still appears and Cancel still changes nothing.
- **macOS:** the `.dmg` opens. Drag the new app to Applications.
- **Linux:** the AppImage you started is replaced and the new one opens. The old
  one is kept as a hidden file beside it until the new one has started.

**There is no automatic return to the old version.** If an update fails, the
app's own settings are put back if they were damaged, and that is all. To go
back, install the older version from the Releases page.

**Never removed:** your install folder (`stack-setup` in your home folder unless
you chose another), `config/`, `.env`, `backups/`, downloads, media, Docker, and
the app's own `settings.json`.

- If the app's program folder holds a setup or media, the installer stops before
  changing anything and names the folder. Move your files out, then try again.
- Folders inside Downloads, Desktop and Public are not searched. A folder that
  looks like a setup or media folder is skipped. The installer you are running,
  newer ones, and files with any other name stay where they are.
- A silent install (`/S`) shows no list. It leaves copies installed for everyone,
  because removing those needs permission. It stops with exit code 2 if the
  program folder holds your files.

To see the list at any time, open **Help** in the app and choose **What
installing a new version cleans up**. That only looks. macOS and Linux have no
installer to do this, so replace the old app file yourself.

### First run

1. **Welcome.** Choose **Get started**, or **Try the demo** to look around first.
2. **Check this computer.** You can continue once Docker is installed, running and
   up to date. Busy port numbers and low disk space are only pointed out.
3. **Where downloads happen.** Choose this computer through a VPN, or a seedbox.
   Neither is chosen for you, and the app cannot switch between them later;
   changing mode means setting up again, keeping your downloads and settings if
   you uninstall with that option first.
4. **Choose and connect your provider.**
   - *VPN:* each card shows the price, how incoming connections work and the main
     drawback. None is chosen for you. Follow the steps for your provider and
     enter the details it gives you. You can also choose where the VPN connects.
     With Mullvad or IVPN you must confirm that seeding will be slower.
   - *Seedbox:* each card shows the price, storage, traffic limits and main
     drawback, best fit first, none chosen for you. Prices were checked in
     December 2026. Then enter the seedbox address, SSH port, username, completed
     folder and qBittorrent address. The app can create an SSH key for you — add
     the public key it shows to `~/.ssh/authorized_keys` on the seedbox — or copy
     in a key file you choose, which must not need a passphrase. **Test
     connection** signs in with the key, checks the completed folder, and records
     the seedbox's identity; compare the fingerprint it shows with your
     provider's if you can. That first recording trusts whichever server answers,
     so a mismatch means stop. The app remembers the identity after a restart. If
     your provider confirms that it changed, **Replace the recorded identity** in the
     test result records the new one, after asking. It also checks that the qBittorrent address
     answers, without signing in, and only if it is an address on the internet.
     The qBittorrent password is not asked for here; **Connect my apps** asks for
     it later.
5. **Choose what to install.** Pick *Just downloads*, *Downloads + TV & films* or
   *Everything*, or choose each app. The last two presets play your library with
   Jellyfin. Pick *Choose myself* for [Plex](#jellyfin-or-plex), both or neither.
   Nightly update checks are only there too, because they need full control of
   Docker. They report newer versions and never install them.
6. **Choose where files live.** The suggested folders suit most people. Under
   Advanced you can let other devices on your network open the apps, and in VPN
   mode change the qBittorrent port. Both are easiest to set now: the app can't
   change them later. Read [Opening the apps to your network](#opening-the-apps-to-your-network)
   first.
7. **Review and install.** Nothing is installed until you choose **Install**.

At the end the app lists what it checked. In VPN mode, what it says depends on
the provider, as shown under [VPN providers](#vpn-providers). In seedbox mode
it says downloads happen on your seedbox and whether copying finished files
home has been confirmed; it never claims VPN protection. If a check fails, it
says so and suggests what to try.

#### Finish in qBittorrent (VPN mode)

While qBittorrent still has its temporary password, the app replaces it with a
permanent one, saves it in `.env` and shows it to you once at the end. The user is
`admin`. If you already set a password yourself, it is left alone: save it with
**Save qBittorrent sign-in** on the Connection page, so your apps and the port
syncing can use it. **Bypass authentication for clients on localhost** is not
needed then, and the app turns it off.

The rest is up to you. Sign in, then open **Tools → Options**:

- **Connection:** with AirVPN or Windscribe, set the port for incoming connections to
  the one you entered in the app, and turn off UPnP / NAT-PMP.
- **Downloads:** set **Default Save Path** to `/data/torrents`. Turn on **Keep
  incomplete torrents in** and enter `/data/torrents/incomplete`.

If you missed the password, it is `QBT_PASSWORD` in `.env`. If the app could not set
one, choose **Save qBittorrent sign-in** on the Connection page, then **Show
temporary password**.

#### Opening the apps to your network

By default only this computer can open the apps. If you let other devices in:

- **Everyone has to sign in** to Sonarr, Radarr, Lidarr, Prowlarr and
  qBittorrent. The app sets this and shows the sign-in once at the end; it is
  `APPS_USERNAME` and `APPS_PASSWORD` in `.env`. A user you created yourself is
  kept, and a sign-in you require is never relaxed.
- **Bazarr, Jellyfin, Plex, Seerr and SABnzbd have a first-time setup that whoever
  opens it first can complete.** The app cannot do it for you. Finish it right
  after installing, or keep the default until you have.
- Pages are plain HTTP. Use this on a home network you trust, and never forward
  these ports on your router.

If you change `BIND_ADDRESS` in `.env` by hand, run `docker compose up -d --remove-orphans` and then
**Connect my apps**, which is what sets the sign-in.

Connecting the apps to each other is automatic: the finished screen lists each
step, and **Connect my apps** on the Apps page runs it again. Anything marked
“Your turn” — choosing indexers, signing in to your player, connecting Seerr —
is yours to do. The manual values are in
[Wiring the apps together](../README.md#wiring-the-apps-together).

#### Connect Sonarr and Radarr to the seedbox (seedbox mode)

**Connect my apps** on the Apps page adds qBittorrent as a download client in
each app and adds the remote path mapping from the completed folder to
`/data/torrents/`. It asks for the seedbox qBittorrent password and stores it, in
`.env`, only if you tick **Remember**, which also turns on faster HTTPS copies.

Remembering the password deletes nothing. **Delete finished torrents from the
seedbox** is a separate choice, off unless you tick it. See
[Cleaning up in seedbox mode](../docs/seedbox.md) for exactly what it deletes.

Some seedboxes, such as Seedhost, can have a different sign-in for HTTPS
downloads. If yours does, fill in **Downloads password (if different)**, and
**Downloads username (if different)** if that is not your qBittorrent username.
They are saved only if you tick **Remember**. Left blank, the qBittorrent
sign-in is used. A separate downloads password you saved before is kept, and the
page says it is saved without showing it. After saving a new one, run
`docker compose up -d --remove-orphans` in the install folder so copying uses it.

The values are also shown on the finished screen and Connection page if
you would rather enter them yourself. On the seedbox itself,
qBittorrent's default save path must be the completed folder, incomplete
torrents must be kept outside it, and the `tv`, `movies` and `music` categories
must save inside it. Finished files are copied home every few minutes, so an
app may warn that no files were found until the copy arrives.

#### Jellyfin or Plex

Both play your library on your TV, phone or computer. You can install either, both
or neither, and change your mind later with **Change your apps**.

- **Jellyfin** is free and open source and needs no account. Its apps are less
  polished than Plex's on some devices.
- **Plex** has polished apps on almost every device. It needs a Plex account, is
  not open source, and some features need a paid Plex Pass.

The app can't sign in to Plex for you. Choose **Open** beside it on the Apps page,
sign in, then add libraries from `/data/media/tv`, `/data/media/movies` and
`/data/media/music`. If Plex doesn't offer to set up your server, the
[main README](../README.md#jellyfin-or-plex) explains how to use a claim token.

Watching Plex away from home needs a port forward to 32400 on your router and
network access turned on during setup. It doesn't go through the VPN, and the VPN's
forwarded port can't be used for it.

### Pages

A sidebar links the pages. They refresh every 5 seconds while open, except Activity.

- **Home** sums up your setup, starts, restarts or stops everything, and links on.
- **Downloads** shows progress and recent imports.
- **Apps** has **Open**, **Restart** and **Stop** or **Start** for each app,
  **Change your apps** and **Connect my apps**.
- **Connection** shows your VPN, or in seedbox mode the seedbox address, the last
  copy check, how many files have been copied, the last problem if there was one,
  and the Sonarr/Radarr wiring values. Change those details here.
- **Settings** has updates, backups, faster video conversion and uninstall.
- **Activity** shows each app's log, with problems in plain words first.
- **Help** lists what was checked and where to look when something is wrong.

There is no button to switch between VPN mode and seedbox mode.

| Task | What happens |
|---|---|
| Change your apps | Adds or removes apps. Settings of removed apps are kept. |
| Connect my apps | Links download folders, download clients, library folders and shared search sources. Safe to run again; each step is reported. A connection that works is left alone. One that does not is repaired with your saved details, if those pass the app's own test. |
| Restore a backup | Puts back `.env` and app settings from a backup folder. Current settings are backed up first. |
| Faster video conversion | Lets Jellyfin or Plex use the graphics chip. Linux only; Plex also needs Plex Pass. |
| Update forwarded port | AirVPN and Windscribe only. Saves a new port and its last day, then reconnects. |
| Change VPN details | New key, password or location for the provider you use. Empty sign-in fields keep what you have. Resets the provider settings in `.env` to the ones that suit it. |
| Change VPN provider | Copies `.env` to `backups/`, replaces the VPN settings, reconnects and checks again. Nothing changes until you confirm. |
| Save qBittorrent sign-in | VPN mode only. Lets the VPN's port number be passed on to qBittorrent. Not needed with AirVPN, Windscribe, Mullvad or IVPN. |
| Change seedbox details | Seedbox mode only. New address, user, completed folder, key or qBittorrent address. Changing the address, user, folder or key needs a successful connection test first; keeping the current key and changing only the qBittorrent address or username does not. |
| Update your apps | Backs up settings, then downloads the newest images and restarts. Stop your apps first for the safest backup. |
| Back up settings | Copies `.env` and the app settings to a folder you choose. Downloads are not included. |
| View activity log | Lists problems the app recognises, then the newest 300 log lines with keys and passwords hidden. |
| Uninstall | See [Uninstall](#uninstall). |

"Update your apps" updates qBittorrent, Sonarr and so on. It does not update this
app; see [Updating the app itself](#updating-the-app-itself).

Updating, restoring a backup, removing old files and uninstalling each ask in a
separate system window first. **Cancel** changes nothing.

**Restore a backup** puts back a backup's `.env` and `config` folder. Your
current settings are copied to `backups/` first, so a restore can be undone the
same way. Downloads and media are not touched.

### Where files live

The install folder is `stack-setup` in your home folder unless you chose another.

| Item | Contents |
|---|---|
| `.env` | Your settings, **including the VPN key or password and any saved sign-in, as plain text**, also those the app created for qBittorrent and the *arr apps. It holds the seedbox qBittorrent and downloads passwords only if you ticked **Remember** in Connect my apps. |
| `config/` | Each app's own settings |
| `config/seedbox-pull/` | Seedbox mode only: the SSH private key, recorded seedbox identity (`known_hosts`), pulled-files ledger and last-check status |
| `data/torrents/`, `data/media/` | Downloads and your library, unless you chose another folder |
| `torrents/movies/`, `torrents/tv/` in another folder | Film or TV downloads, if you chose a separate folder for them during setup. They are copied into your library, not moved instantly. See [Downloads on separate drives](../README.md#downloads-on-separate-drives). |
| `backups/` | Copies made before each update and each change of VPN provider |
| `compose.yaml`, `compose.seedbox.yaml`, `services/`, `scripts/leak-probe.sh`, `scripts/seedbox-pull.sh`, `scripts/staging-cleanup.sh`, `media-gateway/server.js` | Files Docker uses to run the apps |
| `.stack-setup.json` | Marks the folder as created by this app |

Backups also contain your keys and passwords — in seedbox mode that includes the
SSH private key — so keep them private. Choosing an existing key file copies it
into `config/seedbox-pull/`; the original file is left where it was.

You can edit `.env` by hand, for example to change `QBT_WEBUI_PORT`,
`BIND_ADDRESS`, `SEEDBOX_PULL_INTERVAL`, `SEEDBOX_BW_LIMIT` or
`SEEDBOX_REMOTE_CLEANUP_DAYS`. Run `docker compose up -d --remove-orphans` in the install folder
afterwards. Don't edit `compose.yaml`, `compose.seedbox.yaml`, the supplied
files in `services/` or `scripts/`: the app replaces them when
you change your apps, VPN, seedbox details or sign-in.

The app itself remembers only the install folder and which VPN provider you last
chose. That is in `settings.json`, in your system's usual place for app settings.

### Uninstall

Choose **Uninstall** on the Settings page, then one of:

- **Keep my downloads and settings** (the default). Removes the apps and leaves
  `.env`, `config/` and `data/` — in seedbox mode that includes the SSH key,
  recorded identity and pulled-files ledger. Installing to the same folder again
  picks up from there. This is also the way to change download mode: uninstall
  keeping everything, then set up again in the other mode.
- **Delete everything.** Also deletes `.env`, `config/` and `data/`, including your
  media library and, in seedbox mode, the SSH key and ledger. **This can't be
  undone.** Backups are not deleted either way.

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
| The VPN key is not right | Copy the whole `PrivateKey` value: 44 characters ending in `=`. |
| A setting is missing | Enter your VPN details again. |
| The VPN did not accept your sign-in | Check your Private Internet Access username and password. |
| The VPN address is missing, or The preshared key is missing or wrong | Copy the values again from your provider's config file. |
| Your forwarded port needs replacing | Get a new port from your provider, then choose **Update forwarded port**. |
| This region has no port forwarding | Choose a Private Internet Access region outside the US, or leave it empty. |
| Some settings do not suit your VPN provider | Open **Change VPN details** and choose **Save and reconnect**. |
| This VPN provider is not recognised | `VPN_PROVIDER` in `.env` was changed by hand. Choose **Change VPN provider**. |
| The VPN is not connecting | Clear the country, city or region, or enter new details. |
| Incoming connections are not set up | ProtonVPN: create a new key with **NAT-PMP (Port Forwarding)** on, using a paid plan. Private Internet Access: use a region outside the US. |
| Running, but traffic can get past the VPN | Stop downloads. Undo changes made by hand in the install folder, update the app, start again and check again. |
| Running, but protection could not be confirmed yet | Wait a few minutes and check again, then follow the suggestions shown. |
| Port syncing cannot sign in to downloads | Choose **Save qBittorrent sign-in**, then **Connect my apps**. |
| The internal access key does not match | Open **Change VPN details** and choose **Save and reconnect** without changing anything. That applies the key to both sides. |
| Another program is using the same port | Close the other program. During setup you can also pick another qBittorrent port or leave that app out. |
| Another copy is already set up | Run `docker compose down` in the other copy's folder. Its files are kept. |
| Choose a different folder, This folder is already used, or This folder has other files in it | Choose an empty folder. |
| A folder cannot be opened | Make sure your user owns the folder. The [main README](../README.md#troubleshooting) has the Linux command. |
| The disk is full | Free up space, then try again. |
| An app could not be downloaded, or Connection problem | Check your internet connection, wait a little, then try again. |
| The backup is not complete | The update has not started. **Technical details** lists what was missed. You can fix it, or update anyway. |
| Nothing is set up yet | The install folder was moved or deleted. Put it back, or set up again. |
| Something else is still running | Wait for the current change to finish. |
| The seedbox did not accept this key | Add the public key to `~/.ssh/authorized_keys` on the seedbox, or choose the key file that belongs there. Keys with a passphrase do not work. Then test again. |
| The seedbox could not be reached | Check the address and SSH port with your provider. |
| Signed in, but the completed folder was not found | Check the path as SFTP shows it; it can differ from the path qBittorrent shows. |
| The seedbox identity does not match | Stop and ask your provider whether the server key changed. Only if they confirm the new fingerprint, choose **Replace the recorded identity**. |
| The ssh program was not found | This computer has no `ssh` program for the connection test. Install your system's OpenSSH client, or set seedbox mode up in the terminal. |
| The qBittorrent address did not answer | Check the https address. The test does not sign in, so an answer still does not prove the username or password works. |
| Copying from your seedbox is not confirmed yet | Open the **Copy from seedbox** activity log and check the seedbox details and key. The [main README](../README.md#troubleshooting) covers the pull service's own messages. |
| Something did not work | Open the log. The [main README](../README.md#troubleshooting) covers more cases. |

### Demo mode

**Try the demo** on the first screen shows the app with sample data, in either
download mode. It runs no Docker commands, installs nothing, contacts no
seedbox and opens no app pages. "Demo — nothing is installed" stays at the top
of every screen. Choose **Leave the demo** to stop. The demo also ends when you
close the app.

## VPN providers

All six cost money. The app shows prices and drawbacks as they were in December
2026, and the [main README](../README.md#vpn-providers) has the full table.

| Provider | You enter | Incoming connections | If every check passes, the app says |
|---|---|---|---|
| AirVPN | Private key, preshared key, address, reserved port | You reserve a port once and keep it | Running and protected. The port has not been tested. |
| ProtonVPN | Private key | A port is set up for you | Running and protected |
| Private Internet Access | Username, password | A port is set up for you, outside the US | Running and protected |
| Windscribe | Private key, address, preshared key if there is one, port | You replace the port every 7 days, unless it is on a static IP | Running and protected. The port has not been tested. |
| Mullvad, IVPN | Private key, address | None | Protected downloads, slower seeding |

- The app never tests a port from outside. For AirVPN and Windscribe it only checks
  that a port is entered and has not run out.
- The Connection page counts down the days on a Windscribe port and warns you from two
  days before its last day. It can't warn you while it is closed.
- To undo a change of provider, stop your apps, copy the `env-…` file from
  `backups/` over `.env`, then start them again.

## Seedbox providers

Six well-regarded providers, best fit for this setup first: SSH sign-in with a
key, qBittorrent, and a qBittorrent address Sonarr and Radarr can reach from
home. The app shows prices, storage, traffic limits and drawbacks as they were
in December 2026, and the [main README](../README.md#seedbox-providers) has the
full table, including which cheap plans cannot be used here at all.

- The provider can see your torrent traffic and files. A seedbox is not a
  privacy tool, and jurisdiction varies by provider.
- Seeding upload counts toward traffic caps everywhere; whether copying files
  home counts varies. The cards say what was documented.
- Private trackers have their own seedbox rules. Check before paying.
- The connection test proves SSH sign-in and the completed folder. It does not
  sign in to qBittorrent, so the *arr wiring can still be wrong.

## Limitations

- The Windows installer is tested (install, launch and uninstall in CI on
  every release), and the app has been used in seedbox mode on a real Windows
  machine, with Sonarr and Plex. Its tests use a simulated Docker, a simulated
  `ssh`, simulated app APIs and sample seedbox data. Not every VPN provider,
  seedbox provider or Usenet provider has been tried with it.
- Installers are not signed or notarised. Signing is planned, not set up.
- Builds exist only for the systems [listed above](#systems). The macOS and Linux
  builds are never started in CI.
- Updating the app has no automatic return to the older version.
- The app cannot switch between VPN mode and seedbox mode. Setting up
  again after uninstalling with **Keep my downloads and settings** is the route.
- The seedbox identity is recorded trust-on-first-use during the connection
  test. Comparing the fingerprint with your provider's is up to you.
- Setting up qBittorrent is partly manual, in both modes. The first-time setup of
  Bazarr, Jellyfin, Plex, Seerr and SABnzbd is entirely yours.
- Connecting the *arr apps is automatic, but only tested against simulated
  app APIs. Each step is reported from the app's own response; indexers,
  player sign-in and Seerr stay manual. The seedbox qBittorrent password is
  stored only if you tick Remember; otherwise seedbox wiring asks for it each time.
- The protection check relies on what the VPN container and qBittorrent report. After
  installing or changing something, the app also tries to get past the VPN from
  inside qBittorrent's network, over IPv4 and IPv6, and checks which DNS server is
  used. If that cannot be tested it says so. Home does not repeat it. The app does
  not compare IP addresses or stop the VPN to test it; the
  [leak test](../README.md#check-for-leaks) in the main README does. None of this has
  been tried in CI with a real VPN.
- The app is in English only.

[docs/UX.md](docs/UX.md) lists the design rules behind the app and which are not
fully met.

## Developing the app

### Commands

The tests need Node.js. The ones that read the Compose files and workflows also need
`npm install`, and are skipped without it. They are run on versions 22 and 24; version
20 may work but is not checked. Opening or packaging the app
needs Node.js 22.12 or newer, because Electron does. Run everything from `gui/`:

```sh
npm ci --ignore-scripts          # packages may not run code of their own
npm test
node node_modules/electron/install.js   # downloads Electron, for the commands below
npm start                        # open the app
STACK_SETUP_DEMO=1 npm start     # always in demo mode; or: npm start -- --demo
node scripts/make-icon.js        # redraw build/icon.png
node scripts/image-pins.js --write   # after a Dependabot change to .github/images/
```

In the demo, any screen can be opened by its address, for example `#/downloads`.

To save pictures of the demo screens to `out/screenshots/`:

```sh
node scripts/screenshot.js
xvfb-run -a node scripts/screenshot.js out/screenshots -- --disable-gpu   # no display
```

In a container running as root, Electron also needs `--no-sandbox` after the `--`.

### Build an installer

After the first and third command above, run the command for the system you are on. The result is in
`dist/`.

```sh
npm run dist:win      # Windows: NSIS installer (.exe)
npm run dist:mac      # macOS: .dmg
npm run dist:linux    # Linux: AppImage
```

`npm run dist` picks the current system. Nothing is uploaded. `compose.yaml`,
`compose.seedbox.yaml`, `services/`, `scripts/leak-probe.sh`, `scripts/seedbox-pull.sh`,
`scripts/staging-cleanup.sh`, `media-gateway/server.js` and
`config-templates/` are bundled from the repository root, so there is only one copy.

### CI

[`gui.yml`](../.github/workflows/gui.yml) runs when something in `gui/`
or in the files its tests read changes, or when started by hand. It runs the tests
on Node.js 22 and 24, then builds a Linux AppImage and attaches it to the run.

[`release.yml`](../.github/workflows/release.yml) builds the Windows, macOS
(Apple Silicon and Intel) and Linux installers. Pushing the tag of the version in
`package.json`, such as `v1.4.0`, also publishes them as a GitHub Release, with
[`.github/release-notes.md`](../.github/release-notes.md) and a build attestation,
but only if every build and its tests passed. If one failed, re-run it. Running it by hand
only builds the installers, as a packaging check. Nothing is signed.

The tests also compare the app with `compose.yaml`, `compose.seedbox.yaml`,
`services/` and `.env.example`, and cover `media-gateway/`, the scripts and the
workflows. Changing any of those starts `gui.yml` too.

Actions are pinned by commit and images by digest. Dependabot proposes updates
once a month. It cannot read `services/`, so for images it changes
`.github/images/compose.yaml`; run `node scripts/image-pins.js --write` on its branch
to copy the new digests to where they are used.

### Architecture

Plain JavaScript (CommonJS) with no build step.

```text
src/core/        no Electron code; usable from Node directly
  config.js      product name, services, presets
  providers.js   VPN providers: fields, steps, drawbacks, port handling
  seedbox.js     seedbox providers, form checks, key creation, pull status
  wiring.js      connecting the apps through their APIs, idempotently
  fields.js      checks for single settings
  leak.js        reads the answer of the leak test
  env.js         reading and writing .env, key checks, hiding secrets
  docker.js      Docker checks, running Compose, ports, disk space
  install.js     install, verify, back up, restore, uninstall
  cleaninstall.js  what a new version replaces, by the rules in build/installer.nsh
  health.js      container states → plain-language status
  errors.js      error text → explanation and suggested fix
  mock.js        demo backend
src/main/
  main.js        window, permissions, links, desktop dialogs
  preload.js     the fixed list of requests the window may make
  validate.js    checks every request before anything acts on it
  backend.js     what each request does; no Electron code
  demo.js        the same requests answered with sample data
  vpn.js         VPN form rules, port status and expiry, what the window may show
  protection.js  decides when "protected" may be said
  problems.js    errors → what the window shows, secrets removed
  stages.js      progress steps and their names
  settings.js    remembers the install folder, and provider
  links.js       websites that may open in the browser
src/renderer/    the window: one HTML page, one stylesheet, three scripts
build/           app icon, and installer.nsh for the clean install on Windows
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
  healthy, qBittorrent is running, and there is a port: in Gluetun's logs, or
  entered by hand and not past its last day. An entered port is always described
  as untested. Without port forwarding it is never the verdict. The app also needs the qBittorrent page to answer before it says so on screen.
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

### Setup files and accumulation

On launch and when you use Connect my apps, supplied files are compared with bundled copies; stale/missing are backed up to `backups/stack-files-<date>` and replaced. Help lists old installers, quarantine, backups and logs with sizes; removal asks first, keeps the newest backup, the app you are running and any installer that is not clearly older, and never touches config, .env or media.

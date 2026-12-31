**Stack Setup** is a desktop app that installs and looks after the
qBittorrent and media stack in this repository, without using a terminal.
Downloads happen either on your computer behind a VPN — ProtonVPN, Private
Internet Access, AirVPN, Windscribe, Mullvad or IVPN — or on a seedbox, with
finished files copied home over an encrypted SSH connection. Six seedbox
providers are compared in the app, best fit first. Jellyfin and Plex are both
offered as the media player; pick either, both or neither.

What changed in this version is in the
[changelog](../blob/main/CHANGELOG.md).

> [!NOTE]
> **Maintained ad hoc, as and when I feel the need.** Updates land when I
> need them; there is no schedule and no support promise. You're welcome
> to fork it.

## Which file do I download?

| Your system | File |
|---|---|
| Windows (x64) | `Stack-Setup-*-x64.exe` |
| Mac with Apple Silicon (M1 or newer) | `Stack-Setup-*-arm64.dmg` |
| Mac with Intel | `Stack-Setup-*-x64.dmg` |
| Linux (x64) | `Stack-Setup-*-x86_64.AppImage` |

There is no build for Windows on ARM or Linux on ARM.

## Before you install

- **The installers are not signed or notarised.** Signing is planned, not set
  up. The app installs an update only if it matches the checksum published here,
  which shows that it arrived unchanged, not who made it. It cannot return to
  the older version by itself. Each installer also has a build attestation:
  `gh attestation verify <file> --repo torrentsec/torrent-vpn-stack` shows that this
  repository's release workflow made it. Because nothing is signed, your system will warn you
  or refuse to open them at first. Only go past a warning if you trust where
  the file came from. The [app README](../blob/main/gui/README.md#get-the-app)
  explains each warning and how to get past it.
- **You still need Docker** (Docker Desktop includes Compose; the app links to
  Docker's instructions but does not install it) **and either a paid VPN plan**
  from one of the six providers **or a seedbox** with SSH key sign-in and
  qBittorrent. No free privacy-first VPN offers the incoming connections that
  seeding needs, and a seedbox provider can see your torrent traffic and files.
- **What is tested.** The Windows installer is installed, started and
  uninstalled in CI on every release, and nothing is published unless every platform
  builds and passes the tests. The macOS and Linux builds are only built
  there, never started. The app has been used in seedbox mode on a real Windows
  machine, with Sonarr and Plex. Everything else is tested against a simulated
  Docker, `ssh` and app APIs, and no real VPN is used in CI: not every VPN provider, seedbox provider or Usenet
  provider has been tried with it.
  The automatic app wiring reports each step from the app's own response, and
  steps that need a person are labelled as such.
  See [Limitations](../blob/main/gui/README.md#limitations).

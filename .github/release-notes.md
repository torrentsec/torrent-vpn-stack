**Stack Setup** is a desktop app that installs and looks after the
qBittorrent and media stack in this repository, without using a terminal.
Downloads happen either on your computer behind a VPN — ProtonVPN, Private
Internet Access, AirVPN, Windscribe, Mullvad or IVPN — or on a seedbox, with
finished files copied home over an encrypted SSH connection. Six seedbox
providers are compared in the app, best fit first. Jellyfin and Plex are both
offered as the media player; pick either, both or neither.

New in 0.2.1: the Windows app now launches. The 0.2.0 Windows
installer shipped a broken app binary; CI now installs, launches and
uninstalls the Windows build on every release so that cannot recur.

New in 0.2.0: the app now connects everything for you — download folders and
categories, download clients, library folders, shared search sources — and
reports each step. SABnzbd (Usenet), Recyclarr (TRaSH quality profiles,
opt-in because it overwrites them) and Autoheal (restarts stuck apps, opt-in
because it needs full Docker access) join the optional apps. Backups can be
restored from the dashboard, and Jellyfin/Plex hardware transcoding can be
turned on there too (Linux only).

> [!NOTE]
> **Maintained ad hoc, as and when I feel the need.** Updates land when I
> need them; there is no schedule and no support promise. You're welcome
> to fork it.

## Which file do I download?

| Your system | File |
|---|---|
| Windows | `Stack-Setup-*.exe` |
| Mac with Apple Silicon (M1 or newer) | `Stack-Setup-*-arm64.dmg` |
| Mac with Intel | `Stack-Setup-*-x64.dmg` |
| Linux | `Stack-Setup-*.AppImage` |

## Before you install

- **The installers are not signed or notarised**, so your system will warn you
  or refuse to open them at first. Only go past a warning if you trust where
  the file came from. The [app README](../blob/main/gui/README.md#get-the-app)
  explains each warning and how to get past it.
- **You still need Docker** (Docker Desktop includes Compose; the app links to
  Docker's instructions but does not install it) **and either a paid VPN plan**
  from one of the six providers **or a seedbox** with SSH key sign-in and
  qBittorrent. No free privacy-first VPN offers the incoming connections that
  seeding needs, and a seedbox provider can see your torrent traffic and files.
- **The Windows installer is tested** — install, launch and uninstall run
  in CI on every release, and 0.2.2 was verified end to end on a real
  Windows machine — **but the app has not been tested against a live
  stack.** Its tests use a
  simulated Docker, a simulated `ssh` and simulated app APIs; no real VPN
  account, seedbox, Plex server or Usenet provider has been tested with it.
  The automatic app wiring reports each step from the app's own response, and
  steps that need a person are labelled as such.
  See [Limitations](../blob/main/gui/README.md#limitations).

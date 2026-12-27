**Stack Setup** is a desktop app that installs and looks after the
qBittorrent + VPN + media stack in this repository, without using a terminal.
It works with six VPN providers: ProtonVPN, AirVPN, Private Internet Access,
Windscribe, Mullvad and IVPN.

> [!WARNING]
> **This repository is no longer maintained.** The app is provided as-is and
> will not receive updates, fixes or support. You're welcome to fork it.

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
  Docker's instructions but does not install it) **and a paid VPN plan** from
  one of the six providers. No free privacy-first VPN offers the incoming
  connections that seeding needs.
- **The app has not been tested against a live stack.** Its tests use a
  simulated Docker. Connecting the *arr apps to each other is still manual.
  See [Limitations](../blob/main/gui/README.md#limitations).

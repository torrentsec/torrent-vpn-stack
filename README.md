<div align="right">
  <details>
    <summary >🌐 Language</summary>
    <div>
      <div align="center">
        <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=en">English</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=zh-CN">简体中文</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=zh-TW">繁體中文</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=ja">日本語</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=ko">한국어</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=hi">हिन्दी</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=th">ไทย</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=fr">Français</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=de">Deutsch</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=es">Español</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=it">Italiano</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=ru">Русский</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=pt">Português</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=nl">Nederlands</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=pl">Polski</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=ar">العربية</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=fa">فارسی</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=tr">Türkçe</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=vi">Tiếng Việt</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=id">Bahasa Indonesia</a>
        | <a href="https://openaitx.github.io/view.html?user=torrentsec&project=torrent-vpn-stack&lang=as">অসমীয়া</a>
      </div>
    </div>
  </details>
</div>

# Torrent VPN stack: qBittorrent behind a VPN, plus *arr apps, in Docker

[![Release](https://img.shields.io/github/v/release/torrentsec/torrent-vpn-stack)](https://github.com/torrentsec/torrent-vpn-stack/releases)
[![Validate](https://github.com/torrentsec/torrent-vpn-stack/actions/workflows/validate.yml/badge.svg)](https://github.com/torrentsec/torrent-vpn-stack/actions/workflows/validate.yml)
[![Desktop app](https://github.com/torrentsec/torrent-vpn-stack/actions/workflows/gui.yml/badge.svg)](https://github.com/torrentsec/torrent-vpn-stack/actions/workflows/gui.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**[Download Stack Setup](https://github.com/torrentsec/torrent-vpn-stack/releases/latest)** — Windows `.exe`, macOS `.dmg` (Apple Silicon and Intel), Linux `.AppImage` (x64). Installers are unsigned; see [Desktop app](#desktop-app-guided-setup).

> [!NOTE]
> **Maintained ad hoc, as and when I feel the need.** Updates and fixes land
> when I need them or something breaks for me; there is no schedule and no
> support promise. Issues and pull requests are welcome and may be answered
> when I next pick this up. You're welcome to fork it and adapt it to your
> needs.

A modular Docker Compose stack with a desktop app to install and look after it:

- **Two download modes:** qBittorrent on this computer behind a VPN (the
  default, described next), or qBittorrent on a rented server, with finished
  files copied here. The second is [seedbox mode](#seedbox-mode).
- **In VPN mode, always on:** qBittorrent, with all of its traffic forced
  through a VPN by [Gluetun](https://github.com/qdm12/gluetun). ProtonVPN is
  the default, and [five others](#vpn-providers) can be used instead. With
  ProtonVPN and Private Internet Access, the forwarded port is synced into
  qBittorrent automatically. In seedbox mode, the always-on app here is the
  service that copies finished files home.
- **Optional:** Prowlarr, Byparr, Sonarr, Radarr, Lidarr, Bazarr,
  Jellyfin, Plex, Seerr, SABnzbd (Usenet), Recyclarr, Autoheal and Watchtower.
- **Two ways to set it up:** the [desktop app](#desktop-app-guided-setup),
  which guides you step by step without a terminal, or the
  [terminal quick start](#quick-start-terminal) below, editing `.env` yourself.
  Both produce the same stack, and you can switch between them later. Either
  download mode can be set up either way.

## Contents

- [Who this is for](#who-this-is-for)
- [Desktop app (guided setup)](#desktop-app-guided-setup)
- [Quick start (terminal)](#quick-start-terminal)
- [VPN providers](#vpn-providers)
- [VPN or seedbox: which suits you?](#vpn-or-seedbox-which-suits-you)
- [Seedbox mode](#seedbox-mode)
- [Choosing services](#choosing-services)
- [How it fits together](#how-it-fits-together)
- [Wiring the apps together](#wiring-the-apps-together)
- [Configuration reference](#configuration-reference)
- [Everyday commands](#everyday-commands)
- [Indexers, including Korean sources](#indexers-including-korean-sources)
- [Library naming for Plex and Jellyfin](#library-naming-for-plex-and-jellyfin)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Contributing](#contributing)
- [Upgrading from older versions](#upgrading-from-older-versions)
- [Repository layout](#repository-layout)

## Who this is for

A good fit if you want a home media library without hand-editing Compose
files, or a seedbox and a home library that work as one system. Probably not
if you already maintain a Compose setup you like, or need a long-proven tool.

| Alternative | Better when you want | This stack's difference |
|---|---|---|
| Manual Docker Compose guides | Full control and understanding | A guided desktop app instead of hand-edited files, with the same Compose underneath |
| [TRaSH Guides](https://trash-guides.info/) | Detailed quality and folder advice | Installs and wires the apps; Recyclarr can sync TRaSH quality profiles |
| Swizzin / seedbox panels | To manage apps on the seedbox itself | Focuses on the home side: copying finished files home, importing, seeding rules |
| Umbrel / CasaOS | A general home server with many kinds of apps | Does one job — media — with VPN or seedbox downloading |

Those projects are more established. The case here is narrow: one guided
installer covering the media apps and either download route, with honest
status reporting instead of silent failure.

## Desktop app (guided setup)

[`gui/`](gui/README.md) contains **Stack Setup**, a desktop app for people who
would rather not use a terminal. It checks Docker is ready, helps you choose
between VPN mode and seedbox mode, then compare the
[six VPN providers](#vpn-providers) or
[six seedbox providers](#seedbox-providers) and enter the details for the one
you use. For a seedbox it can create an SSH key, test the sign-in and completed
folder, and record the seedbox's identity. It asks which apps you want — Jellyfin,
Plex, both or neither — and where files should live, then downloads, starts and
checks everything. A demo mode with sample data lets you look around first; it
installs nothing.

Afterwards the app is a multi-page home for the stack (Calm Harbour theme):

- **Home** — one plain-words status (“Not turned on yet”, “On and
  protected”, “On — downloads on your seedbox”), start/stop everything, and
  summary cards for Downloads, Media library and your connection.
- **Downloads** — live cards with a large percentage, stage, speed (MB/s),
  time left and copied size for each download, a summary strip with total
  speed, and a count badge in the navigation. Bars glide between confirmed
  values and stop (never ahead of a check, never during a stall),
  and the list is stabilised between checks, so a briefly unreachable app
  or empty queue does not make downloads come and go. Includes copies
  staging on a separate drive mounted
  in `compose.override.yaml`, and the final import copy into your library
  when staging and the library are on different drives (a hardlink is
  impossible across drives, so Sonarr/Radarr copy; neither app reports
  that copy, so Stack Setup measures the destination file growing in the
  library folder — percentage, speed and time left, or no percentage at
  all if the file cannot be seen); expandable
  details show connection, protocol, host, transport (HTTPS streams or SFTP),
  sizes, category, quality, indexer, paths and hash. Unknown values say
  “Not reported”, never a guess.
- **Apps** — per-app Open / Restart / Stop, change which apps are installed,
  and **Connect my apps**, which wires download clients, categories, root
  folders, Prowlarr sync, Bazarr and Recyclarr, reporting each step. In
  seedbox mode you enter the seedbox qBittorrent password once; tick
  **Remember** and it is stored in `.env` (treat that file as a secret) and
  used to derive the segmented-HTTPS copy settings. If your seedbox has a
  different sign-in for downloads, enter that too.
- **Connection** — VPN or seedbox status, provider details, forwarded-port
  expiry warnings.
- **Settings** — app version with **Check for updates** (installs a newer
  Stack Setup from GitHub Releases once its published checksum matches,
  keeping your settings, setup, downloads and media; there is no automatic
  return to the older version), back up, restore, hardware transcoding, uninstall
  (kept apart at the bottom).
- **Activity** — plain problems first, technical log collapsed, secrets hidden.
- **Help** — checks, guidance links, and a rubbish-collection view listing
  accumulated old installers, quarantine folders, backups and logs with
  sizes, for safe removal (newest backup kept; config, `.env` and media
  never touched).

![Stack Setup Home page](docs/images/home.png)

![Stack Setup Downloads page](docs/images/downloads.png)

You still need Docker (the app links to Docker's instructions but does not
install it for you) and either a **paid** VPN plan or a seedbox. Two honest
limits:

- **Installers are unsigned.** Download one from the
  [Releases page](https://github.com/torrentsec/torrent-vpn-stack/releases)
  (Windows `.exe`, macOS `.dmg` for Apple Silicon and Intel, Linux
  `.AppImage`), or [build the app yourself](gui/README.md#build-an-installer).
  They are not signed or notarised (signing is planned, not set up), so your
  system may warn you before opening one; the [app README](gui/README.md#get-the-app) explains each warning.
  The Windows installer leaves a desktop shortcut (untick the box to opt
  out), and Settings in the app can check GitHub Releases and download and
  install a newer Stack Setup, so later updates need no manual download.
- **What is proven, and what is not.** The Windows installer is tested in CI
  (install, launch, uninstall) and the app has been used end to end on a real
  Windows machine in seedbox mode: guided setup, Connect my apps, segmented
  HTTPS/SFTP copies home, Sonarr import and Plex playback. The test suite
  still simulates Docker and app APIs for most wiring,
  so live VPN sign-in for every provider, every seedbox provider's HTTPS
  layout, Plex claim, and Usenet wiring are **not** all proven against real
  accounts — wiring is tested against fake-HTTP APIs, and any HTTPS copy
  failure falls back to SFTP. A release is published only once the builds and
  tests of every platform have passed. [Limitations](gui/README.md#limitations)
  lists the rest.

## Quick start (terminal)

You need Docker with the Compose plugin, v2.24 or newer, and a **paid** VPN
plan. The steps below use ProtonVPN, whose free plan has no port forwarding. For
a different VPN, use [VPN providers](#vpn-providers) in place of step 1.

```sh
git clone https://github.com/torrentsec/torrent-vpn-stack.git
cd torrent-vpn-stack
./scripts/setup.sh
```

`setup.sh` creates `.env`, generates the Gluetun and Recyclarr API keys, and creates
the `config/` and `data/` folders with the right owner. It keeps your settings and
files, so you can re-run it safely.

1. **Get a WireGuard key.** Open
   <https://account.proton.me/u/0/vpn/WireGuard>, enable **NAT-PMP (Port
   Forwarding)**, and create a config for any server. Copy its `PrivateKey`
   into `WIREGUARD_PRIVATE_KEY` in `.env`.
2. **Pick your services.** Set `COMPOSE_PROFILES` in `.env` (see
   [Choosing services](#choosing-services)).
3. **Start the stack, and check that nothing gets past the VPN:**

   ```sh
   docker compose up -d --remove-orphans
   ./scripts/leak-test.sh
   ```

   The [leak test](#check-for-leaks) needs the VPN to be connected, which can
   take a minute.

4. **First login to qBittorrent.** Open <http://localhost:8080>. The user is
   `admin`; get the temporary password with
   `docker logs qbittorrent 2>&1 | grep -i password`. Then, under
   **Tools → Options**:
   - **Web UI:** set a permanent password. Then put the username and password
     in `QBT_USERNAME` and `QBT_PASSWORD` in `.env` and run
     `docker compose up -d --remove-orphans`; the port-sync mod signs in with them. **Bypass
     authentication for clients on localhost** also works, but only use it
     while `BIND_ADDRESS` is `127.0.0.1`. With AirVPN, Windscribe, Mullvad and IVPN the mod
     is off, so you can skip this second part.
   - **Downloads:** set **Default Save Path** to `/data/torrents`. Enable
     **Keep incomplete torrents in** and set it to
     `/data/torrents/incomplete`.
   - **Connection** (AirVPN and Windscribe only): set the port for incoming
     connections to your `FORWARDED_PORT`, and turn off UPnP / NAT-PMP.

## VPN providers

No free privacy-first VPN offers port forwarding, and all six of these cost
money. Without a forwarded port, downloads work but seeding is slower, because
other people can't connect to you. Prices and claims were checked in
December 2026.

| Provider | Incoming connections (port forwarding) | Price | Privacy | Drawbacks |
|----------|----------------------|-------|---------|-----------|
| **ProtonVPN** (default) | Automatic: a port is set up for you | Paid plan needed | – | No port forwarding on the free plan; the key must be made with NAT-PMP on |
| **AirVPN** | A port you reserve once and keep | About €2.75/month on the 3-year plan; three-day pass €2 | Open-source client, RAM-only servers | Italy (14 Eyes), no independent no-logs audit, small network, not sold to residents of Italy |
| **Private Internet Access** | Automatic: a port is set up for you, outside the US only | About $2/month long-term; renews at about $57/year | No-logs claim audited by Deloitte | US company owned by Kape Technologies, email required |
| **Windscribe** | A port you replace every 7 days (Pro), or keep with a static IP ($24/year) | Build-A-Plan from $3/month; Pro $69/year | Open-source clients, RAM-only servers | Canada (5 Eyes), no dedicated no-logs audit, keeps a 30-day data counter and last-activity time |
| **Mullvad** | **None** (removed in 2023) | €5/month | No email, cash or Monero, RAM-only servers, published audits | Slower seeding |
| **IVPN** | **None** (removed in September 2023) | $6/month or $60/year | No email, cash or Monero, open-source apps, annual Cure53 audits, Gibraltar | Slower seeding |

To use one of the others:

1. In `.env`, set `VPN_PROVIDER` and the four settings below it to match your
   provider's row in the comments, then fill in the fields listed for it.
   Clear any server filters left over from another provider.
2. Run `./scripts/setup.sh` again. It lists anything that is missing.
3. **AirVPN and Windscribe:** get a port on the provider's website and put it in
   `FORWARDED_PORT`. Once the stack is running, enter the same number in
   qBittorrent under **Tools → Options → Connection**, as the port used for
   incoming connections. Do both again whenever the port changes.
4. Run `docker compose up -d --remove-orphans`, then `./scripts/leak-test.sh`.

The forwarded port must differ from `QBT_WEBUI_PORT`, or the qBittorrent page is
open to the internet, and neither can be 8000 or 9999, which Gluetun uses itself.
`scripts/setup.sh` and the desktop app check this. If ProtonVPN or Private Internet
Access happens to pick the page's port, the desktop app says so; restart Gluetun
and qBittorrent for another one.

Private Internet Access uses OpenVPN here, because Gluetun doesn't support its
WireGuard servers.

## VPN or seedbox: which suits you?

Both modes end in the same place: files in `data/torrents/`, imported into
`data/media/`, played by Jellyfin or Plex. They differ in where the torrenting
happens. In **VPN mode** qBittorrent runs on this computer, forced through a
VPN. In **seedbox mode** qBittorrent runs on a rented server, and finished
files are copied here over an encrypted SSH connection.

| | VPN mode (default) | Seedbox mode |
|---|--------------------|--------------|
| Seeding | Depends on the provider. With port forwarding (ProtonVPN, AirVPN, Private Internet Access, Windscribe) other people can connect to you; without it (Mullvad, IVPN) seeding is slower. | Full seeding. The seedbox has a public address and open ports, so connectability is never the problem. |
| Cost | A VPN plan, roughly €3–6 a month for one with port forwarding. | A seedbox, roughly €5–15 a month for a useful amount of storage. No VPN plan needed. |
| Storage | Your own disks, as large as you like. | Capped by the plan, commonly 1–10 TB. You also need room at home for the library itself. |
| Speed to your library | Files are already here when they finish. | Everything transfers twice: to the seedbox, then home. A film is watchable later, and the pull uses your home bandwidth. |
| Privacy and trust | Your home IP address is hidden from the swarm by the VPN. You trust the VPN provider's no-logs claims; the good ones are audited. | Your home IP address never appears in the swarm at all. But the seedbox provider can see your torrent traffic and files, and no seedbox is a privacy tool. Jurisdiction varies by provider. |
| Home connection | Seeding uses your upload, all day. Behind CGNAT (a shared address from your internet provider) incoming connections may not work even with a forwarded VPN port. | Seeding uses none of your upload. CGNAT at home does not matter. |
| Machine off | Downloads and seeding stop when this computer is off or asleep. | The seedbox keeps downloading and seeding. Files are pulled next time this computer is on. |
| Complexity | One plan, one key, everything local. | Two systems to set up: qBittorrent and folders on the seedbox, SSH key, API address, remote path mapping. More to go wrong, and shared seedboxes may restrict SSH or API access. |

**Choose VPN mode if** you want everything on your own hardware, your computer
is on most of the time, you have plenty of disk space, and you are happy paying
for a VPN with port forwarding. It is the simpler setup and the default.

**Choose seedbox mode if** seeding matters to you (for example, private
trackers with ratio rules — check the tracker's seedbox rules first), your
home upload is slow or capped, you are behind CGNAT, your computer is often
off, or you do not want torrent traffic on your home connection at all. Accept
the monthly cost, the storage cap and the wait while files copy home.

## Seedbox mode

A seedbox is a rented server that runs qBittorrent for you. In this mode nothing
torrents from your home: Sonarr, Radarr and Lidarr send downloads to the
seedbox, and a small service called `seedbox-pull` copies the finished files into
`data/torrents/`. Listing uses SFTP, encrypted by SSH; file copies can use
segmented HTTPS (parallel range requests) when configured, with SFTP as
fallback. Importing into
`data/media/` then works as in VPN mode. Gluetun and the local qBittorrent don't
run, and you don't need a VPN plan.

| Better than VPN mode | Worse than VPN mode |
|----------------------|---------------------|
| Seeding works fully: the seedbox has a public address and open ports. | It costs money every month, usually with a storage limit. |
| It works when your internet provider shares one address between customers (CGNAT). | Everything is transferred twice: to the seedbox, then to you. |
| Your home IP address never appears to other people in a torrent. | The seedbox provider can see your traffic and files. |
| Seeding uses none of your home upload. | Shared seedboxes may restrict SSH or access to qBittorrent's API. Check before you pay. |

### Seedbox providers

Six well-regarded providers, ordered by how well they fit this stack: SSH
sign-in with a key, qBittorrent, and a qBittorrent address Sonarr and Radarr
can reach from home. Prices were checked in December 2026 and change; storage
and traffic are for the cheapest useful plan unless stated.

| Provider | Price from | Storage | Traffic | SSH and API | Drawbacks |
|----------|-----------|---------|---------|-------------|-----------|
| **Ultra.cc** | €6.50/month | 1 TB (€10.95 for 2 TB, €13.95 for 4 TB) | Downloads unmetered; upload 2 TB, then throttled. SFTP transfers home do not count toward the upload allowance. | SSH on every plan (no root). qBittorrent address documented: your host on port 443, URL base `/qbittorrent`, SSL on. Netherlands, Canada or Singapore. | Upload cap limits seeding on cheap plans. No root or Docker. |
| **Seedhost.eu** | €5/month | 2 TB, about €2.25 per TB | Hard monthly cap (2 TB on the €5 plan), then outgoing speed drops to 30 Mbps. Assume the copy home counts toward the cap. | SSH except on the cheapest HD1 plan, which cannot be used here. qBittorrent address documented: your server on port 443, URL base `/your-user/qbittorrent`, SSL on. Amsterdam. | Traffic caps bite on cheap plans. No root on shared plans. Some tiers sell out. |
| **Pulsed Media** | €6.99/month | 2 TB with RAID5 (€8.99 for the 10 Gbps version, €24.99 for 12 TB) | Monthly allowance, then 100 Mbps. | SSH and qBittorrent included. Confirm the exact qBittorrent address form with them before paying. Finland only, so EU law applies. | Confusing range of product lines. Finland only. |
| **Whatbox** | €14/month | 3.9 TB | 10 TB upload, then 100 Mbps. Downloads unmetered. | Full SSH shell (no root), qBittorrent from their panel with a web address. Netherlands, US or Singapore. Canadian company with a strong support reputation. | No cheap entry plan. No RAID, so a disk failure loses the slot's files. |
| **Feral Hosting** | £10/month | 1 TB (£20 for 2 TB, £60 for 8 TB) | Unlimited, the best here for long seeding. | SSH on every slot. qBittorrent and the *arr apps are installed by hand over SSH from their wiki, so expect the most setup work. UK company, servers in the Netherlands. | Expensive per TB. Unlimited traffic on a shared server means busy neighbours. Card or bitcoin only. |
| **RapidSeedbox** | $19/month (Premium) | 1.2 TB | Unlimited within a fair-use policy. | Premium plans have root SSH and a dedicated IP address, so the qBittorrent address is straightforward. France or Netherlands; the company is in Hong Kong/Seychelles. | Premium is expensive per TB. **Their cheap Lean plans ($5–15) have no SSH shell, so this stack's key-based copying cannot be set up on them.** |

Whichever you pick: these are shared servers unless stated, so neighbours
affect disk and network speed. Seeding upload counts toward traffic caps
everywhere. Private trackers have their own seedbox rules — some ban shared
addresses or want the seedbox address registered — so check before paying.
And the provider can see your torrent traffic and files; pick a jurisdiction
you are comfortable with.

### Set it up

You need a seedbox with qBittorrent, SSH or SFTP sign-in **with a
key**, and a qBittorrent address you can reach from home.

The [desktop app](#desktop-app-guided-setup) can do the local half: choose
**On a seedbox**, pick your provider, arrange the folders in step 1 below, then
enter the address, user, completed folder and qBittorrent address. It can create
a key for you or copy in a key file you choose, tests the connection before
installing, records the seedbox's identity from that first test, and shows the
fingerprint to compare with your provider's. That first recording is
trust-on-first-use: if the fingerprint does not match what your provider
publishes, do not continue. Connect my apps asks for the seedbox qBittorrent
password once to wire Sonarr/Radarr; it is stored only if you tick
**Remember**, in `.env`, where it also enables segmented HTTPS copies. If your
seedbox uses a different sign-in for HTTPS downloads, as Seedhost can, fill in
the two **Downloads … (if different)** fields as well.
The terminal steps below do the same job by hand.

1. **Arrange the folders on the seedbox.** In the seedbox's qBittorrent, under
   **Tools → Options → Downloads**:
   - Set **Default Save Path** to a folder for completed downloads only, for
     example `/downloads/completed`.
   - Enable **Keep incomplete torrents in** and choose a folder *outside* it,
     such as `/downloads/incomplete`.
   - Set **Default Torrent Management Mode** to **Automatic**. Then add the
     categories `tv`, `movies` and `music`, with the save paths
     `/downloads/completed/tv`, `/downloads/completed/movies` and
     `/downloads/completed/music`.
2. **Create `.env` and the folders,** if you haven't yet, with
   `./scripts/setup.sh`.
3. **Fill in `.env`:**

   ```ini
   DOWNLOAD_MODE=seedbox
   COMPOSE_FILE=compose.seedbox.yaml
   SEEDBOX_HOST=seedbox.example.com
   SEEDBOX_PORT=22
   SEEDBOX_USER=your-user
   SEEDBOX_REMOTE_DIR=/downloads/completed
   ```

   `COMPOSE_FILE` is what selects this mode, and is commented out in
   `.env.example`. It replaces `compose.yaml`; never list both files. Choose
   apps in `COMPOSE_PROFILES` as usual.
4. **Run `./scripts/setup.sh` again.** It creates `config/seedbox-pull/` and
   lists what is still missing.
5. **Make an SSH key** without a passphrase, and add the `.pub` file to your
   seedbox account:

   ```sh
   ssh-keygen -t ed25519 -N "" -f config/seedbox-pull/id_ed25519
   ```

   To use a key you already have, set `SEEDBOX_KEY_FILE` to its path. The `PUID`
   user must be able to read it.
6. **Record the seedbox's identity,** so that nobody can pose as it:

   ```sh
   ssh-keyscan -p 22 seedbox.example.com > config/seedbox-pull/known_hosts
   ssh-keygen -lf config/seedbox-pull/known_hosts
   ```

   Compare the fingerprints this prints with the ones your provider publishes,
   or ask them. **Don't skip this:** the first command trusts whichever server
   answers. Nothing is pulled until this file exists.
7. **Check and start:**

   ```sh
   ./scripts/setup.sh        # should end with "Ready"
   docker compose up -d --remove-orphans
   docker compose logs -f seedbox-pull
   ```

   If you were using VPN mode, `--remove-orphans` removes the Gluetun and
   qBittorrent containers. Their settings and your downloads are kept.

To go back to VPN mode, set `DOWNLOAD_MODE=vpn`, comment out `COMPOSE_FILE`, run
the same `up` command, and point the apps at `gluetun` again.

### Connect the apps

Use these in place of the qBittorrent row in
[Wiring the apps together](#wiring-the-apps-together). Everything else there,
including the root folders, stays the same.

| In | Add | Value |
|----|-----|-------|
| Sonarr/Radarr/Lidarr | Settings → Download Clients → qBittorrent | The seedbox's qBittorrent host, port, username and password. Turn on **Use SSL** if its address starts with `https`, and put any path after the host in **URL Base**. Category `tv` / `movies` / `music`. |
| Sonarr/Radarr/Lidarr | Settings → Download Clients → Remote Path Mappings | **Host:** the same host as above. **Remote Path:** the completed folder as qBittorrent shows it, such as `/downloads/completed/`. **Local Path:** `/data/torrents/` |

`SEEDBOX_QBT_URL` and `SEEDBOX_QBT_USERNAME` in `.env` hold that address and
user. The desktop app uses them to connect your apps, and the pull service uses
them for [torrent cleanup](docs/seedbox.md) if you turn that on.
`SEEDBOX_QBT_PASSWORD` is present only if you ticked Remember in Connect my apps
or typed it there. Saving it deletes nothing by itself. The address must start
with `https://`, because the password is sent over the internet; plain `http://`
addresses are refused.

### How pulling works

- **Faster copies over HTTPS (optional).** Set `SEEDBOX_HTTP_BASE`,
  `SEEDBOX_HTTP_USER` and `SEEDBOX_HTTP_PASSWORD` and files are copied with
  parallel HTTPS range requests with adaptive stream count
  (`SEEDBOX_HTTP_STREAMS` is the ceiling, default 16)
  instead of single-stream SFTP. Many providers expose completed files at
  `https://host/<user>/downloads` with basic auth (the Seedhost pattern); the
  desktop app fills these in when you tick "remember" for the seedbox
  qBittorrent password, deriving the base from the qBittorrent address.
  Some seedboxes use a different password for downloads than for qBittorrent,
  so HTTPS copies are refused and fall back to SFTP. Enter it under **Downloads password (if
  different)** in Connect my apps with Remember ticked, and the username too if
  that differs. Leaving the password blank later keeps the saved one; to go
  back to a single password, enter the qBittorrent password there. Then run
  `docker compose up -d --remove-orphans` in the install folder so the copier picks it up.
  Sign-in is sent as an HTTP `Authorization: Basic` header — rclone's http
  backend has no user/password options and silently ignores them, which
  caused 401s and SFTP fallback before v1.0.5; if you see that symptom on an
  older install, update the app (it refreshes the copy script, below) rather
  than re-entering passwords. Passwords containing `$`, `#`, quotes, spaces
  or backslashes are quoted safely in `.env` by the app.
  Listing and remote cleanup always stay on SFTP. If an HTTPS copy fails —
  wrong password, no range support, different provider layout — the rest of that
  cycle uses SFTP and the log says so; nothing is lost, the copy is just slower.
  If it fails again in the next cycle, HTTPS is left alone for ten minutes, then
  longer each time up to six hours, so that a wrong password does not lock your
  account. Restarting `seedbox-pull` tries it again at once. Only `https://`
  addresses are used. Partial settings (some but not all three) leave HTTPS
  off. The password lives in `.env`, so treat that file as a secret.
- **Smart copy scheduling.** Up to `SEEDBOX_PULL_PARALLEL` files copy at
  once (default 2, max 4; SFTP is capped at 2, also when HTTPS copies fall back
  to it, because providers limit simultaneous SSH sessions, and it always uses
  one stream per file).
  Small files (under 16 MB) go first on a single stream; large files follow
  largest-first, so one huge file does not become the straggler. HTTPS
  streams adapt AIMD-style: start at 4, measure each large file's
  throughput, add 2 streams when speed rises more than 10%, drop 2 when it
  falls more than 10%, halve on error, always between 2 and the
  `SEEDBOX_HTTP_STREAMS` ceiling (max 16). State persists in
  `config/seedbox-pull/adaptive.tsv`; the Downloads page Details show parallel
  copies, current streams and adaptive state. A simple `SEEDBOX_BW_LIMIT`
  (such as `10M`) is split fairly across parallel copies; timetable limits
  pass through unchanged. Ledger lines are merged by the parent process
  one at a time, so parallel copies cannot corrupt the ledger.
- **Completed files only.** Every five minutes (`SEEDBOX_PULL_INTERVAL`) it looks
  in the completed folder. Files ending in `.part`, `.partial` or `.!qB` are
  skipped, and so is a file that changed in the last five minutes
  (`SEEDBOX_PULL_MIN_AGE_SECONDS`): qBittorrent can show a file that is still
  downloading there at its full size, and it would be copied twice.
  Subfolders are kept, so `completed/tv` arrives in `data/torrents/tv`.
- **Each file is pulled once.** Pulled files are recorded in
  `config/seedbox-pull/ledger.tsv`. You can delete a local copy after it has been
  imported and it won't come back. A file is pulled again only if its size or
  modification time changes on the seedbox. To pull one again yourself, delete
  its line from the ledger.
- **Copied, not moved.** Files stay on the seedbox and keep seeding.
- **Whole torrents only.** When several files of one torrent folder
  (`tv/Some Show/…`) are waiting, they are gathered in a hidden
  `.seedbox-pull.hold` folder and appear together once all are here, so half a
  season is never imported. `SEEDBOX_HOLD_PARTIAL=off` shows files one by one.
  This works for torrents inside a category folder such as `tv` or `movies`.
- **Stuck and failing copies.** A copy that hardly moves for ten minutes
  (`SEEDBOX_STALL_SECONDS`) is ended and tried again. A file that keeps failing
  waits longer each time, up to six hours, and the status keeps saying so.
- **Nothing is deleted unless you turn it on.** There are three separate
  settings, all off by default, described in [docs/seedbox.md](docs/seedbox.md):
  - `SEEDBOX_TORRENT_CLEANUP=on`, or its own checkbox in Connect my apps,
    deletes a stopped torrent **and its files** from the seedbox once it has
    seeded enough and every file is home.
  - `SEEDBOX_REMOTE_CLEANUP_DAYS` deletes pulled files from the seedbox by age,
    **even if they are still seeding**, so choose a number longer than you want
    to seed.
  - `SEEDBOX_STAGING_CLEANUP_DAYS` deletes the copy in `data/torrents` on this
    computer once your library holds an identical one.

  Before anything is deleted from the seedbox, each file must have been here for
  48 hours (`SEEDBOX_CLEANUP_GRACE_HOURS`) and still be here with the right size,
  or have been deleted by one of the two cleanups of local copies after its import.
- **Private trackers: never cancel or delete a torrent that has not seeded
  enough,** not even one that is half finished or the wrong release. That is
  recorded as a hit and run. Remove it from the Radarr or Sonarr queue *without*
  removing it from the download client, and move it to a folder named `hr-seed`.
  Nothing in such a folder is pulled or cleaned up. Follow
  [the steps](docs/seedbox.md#private-trackers-never-cancel-a-download).
- **Sonarr and Radarr may wait.** They see a download finish on the seedbox
  before it has been copied, and may warn that no files were found until it
  arrives.
- **Local copies stay** in `data/torrents/`, even if an app removes the torrent
  from the seedbox. Imported files are hardlinks, so they use no extra space
  until you delete the one in `data/media/`. With downloads on
  [separate drives](#downloads-on-separate-drives) they are full second copies;
  `SEEDBOX_STAGING_CLEANUP_DAYS` can clear those after some days, or
  `scripts/staging-cleanup.sh` right after each import, once you add it in
  Sonarr and Radarr. See
  [docs/seedbox.md](docs/seedbox.md#right-after-each-import).

`config/seedbox-pull/status` shows the result of the last check and when copying
last worked.

## Choosing services

Each optional service is a [Compose profile](https://docs.docker.com/compose/how-tos/profiles/).
List the ones you want, comma-separated, in `.env`:

```ini
COMPOSE_PROFILES=prowlarr,byparr,sonarr,radarr,jellyfin,seerr
```

`COMPOSE_PROFILES=all` turns on everything except Plex, SABnzbd, Recyclarr,
Autoheal and Watchtower. Each of those is opt-in for a reason: `all` already
includes Jellyfin and few people want two media servers (use `all,plex` for
both); SABnzbd does nothing without a paid Usenet provider; Recyclarr
overwrites quality profiles; Autoheal and Watchtower mount the Docker socket.
After changing the list, run `docker compose up -d --remove-orphans`. That starts
what you added and removes what another mode or an older version left behind.
**Compose does not stop an app you took out of the list,** though. The desktop app
does that for you; in the terminal, `./scripts/setup.sh` names such apps, and
`docker compose --profile '*' rm --stop --force watchtower` removes one. Do this
for Autoheal and Watchtower in particular, because they can control Docker.

**Hardening defaults.** Every container image is pinned by digest, and so is the
add-on that passes the VPN's port to qBittorrent (`PORT_SYNC_MOD`), which is
downloaded when that container is created. What you run therefore changes with
Stack Setup releases, not whenever somebody publishes a new version. Containers drop all
Linux capabilities (adding back only the few an image needs to start),
cannot gain new privileges, get 60 seconds to shut down cleanly, and run
under memory/PID guardrails sized to the job: 2 GB by default, 4 GB for
qBittorrent, Jellyfin and Plex, 1.5 GB for Byparr
(it runs a headless browser), 1 GB for Bazarr and Prowlarr, and 256 MB for
the Watchtower, Recyclarr, Autoheal and media gateway sidecars (with matching PID
caps). Every service has a healthcheck, its own or the one in its image, so
Autoheal can restart a wedged one. Watchtower, if you enable it, only
reports that a newer image exists — updating stays a deliberate Stack
Setup update. Autoheal and Watchtower still mount the Docker socket, which
is root-equivalent on the host; that is why both are opt-in. The media gateway,
Autoheal and `seedbox-pull` cannot change their own system files.

**Memory and processor.** The memory limits are ceilings, not reservations.
Together they come to 21.5 GB for `COMPOSE_PROFILES=all`, more than many computers
have. That is fine in normal use, but if several apps get busy at once on a
small computer, the system can still run out. With 8 GB or less, run fewer apps, or
lower `memory` for the largest in a
[`compose.override.yaml`](#changing-a-service). There is no processor limit, because
Docker refuses to start a container whose limit is higher than the computer has.
Instead Jellyfin, Plex, SABnzbd, the search helpers and the sidecars give way to
the rest when the processor is busy.

**When Gluetun restarts,** qBittorrent has to restart too, because it uses Gluetun's
network. Compose and the desktop app always do both. If Gluetun restarts by itself,
qBittorrent loses its connection (nothing leaks) and turns unhealthy within about
two minutes. Autoheal then restarts it; without Autoheal, run
`docker compose restart gluetun`.

| Profile        | What it does                                       | Web UI |
|----------------|----------------------------------------------------|--------|
| *(always on)*  | **qBittorrent** behind **Gluetun**. In [seedbox mode](#seedbox-mode), **seedbox-pull** instead. | `:8080` (VPN mode) |
| `prowlarr`     | Indexer manager. Feeds every *arr app.             | `:9696` |
| `byparr`       | Gets past Cloudflare challenges for some indexers. | internal only |
| `sonarr`       | TV series                                          | `:8989` |
| `radarr`       | Movies                                             | `:7878` |
| `lidarr`       | Music                                              | `:8686` |
| `bazarr`       | Subtitles for Sonarr and Radarr                    | `:6767` |
| `jellyfin`     | Media server. See [Jellyfin or Plex](#jellyfin-or-plex). | `:8096` |
| `plex`         | Media server. Not part of `all`.                   | `:32400/web` |
| `seerr`        | Request portal that sends requests to Sonarr and Radarr | `:5055` |
| `sabnzbd`      | Usenet downloads. Not part of `all`; needs a paid Usenet provider and an indexer. Does not use the VPN (Usenet is SSL-encrypted to the provider). | `:8085` |
| `recyclarr`    | Syncs TRaSH Guides quality profiles into Sonarr/Radarr, **overwriting** those profiles. Not part of `all`. | none |
| `autoheal`     | Restarts containers whose healthcheck fails. Mounts the Docker socket, so it is opt-in only. | none |
| `watchtower`   | Nightly update checks, report-only: it never recreates a container unattended. Starts again after a host reboot unless you stopped it. Mounts the Docker socket, so it is opt-in only. | none |

**Usenet (SABnzbd).** An alternative to torrents: downloads come from a paid
Usenet provider over SSL, so SABnzbd does not go through the VPN. You also need
an indexer (Prowlarr can feed it). This project does not recommend providers.
Set its `tv`/`movies`/`music` categories to `/data/torrents/tv` and so on, so
imports hardlink like torrent downloads; the desktop app's wiring does this.

**Quality profiles (Recyclarr).** Syncs the TRaSH Guides profiles into Sonarr
and Radarr on a schedule, so automation grabs sensible releases. It
**overwrites** the profiles it manages: edits you make to them in Sonarr/Radarr
will be undone. `scripts/setup.sh` and the desktop app create
`config/recyclarr/recyclarr.yml` from `config-templates/recyclarr.yml`; add your
API keys there before enabling it.

Recyclarr 9 is a server that syncs every day at midnight. It needs
`RECYCLARR_API_KEY`, which `scripts/setup.sh` and the desktop app create, and its
port is not published. It stops if `recyclarr.yml` is invalid; `docker logs recyclarr`
says why. `CRON_SCHEDULE`, if you added it in an override, no longer does anything.

Recyclarr 9 also no longer has the include templates (`- template: ...`) that the
starter config used before v1.4.1, so it cannot sync with that file. The desktop app
replaces an unchanged starter config by itself, keeps its addresses and API keys, and
puts the old file in `backups/`. In the terminal, or if you changed the file:

1. Move `config/recyclarr/recyclarr.yml` out of `config/recyclarr/`.
2. Run `./scripts/setup.sh`, or copy `config-templates/recyclarr.yml` to
   `config/recyclarr/recyclarr.yml`.
3. Copy your API keys, and any changes of your own, into the new file.
4. Run `docker compose restart recyclarr`.

Readarr isn't included because the project has been retired.

### Jellyfin or Plex

Both stream the same library to your TV, phone or browser. Choose either, both or
neither. Both see your media read-only.

| | Jellyfin | Plex |
|---|----------|------|
| **Cost** | Free, with nothing held back | Free to start. Some features need a paid Plex Pass, including hardware transcoding. |
| **Account** | None; users are kept on your server | A Plex account is required |
| **Software** | Open source | Proprietary |
| **Apps** | On most devices, but they vary in polish | Polished, and on almost every device |

**First run of Plex.** Signing in is up to you:

1. Open <http://localhost:32400/web> on the computer that runs the stack, sign in
   with your Plex account and follow the setup.
2. Add libraries from `/data/media/tv`, `/data/media/movies` and
   `/data/media/music`.
3. If Plex doesn't offer to set up your server, stop it, put a token from
   <https://www.plex.tv/claim> in `PLEX_CLAIM` in `.env`, and run
   `docker compose up -d --remove-orphans` right away. The token stops working after a few
   minutes. Empty the setting afterwards.

**On your TV and phone.** Set `BIND_ADDRESS=0.0.0.0`, which opens the other Web UIs
to your network too, so [set their passwords first](#opening-the-apps-to-your-network). In Plex, under **Settings → Network → Custom server access
URLs**, enter `http://` followed by this computer's network address and `:32400`,
because Plex can't see that address from inside its container.

**Away from home.** Plex doesn't go through the VPN; only torrent traffic does.
Remote access needs `BIND_ADDRESS=0.0.0.0` and its own port forward on your
router, from a public port to port 32400 on this computer. The VPN's forwarded
port is for torrents and can't be used. Plex also charges for streaming your own
video away from home, so check its current terms.

**Hardware transcoding** is off by default, because the container won't start
on a computer without the device. On Linux with `/dev/dri` (and a Plex Pass for
Plex), turn on **Faster video conversion** in the desktop app, or set
`HW_TRANSCODING=on` and follow the note in `.env.example` to add the compose
override by hand. Temporary transcoding files are kept in memory;
`services/plex.yaml` explains how to use a disk instead.

## How it fits together

This is VPN mode. [Seedbox mode](#seedbox-mode) has no Gluetun or local
qBittorrent, but uses the same folders.

```text
             internet
                ▲
                │ VPN tunnel (kill switch)
          ┌─────┴─────┐
          │  gluetun  │◄── qbittorrent (shares gluetun's network)
          └─────┬─────┘
                │ http://gluetun:8080
  ┌─────────┬───┴─────┬─────────┐
prowlarr  sonarr   radarr    lidarr ── bazarr, sabnzbd, recyclarr
  │          └────┬────┘
byparr          seerr ── jellyfin, plex
```

- **Only torrent traffic goes through the VPN.** The other apps use your
  normal connection. To send another service through the VPN, give it
  `network_mode: service:gluetun` and move its `ports:` entry onto `gluetun`.
- **One data folder means instant imports.** Everything follows the
  [TRaSH Guides](https://trash-guides.info/File-and-Folder-Structure/) layout,
  so Sonarr and Radarr hardlink finished downloads into the library instead of
  copying them. Seeding keeps working and no extra disk space is used:

  ```text
  data/
  ├── torrents/{incomplete,tv,movies,music}   ← qBittorrent sees only this part
  └── media/{tv,movies,music}                 ← libraries (Jellyfin, Plex: read-only)
  ```

  Downloads can also wait [on separate drives](#downloads-on-separate-drives).

- **Apps only reach the apps they need.** Containers on one Docker network can all
  open each other's pages, so there are five:

  | Network | Who is on it |
  |---|---|
  | `downloads` | Gluetun (with qBittorrent), Prowlarr, Sonarr, Radarr, Lidarr |
  | `apps` | Prowlarr, Sonarr, Radarr, Lidarr, Bazarr, SABnzbd, Recyclarr, media gateway |
  | `helpers` | Prowlarr, Byparr |
  | `requests` | Seerr, Sonarr, Radarr |
  | `players` | Seerr, Jellyfin, Plex |

  Byparr opens web pages for others and has no sign-in, so it
  only sees Prowlarr. Jellyfin and Plex see neither the *arr apps nor
  qBittorrent. Seerr has to reach Sonarr and Radarr, but nothing else on that side.
  This is one layer, not a wall: with `BIND_ADDRESS=0.0.0.0`, and in Docker Desktop
  also without it, containers can reach published pages through this computer
  itself, so keep the sign-ins on.
- **Apps only see the files they need.** qBittorrent and SABnzbd see `torrents/`,
  Bazarr sees `media/`, Jellyfin and Plex see `media/` read-only. Sonarr, Radarr and
  Lidarr need all of `data/` as one mount, because a hardlink cannot cross two.
- **Web UIs are private by default.** They're published on `127.0.0.1`. Set
  `BIND_ADDRESS=0.0.0.0` to reach them from other devices on your network.

### Changing a service

Put your changes in a file named `compose.override.yaml` next to `compose.yaml`, not
in the supplied files, which updates replace. This needs a recent Docker Compose
(checked with 2.40; 2.24.0 refuses it). For example, to let Sonarr and Radarr tell
Plex or Jellyfin about new files (**Settings → Connect**), which the separate
networks otherwise prevent, and to lower a memory limit:

```yaml
services:
  sonarr:
    networks: [players]
  radarr:
    networks: [players]
  jellyfin:
    deploy: { resources: { limits: { memory: 2G } } }
```

The networks are added to the ones an app already has. The players can then reach
Sonarr and Radarr too. Without it, they find new files with their own library scan.
If you set `COMPOSE_FILE`, add the file there: `compose.seedbox.yaml:compose.override.yaml`
(with `;` instead of `:` on Windows).

### Opening the apps to your network

Do this before you set `BIND_ADDRESS` to anything but `127.0.0.1`:

- **Finish the first-time setup of every app.** Bazarr, Jellyfin, Plex, Seerr and
  SABnzbd let whoever opens them first create the owner account.
- **Require a sign-in for everyone.** In Sonarr, Radarr, Lidarr and Prowlarr, under
  **Settings → General → Security**, set **Authentication Required** to **Enabled**.
  In qBittorrent, turn off **Bypass authentication for clients on localhost** and
  save the sign-in in `.env`.

The desktop app does the second part when you install or choose **Connect my
apps**. It keeps a user you created and never relaxes a sign-in you require. The
pages are plain HTTP: use this only on a network you trust.

### Downloads on separate drives

`MOVIES_DATA_DIR` and `TV_DATA_DIR` move only the folders where downloads wait
to be imported. Each is a root folder like `DATA_DIR`:

```sh
DATA_DIR=E:/stack-data
MOVIES_DATA_DIR=D:/stack-data
TV_DATA_DIR=
```

| Files | On this computer | Inside the apps |
|---|---|---|
| Movie downloads | `D:/stack-data/torrents/movies` | `/data/torrents/movies` |
| TV downloads | `E:/stack-data/torrents/tv` | `/data/torrents/tv` |
| Everything else, including libraries | `E:/stack-data` | `/data` |

Paths inside the apps don't change, so categories and remote path mappings stay
as they are.

> [!WARNING]
> **Check the drive's filesystem first.** FAT32 cannot hold a file over 4 GB,
> so a film remux copying to FAT32 staging fails part-way with an
> input/output error, however much free space there is. For a drive shared
> between Mac and Windows use **exFAT** (both read and write it natively, no
> 4 GB limit); NTFS is Windows-only in practice. Reformatting wipes the
> drive, so move anything you need off it first, and restart Docker Desktop
> afterwards if mounts complain.

Before you set or change one:

- **Imports become copies.** Docker mounts the separate folder on its own, and
  hardlinks don't work between two mounts, even on the same drive. For instant
  imports, leave both empty.
- **Existing downloads are not moved.** The apps stop seeing the old
  `torrents/movies` or `torrents/tv` folder. Stop them and move its contents
  to the new one yourself.
- Run `scripts/setup.sh` to create the folders (the desktop app does this when
  it installs), then `docker compose up -d --remove-orphans`.

## Wiring the apps together

The desktop app does this for you: after installing, and whenever you choose
**Connect my apps** on its Apps page, it sets download folders and categories,
adds download clients and library folders, shares Prowlarr search sources,
connects Bazarr, and fills in Recyclarr's API keys. Each step is reported
separately, and entries that work are left alone. One that fails the app's own
connection test is updated with your saved details, if those pass it. Anything that needs a person
(indexers, player sign-in, Seerr) is labelled as your turn. In seedbox mode it
also adds the remote path mapping; the seedbox qBittorrent password is asked
for once and stored only if you tick Remember.

Doing it by hand instead: containers reach each other by service name. The one
exception is qBittorrent, which you reach through **`gluetun`**. In seedbox
mode, see [Connect the apps](#connect-the-apps) for the qBittorrent settings.

| In                  | Add                                    | Address |
|---------------------|----------------------------------------|---------|
| Sonarr/Radarr/Lidarr | Download client → qBittorrent         | Host `gluetun`, port `8080`, category `tv` / `movies` / `music` |
| Sonarr/Radarr/Lidarr | Download client → SABnzbd (if enabled) | Host `sabnzbd`, port `8080`, category `tv` / `movies` / `music` |
| Sonarr/Radarr/Lidarr | Root folder                           | `/data/media/tv`, `/data/media/movies`, `/data/media/music` |
| Prowlarr            | Settings → Apps → Sonarr, Radarr, …    | `http://sonarr:8989`, `http://radarr:7878`, … (Prowlarr server: `http://prowlarr:9696`) |
| Prowlarr            | Settings → Indexers → FlareSolverr (Prowlarr's name for this proxy type) | `http://byparr:8191`, then tag the indexers that need it |
| Bazarr              | Settings → Sonarr / Radarr             | Host `sonarr` / `radarr` |
| Jellyfin or Plex    | Libraries                              | `/data/media/tv`, `/data/media/movies`, `/data/media/music` |
| Seerr               | Jellyfin or Plex                       | `http://jellyfin:8096`, or host `plex` and port `32400` |
| Seerr               | Sonarr, Radarr                         | `sonarr`, `radarr` |

Each app's API key is under **Settings → General** in that app.

## Configuration reference

All settings live in `.env`. The full list with comments is in
[`.env.example`](.env.example).

| Variable | Default | Purpose |
|----------|---------|---------|
| `COMPOSE_PROFILES` | *(empty)* | Optional services to run. |
| `VPN_PROVIDER` | `protonvpn` | See [VPN providers](#vpn-providers). |
| `VPN_TYPE` | `wireguard` | `openvpn` for Private Internet Access. |
| `VPN_PORT_FORWARDING` / `PORT_FORWARD_ONLY` | `on` / `on` | Both `off` unless the provider forwards a port automatically. |
| `PORT_SYNC_MOD` | the port-sync mod, pinned by digest | Passes an automatic port to qBittorrent. Set it to empty to turn it off. |
| `WIREGUARD_PRIVATE_KEY` | *(empty)* | Needed by every provider except Private Internet Access. For ProtonVPN, made with NAT-PMP enabled. |
| `WIREGUARD_ADDRESSES` / `WIREGUARD_PRESHARED_KEY` | *(empty)* | From the provider's config file. ProtonVPN needs neither. |
| `OPENVPN_USER` / `OPENVPN_PASSWORD` | *(empty)* | Private Internet Access sign-in. |
| `SERVER_COUNTRIES` / `SERVER_CITIES` / `SERVER_REGIONS` | any | Server filters, comma-separated. Only use the ones your provider has. |
| `FORWARDED_PORT` / `FORWARDED_PORT_EXPIRES` | *(empty)* | Port from AirVPN or Windscribe, and its last day. Not `QBT_WEBUI_PORT`, 8000 or 9999. |
| `GSP_GTN_API_KEY` | required | Shared secret between Gluetun and the port-sync mod. |
| `QBT_WEBUI_PORT` | `8080` | qBittorrent Web UI port. Not 8000, 9999 or the port of another app. |
| `QBT_USERNAME` / `QBT_PASSWORD` | *(empty)* | Optional qBittorrent login for the port-sync mod. |
| `DOWNLOAD_MODE` | `vpn` | `vpn` or `seedbox`. Tells `scripts/setup.sh` what to check. It doesn't choose what runs. |
| `COMPOSE_FILE` | *(not set)* | Set to `compose.seedbox.yaml` for [seedbox mode](#seedbox-mode). Leave it out for VPN mode. |
| `SEEDBOX_HOST` / `SEEDBOX_PORT` / `SEEDBOX_USER` | *(empty)* / `22` / *(empty)* | SSH address and user of the seedbox. |
| `SEEDBOX_REMOTE_DIR` | *(empty)* | The seedbox's folder of completed downloads, as seen over SFTP. |
| `SEEDBOX_KEY_FILE` | `./config/seedbox-pull/id_ed25519` | SSH private key on this computer, without a passphrase. |
| `SEEDBOX_PULL_INTERVAL` | `300` | Seconds to wait between checks for new files. |
| `SEEDBOX_PULL_MIN_AGE_SECONDS` | `300` | A file must be unchanged this long before it is copied. `0` = do not wait. |
| `SEEDBOX_BW_LIMIT` | *(empty)* | Speed limit in bytes per second, such as `10M`. Empty means no limit. |
| `SEEDBOX_STALL_SECONDS` | `600` | A copy that hardly moves for this long is ended and tried again. |
| `SEEDBOX_HOLD_PARTIAL` | `on` | Show a torrent folder only once all of its files are here. `off` = file by file. |
| `SEEDBOX_LOG_NAMES` | `on` | `off` leaves file and torrent names out of the `seedbox-pull` log and status. Errors while listing the seedbox can still name a folder. |
| `SEEDBOX_DNS` | *(empty)* | DNS server for `seedbox-pull` only, such as `1.1.1.1`. Empty means the one this computer uses. |
| `SEEDBOX_REMOTE_CLEANUP_DAYS` | *(empty: off)* | Deletes pulled files from the seedbox once they are older than this many days. |
| `SEEDBOX_TORRENT_CLEANUP` | `off` | `on` deletes stopped torrents and their files from the seedbox at `SEEDBOX_CLEANUP_RATIO` (`1.5`) or after `SEEDBOX_CLEANUP_SEED_DAYS` (`3.5`). See [docs/seedbox.md](docs/seedbox.md). |
| `SEEDBOX_CLEANUP_GRACE_HOURS` | `48` | Hours a copy must have been here before either setting above deletes the original. |
| `SEEDBOX_VERIFY_HASH` | `off` | `on` records a hash of each copy and checks it again before the original is deleted. |
| `SEEDBOX_STAGING_CLEANUP_DAYS` | *(empty: off)* | Deletes local copies in `data/torrents` this many days old once `data/media` holds an identical second copy. |
| `STAGING_CLEANUP` | `on` | `off` stops `scripts/staging-cleanup.sh` from deleting anything. `on` has no effect until you [add the script](docs/seedbox.md#right-after-each-import) in Sonarr or Radarr. |
| `STAGING_CLEANUP_REGISTRY` | `/data/torrents/.import-confirmed` | Where that script notes each deleted copy, for seedbox cleanup. A path inside the containers, directly in `/data/torrents`. |
| `SEEDBOX_QBT_URL` / `SEEDBOX_QBT_USERNAME` / `SEEDBOX_QBT_PASSWORD` | *(empty)* | The seedbox's qBittorrent sign-in, for connecting the apps and for torrent cleanup. |
| `SEEDBOX_HTTP_BASE` / `SEEDBOX_HTTP_USER` / `SEEDBOX_HTTP_PASSWORD` | *(empty)* | Optional segmented HTTPS copy home, e.g. `https://host/<user>/downloads`. All three or copies use SFTP; HTTPS failure falls back to SFTP. The user and password can differ from the qBittorrent ones. Passwords with `$`/`#` are single-quoted in `.env` by the app; quote them yourself if editing by hand. |
| `SEEDBOX_HTTP_STREAMS` | `16` | Ceiling for adaptive HTTPS range streams, 1-16. Starts at 4. |
| `SEEDBOX_PULL_PARALLEL` | `2` | Files copied home at once, 1-4. SFTP-only capped at 2. |
| `PUID` / `PGID` / `UMASK` | `1000` / `1000` / `002` | Owner and permissions of files the containers create. `002` lets the group change them too, which NAS shares often need; `022` is stricter and works as well if only you use the files. |
| `TZ` | `Etc/UTC` | Timezone, for example `Europe/London`. |
| `BIND_ADDRESS` | `127.0.0.1` | Host address the Web UIs are published on. See [Opening the apps to your network](#opening-the-apps-to-your-network) before changing it. |
| `APPS_USERNAME` / `APPS_PASSWORD` | *(empty)* | Sign-in the desktop app sets in Sonarr, Radarr, Lidarr and Prowlarr when other devices can open them. Created for you if empty. |
| `PLEX_TOKEN` | *(empty)* | Only for the media gateway's now-playing and library refresh. |
| `MEDIA_GATEWAY_REQUESTER_DAILY_LIMIT` / `MEDIA_GATEWAY_ADMIN_DAILY_LIMIT` | `10` / `0` | Requests each person may make in 24 hours, by role. `0` is no limit. See [docs/muse.md](docs/muse.md). |
| `MEDIA_GATEWAY_REQUIRE_APPROVAL` | `off` | `on` makes an admin approve what requesters ask for. |
| `MEDIA_GATEWAY_MIN_FREE_GB` / `MEDIA_GATEWAY_RESERVE_GB` | `20` / `10` | Space to keep free on the library's disk, and space set aside per requested film or season. |
| `RADARR_PROFILE` / `SONARR_PROFILE` | `Ultra-HD` | Quality profile for what the media gateway adds, spelled exactly as in the app. Without an exact match requests are refused. [Check it before the first request](docs/muse.md#quality-profile). |
| `CONFIG_DIR` | `./config` | Per-app settings and databases. Back this up. |
| `DATA_DIR` | `./data` | Torrents and media. Must be one filesystem for hardlinks to work. |
| `MOVIES_DATA_DIR` / `TV_DATA_DIR` | *(empty: use `DATA_DIR`)* | Optional roots for movie and TV [downloads on separate drives](#downloads-on-separate-drives). |
| `PLEX_CLAIM` | *(empty)* | Optional. Links a new Plex server to your account on its first start. Stops working within minutes. See [Jellyfin or Plex](#jellyfin-or-plex). |
| `WATCHTOWER_SCHEDULE` | `0 0 4 * * *` | When Watchtower checks for updates (6-field cron). Report-only; it does not apply them. |
| `RECYCLARR_API_KEY` | *(empty)* | Guards Recyclarr's own server. 32 characters or more, or Recyclarr does not start. Created for you by `scripts/setup.sh` and the desktop app. |

In VPN mode, if `GSP_GTN_API_KEY` is empty, Compose stops with an error that names it. Compose
doesn't check the VPN sign-in, because each provider needs different values.
`scripts/setup.sh` lists what is missing, and Gluetun won't start without it.

## Everyday commands

```sh
docker compose up -d --remove-orphans   # start or apply .env changes
docker compose ps                       # status and health
docker compose logs -f gluetun          # follow one service's logs
docker compose pull                     # fetch the images this version uses
docker compose down                     # stop (data and config are kept)
```

The images only change with a newer version of this repository or the desktop app.

### Check for leaks

In VPN mode, with everything running:

```sh
./scripts/leak-test.sh              # only looks
./scripts/leak-test.sh --stop-vpn   # also stops the VPN for a few seconds
docker logs gluetun 2>&1 | grep -i "port forwarded"   # ProtonVPN and Private Internet Access only
```

From inside qBittorrent's network it checks that:

- other people see a different address than this computer's
- IPv4 and IPv6 traffic told to avoid the tunnel is blocked
- names are looked up by Gluetun, not by the DNS server of this computer
- with `--stop-vpn`, nothing gets out while the VPN is down

It connects to 1.1.1.1 (Cloudflare) from the container and from this computer. The
desktop app does the second and third check each time it verifies your setup. Neither
can prove that a leak is impossible, so repeat it after changing VPN settings.
On Windows, run it in WSL or Git Bash.

The kill switch, encrypted DNS and "no IPv6 beside the tunnel" are set in
`services/gluetun.yaml` and do not depend on Gluetun's defaults.

## Indexers, including Korean sources

This stack ships no indexers and recommends none; you add sources you are
entitled to use in Prowlarr, and it syncs them to Sonarr/Radarr. Private
trackers usually need cookie or API-key sign-in in Prowlarr — the desktop
app guides that step and detects indexers you have already added.

Public Korean trackers exist in Prowlarr's definitions (for example
Torrentsome and Torrenttip, both Korean-language). Their domains rotate
every few weeks — the number in the hostname increments — so when searches
go quiet, check a current Korean ranking (search Naver for 토렌트 사이트 순위)
and update the indexer's base URL in Prowlarr. These sites sit behind
Cloudflare, so enable Byparr and tag those indexers for it. Release
names are often Korean-first; searching the Korean title usually works
better than the English one.

## Library naming for Plex and Jellyfin

Plex and Jellyfin match best with one folder per title and the year in the
name. Recommended layout, on drives named for their job (for example a
**Movies** drive and a **TV Shows** drive):

```text
Movies/Title (Year)/Title (Year) [Quality].mkv
TV Shows/Show (Year)/Season 01/Show - S01E01 - Episode Title [Quality].mkv
```

Set the same formats in Sonarr (Settings → Media Management: series folder
`{Series Title} ({Series Year})`, season folder `Season {season:00}`,
episode `{Series Title} - S{season:00}E{episode:00} - {Episode Title}`)
and Radarr (movie folder and file `{Movie Title} ({Release Year})`), turn
on renaming, and split collection packs into one folder per film — Plex
cannot match eight films in one folder reliably. Point Plex libraries at
the `Movies` and `TV Shows` folders themselves, not drive roots, and
force-refresh after any rename; empty the trash only once the new paths
show correctly.

## Troubleshooting

| Symptom | Things to check |
|---------|-----------------|
| `required variable ... is missing a value` | That variable is empty in `.env`. |
| Gluetun keeps restarting or stays unhealthy | Run `docker logs gluetun`. Usually the key or password is wrong, a setting is left over from another provider, or no port-forwarding server matches your filters. |
| No forwarded port in Gluetun's logs | **ProtonVPN:** the WireGuard config was made without **NAT-PMP**. Generate a new one and update the key. **Private Internet Access:** choose a region outside the US. **Others:** this is normal. |
| Seeding stopped on Windscribe | The port ran out. Get a new one, then update `FORWARDED_PORT` and qBittorrent. |
| Seeding is slow on Mullvad or IVPN | Expected: neither offers port forwarding. |
| Other people can't connect on AirVPN or Windscribe | `FORWARDED_PORT` and qBittorrent's port for incoming connections must match, and must differ from `QBT_WEBUI_PORT`. |
| Gluetun fails after changing `VPN_PROVIDER` | Change all five provider settings together and clear the old sign-in, server filters and port. `scripts/setup.sh` lists mismatches. |
| qBittorrent's port never updates | Check the port-sync messages in `docker logs qbittorrent`. A 401 from Gluetun means `GSP_GTN_API_KEY` doesn't match. A qBittorrent auth error means `QBT_USERNAME`/`QBT_PASSWORD` are missing or wrong. |
| Sonarr or Radarr can't reach qBittorrent | Use host `gluetun`, not `qbittorrent`. |
| qBittorrent is unhealthy, or its page stopped opening | Gluetun probably restarted on its own. Run `docker compose restart gluetun`, which restarts both. |
| Recyclarr keeps restarting | Run `docker logs recyclarr`. Either `RECYCLARR_API_KEY` is missing or shorter than 32 characters (run `./scripts/setup.sh`, then `docker compose up -d`), or `config/recyclarr/recyclarr.yml` is invalid. |
| One app can't find another by name | They may not share a network. See [How it fits together](#how-it-fits-together) and [Changing a service](#changing-a-service). |
| `leak-test.sh` reports a leak | Stop qBittorrent (`docker compose stop qbittorrent`), undo changes to `services/gluetun.yaml` and `compose.yaml`, and test again. If this computer uses the same VPN itself, the same address is expected. |
| Imports are copies, not hardlinks | `MOVIES_DATA_DIR` or `TV_DATA_DIR` is set, `DATA_DIR` spans more than one filesystem, or an app has a different mount. Use the paths in [Wiring](#wiring-the-apps-together). |
| `Permission denied` on config or data | Run `sudo chown -R $PUID:$PGID config data`, using your values. |
| Seedbox: nothing is pulled | Run `docker logs seedbox-pull`. It names the empty setting, or says `known_hosts` is missing. |
| Seedbox: `bind source path does not exist` on start | There is no key at `SEEDBOX_KEY_FILE`. |
| Seedbox: the SSH key cannot be read | The key must belong to the `PUID` user. |
| Seedbox: `knownhosts: key mismatch` | The server's key isn't the one you recorded. Ask your provider whether it changed before you create `known_hosts` again. |
| Seedbox: `unable to authenticate` | Check `SEEDBOX_USER`, and that the `.pub` key was added to your account. Keys with a passphrase don't work. |
| Seedbox: `directory not found` | `SEEDBOX_REMOTE_DIR` is not the path SFTP shows. Some providers show a shorter one than qBittorrent does. |
| Seedbox: files arrive but are not imported | Check the remote path mapping: its host must match the download client's exactly, and its remote path must be the one qBittorrent shows. |
| Seedbox: Gluetun still starts, or Compose asks for `GSP_GTN_API_KEY` | `COMPOSE_FILE=compose.seedbox.yaml` is missing from `.env` or still commented out. |
| Seedbox copy fails part-way with `input/output error` at about 4 GB | The staging drive is FAT32, which caps files at 4 GB. Reformat it exFAT (Mac + Windows) or NTFS (Windows only), or move staging to another drive. See [Downloads on separate drives](#downloads-on-separate-drives). |
| Seedbox HTTPS copies always 401 and fall back to SFTP, even with the right password | Update Stack Setup: before v1.0.5 the copier passed credentials rclone's http backend ignores. Also check whether your seedbox uses a separate downloads password (Connect my apps → **Downloads password (if different)**). |
| Seedbox copy fails at the very end with `chtimes: operation not permitted` | Windows-mounted folders reject setting modification times. Current `seedbox-pull` passes `--local-no-set-modtime`; update the script/container. Note `--no-update-modtime` alone does not fix new copies. |
| Seedbox copies intermittently fail to resolve the host | Router/AdGuard DNS can fail intermittently from containers. Set `SEEDBOX_DNS=1.1.1.1` in `.env`, then run `docker compose up -d --remove-orphans`. That server then sees the names `seedbox-pull` looks up. |
| Downloads land in the wrong folder / are not imported | Categories must match exactly: Sonarr/Radarr category names and save paths on the seedbox (`tv`/`movies` or your custom names), plus the remote path mapping host. Check all three. |
| Radarr or Sonarr grabbed the wrong release from a private tracker | Do not cancel it or remove it from the download client. Follow [these steps](docs/seedbox.md#if-the-wrong-release-was-grabbed). |
| Media gateway: `no quality profile named exactly …` | Set `RADARR_PROFILE` or `SONARR_PROFILE` in `.env` to a name from Settings → Profiles in that app, then run `docker compose up -d --remove-orphans`. |
| A Web UI is unreachable from another device | Set `BIND_ADDRESS=0.0.0.0` and run `docker compose up -d --remove-orphans`. |

## FAQ

**Do I need to know Docker?** Not to follow the desktop app. Basic Docker
knowledge helps if something breaks; the Activity page shows plain problems
first.

**Do I need a VPN and a seedbox?** No — choose one mode.

**Does a VPN make me anonymous?** No. It hides your home IP from other
torrent users; your provider can still see your connection. Only qBittorrent
traffic goes through the VPN, not your whole computer.

**Is it free?** The software is MIT-licensed. VPNs, seedboxes and Usenet
usually cost money; no media is included. Only download content you have
the right to access.

**Can I close Stack Setup?** Yes — downloads and media apps keep running.

## Contributing

Issues and pull requests are welcome, with the ad hoc maintenance note above
in mind: replies come when I next pick this up, not to a schedule. Run the GUI tests with `cd gui && npm test`, and validate Compose
changes against `.github/workflows/validate.yml`. Keep changes modular (one
service per file under `services/`), plain-English in the GUI, and honest
about what is untested. After a Dependabot change to `ci/images/`, run
`node gui/scripts/image-pins.js --write` to copy the new digests into `services/`.
Never commit `.env`, keys or passwords.

## Upgrading from older versions

**Desktop app:** Settings → **Check for updates** installs a newer Stack
Setup in place for you — no archived copies, no quarantine folder, settings
kept, and the old version's settings restored if the update does not
finish. The Windows installer also leaves a desktop
shortcut (untick to opt out). Updating the app refreshes the supplied stack
files (Compose files, `services/`, `media-gateway/` and two scripts) in your
existing setup folder on launch, backing up replaced files first — config,
your `compose.override.yaml`, downloads and media are never touched.
The one exception in config is an unchanged Recyclarr starter file from before
v1.4.1, which is replaced by one that Recyclarr 9 can read, with your API keys.
It may change two lines in `.env`: `PORT_SYNC_MOD`, if that still names the
add-on without a digest, and `RECYCLARR_API_KEY`, if that is missing or too short.
Stop/Start everything afterwards so containers pick up refreshed files.
Help's rubbish-collection view lists what installs have accumulated (old
installers, quarantine folders, backups, logs) with sizes for safe removal.

**Desktop app on Windows:** run the new installer. From v1.0.4 it lists earlier
copies of the app and old installer files, then removes the copies and moves the
files into a dated folder. Your stack folder, `config/`, `.env`, downloads and
media are not touched. [What it removes](gui/README.md#clean-install-on-windows)
has the full list. On macOS and Linux, replace the old app file yourself.

**Terminal, from v1.3 or older:** `git pull`, `./scripts/setup.sh`, then
`docker compose up -d --remove-orphans`. The containers are made again on the new
networks. Check three things: SABnzbd folders you set up yourself must be below
`/data/torrents`; Sonarr and Radarr no longer reach Plex or Jellyfin by name; and a
service you added needs a `networks:` line. [Changing a service](#changing-a-service)
covers the last two. The old `…_default` network can be left alone.

**From the original repository:**

This repository was previously called `qbittorrent-protonvpn-docker`, when
ProtonVPN was the only provider and there was no desktop app. Old links
redirect here. An existing ProtonVPN `.env` keeps working unchanged:
`VPN_PROVIDER` defaults to `protonvpn`. To switch provider, see
[VPN providers](#vpn-providers) or use the desktop app, which backs
up `.env` first.

1. Stop the old stack from the old checkout: `docker compose down`, or
   `docker-compose down` if you used the old command.
2. `git pull`, then run `./scripts/setup.sh`.
3. Move your existing data into the new layout:
   - qBittorrent settings: `mv qbittorrent config/qbittorrent`
   - Downloads: move them into `data/torrents/`, then update the save paths in
     qBittorrent. If you used `MNT_DOWNLOAD_LOCATION`, set `DATA_DIR` to the
     parent folder instead.
4. Compare your old `.env` with `.env.example`:
   - **Renamed:** `GSP_QBT_USERNAME`/`GSP_QBT_PASSWORD` →
     `QBT_USERNAME`/`QBT_PASSWORD`.
   - **Removed:** `GLUETUN_USER`, `GLUETUN_PASS`, `GSP_QBITTORRENT_PORT`,
     `MNT_DOWNLOAD_LOCATION` and `QBT_DOWNLOAD_LOCATION`.
5. Watchtower is now opt-in. Add `watchtower` to `COMPOSE_PROFILES` if you
   want it.

## Muse integration

Stack Setup can expose a localhost-only, token-protected status API for a
personal agent: stack verdict, a health-dashboard feed, and one-tap
start/stop/restart actions for chat. Off by default; set
`STACK_SETUP_MUSE_TOKEN` (32 characters or more) to enable. A second, headless **media gateway**
(profile `media-gateway`) gives the agent app-level movie/TV requests,
queue, subtitles and library search through per-person scoped tokens with
daily limits and no delete endpoint. It adds titles only with the quality profile
you name in `RADARR_PROFILE` and `SONARR_PROFILE`. See [docs/muse.md](docs/muse.md).

## Repository layout

```text
compose.yaml            entry point for VPN mode: includes every module but
                        seedbox-pull
compose.seedbox.yaml    entry point for seedbox mode: no gluetun or qbittorrent
services/_base.yaml     shared defaults (restart, limits, logging, TZ, PUID/PGID, labels)
services/<name>.yaml    one file per service
scripts/setup.sh        one-time setup (.env, API key, folders)
scripts/seedbox-pull.sh copies finished downloads from a seedbox
scripts/staging-cleanup.sh
                        optional Sonarr/Radarr script: deletes the local copy
                        after an import
scripts/leak-test.sh    checks that nothing gets past the VPN
scripts/leak-probe.sh   the part of that which runs inside the container
.env.example            every setting, documented
gui/                    Stack Setup desktop app (see gui/README.md)
media-gateway/          agent API over the apps (requests, queue, subtitles)
gui/docs/UX.md          design rules behind the app, and which are not fully met
.github/workflows/      Validate (Compose, every VPN provider, seedbox) and
                        Desktop app (tests, Linux AppImage), Release (installers)
ci/images/              list of the pinned images, for Dependabot
```

To add your own service, create `services/<name>.yaml` that
`extends: { file: services/_base.yaml, service: lsio }` (or `base`), give it a
profile and the [networks](#how-it-fits-together) it needs, such as
`networks: [apps]`, and add one line to `include:` in `compose.yaml`, and in
`compose.seedbox.yaml` if you want it in seedbox mode.

## License

MIT. See [LICENSE](LICENSE).


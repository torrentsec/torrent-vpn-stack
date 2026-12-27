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

> [!WARNING]
> **This repository is no longer maintained.** It is provided as-is and will not
> receive updates, fixes or support. Issues and pull requests may not be
> answered. You're welcome to fork it and adapt it to your needs.

A modular Docker Compose stack with a desktop app to install and look after it:

- **Always on:** qBittorrent, with all of its traffic forced through a VPN by
  [Gluetun](https://github.com/qdm12/gluetun). ProtonVPN is the default, and
  [five others](#vpn-providers) can be used instead. With ProtonVPN and Private
  Internet Access, the forwarded port is synced into qBittorrent automatically.
- **Optional:** Prowlarr, FlareSolverr, Sonarr, Radarr, Lidarr, Bazarr,
  Jellyfin, Seerr and Watchtower.
- **Two ways to set it up:** the [desktop app](#desktop-app-guided-setup),
  which guides you step by step without a terminal, or the
  [terminal quick start](#quick-start-terminal) below, editing `.env` yourself.
  Both produce the same stack, and you can switch between them later.

## Contents

- [Desktop app (guided setup)](#desktop-app-guided-setup)
- [Quick start (terminal)](#quick-start-terminal)
- [VPN providers](#vpn-providers)
- [Choosing services](#choosing-services)
- [How it fits together](#how-it-fits-together)
- [Wiring the apps together](#wiring-the-apps-together)
- [Configuration reference](#configuration-reference)
- [Everyday commands](#everyday-commands)
- [Troubleshooting](#troubleshooting)
- [Upgrading from older versions](#upgrading-from-older-versions)
- [Repository layout](#repository-layout)

## Desktop app (guided setup)

[`gui/`](gui/README.md) contains **Stack Setup**, a desktop app for people who
would rather not use a terminal. It checks Docker is ready, helps you choose
one of the [six VPN providers](#vpn-providers) and enter its details, asks
which apps you want and where files should live, then downloads, starts and
checks everything. Afterwards its dashboard shows the stack's health in plain
words and lets you start, stop, update, back up, change VPN provider and
uninstall. A demo mode with sample data lets you look around first; it installs
nothing.

![Choosing a VPN provider in Stack Setup](gui/docs/images/providers.png)

You still need Docker (the app links to Docker's instructions but does not
install it for you) and a **paid** VPN plan. Two honest limits:

- **No installer has been published yet.** There is nothing on the
  [Releases page](https://github.com/torrentsec/torrent-vpn-stack/releases),
  so for now you [build the app yourself](gui/README.md#build-an-installer)
  (Windows `.exe`, macOS `.dmg`, Linux `.AppImage`). Installers are not signed
  or notarised, so your system may warn you before opening one; the
  [app README](gui/README.md#get-the-app) explains each warning. CI builds a
  Linux AppImage on every change to `gui/` and attaches it to the workflow run.
- **The app has not been tested against a live stack.** Its tests use a
  simulated Docker, and connecting the *arr apps to each other is still manual.
  [Limitations](gui/README.md#limitations) lists the rest.

## Quick start (terminal)

You need Docker with the Compose plugin, v2.24 or newer, and a **paid** VPN
plan. The steps below use ProtonVPN, whose free plan has no port forwarding. For
a different VPN, use [VPN providers](#vpn-providers) in place of step 1.

```sh
git clone https://github.com/torrentsec/torrent-vpn-stack.git
cd torrent-vpn-stack
./scripts/setup.sh
```

`setup.sh` creates `.env`, generates the Gluetun API key, and creates the
`config/` and `data/` folders with the right owner. It never overwrites
anything, so you can re-run it safely.

1. **Get a WireGuard key.** Open
   <https://account.proton.me/u/0/vpn/WireGuard>, enable **NAT-PMP (Port
   Forwarding)**, and create a config for any server. Copy its `PrivateKey`
   into `WIREGUARD_PRIVATE_KEY` in `.env`.
2. **Pick your services.** Set `COMPOSE_PROFILES` in `.env` (see
   [Choosing services](#choosing-services)).
3. **Start the stack:**

   ```sh
   docker compose up -d
   ```

4. **First login to qBittorrent.** Open <http://localhost:8080>. The user is
   `admin`; get the temporary password with
   `docker logs qbittorrent 2>&1 | grep -i password`. Then, under
   **Tools → Options**:
   - **Web UI:** set a permanent password. Then either enable **Bypass
     authentication for clients on localhost**, or put the username and
     password in `QBT_USERNAME` and `QBT_PASSWORD` in `.env`. The port-sync
     mod needs one of the two. With AirVPN, Windscribe, Mullvad and IVPN the mod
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
4. Run `docker compose up -d`.

Private Internet Access uses OpenVPN here, because Gluetun doesn't support its
WireGuard servers.

## Choosing services

Each optional service is a [Compose profile](https://docs.docker.com/compose/how-tos/profiles/).
List the ones you want, comma-separated, in `.env`:

```ini
COMPOSE_PROFILES=prowlarr,flaresolverr,sonarr,radarr,jellyfin,seerr
```

`COMPOSE_PROFILES=all` turns on everything except Watchtower. After changing
the list, run `docker compose up -d --remove-orphans`.

| Profile        | What it does                                       | Web UI |
|----------------|----------------------------------------------------|--------|
| *(always on)*  | **qBittorrent** behind **Gluetun**                 | `:8080` |
| `prowlarr`     | Indexer manager. Feeds every *arr app.             | `:9696` |
| `flaresolverr` | Gets past Cloudflare challenges for some indexers. | internal only |
| `sonarr`       | TV series                                          | `:8989` |
| `radarr`       | Movies                                             | `:7878` |
| `lidarr`       | Music                                              | `:8686` |
| `bazarr`       | Subtitles for Sonarr and Radarr                    | `:6767` |
| `jellyfin`     | Media server                                       | `:8096` |
| `seerr`        | Request portal that sends requests to Sonarr and Radarr | `:5055` |
| `watchtower`   | Nightly automatic image updates. Mounts the Docker socket, so it is opt-in only. | none |

Readarr isn't included because the project has been retired.

## How it fits together

```text
             internet
                ▲
                │ VPN tunnel (kill switch)
          ┌─────┴─────┐
          │  gluetun  │◄── qbittorrent (shares gluetun's network)
          └─────┬─────┘
                │ docker network: reach qBittorrent at http://gluetun:8080
  ┌─────────┬───┴─────┬─────────┬─────────┬──────────┬────────┐
prowlarr  sonarr   radarr    lidarr    bazarr   jellyfin   seerr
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
  └── media/{tv,movies,music}                 ← libraries (Jellyfin: read-only)
  ```

- **Web UIs are private by default.** They're published on `127.0.0.1`. Set
  `BIND_ADDRESS=0.0.0.0` to reach them from other devices on your network.

## Wiring the apps together

Containers reach each other by service name. The one exception is
qBittorrent, which you reach through **`gluetun`**.

| In                  | Add                                    | Address |
|---------------------|----------------------------------------|---------|
| Sonarr/Radarr/Lidarr | Download client → qBittorrent         | Host `gluetun`, port `8080`, category `tv` / `movies` / `music` |
| Sonarr/Radarr/Lidarr | Root folder                           | `/data/media/tv`, `/data/media/movies`, `/data/media/music` |
| Prowlarr            | Settings → Apps → Sonarr, Radarr, …    | `http://sonarr:8989`, `http://radarr:7878`, … (Prowlarr server: `http://prowlarr:9696`) |
| Prowlarr            | Settings → Indexers → FlareSolverr     | `http://flaresolverr:8191`, then tag the indexers that need it |
| Bazarr              | Settings → Sonarr / Radarr             | Host `sonarr` / `radarr` |
| Jellyfin            | Libraries                              | `/data/media/tv`, `/data/media/movies`, `/data/media/music` |
| Seerr               | Jellyfin, Sonarr, Radarr               | `http://jellyfin:8096`, `sonarr`, `radarr` |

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
| `PORT_SYNC_MOD` | the port-sync mod | Passes an automatic port to qBittorrent. Set it to empty to turn it off. |
| `WIREGUARD_PRIVATE_KEY` | *(empty)* | Needed by every provider except Private Internet Access. For ProtonVPN, made with NAT-PMP enabled. |
| `WIREGUARD_ADDRESSES` / `WIREGUARD_PRESHARED_KEY` | *(empty)* | From the provider's config file. ProtonVPN needs neither. |
| `OPENVPN_USER` / `OPENVPN_PASSWORD` | *(empty)* | Private Internet Access sign-in. |
| `SERVER_COUNTRIES` / `SERVER_CITIES` / `SERVER_REGIONS` | any | Server filters, comma-separated. Only use the ones your provider has. |
| `FORWARDED_PORT` / `FORWARDED_PORT_EXPIRES` | *(empty)* | Port from AirVPN or Windscribe, and its last day. |
| `GSP_GTN_API_KEY` | required | Shared secret between Gluetun and the port-sync mod. |
| `QBT_WEBUI_PORT` | `8080` | qBittorrent Web UI port. |
| `QBT_USERNAME` / `QBT_PASSWORD` | *(empty)* | Optional qBittorrent login for the port-sync mod. |
| `PUID` / `PGID` / `UMASK` | `1000` / `1000` / `002` | Owner and permissions of files the containers create. |
| `TZ` | `Etc/UTC` | Timezone, for example `Europe/London`. |
| `BIND_ADDRESS` | `127.0.0.1` | Host address the Web UIs are published on. |
| `CONFIG_DIR` | `./config` | Per-app settings and databases. Back this up. |
| `DATA_DIR` | `./data` | Torrents and media. Must be one filesystem for hardlinks to work. |
| `WATCHTOWER_SCHEDULE` | `0 0 4 * * *` | When Watchtower checks for updates (6-field cron). |

If `GSP_GTN_API_KEY` is empty, Compose stops with an error that names it. Compose
doesn't check the VPN sign-in, because each provider needs different values.
`scripts/setup.sh` lists what is missing, and Gluetun won't start without it.

## Everyday commands

```sh
docker compose up -d --remove-orphans   # start or apply .env changes
docker compose ps                       # status and health
docker compose logs -f gluetun          # follow one service's logs
docker compose pull && docker compose up -d   # update every image
docker compose down                     # stop (data and config are kept)
```

Check that the VPN is working:

```sh
docker exec qbittorrent curl -s https://ipinfo.io/ip    # should be the VPN's IP, not yours
docker logs gluetun 2>&1 | grep -i "port forwarded"     # ProtonVPN and Private Internet Access only
```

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
| qBittorrent's port never updates | Check the port-sync messages in `docker logs qbittorrent`. A 401 from Gluetun means `GSP_GTN_API_KEY` doesn't match. A qBittorrent auth error means localhost bypass is off and `QBT_USERNAME`/`QBT_PASSWORD` aren't set. |
| Sonarr or Radarr can't reach qBittorrent | Use host `gluetun`, not `qbittorrent`. |
| Imports are copies, not hardlinks | `DATA_DIR` spans more than one filesystem, or an app has a different mount. Use the paths in [Wiring](#wiring-the-apps-together). |
| `Permission denied` on config or data | Run `sudo chown -R $PUID:$PGID config data`, using your values. |
| A Web UI is unreachable from another device | Set `BIND_ADDRESS=0.0.0.0` and run `docker compose up -d`. |

## Upgrading from older versions

This repository was previously called `qbittorrent-protonvpn-docker`, when
ProtonVPN was the only provider and there was no desktop app. Old links
redirect here. An existing ProtonVPN `.env` keeps working unchanged:
`VPN_PROVIDER` defaults to `protonvpn`. To switch provider, see
[VPN providers](#vpn-providers) or use the desktop app's dashboard, which backs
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

## Repository layout

```text
compose.yaml            entry point: includes every module
services/_base.yaml     shared defaults (restart, logging, TZ, PUID/PGID, labels)
services/<name>.yaml    one file per service
scripts/setup.sh        one-time setup (.env, API key, folders)
.env.example            every setting, documented
gui/                    Stack Setup desktop app (see gui/README.md)
gui/docs/UX.md          design rules behind the app, and which are not fully met
.github/workflows/      Validate (Compose, incl. every VPN provider) and
                        Desktop app (tests, Linux AppImage)
```

To add your own service, create `services/<name>.yaml` that
`extends: { file: services/_base.yaml, service: lsio }` (or `base`), give it a
profile, and add one line to `include:` in `compose.yaml`.

## License

MIT. See [LICENSE](LICENSE).

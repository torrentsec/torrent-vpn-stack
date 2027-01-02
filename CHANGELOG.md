# Changelog

## Unreleased

Prevents hit and runs on private trackers after a wrong grab.

- **The media gateway no longer guesses a quality profile.** Without a match it used
  the last one in the list, and the setting for it never reached the container. Now
  it uses only the profile named exactly in `RADARR_PROFILE` or `SONARR_PROFILE`,
  and refuses the request before anything is added if there is none. **Both default
  to `Ultra-HD`. If your profiles have other names, set these in `.env`, or requests
  are refused.** The desktop app adds them to `.env` and keeps what you chose.
- **`hr-seed` keeps a torrent out of reach.** `seedbox-pull` never pulls or deletes
  anything in a folder of that name, and `scripts/staging-cleanup.sh` leaves it
  alone. With the qBittorrent sign-in saved, torrents with that category or tag, and
  files they share with others, are not deleted from the seedbox either.
- **Cleanup by age (`SEEDBOX_REMOTE_CLEANUP_DAYS`) now asks qBittorrent first** if
  the sign-in is saved. If qBittorrent does not answer, nothing is deleted from the
  seedbox in that cycle.
- New instructions for a wrong grab in `docs/seedbox.md`: never cancel a torrent
  from a private tracker, take it out of the queue only, let it seed, and correct
  the profile before searching again.
- **Watchtower's restart policy is now also set in its own service file.** It already
  came from the shared template; stating it there keeps it from being lost. Watchtower
  starts again after a host reboot unless you stopped it. If yours does not, recreate
  it once: `docker compose up -d --force-recreate watchtower`.
- Updated images: Recyclarr 9.4.0, Watchtower 1.27.0, and newer builds of the same
  Jellyfin, qBittorrent and Bazarr versions. js-yaml, used only for development, is
  now 5.6.2.

## 1.4.1

- **Recyclarr syncs again.** Version 9 no longer has the include templates that our
  starter config consisted of. The new starter config spells out the
  Remux + WEB 1080p profiles. The desktop app replaces an unchanged old
  `recyclarr.yml`, keeps its addresses and API keys, and makes a backup.
  **In the terminal, or if you changed that file,** follow the steps under "Quality
  profiles" in the README; `scripts/setup.sh` and Connect my apps say if you need to.

## 1.4.0

Fixes from an independent audit of v1.3, and changes made since. The lines in bold
may need something from you.

### Containers and VPN

- **Apps are on separate networks.** Byparr only reaches Prowlarr;
  Jellyfin and Plex only reach Seerr; Seerr only reaches Sonarr, Radarr and the
  players. If Sonarr or Radarr tell Plex or Jellyfin about new files, or you added a
  service of your own, see "Changing a service" in the README.
- **SABnzbd only sees `data/torrents`, no longer the library.** If you gave it folders
  elsewhere under `/data`, move them there before updating.
- The add-on that passes the VPN's port to qBittorrent is pinned by digest, like the
  images. It used to be whatever was newest. `scripts/setup.sh` and the desktop app
  update the line in an existing `.env`.
- The kill switch, encrypted DNS and the lack of IPv6 beside the tunnel are set
  explicitly instead of relying on Gluetun's defaults.
- New `scripts/leak-test.sh` checks from inside qBittorrent's network that nothing
  gets past the VPN. The desktop app runs part of it after an install or change, and
  does not say "protected" if it finds a leak.
- qBittorrent has a healthcheck that also notices when Gluetun restarted without it, so
  Autoheal can restart it. The media gateway has one too.
- Every start removes containers left from another mode or an older version, and
  `scripts/setup.sh` names apps that are switched off but still running.
- Ports that clash are refused: the forwarded port and the qBittorrent page cannot
  share a number, or use Gluetun's 8000 and 9999. The app also warns if the VPN
  provider hands out the page's port.
- Heavy apps give way when the processor is busy. The media gateway, Autoheal and
  `seedbox-pull` cannot change their own system files, and Autoheal has no network.
- The media gateway runs on Node 26 instead of Node 20, which no longer gets
  security fixes.
- **Recyclarr is version 9 instead of 8, and needs a key of its own.** It is now a
  server that syncs every day at midnight. The desktop app adds `RECYCLARR_API_KEY`
  to an existing `.env` by itself; **in the terminal, run `./scripts/setup.sh`**
  before `docker compose up -d`. `recyclarr.yml` stays as it is, but Recyclarr stops
  if that file is invalid, and ignores `CRON_SCHEDULE`. Its port is not published.
- Newer images of SABnzbd, Lidarr and Prowlarr.

### Releases

- A release is published only when every platform has been built and tested, with all
  installers at once. Each has a build attestation. Installers are still unsigned.
- Build jobs can only read the repository, packages may not run install scripts, and
  workflow actions are pinned by commit. Dependabot also covers npm packages and
  container images.
- The list of images that Dependabot updates moved from `.github/images/` to
  `ci/images/`. Its image updates failed because it may not change that file in
  `.github/`.
- The release notes and limitations describe the current version.
- The tests also run on Node 26, and read YAML with js-yaml 5 instead of 4.

### Seedbox, sign-in and the desktop app

- **Seedbox: deleting torrents is now a choice of its own, off by default.**
  Until now, remembering the qBittorrent password also let finished torrents be
  deleted from the seedbox. **If you want that to go on,** tick "Delete finished
  torrents from the seedbox" in Connect my apps, or set
  `SEEDBOX_TORRENT_CLEANUP=on`.
- Seedbox: before anything is deleted there, every file must be listed as it was
  copied, still be here with the right size, and have been here for 48 hours
  (`SEEDBOX_CLEANUP_GRACE_HOURS`), so that it can be imported first.
  `SEEDBOX_VERIFY_HASH=on` also checks a hash. The ledger gained a time of
  copying; older versions cannot read it and would copy everything again.
- Seedbox: a torrent folder appears only once all of its files are here
  (`SEEDBOX_HOLD_PARTIAL`), stuck copies are ended (`SEEDBOX_STALL_SECONDS`), and
  files that keep failing wait longer between tries.
- Seedbox: a failed HTTPS copy is remembered at once by the other copies, never
  opens more than two SFTP sessions, and pauses HTTPS if it keeps failing.
- Seedbox: the app shows a failed or outdated check instead of "Copying works",
  with the time of the last success, and the healthcheck notices a hung service.
- Seedbox: `SEEDBOX_STAGING_CLEANUP_DAYS` (off by default) clears local copies on
  another drive once the library has the same file.
- New `scripts/staging-cleanup.sh` does that right after each import, if you add it
  in Sonarr and Radarr as a Custom Script. `STAGING_CLEANUP=off` stops it. It
  notes each deleted copy in `data/torrents/.import-confirmed`
  (`STAGING_CLEANUP_REGISTRY`), so seedbox cleanup still counts it as copied home.
- Seedbox: a file is copied only once it has been unchanged for five minutes
  (`SEEDBOX_PULL_MIN_AGE_SECONDS`), so one that is still downloading is not copied
  twice, and only one copy loop can use a state folder at a time.
- Seedbox: `http://` addresses are refused, links and clashing names are not
  followed or overwritten, `SEEDBOX_LOG_NAMES=off` keeps names out of the log, and
  the password no longer shows in the container's process list.
- Seedbox: the copy service uses this computer's DNS instead of always 1.1.1.1
  and 9.9.9.9. **If it cannot find your seedbox reliably,** set
  `SEEDBOX_DNS=1.1.1.1`.
- `.env` is made private to you by `scripts/setup.sh` and on every save, without
  leaving a `.env.bak`. Logs also hide passwords, tokens and cookies printed by
  other programs, and Docker commands that hang are stopped.

- **Opening the apps to your network now means signing in.** With `BIND_ADDRESS`
  set to anything but this computer, Connect my apps requires a sign-in for
  everyone in Sonarr, Radarr, Lidarr, Prowlarr and qBittorrent, and shows it to
  you once. It never relaxes a sign-in you require. The app warns that Bazarr,
  Jellyfin, Plex, Seerr and SABnzbd must be set up before others can reach them.
- qBittorrent gets a permanent password before the apps are connected, and
  custom ports are used. Connections that stopped working are repaired after a
  test; ones that work are left alone.
- App updates are refused without a published checksum and size, checked again
  before they are opened, and capped at 500 MB. Installers are still unsigned.
- Updating, restoring, removing old files and uninstalling ask in a system window.
  Removing old files keeps the running app and anything not clearly older.
- Seedbox test: the saved identity is used after a restart, every key is shown,
  and replacing it is a separate choice. The qBittorrent address must be on the
  internet.
- Opening the dashboard no longer changes files. The demo ends with the app.
- Media gateway: shipped with the desktop app (it was missing), daily limits per
  person, disk checks for films and TV, optional approval, and it no longer runs
  as root. **If you already use it,** give it its folder:
  `sudo chown -R "$(id -u):$(id -g)" config/media-gateway`. Requesters now see
  only `{ok}` from `/v1/health`.
- Muse API: **tokens need 32 characters or more**, wrong guesses are limited and
  other host names are refused.

- Byparr: new optional search helper (`byparr` profile, internal only,
  1.5 GB / 1024 PID cap, 1 GB shared memory), a drop-in FlareSolverr
  replacement with the same `/v1` API on port 8191. The TV-and-films
  preset and `all` now use Byparr.

- **Removed FlareSolverr.** Byparr is now the only Cloudflare search
  helper. If you used FlareSolverr:
  1. If `COMPOSE_PROFILES` in `.env` lists `flaresolverr`, replace it with
     `byparr` (or turn on Search helper in the desktop app). `all` already
     includes Byparr. A leftover `flaresolverr` entry is ignored, so no
     search helper runs until you change it.
  2. Run `docker compose up -d --remove-orphans` to start Byparr and remove
     the old container.
  3. In Prowlarr, change the FlareSolverr proxy address from
     `http://flaresolverr:8191` to `http://byparr:8191`, or indexers that
     need it will stop working.

- Media gateway: optional headless container (`media-gateway` profile,
  127.0.0.1:8770) exposing a narrow, sanitised, per-person-token API over
  Radarr/Sonarr/Prowlarr/Bazarr/Plex for a personal agent — search,
  idempotent movie/TV requests, queue, library, now playing, subtitles,
  indexer health. No delete endpoint; requester role sees only its own
  requests. See `docs/muse.md`.

## v1.3.2 — 30 December 2026

- Fixed the Muse API status call failing validation.

## v1.3.1 — 30 December 2026

- Muse API errors now surface the plain-words problem instead of a
  generic "status unavailable".

- Muse integration: optional localhost-only, token-protected API in Stack
  Setup (`STACK_SETUP_MUSE_TOKEN`) serving sanitised stack status, a
  health-dashboard feed, and one-tap start/stop/restart actions for a
  personal agent. Off by default. See `docs/muse.md`.

- Tightened container memory/PID limits to match each service's actual
  footprint, as audited on a live install: Bazarr and Prowlarr 1 GB,
  FlareSolverr 1.5 GB (its headless browser keeps the higher 1024 PID
  cap), and the Watchtower, Recyclarr and Autoheal sidecars 256 MB with
  a 256 PID cap, instead of every service inheriting the 2 GB / 512 PID
  base guardrail.

## v1.2.2 — 29 December 2026

- Fixed the Windows release build failing its own tests: a check on the
  FlareSolverr compose file assumed Unix line endings, so it failed on
  a Windows checkout with CRLF endings. The check now accepts either,
  and compose files are pinned to Unix line endings on checkout.

## v1.2.1 — 29 December 2026

- Downloads now shows the import copy into your library. When staging and
  the library are on different drives, Sonarr/Radarr cannot hardlink, so
  they copy — and neither app reports that copy's progress, which used to
  show as a flat 100% with "under a minute" for the whole copy. Stack
  Setup now watches the destination file growing in the library folder
  (found via each app's root folders and the mounts in
  `compose.override.yaml`, so a library on its own drive works) and shows
  real percentage, copied size, measured speed and time left, in the card,
  the summary totals and Details. If the destination file cannot be seen,
  no percentage is shown rather than a guessed one, and an old complete
  copy is never shown as copying.

## v1.2.0 — 29 December 2026

- Docker hardening from an audit against industry practice. Every image
  is pinned by digest (pins move with Stack Setup releases, so an upstream
  publish never lands unattended), Watchtower is report-only instead of
  recreating containers nightly, and Bazarr, FlareSolverr, Recyclarr and
  seedbox-pull gained healthchecks so Autoheal covers every service.
- Containers drop all Linux capabilities (adding back only the few an
  image needs to start and drop to your user), cannot gain new
  privileges, get 60 seconds to shut down cleanly so databases are not
  cut off, and run under generous memory/PID guardrails.
- FlareSolverr's config is a named volume, so it survives recreation
  instead of being orphaned in an anonymous volume.

## v1.1.1 — 29 December 2026

- Downloads bars now glide between confirmed values and stop, instead of
  estimating ahead at the measured speed: the page never shows progress a
  check has not confirmed, never moves during a stall, and says "Checked
  … ago" rather than claiming to be live. Bars use copied bytes over size,
  so they move on every check even when the whole percent does not change,
  and a download held from a failed check is labelled "Last known".

## v1.1.0 — 29 December 2026

- Downloads page rebuilt around live progress: summary strip with counts by
  stage, total speed and time left, and a live indicator showing when the
  last check landed; each download is a card with a large percentage, stage
  pill, and speed / time-left / copied chips. Between the five-second
  checks, active bars glide to the newest confirmed value and stop
  (never ahead of a check, never during a stall). Recently imported items are listed apart,
  the empty state explains what will appear, and the Downloads navigation
  item carries a count badge. The demo now shows sample downloads in both
  modes, so the page can be tried before anything is installed.
- Updates are graceful and in place. On Windows the app starts the new
  installer in update mode: it replaces the app where it is, keeps
  settings and shortcuts, and does not archive old installers into a
  quarantine folder or remove other copies. On Linux the AppImage is
  swapped in place, with the old file put back if the swap fails. Before
  an update starts, the app records it with a copy of its settings; on
  the next start a successful update clears the record and the downloaded
  installer, and a failed one restores the settings exactly as they were.
  Setup folder, `.env`, downloads and media are never touched. A manual
  installer run keeps the clean-install behaviour from v1.0.4.

## v1.0.10 — 29 December 2026

- Downloads page no longer flickers: downloads that came and went between
  checks stay put. A failed check keeps that app's last known downloads
  (with a "last known" note, and the error shown if it repeats), an item
  missing from successful checks is removed only after three in a row, and
  imported items still leave at once. Speed samples survive a flickering
  check too.

## v1.0.9 — 29 December 2026

- Maintenance status: maintained ad hoc, as and when needed — the
  unmaintained notices are gone from the READMEs, release notes and app
  footer. No schedule or support promise.
- README brought up to date with v1.0.5–v1.0.8: HTTPS Authorization-header
  sign-in and separate downloads password, FAT32 4 GB staging warning
  (exFAT for Mac + Windows), supplied-file refresh on update, rubbish
  collection, Downloads speed/ETA, desktop shortcut and in-app updates.
- All previously open GitHub issues closed with resolution notes; the
  fixes they asked for (Gluetun API key, localhost bypass/credentials,
  maintained Watchtower fork, temporary-password first login) were
  already in the stack and are documented in the README.

## v1.0.8 — 29 December 2026

- Windows installer leaves a desktop shortcut (and Start Menu shortcut);
  untick the shortcut box in the installer to opt out. Silent installs
  create both by default.
- Settings shows the app version with **Check for updates**: it asks GitHub
  Releases for the newest Stack Setup, and **Download and install** downloads
  the right file for this computer into the app's own updates folder (size and
  SHA-256 checked when GitHub provides them), opens the installer and, on
  Windows, closes the app so it can be replaced. Old downloaded installers are
  cleared on the next start. Clean-install and accumulated-files cleanup are
  unchanged.
- Help accumulated-files list fixed: its requests were not wired through.

## v1.0.7 — 28 December 2026

- Downloads page copy speed fixed when staging is mounted over
  `/data/torrents` in `compose.override.yaml` (for example a separate SSD):
  those folders are now discovered, so partial copies, progress, per-download
  speed and ETA show. A total speed and total time-left line is shown, with
  "measuring speed…" until the second check.

## v1.0.6 — 28 December 2026

- Updating the app now refreshes supplied stack files (compose, services, scripts/seedbox-pull.sh) in an existing setup on launch, dashboard and Connect, backing up replaced files. Config, .env, override, downloads and media untouched. Stop/Start everything to use new files.
- Help cleanup view audits accumulated old installers, quarantine folders, backups and logs with sizes; safe removal keeps newest backup, never config/.env/media.

## v1.0.5 — 28 December 2026

- Segmented HTTPS copies now actually sign in: the rclone http backend has no
  user/password options, so credentials are sent as an Authorization header.
  Before, seedboxes such as Seedhost answered 401 and copies fell back to SFTP.
- Passwords containing `$`, `#`, quotes, spaces or backslashes are quoted in
  `.env` so Docker Compose reads them exactly, including sign-in lines already
  in the file without safe quotes, which are corrected on the next save.

## v1.0.4 — 28 December 2026

- The Windows installer now does a clean install. It lists what it found, then
  removes earlier copies of the app and entries whose files are gone, leaving one
  "Stack Setup 1.0.4" entry in Windows Settings. Cancel changes nothing.
- Older `Stack-Setup-*.exe` files in Downloads, Desktop and Public are moved to
  `Old Stack Setup installers\<date>` beside where they were, never deleted.
- Your setup folder, `config/`, `.env`, downloads and media are not touched. If
  the app's own folder holds any of them, the installer stops before changing
  anything.
- Help has a new list, "What installing a new version cleans up".

## v1.0.3 — 28 December 2026

- **Connect my apps** has optional "Downloads username (if different)" and
  "Downloads password (if different)" fields, for seedboxes such as Seedhost
  where the HTTPS downloads sign-in is not the qBittorrent one. They are saved
  only if you tick Remember. Left blank, the qBittorrent sign-in is used as
  before, and a separate downloads password saved earlier is kept.


## v1.0.2 — 28 December 2026

- Movie or TV downloads can be held on another drive with the optional
  `MOVIES_DATA_DIR` and `TV_DATA_DIR`, or in the setup wizard under "Choose
  where files live". No compose override is needed. Imports from a separate
  folder are copies. Left empty, everything stays in `DATA_DIR` and imports
  are still instant hardlinks.

## v1.0.0 — 28 December 2026

First stable release. Proven end to end on a real Windows home server in
seedbox mode: search, seedbox download, parallel copy home, Sonarr import,
Plex library.

### Stack Setup app

- Multi-page app replacing the single dashboard: **Home, Downloads, Apps,
  Connection, Settings, Activity, Help**, with the setup wizard separate.
  Sidebar navigation, keyboard focus, 44px targets, reduced-motion support.
- Plain-English status: one unambiguous pill ("Not turned on yet" /
  "On and protected" / "On — downloads on your seedbox"), plain card
  headings (Downloads / Media library / Privacy tunnel or Seedbox
  connection) with app names as subtitles, explicit buttons, and a
  reassurance line that closing the app keeps downloads running.
- Downloads page: live progress with expandable details — connection,
  protocol, host, transport, measured speed and ETA, sizes, category,
  quality, indexer, paths and hash.
- Connect my apps wires download clients, categories, remote path mappings
  and indexers; optional Remember password enables segmented HTTPS copies.
  Errors now surface their cause instead of a generic failure.
- Backup/restore, per-app Open/Restart/Stop, activity log with secrets
  hidden, uninstall.

### Seedbox mode

- Six seedbox providers alongside six VPN providers, with a
  VPN-vs-seedbox guide in the README.
- Adaptive parallel copies: multiple files at once, small files first,
  AIMD-tuned HTTPS streams (2–16) with SFTP fallback, ledger-based
  delete-after-copy cleanup. Cleanup rule: ratio 1.5 or 3.5 days seeding,
  whichever first, only once every file is copied home.
- Fixes from the real install: Windows modtime (`--local-no-set-modtime`),
  DNS pinning, known-hosts key types, qBittorrent URL paths and category
  names, session-cookie handling.

### Library and indexers

- Plex/Jellyfin naming guidance: Movies and TV Shows drives,
  `Title (Year)` folders, `Season 01`, Sonarr/Radarr format strings,
  splitting collections into individual films.
- Korean indexer guidance (Torrentsome/Torrenttip): domains rotate, check
  current addresses, FlareSolverr tag, search by Korean title.

### Releases

- Decoupled release workflow: Windows, Linux and macOS build and attach
  independently; none blocks another. Installers are unsigned.

### Known limits

- Live VPN per-provider, every seedbox HTTPS layout, Plex claim and Usenet
  wiring are covered by simulated APIs, not live accounts.
- The app does not switch VPN/seedbox mode after setup and does not update
  itself.

# Cleaning up in seedbox mode

`seedbox-pull` copies finished downloads home. **It deletes nothing unless you
turn that on.** There are three separate settings, all off by default:

| Setting | Deletes | From |
|---|---|---|
| `SEEDBOX_TORRENT_CLEANUP=on` | Stopped torrents that have seeded enough, with their files | the seedbox |
| `SEEDBOX_REMOTE_CLEANUP_DAYS` | Pulled files by age, even if still seeding | the seedbox |
| `SEEDBOX_STAGING_CLEANUP_DAYS` | Copies your library already has | this computer |

## Torrent cleanup

Turn it on with **Delete finished torrents from the seedbox** in **Connect my
apps**, or with `SEEDBOX_TORRENT_CLEANUP=on` in `.env`. Remembering the
qBittorrent password does not turn it on.

**Upgrading:** up to v1.3.2 a saved password was enough to turn this on. It is
now off until you choose it, also in existing setups.

A torrent **and its files** are then deleted from the seedbox when all of these
are true:

1. It is complete, and qBittorrent has stopped (paused) it.
2. Its ratio is at least **1.5**, or it has seeded for at least **3.5 days**,
   whichever comes first.
3. Every file in it has been copied home, is on the seedbox exactly as it was
   copied, and is still here with the right size.
4. Every file has been here for at least **48 hours**, so that Sonarr and Radarr
   have time to import it.

The copies on this computer are not touched by this. A torrent you stop by hand
is treated the same way: once it meets the rule, it is deleted.

## Settings

Set these in `.env`, then run `docker compose up -d --remove-orphans`.

| Setting | Default | What it does |
|---|---|---|
| `SEEDBOX_TORRENT_CLEANUP` | `off` | Only `on` turns torrent cleanup on. |
| `SEEDBOX_CLEANUP_RATIO` | `1.5` | Ratio at which a torrent has seeded enough. |
| `SEEDBOX_CLEANUP_SEED_DAYS` | `3.5` | Days of seeding after which it has seeded enough. |
| `SEEDBOX_CLEANUP_GRACE_HOURS` | `48` | Whole hours a copy must have been here first. |
| `SEEDBOX_VERIFY_HASH` | `off` | `on` also checks each copy against its hash. See below. |
| `SEEDBOX_QBT_URL` | *(empty)* | Address of the seedbox's qBittorrent. Must start with `https://`. |
| `SEEDBOX_QBT_USERNAME` | *(empty)* | Its user name. |
| `SEEDBOX_QBT_PASSWORD` | *(empty)* | Its password. Without it torrent cleanup cannot run. |

Use plain numbers above 0, such as `2` or `1.5`. Anything else counts as the
default, so `0` does not turn cleanup off. To turn it off, set
`SEEDBOX_TORRENT_CLEANUP=off`.

After changing a limit, also run **Connect my apps** again, so that qBittorrent
stops torrents at the new limit.

## The password must be remembered

Cleanup asks qBittorrent about its torrents, so it needs the sign-in. The
password is only in `.env` if you ticked remember in **Connect my apps**, or
typed it there yourself. Without it, copying works as usual, nothing is deleted
by this rule, and the log says so.

The checkbox in **Connect my apps** restarts `seedbox-pull` with the new setting.
After editing `.env` yourself, or remembering a new password, run
`docker compose up -d --remove-orphans` in the install folder once to pass it on.

## What Connect my apps sets in qBittorrent

On the seedbox's qBittorrent only, never on the local one behind the VPN:

| Preference | Value |
|---|---|
| `max_ratio_enabled` / `max_ratio` | on / `SEEDBOX_CLEANUP_RATIO` |
| `max_seeding_time_enabled` / `max_seeding_time` | on / `SEEDBOX_CLEANUP_SEED_DAYS` in minutes (5040) |
| `max_ratio_act` | `0`: stop the torrent, never remove it |

qBittorrent only stops torrents. It does not know what has been copied home, so
deleting is left to `seedbox-pull`. These are qBittorrent's general limits: they
apply to every torrent there, except those with limits of their own.

## How copied files are checked

Each copied file is listed in `config/seedbox-pull/ledger.tsv` with its size, its
time on the seedbox and when it was copied. Lines from older versions have no
time of copying; their 48 hours start at the first check after the upgrade.
Versions up to v1.3.2 cannot read the new lines and would copy everything again.

Copying checks the size only. SFTP and HTTPS protect the data on the way, but the
seedbox offers no hash to compare with. `SEEDBOX_VERIFY_HASH=on` records a hash
of each file when it arrives and checks it again before the original is deleted,
which catches damage on this computer since then. It reads every file twice.
Files copied before you turned it on have no hash, so they stay on the seedbox.

Cleanup runs
after the copies of a cycle, and only if the seedbox folder was listed
completely. A torrent stays when:

- any of its files is not in the ledger, including files you chose not to
  download, or has changed since it was copied;
- a copy here is missing or has another size. If you deleted it yourself after
  the import, delete the torrent yourself too. Copies cleared by
  `SEEDBOX_STAGING_CLEANUP_DAYS` still count;
- it is saved outside `SEEDBOX_REMOTE_DIR`. That setting must be the full path
  as qBittorrent shows it, not one starting with `~`;
- its list of files is empty, unreadable or has names with tabs or line breaks;
- qBittorrent does not answer, or refuses the sign-in.

The log names each torrent that is deleted, with the reason, and each one that
has seeded enough but is kept.

If two torrents share the same files (cross-seeding), deleting one also removes
the files of the other.

## With SEEDBOX_REMOTE_CLEANUP_DAYS

`SEEDBOX_REMOTE_CLEANUP_DAYS` is separate, and off unless you set it. It deletes
copied *files* by age over SFTP, **even if they are still seeding**, and leaves
the torrent behind in qBittorrent. If it is shorter than the time a torrent needs
to reach its limits, it breaks seeding, so leave it empty when you use torrent
cleanup. With both on, it runs first.

The same checks and the same 48 hours apply before a file is deleted.

## Local copies on another drive

On one drive an import is a hardlink and takes no space. With `MOVIES_DATA_DIR`
or `TV_DATA_DIR` on another drive it is a second full copy, and the first one
stays in `torrents/` until you remove it.

`SEEDBOX_STAGING_CLEANUP_DAYS=7` deletes such a copy when it has been here for at
least seven days (and the 48 hours above) and `data/media` holds a file with
exactly the same content. Hardlinks are left alone, and so is everything the
library does not have: samples, unpacked archives, or anything not imported. It
looks every six hours. A library outside `DATA_DIR/media` is not seen unless you
mount it under `/library` in `compose.override.yaml`, as in
`- E:/films:/library/films:ro`.

# Cleaning up in seedbox mode

`seedbox-pull` copies finished downloads home. **It deletes nothing unless you
turn that on.** There are three separate settings, all off by default, and a
script you can add to Sonarr and Radarr:

| Setting | Deletes | From |
|---|---|---|
| `SEEDBOX_TORRENT_CLEANUP=on` | Stopped torrents that have seeded enough, with their files | the seedbox |
| `SEEDBOX_REMOTE_CLEANUP_DAYS` | Pulled files by age, even if still seeding | the seedbox |
| `SEEDBOX_STAGING_CLEANUP_DAYS` | Copies your library already has | this computer |
| [`scripts/staging-cleanup.sh`](#right-after-each-import), if added | Each copy right after its import | this computer |

## Private trackers: never cancel a download

Many private trackers record a **hit and run** when you start a torrent and do not
seed it long enough, also if you only downloaded part of it. So **never cancel or
delete a torrent from a private tracker**, finished or not, until it has met the
tracker's rules. Deleting a wrong grab is what causes the hit and run.

### If the wrong release was grabbed

1. **Leave the torrent running,** and let it finish.
2. **Take it out of the queue only.** In Radarr or Sonarr, open **Activity →
   Queue**, remove the entry and choose **Ignore Download** as the removal method,
   *not* **Remove from Download Client**. Over the API that is
   `DELETE /api/v3/queue/{id}?removeFromClient=false`. Never use
   `removeFromClient=true` here: it deletes the torrent and its files.
3. **Set it apart.** In the seedbox's qBittorrent, give the torrent the category
   `hr-seed`, and move it with **Set location** to a folder named `hr-seed`
   outside `SEEDBOX_REMOTE_DIR`, such as `/home/you/hr-seed`. Move it in
   qBittorrent, not over SFTP, or it stops seeding.
4. **Let it seed** for 72 hours, or until it reaches the ratio the tracker asks
   for. If the tracker's own rules ask for more, follow those. **Connect my apps**
   sets general limits that stop torrents; if they are too low for this tracker,
   give this torrent limits of its own.
5. **Correct the quality profile before you search again,** on the film or series
   in Radarr or Sonarr, and in `RADARR_PROFILE` or `SONARR_PROFILE` if the
   [media gateway](muse.md#quality-profile) added it. Otherwise the same release is
   grabbed again.

Delete the torrent yourself once the tracker shows that it has seeded enough.

### What hr-seed protects

Capital letters do not matter.

| Marked by | Not pulled | Not deleted by any cleanup here |
|---|---|---|
| A folder named `hr-seed`, anywhere in the path | yes | yes |
| Category or tag `hr-seed` in qBittorrent | **no**, only folders count | yes, if the qBittorrent sign-in is saved |

- Files that another torrent shares with a marked one are kept too. They are
  compared by name, so now and then a file is kept that did not need to be.
- If the sign-in is saved but qBittorrent cannot say which torrents are marked,
  nothing is deleted from the seedbox in that cycle.
- **Without a saved sign-in,** `SEEDBOX_REMOTE_CLEANUP_DAYS` cannot see categories
  or tags. Only the folder protects a torrent then.
- If `SEEDBOX_REMOTE_DIR` is itself in such a folder, `seedbox-pull` does nothing
  and says so.
- This only covers `seedbox-pull` and `scripts/staging-cleanup.sh`. Radarr, Sonarr
  and you can still delete the torrent.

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
   copied, and is still here with the right size, or was deleted here by one of
   the two [cleanups of local copies](#local-copies-on-another-drive).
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
  the import, delete the torrent yourself too, but only once it has met your
  tracker's [seeding rules](#private-trackers-never-cancel-a-download). Copies cleared by
  `SEEDBOX_STAGING_CLEANUP_DAYS` or `scripts/staging-cleanup.sh` still count;
- it is saved outside `SEEDBOX_REMOTE_DIR`. That setting must be the full path
  as qBittorrent shows it, not one starting with `~`;
- it is [marked `hr-seed`](#what-hr-seed-protects), or shares a file with one that is;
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
cleanup. With both on, it runs first. Torrents marked
[`hr-seed`](#what-hr-seed-protects) are left alone.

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

### Right after each import

`scripts/staging-cleanup.sh` does this at once instead of after some days. It is
mounted into Sonarr and Radarr, but does nothing until you add it in each app:

1. Open **Settings → Connect → + → Custom Script**.
2. Set the path to `/scripts/staging-cleanup.sh`.
3. Tick **On Import** and **On Upgrade** only, then **Test** and **Save**.

From then on, **each import deletes its copy in `torrents/`**, if:

- the library file exists, is a separate file, and has exactly the same size.
  Unlike the setting above, it does not compare the content;
- the copy is inside `/data/torrents`, with no symbolic link on the way.

Hardlinks are left alone. When no video is left in the release folder, its `.nfo`,
`.txt` and image files go too, and then the folder if it is empty. Subtitles and
anything else keep it. Folders directly in `torrents/`, such as `movies`, are
never cleared. Problems never fail an import: the file is kept, and the reason is
in `staging-cleanup.log` in the app's config folder.

The ledger is not changed, so nothing is copied again.

**Not for VPN mode.** With downloads on another drive, qBittorrent on this
computer seeds from the copy that would be deleted.

**Seedbox cleanup goes on working.** Just before it deletes a copy, the script
adds a line to `torrents/.import-confirmed`: the path, the size, the library file
and the time. If that fails, or a path has a tab or line break, the copy is kept.
When a copy is gone, `SEEDBOX_TORRENT_CLEANUP` and `SEEDBOX_REMOTE_CLEANUP_DAYS`
accept such a line instead, if:

- its path and size are exactly those that were copied, and it is not older than
  the copy. Broken lines are ignored;
- with `SEEDBOX_VERIFY_HASH=on`, the library file named there still has the hash of
  the copy. If it was renamed or replaced since, or is outside `DATA_DIR/media`,
  the torrent stays.

All other rules stay the same, including the 48 hours. Lines older than 90 days
are removed once their file is no longer on the seedbox. Do not delete the file:
torrents whose copies are gone would then stay on the seedbox.
`STAGING_CLEANUP_REGISTRY` changes its place; it must be directly in
`/data/torrents`, which all three containers share.

`STAGING_CLEANUP=off` in `.env`, then `docker compose up -d --remove-orphans`,
switches the script off without removing it from the apps.

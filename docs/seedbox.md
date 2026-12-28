# Seedbox torrent cleanup

In seedbox mode, `seedbox-pull` copies finished downloads home and then clears
away torrents that have seeded enough, so the seedbox does not fill up.

## The rule

A torrent **and its files** are deleted from the seedbox when all of these are
true:

1. It is complete, and qBittorrent has stopped (paused) it.
2. Its ratio is at least **1.5**, or it has seeded for at least **3.5 days**,
   whichever comes first.
3. Every file in it has been copied home.

The copies on this computer are never touched. A torrent you stop by hand is
treated the same way: once it meets the rule, it is deleted.

## Settings

Set these in `.env`, then run `docker compose up -d`.

| Setting | Default | What it does |
|---|---|---|
| `SEEDBOX_CLEANUP_RATIO` | `1.5` | Ratio at which a torrent has seeded enough. |
| `SEEDBOX_CLEANUP_SEED_DAYS` | `3.5` | Days of seeding after which it has seeded enough. |
| `SEEDBOX_QBT_URL` | *(empty)* | Address of the seedbox's qBittorrent. |
| `SEEDBOX_QBT_USERNAME` | *(empty)* | Its user name. |
| `SEEDBOX_QBT_PASSWORD` | *(empty)* | Its password. Empty keeps torrent cleanup off. |

Use plain numbers above 0, such as `2` or `1.5`. Anything else counts as the
default, so `0` does not turn cleanup off. To turn it off, leave
`SEEDBOX_QBT_PASSWORD` empty.

After changing a limit, also run **Connect my apps** again, so that qBittorrent
stops torrents at the new limit.

## The password must be remembered

Cleanup asks qBittorrent about its torrents, so it needs the sign-in. The
password is only in `.env` if you ticked remember in **Connect my apps**, or
typed it there yourself. Without it, copying works as usual, nothing is deleted
by this rule, and the log says so.

A running `seedbox-pull` container does not notice a newly remembered password.
Run `docker compose up -d` in the install folder once to pass it on.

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

Each copied file is listed in `config/seedbox-pull/ledger.tsv`. Cleanup runs
after the copies of a cycle, and only if the seedbox folder was listed
completely. A torrent stays when:

- any of its files is not in the ledger, including files you chose not to
  download, or has changed since it was copied;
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

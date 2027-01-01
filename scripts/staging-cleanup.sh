#!/bin/sh
# Deletes the staging copy of a file after Sonarr or Radarr has imported it
# into the library, so data/torrents does not keep a second copy of every
# film and episode for ever. In seedbox mode the seedbox keeps seeding from
# its own copy; this only removes the copy that was pulled home. The
# seedbox-pull ledger is untouched, so nothing is pulled again.
#
# Each deletion is first written to a registry (STAGING_CLEANUP_REGISTRY), as
#   path below the staging root<TAB>size<TAB>library path<TAB>Unix time
# seedbox-pull reads it, so that its cleanup of the seedbox knows that a missing
# copy was imported. Without that record the staging file is kept.
#
# Nothing runs this until you register it in each app, under Settings ->
# Connect -> + -> Custom Script: path /scripts/staging-cleanup.sh, triggers On
# Import and On Upgrade. The script is mounted into the containers by
# services/sonarr.yaml and services/radarr.yaml. STAGING_CLEANUP=off in .env
# switches it off without removing it from the apps. Do not register it when
# qBittorrent on this computer seeds from data/torrents.
#
# Safety: the staging file is deleted only when the imported library file is a
# separate file of exactly the same size, and the staging file is inside a
# staging root (STAGING_CLEANUP_ROOTS, colon-separated, default
# /data/torrents) without a symbolic link on the way. Hardlinks are left alone:
# they take no space. Anything unclear is left alone and logged. The release
# folder goes too once no video files remain in it; subtitle files and
# anything else unrecognised keep the folder. This never fails an import:
# it always exits 0.

ROOTS="${STAGING_CLEANUP_ROOTS:-/data/torrents}"
LOG_FILE="${STAGING_CLEANUP_LOG:-/config/staging-cleanup.log}"
REGISTRY="${STAGING_CLEANUP_REGISTRY:-/data/torrents/.import-confirmed}"
TAB="$(printf '\t')"
NEWLINE="$(printf '\nx')"
NEWLINE="${NEWLINE%x}"

log() {
  printf '%s staging-cleanup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
  printf '%s staging-cleanup: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" 2>/dev/null >> "$LOG_FILE" || true
}

# record_import PATH SIZE LIBRARY_PATH: add one line to the registry. The lock
# keeps it from getting lost while seedbox-pull rewrites the file. In a subshell,
# because a failing exec would end the script.
record_import() {
  if [ -L "$REGISTRY" ]; then return 1; fi
  (
    exec 8>> "$REGISTRY.lock" || exit 1
    tries=0
    # Without a message the lock is taken; with one, this drive has no locks.
    while ! lock_error="$(flock -n 8 2>&1)" && [ -z "$lock_error" ]; do
      tries=$((tries + 1))
      [ "$tries" -lt 10 ] || exit 1
      sleep 1
    done
    # A line cut short by a crash or a full disk must not swallow this one.
    start=""
    if [ -s "$REGISTRY" ] && [ -n "$(tail -c 1 "$REGISTRY")" ]; then start="$NEWLINE"; fi
    printf '%s%s\t%s\t%s\t%s\n' "$start" "$1" "$2" "$3" "$(date +%s)" >> "$REGISTRY"
  ) 2>/dev/null
}

# file_stat GNU_FORMAT BSD_FORMAT FILE: GNU and BusyBox stat take -c, macOS and
# BSD stat take -f. Chosen by a test, not by trying one after the other, because
# GNU stat takes -f too, with another meaning.
if stat -c %s / > /dev/null 2>&1; then
  file_stat() { stat -c "$1" "$3" 2>/dev/null; }
else
  file_stat() { stat -f "$2" "$3" 2>/dev/null; }
fi

# The Test button in Settings -> Connect.
case "${radarr_eventtype:-}${sonarr_eventtype:-}" in
  Test) log "test ok"; exit 0 ;;
esac

# Only a plain "on" (or nothing, when run by hand) counts, so that a typo in the
# switch deletes nothing.
if [ "${STAGING_CLEANUP:-on}" != on ]; then
  log "off: STAGING_CLEANUP is not on"
  exit 0
fi

source_path="${radarr_moviefile_sourcepath:-${sonarr_episodefile_sourcepath:-}}"
library_path="${radarr_moviefile_path:-${sonarr_episodefile_path:-}}"

if [ -z "$source_path" ] || [ -z "$library_path" ]; then
  log "kept: no source or library path in the environment"
  exit 0
fi
if [ "$source_path" = "$library_path" ]; then
  log "kept: source and library are the same file: $source_path"
  exit 0
fi
for path in "$source_path" "$library_path"; do
  case "$path/" in
    [!/]* | */../* | */./*) log "kept: unsafe path: $path"; exit 0 ;;
  esac
done
if [ ! -f "$source_path" ]; then
  log "kept: staging file is already gone: $source_path"
  exit 0
fi
if [ ! -f "$library_path" ]; then
  log "kept: library file not found, staging copy stays: $source_path"
  exit 0
fi

# The staging file must be strictly inside one of the staging roots, and the
# library file outside all of them. An empty root, or /, would match everything.
root_of=""
library_staged=""
old_ifs="$IFS"
IFS=:
set -f
for root in $ROOTS; do
  while [ "${root%/}" != "$root" ]; do root="${root%/}"; done
  [ -n "$root" ] || continue
  case "$source_path" in "$root"/*) [ -n "$root_of" ] || root_of="$root" ;; esac
  case "$library_path" in "$root"/*) library_staged=1 ;; esac
done
set +f
IFS="$old_ifs"
if [ -z "$root_of" ]; then
  log "kept: staging file is outside $ROOTS: $source_path"
  exit 0
fi
if [ -n "$library_staged" ]; then
  log "kept: library file is in the staging folder: $library_path"
  exit 0
fi

# A symbolic link below the root could lead out of the staging folder.
link_path="$root_of"
link_rest="${source_path#"$root_of"/}"
while [ -n "$link_rest" ]; do
  link_path="$link_path/${link_rest%%/*}"
  if [ -L "$link_path" ]; then
    log "kept: symbolic link in the staging path: $link_path"
    exit 0
  fi
  case "$link_rest" in */*) link_rest="${link_rest#*/}" ;; *) link_rest="" ;; esac
done
# Kept for a private tracker; see docs/seedbox.md.
case "/$(printf '%s' "${source_path#"$root_of"/}" | LC_ALL=C tr '[:upper:]' '[:lower:]')" in
  */hr-seed/*) log "kept: in a folder named hr-seed: $source_path"; exit 0 ;;
esac
if [ -L "$library_path" ]; then
  log "kept: library file is a symbolic link: $library_path"
  exit 0
fi

# Both names can lead to one file: a hardlink, or a library folder that is
# itself a link into staging, where deleting would destroy the only copy.
if [ "$(file_stat %d:%i %d:%i "$source_path")" = "$(file_stat %d:%i %d:%i "$library_path")" ] ||
  [ -n "$(find "$source_path" -links +1 2>/dev/null)" ]; then
  log "kept: hardlinked, so it takes no extra space: $source_path"
  exit 0
fi

source_size="$(file_stat %s %z "$source_path")"
library_size="$(file_stat %s %z "$library_path")"
if [ -z "$source_size" ] || [ "$source_size" != "$library_size" ]; then
  log "kept: sizes differ (staging $source_size, library $library_size): $source_path"
  exit 0
fi

# Recorded before the deletion: a record too many is harmless, because
# seedbox-pull only looks at it once the file is gone. One too few would keep
# the torrent on the seedbox for ever.
case "$source_path$library_path" in
  *"$TAB"* | *"$NEWLINE"*)
    log "kept: tab or line break in a path, so it cannot be recorded: $source_path"
    exit 0
    ;;
esac
if ! record_import "${source_path#"$root_of"/}" "$source_size" "$library_path"; then
  log "kept: the import could not be recorded in $REGISTRY: $source_path"
  exit 0
fi

if ! rm -f "$source_path"; then
  log "kept: could not delete staging file: $source_path"
  exit 0
fi
log "deleted staging copy ($source_size bytes, imported to $library_path): $source_path"

# Clear the release folder once no video remains in it. A staging root and the
# category folders directly under it (movies, tv, or any other name) are never
# cleared: loose files can sit there next to other releases.
folder="${source_path%/*}"
case "${folder#"$root_of"}" in
  /*/*) ;;
  *) exit 0 ;;
esac
[ -d "$folder" ] || exit 0
if [ -n "$(find "$folder" -type f \( -iname '*.mkv' -o -iname '*.mp4' -o -iname '*.avi' \
    -o -iname '*.m4v' -o -iname '*.ts' -o -iname '*.wmv' -o -iname '*.mov' \) -print 2>/dev/null | head -n 1)" ]; then
  log "kept folder, other video files remain: $folder"
  exit 0
fi
find "$folder" -type f \( -iname '*.nfo' -o -iname '*.jpg' -o -iname '*.jpeg' \
  -o -iname '*.png' -o -iname '*.txt' \) -exec rm -f {} + 2>/dev/null
find "$folder" -depth -type d -exec rmdir {} + 2>/dev/null
if [ -d "$folder" ]; then
  log "kept folder, unrecognised files remain: $folder"
else
  log "deleted staging folder: $folder"
fi
exit 0

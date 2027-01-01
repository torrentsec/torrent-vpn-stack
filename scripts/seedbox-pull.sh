#!/bin/sh
# Copies finished downloads from a seedbox into data/torrents. Listing and
# cleanup use SFTP; file copies use segmented HTTPS when configured
# (SEEDBOX_HTTP_BASE/USER/PASSWORD), falling back to SFTP on any failure.
# Runs inside the seedbox-pull container (services/seedbox-pull.yaml).
#
# Files are copied, never moved, so the seedbox keeps seeding. Each pulled file
# is written to a ledger and is not pulled again, even if the local copy has
# been deleted since. When several files of one torrent folder are waiting, they
# are gathered in a hidden folder and appear together once all are here, so that
# half a season is never imported (SEEDBOX_HOLD_PARTIAL=off turns this off).
#
# Nothing is deleted unless you ask for it. All of these are off by default:
# - Torrents (SEEDBOX_TORRENT_CLEANUP=on): a stopped torrent is removed from the
#   seedbox together with its files once it has reached SEEDBOX_CLEANUP_RATIO,
#   or has seeded for SEEDBOX_CLEANUP_SEED_DAYS, whichever comes first. This
#   needs the qBittorrent sign-in (SEEDBOX_QBT_URL, _USERNAME, _PASSWORD).
# - Files (SEEDBOX_REMOTE_CLEANUP_DAYS): pulled files older than that are deleted
#   from the seedbox, even if they are still seeding.
# - Local copies (SEEDBOX_STAGING_CLEANUP_DAYS): a copy in data/torrents is
#   deleted once the library holds an identical file.
# Anything in a folder named hr-seed is never pulled or deleted, here or there. It
# is for torrents that only have to go on seeding for a private tracker. With the
# qBittorrent sign-in, torrents with that category or tag are not deleted either,
# nor files they share with others; if that cannot be checked, nothing is deleted.
# Before anything is deleted from the seedbox, the listing must be complete, and
# every file must be listed there exactly as it was pulled, still be here with
# the right size, and have been pulled SEEDBOX_CLEANUP_GRACE_HOURS ago. A copy
# that is gone counts only if clean_staging or scripts/staging-cleanup.sh
# recorded that the library had the file when they deleted it.
#
# qBittorrent can show a file that is still downloading in the completed folder at
# its full size, with only its modification time moving. So a file is copied only
# once it has been unchanged for SEEDBOX_PULL_MIN_AGE_SECONDS (0 = do not wait).
#
# Set SEEDBOX_PULL_LIB=1 to source the functions without starting the loop.

TAB="$(printf '\t')"
STATE_DIR="${SEEDBOX_STATE_DIR:-/state}"
DATA_ROOT="${SEEDBOX_DATA_ROOT:-/data/torrents}"
LIBRARY_ROOT="${SEEDBOX_LIBRARY_ROOT:-/library}"
KEY_FILE="${SEEDBOX_KEY_PATH:-/run/secrets/seedbox_key}"
LEDGER="$STATE_DIR/ledger.tsv"
HELD="$STATE_DIR/held.tsv"
RETRIES="$STATE_DIR/retries.tsv"
IMPORTED="$STATE_DIR/imported.tsv"
BAD_COPIES="$STATE_DIR/bad-copies.tsv"
LOCK="$STATE_DIR/.pull.lock"
# Written by scripts/staging-cleanup.sh in the Sonarr and Radarr containers.
REGISTRY="${STAGING_CLEANUP_REGISTRY:-$DATA_ROOT/.import-confirmed}"
REGISTRY_SECONDS=7776000 # 90 days
KNOWN_HOSTS="$STATE_DIR/known_hosts"
STATUS="$STATE_DIR/status"
HEARTBEAT="$STATE_DIR/heartbeat"
ADAPTIVE="$STATE_DIR/adaptive.tsv"
HTTP_PAUSE="$STATE_DIR/http-pause"
RESULTS_DIR="$STATE_DIR/results"
SMALL_FILE=16777216
TEMP_PREFIX=".seedbox-pull.partial-"
HOLD_DIR=".seedbox-pull.hold"
SFTP_SESSIONS=2
# A copy slower than this for SEEDBOX_STALL_SECONDS counts as stuck.
STALL_BYTES_PER_SECOND=256

child=""
temp_file=""
last_error=""
files_pulled=0
http_disabled=""
qbt_base=""
qbt_cookie=""
listed=no

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

# Log a problem and remember it for the status file.
problem() {
  last_error="$*"
  log "ERROR: $*"
}

# A file or torrent name for the log, unless names are to be left out of it.
shown() {
  if [ "${SEEDBOX_LOG_NAMES:-on}" = off ]; then printf '(name hidden)'; else printf '%s' "$1"; fi
}

# beat SECONDS: promise the container healthcheck another sign of life within
# that time. If the loop hangs, the promise expires and it turns unhealthy.
beat() {
  { printf '%s\n' "$(($(date +%s) + $1))" > "$HEARTBEAT"; } 2>/dev/null
}

is_https() {
  case "$1" in [Hh][Tt][Tt][Pp][Ss]://?*) return 0 ;; *) return 1 ;; esac
}

# ── Lists ─────────────────────────────────────────────────────────────
# A listing line is  size<TAB>mtime<TAB>path  (from rclone lsf).
# A ledger line is   path<TAB>size<TAB>mtime<TAB>pulled_at[<TAB>sha256].
# Times are in Unix seconds, so a change of timezone does not make old files
# look new. Older ledgers stop after mtime; stamp_ledger adds the rest. If a path
# is there more than once, the last line describes the copy that is here.

# Drop unfinished files, and names that cannot be handled safely. A path that is
# listed more than once is kept once, at its newest time. Nothing from the seedbox
# may land on the registry of imports, in any spelling, or it could fake entries.
# Folders named hr-seed are left out, so nothing in them is pulled or deleted.
# stdin: listing. stdout: listing.
usable_files() {
  RESERVED="${REGISTRY#"$DATA_ROOT"/}" LC_ALL=C awk -F '\t' '
    BEGIN { reserved = tolower(ENVIRON["RESERVED"]) }
    NF != 3 || $1 !~ /^[0-9]+$/ || $2 !~ /^-?[0-9]+$/ || $3 == "" { next }
    $3 ~ /^\// || $3 ~ /(^|\/)\.\.?(\/|$)/ || $3 ~ /\/\// { next }
    $3 ~ /[[:cntrl:]]/ || $3 ~ /(^|\/)\.seedbox-pull\./ { next }
    $3 ~ /\.(part|partial|!qB)$/ { next }
    index(tolower($3), reserved) == 1 { next }
    tolower($3) ~ /(^|\/)hr-seed(\/|$)/ { next }
    !($3 in line) { order[++count] = $3 }
    !($3 in line) || $2 + 0 >= mtime[$3] { line[$3] = $0; mtime[$3] = $2 + 0 }
    END { for (i = 1; i <= count; i++) print line[order[i]] }
  '
}

# stamp_ledger NOW: give ledger lines without a time of copying the time now, so
# that the grace period before a deletion starts from here.
stamp_ledger() {
  LC_ALL=C awk -F '\t' 'NF >= 3 && $4 !~ /^[0-9]+$/ { old = 1 } END { exit old ? 0 : 1 }' "$LEDGER" || return 0
  LC_ALL=C awk -F '\t' -v now="$1" '
    NF >= 3 && $4 !~ /^[0-9]+$/ { print $1 "\t" $2 "\t" $3 "\t" now; next }
    { print }
  ' "$LEDGER" > "$LEDGER.tmp" && mv -f "$LEDGER.tmp" "$LEDGER"
}

# new_files LEDGER LISTING [HELD]: files whose path, size and mtime are not all
# in the ledger (or among the files held back), as path, size and mtime.
new_files() {
  LC_ALL=C awk -F '\t' '
    source == "ledger" { seen[$1 "\t" $2 "\t" $3] = 1; next }
    { line = $3 "\t" $1 "\t" $2 }
    !(line in seen) { print line }
  ' source=ledger "$1" "${3:-/dev/null}" source=listing "$2"
}

# cleanup_files LEDGER LISTING DAYS NOW GRACE_SECONDS: remote files that were
# pulled exactly as they are now at least GRACE_SECONDS ago, and were last
# changed more than DAYS days ago, as ledger lines.
cleanup_files() {
  LC_ALL=C awk -F '\t' '
    source == "ledger" { last[$1] = $2 "\t" $3; at[$1] = $4; sum[$1] = $5; next }
    days > 0 && ($3 in last) && last[$3] == $1 "\t" $2 && at[$3] ~ /^[0-9]+$/ &&
      now - at[$3] >= grace && now - $2 > days * 86400 {
      print $3 "\t" $1 "\t" $2 "\t" at[$3] "\t" sum[$3]
    }
  ' days="$3" now="$4" grace="$5" source=ledger "$1" source=listing "$2"
}

# in_hr_seed PATH: true if any part of the path is named hr-seed.
in_hr_seed() {
  case "/$(printf '%s' "$1" | LC_ALL=C tr '[:upper:]' '[:lower:]')/" in */hr-seed/*) return 0 ;; *) return 1 ;; esac
}

# unprotected_files NAMES LISTING: the listing without files that may belong to a
# torrent marked hr-seed. NAMES are file names as qBittorrent gives them, below a
# save path that can look different over SFTP. So a file counts as the same when
# either name ends with the other one; a file too many is kept, never one too few.
unprotected_files() {
  LC_ALL=C awk -F '\t' '
    source == "names" {
      whole[$0] = 1
      rest = $0
      tail[rest] = 1
      while ((i = index(rest, "/")) > 0) { rest = substr(rest, i + 1); tail[rest] = 1 }
      next
    }
    {
      rest = $3
      if (rest in tail) next
      while ((i = index(rest, "/")) > 0) { rest = substr(rest, i + 1); if (rest in whole) next }
      print
    }
  ' source=names "$1" source=listing "$2"
}

# A whole number above zero.
is_positive() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
    *[1-9]*) return 0 ;;
    *) return 1 ;;
  esac
}

# Seconds a remote file must have been unchanged before it is copied.
min_age_seconds() {
  case "${SEEDBOX_PULL_MIN_AGE_SECONDS:-}" in
    '' | *[!0-9]*) printf '300' ;;
    *) printf '%s' "$SEEDBOX_PULL_MIN_AGE_SECONDS" ;;
  esac
}

# settled_files NOW MIN_AGE: the new files that have stopped changing. The others
# stay on the list of new files, so the rest of their torrent folder waits for
# them. A time more than a day ahead is wrong rather than recent, and would
# otherwise keep a file waiting for ever.
# stdin and stdout: path, size and mtime.
settled_files() {
  LC_ALL=C awk -F '\t' -v now="$1" -v min_age="$2" '
    min_age + 0 == 0 || now - $3 >= min_age + 0 || $3 - now > 86400 { print }
  '
}

# ── Files that keep failing ───────────────────────────────────────────
# retries.tsv lines: path<TAB>size<TAB>mtime<TAB>failures<TAB>next_try

# due_files RETRIES NEW NOW: the new files that need not wait any longer.
due_files() {
  LC_ALL=C awk -F '\t' '
    source == "retries" { if ($5 > now) wait[$1 "\t" $2 "\t" $3] = 1; next }
    !(($1 "\t" $2 "\t" $3) in wait) { print }
  ' now="$3" source=retries "$1" source=new "$2"
}

# next_retries RETRIES FAILED STILL_NEW NOW LONGEST: the retry list after a
# cycle. The first failure is tried again in the next cycle; after that the wait
# doubles from ten minutes up to LONGEST seconds. Files that are no longer
# waiting to be copied, or that have changed, start afresh.
next_retries() {
  LC_ALL=C awk -F '\t' '
    { key = $1 "\t" $2 "\t" $3 }
    source == "new" { wanted[key] = 1; next }
    source == "retries" { if (key in wanted) { count[key] = $4; next_try[key] = $5 }; next }
    (key in wanted) {
      count[key]++
      delay = 0
      if (count[key] > 1) delay = 600
      for (i = 2; i < count[key] && delay < longest; i++) delay *= 2
      next_try[key] = now + (delay > longest ? longest : delay)
    }
    END { for (key in count) print key "\t" count[key] "\t" next_try[key] }
  ' now="$4" longest="$5" source=new "$3" source=retries "$1" source=failed "$2"
}

# ── Torrent folders that are not complete yet ─────────────────────────
# A torrent folder is taken to be category/name/, so tv/Show/a.mkv belongs to
# tv/Show. Files higher up are single-file torrents and appear one by one.

# shellcheck disable=SC2016 # awk code, not shell
AWK_GROUP='function group(path,  part) { return split(path, part, "/") > 2 ? part[1] "/" part[2] : "" }'

# plan_holds NEW HELD DUE: the due files, each with 1 if it must be held back
# because others of its torrent folder are waiting or held too, otherwise 0.
plan_holds() {
  LC_ALL=C awk -F '\t' -v hold="${SEEDBOX_HOLD_PARTIAL:-on}" "$AWK_GROUP"'
    { name = group($1) }
    source == "new" { count[name]++; next }
    source == "held" { held[name] = 1; next }
    { print $0 "\t" ((hold != "off" && name != "" && (count[name] > 1 || (name in held))) ? 1 : 0) }
  ' source=new "$1" source=held "$2" source=due "$3"
}

# ready_groups HELD NEW LISTED NOW: held torrent folders with nothing left to
# copy. After an incomplete listing something may be missing without a trace, so
# then they wait until nothing has been added for six hours.
ready_groups() {
  LC_ALL=C awk -F '\t' -v hold="${SEEDBOX_HOLD_PARTIAL:-on}" -v listed="$3" -v now="$4" "$AWK_GROUP"'
    { name = group($1); key = $1 "\t" $2 "\t" $3 }
    source == "held" { here[key] = 1; if ($4 > newest[name]) newest[name] = $4; next }
    !(key in here) { waiting[name] = 1 }
    END {
      for (name in newest)
        if (hold == "off" || (!(name in waiting) && (listed == "yes" || now - newest[name] >= 21600))) print name
    }
  ' source=held "$1" source=new "$2"
}

# held_lines NAME: the held files of one torrent folder. With "not", all others.
held_lines() {
  GROUP="$1" LC_ALL=C awk -F '\t' -v other="${2:-}" "$AWK_GROUP"'
    (group($1) == ENVIRON["GROUP"]) == (other == "") {
      if (!($1 in line)) order[++count] = $1
      line[$1] = $0
    }
    END { for (i = 1; i <= count; i++) print line[order[i]] }
  ' "$HELD"
}

# ── Local files ───────────────────────────────────────────────────────

# held_path PATH: where a held file waits. It is inside the category folder,
# which can be a drive of its own, so that the final rename is instant.
held_path() {
  printf '%s/%s/%s' "${1%%/*}" "$HOLD_DIR" "${1#*/}"
}

# has_symlink PATH: true if any part of the path below DATA_ROOT is a symbolic
# link, which could lead out of the torrents folder.
has_symlink() {
  link_path="$DATA_ROOT"
  link_rest="$1"
  while :; do
    link_path="$link_path/${link_rest%%/*}"
    [ ! -L "$link_path" ] || return 0
    case "$link_rest" in */*) link_rest="${link_rest#*/}" ;; *) return 1 ;; esac
  done
}

file_has_size() { # FILE SIZE
  [ -f "$1" ] && [ -n "$(find "$1" -size "${2}c" 2>/dev/null)" ]
}

# name_taken FILE: true if something is there under another spelling. Windows and
# macOS drives treat Film.mkv and film.mkv as one file.
name_taken() {
  [ -e "$1" ] && ! find "${1%/*}" -maxdepth 1 2>/dev/null | grep -Fxq -- "$1"
}

# windows_note PATH: an explanation, if Windows drives do not allow the name.
windows_note() {
  NAME="$1" LC_ALL=C awk 'BEGIN {
    name = tolower(ENVIRON["NAME"])
    if (name ~ /[<>:"\\|?*]/ || name ~ /[. ](\/|$)/ || name ~ /(^|\/)(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|\/|$)/)
      printf " Windows drives do not allow this name."
  }'
}

file_hash() {
  sha256sum < "$1" | cut -d ' ' -f 1
}

# confirmed_import PATH SIZE PULLED_AT: the library path of the newest registry
# entry for exactly this path and size, made since the copy was pulled. Fails if
# there is none. Lines that are not complete are ignored.
confirmed_import() {
  [ -f "$REGISTRY" ] && [ ! -L "$REGISTRY" ] || return 1
  WANTED="$1$TAB$2" LC_ALL=C awk -F '\t' -v since="$3" '
    NF == 4 && $1 "\t" $2 == ENVIRON["WANTED"] && $3 != "" && $4 ~ /^[0-9]+$/ &&
      since ~ /^[0-9]+$/ && $4 + 0 >= since + 0 { library = $3 }
    END { if (library == "") exit 1; print library }
  ' "$REGISTRY"
}

# prune_registry NOW: drop registry entries older than 90 days, and broken lines.
# An old entry stays while its file is still on the seedbox, because it is what
# lets that file be deleted. Needs a complete listing.
prune_registry() {
  [ -f "$REGISTRY" ] && [ ! -L "$REGISTRY" ] || return 0
  # Fails if every line can stay.
  registry_kept() {
    LC_ALL=C awk -F '\t' -v now="$1" -v keep="$REGISTRY_SECONDS" '
      source == "listing" { remote[$3 "\t" $1] = 1; next }
      NF == 4 && $2 ~ /^[0-9]+$/ && $4 ~ /^[0-9]+$/ &&
        (now - $4 <= keep || ($1 "\t" $2) in remote) { print; next }
      { dropped = 1 }
      END { exit dropped ? 0 : 1 }
    ' source=listing "$STATE_DIR/listing" source=registry "$REGISTRY"
  }
  registry_kept "$1" > /dev/null || return 0
  # The same lock as in staging-cleanup.sh, so that no new entry is lost. If it is
  # taken, the next cycle tries again. A message means this drive has no locks.
  (
    exec 8>> "$REGISTRY.lock" || exit 1
    if ! lock_error="$(flock -n 8 2>&1)" && [ -z "$lock_error" ]; then exit 0; fi
    registry_kept "$1" > "$REGISTRY.tmp" && mv -f "$REGISTRY.tmp" "$REGISTRY"
  ) 2>/dev/null || log "Old entries could not be removed from $REGISTRY."
}

# home_copy_ok PATH SIZE MTIME PULLED_AT SHA256: true only if the copy that was
# pulled is still here and intact, or was deleted after the library was found to
# hold the file: by clean_staging, or by staging-cleanup.sh. The latter compared
# only sizes, so with hash checks on the library file is checked instead.
# Sets home_problem otherwise.
home_copy_ok() {
  copy_line="$1$TAB$2$TAB$3$TAB$4"
  if [ -f "$IMPORTED" ] && grep -Fxq -- "$copy_line" "$IMPORTED"; then return 0; fi
  home_problem="The copy of $(shown "$1") here is missing or has another size."
  if has_symlink "$1"; then return 1; fi
  home_file="$DATA_ROOT/$1"
  if [ ! -e "$home_file" ]; then
    home_library="$(confirmed_import "$1" "$2" "$4")" || return 1
    home_file="$LIBRARY_ROOT/${home_library#/data/media/}"
  elif ! file_has_size "$home_file" "$2"; then
    return 1
  fi
  [ "${SEEDBOX_VERIFY_HASH:-off}" = on ] || return 0
  if [ -z "$5" ]; then
    home_problem="$(shown "$1") was copied before SEEDBOX_VERIFY_HASH was on, so it cannot be checked."
    return 1
  fi
  if ! file_has_size "$home_file" "$2"; then
    home_problem="$(shown "$1") was imported, but the library file is no longer there to check its hash."
    return 1
  fi
  home_problem="The copy of $(shown "$1") here has changed since it was pulled."
  # A copy that failed once is not read again every cycle.
  if [ -f "$BAD_COPIES" ] && grep -Fxq -- "$copy_line" "$BAD_COPIES"; then return 1; fi
  beat 7200
  if [ "$(file_hash "$home_file")" != "$5" ]; then
    printf '%s\n' "$copy_line" >> "$BAD_COPIES"
    return 1
  fi
}

# Seconds a copy must have been here before the original may be deleted.
grace_seconds() {
  if is_positive "${SEEDBOX_CLEANUP_GRACE_HOURS:-}"; then
    printf '%s' "$((SEEDBOX_CLEANUP_GRACE_HOURS * 3600))"
  else
    printf '172800'
  fi
}

# ── Torrent cleanup rules ─────────────────────────────────────────────

# cleanup_limit VALUE DEFAULT: VALUE if it is a plain number above zero, such as
# 2 or 1.5, otherwise DEFAULT.
cleanup_limit() {
  case "$1" in
    *[!0-9.]* | *.*.*) printf '%s' "$2" ;;
    *[1-9]*) printf '%s' "$1" ;;
    *) printf '%s' "$2" ;;
  esac
}

# cleanup_reason STATE PROGRESS RATIO SEEDING_SECONDS RATIO_LIMIT DAYS_LIMIT:
# why a torrent may be deleted, or nothing if it must stay. Only complete and
# stopped torrents qualify (qBittorrent 4 says paused, 5 says stopped).
cleanup_reason() {
  LC_ALL=C awk -v state="$1" -v progress="$2" -v ratio="$3" -v seconds="$4" \
    -v ratio_limit="$5" -v days_limit="$6" 'BEGIN {
    if (state !~ /^(stopped|paused)(UP|DL)$/ || progress + 0 < 1) exit
    if (ratio + 0 >= ratio_limit + 0)
      printf "ratio %.2f reached the limit of %s", ratio, ratio_limit
    # Half a second of slack absorbs rounding in limits such as 3.3 days.
    else if (seconds + 0.5 >= days_limit * 86400)
      printf "seeding time %.1f days reached the limit of %s", seconds / 86400, days_limit
  }'
}

# ledger_prefix SAVE_PATH: what to put before a file name of a torrent saved
# there to get its ledger path. Fails if it is not inside SEEDBOX_REMOTE_DIR.
ledger_prefix() {
  root="${SEEDBOX_REMOTE_DIR:-}"
  save="$1"
  # qBittorrent reports full paths, so a folder relative to home cannot match.
  case "$root" in /*) ;; *) return 1 ;; esac
  case "$save" in /*) ;; *) return 1 ;; esac
  while [ "${root%/}" != "$root" ]; do root="${root%/}"; done
  while [ "${save%/}" != "$save" ]; do save="${save%/}"; done
  case "$save" in
    "$root") ;;
    "$root"/*) printf '%s/' "${save#"$root"/}" ;;
    *) return 1 ;;
  esac
}

# torrent_files PREFIX NAMES LEDGER LISTING NOW GRACE_SECONDS: the ledger lines
# of a torrent's files. Succeeds only if there is at least one name and every one
# is in the listing exactly as it was pulled. Fails with 2 if all are, but some
# were pulled less than GRACE_SECONDS ago, and with 1 for anything else.
torrent_files() {
  LEDGER_PREFIX="$1" LC_ALL=C awk -F '\t' -v now="$5" -v grace="$6" '
    source == "ledger" { last[$1] = $2 "\t" $3; at[$1] = $4; sum[$1] = $5; next }
    source == "listing" { remote[$3] = $1 "\t" $2; next }
    {
      count++
      path = ENVIRON["LEDGER_PREFIX"] $0
      if (!(path in last) || !(path in remote) || remote[path] != last[path] || at[path] !~ /^[0-9]+$/) missing = 1
      else if (now - at[path] < grace) recent = 1
      print path "\t" last[path] "\t" at[path] "\t" sum[path]
    }
    END { exit (count == 0 || missing) ? 1 : recent ? 2 : 0 }
  ' source=ledger "$3" source=listing "$4" source=names "$2"
}

# json_rows KIND: read a qBittorrent list of objects from stdin.
# KIND torrents prints hash, state, progress, ratio, seeding_time, save_path and
# name, separated by tabs. Torrents with a missing value or an unsafe name
# (tabs, line breaks) are left out.
# KIND files prints one name per line, and fails if any name is unsafe.
# KIND protected prints the hash of each torrent whose category, tags or save path
# say hr-seed, and fails if a torrent has no category value or no usable hash.
# All fail if the text is not a complete list.
#
# The text is split at double quotes, so pieces are outside and inside a string
# in turn. A piece that ends in an odd number of backslashes ends in an escaped
# quote, so that string goes on.
json_rows() {
  LC_ALL=C awk -v kind="$1" '
    function store() {
      if (key != "") value[key] = word
      key = ""
      word = ""
    }
    function hex4(text,  i, digit, number) {
      number = 0
      for (i = 1; i <= 4; i++) {
        digit = (length(text) < i) ? 0 : index("0123456789abcdef", tolower(substr(text, i, 1)))
        if (digit == 0) { unsafe = 1; return 0 }
        number = number * 16 + digit - 1
      }
      return number
    }
    function utf8(code) {
      if (code < 1) { unsafe = 1; return "" }
      if (code < 128) return sprintf("%c", code)
      if (code < 2048) return sprintf("%c%c", 192 + int(code / 64), 128 + code % 64)
      if (code < 65536) return sprintf("%c%c%c", 224 + int(code / 4096), 128 + int(code / 64) % 64, 128 + code % 64)
      return sprintf("%c%c%c%c", 240 + int(code / 262144), 128 + int(code / 4096) % 64, 128 + int(code / 64) % 64, 128 + code % 64)
    }
    function decode(text,  out, i, c, code, low) {
      out = ""
      while ((i = index(text, "\\")) > 0) {
        out = out substr(text, 1, i - 1)
        c = substr(text, i + 1, 1)
        text = substr(text, i + 2)
        if (c == "u") {
          code = hex4(text)
          text = substr(text, 5)
          if (code >= 55296 && code <= 56319 && substr(text, 1, 2) == "\\u") {
            low = hex4(substr(text, 3))
            text = substr(text, 7)
            if (low < 56320 || low > 57343) { unsafe = 1; low = 56320 }
            code = 65536 + (code - 55296) * 1024 + low - 56320
          } else if (code >= 55296 && code <= 57343) unsafe = 1
          out = out utf8(code)
        } else if (c == "\"" || c == "\\" || c == "/") out = out c
        else unsafe = 1 # line breaks, tabs and other control characters
      }
      out = out text
      if (out ~ /[[:cntrl:]]/) unsafe = 1
      return out
    }
    function marked(text, separator,  part, i, count) {
      count = split(tolower(text), part, separator)
      for (i = 1; i <= count; i++) {
        gsub(/^ +| +$/, "", part[i])
        if (part[i] == "hr-seed") return 1
      }
      return 0
    }
    function row(  name, folder) {
      if (kind == "protected") {
        if (!("category" in value)) broken = 1
        else if (marked(decode(value["category"]), "/") || marked(decode(value["tags"]), ",") ||
          marked(decode(value["save_path"]), "/")) {
          if (value["hash"] !~ /^[0-9A-Fa-f]+$/ || length(value["hash"]) < 40) broken = 1
          else print value["hash"]
        }
        return
      }
      unsafe = 0
      name = decode(value["name"])
      if (name == "") unsafe = 1
      if (kind == "files") {
        if (unsafe) broken = 1
        else print name
        return
      }
      folder = decode(value["save_path"])
      if (unsafe || folder == "" || value["state"] == "" || value["progress"] == "" ||
        value["ratio"] == "" || value["seeding_time"] == "") return
      # The hash goes into a delete request, where "all" would mean everything.
      if (value["hash"] !~ /^[0-9A-Fa-f]+$/ || length(value["hash"]) < 40) return
      print value["hash"] "\t" value["state"] "\t" value["progress"] "\t" value["ratio"] "\t" value["seeding_time"] "\t" folder "\t" name
    }
    function outside(text,  i, c, size) {
      size = length(text)
      for (i = 1; i <= size; i++) {
        c = substr(text, i, 1)
        if (c ~ /[ \t\r\n]/) continue
        if (first == "") first = c
        if (c == "{" || c == "[") {
          depth++
          if (depth == 2) { split("", value); key = ""; word = "" }
        } else if (c == "}" || c == "]") {
          if (depth == 2) { store(); row() }
          depth--
          if (depth < 0) broken = 1
        } else if (depth != 2) continue
        else if (c == ":") { key = word; word = "" }
        else if (c == ",") store()
        else word = word c
      }
    }
    BEGIN { RS = "\""; depth = 0; inside = 0 }
    !inside { outside($0); inside = 1; string = ""; next }
    {
      string = string $0
      slashes = 0
      while (slashes < length(string) && substr(string, length(string) - slashes, 1) == "\\") slashes++
      if (slashes % 2) { string = string "\""; next }
      if (depth == 2) word = string
      string = ""
      inside = 0
    }
    END { exit (broken || depth != 0 || first != "[" || !inside || string != "") ? 1 : 0 }
  '
}

# ── rclone ────────────────────────────────────────────────────────────

# Run in the background and wait, so that a stop signal is acted on at once.
run_rclone() {
  rclone "$@" &
  child=$!
  wait "$child"
  rclone_result=$?
  child=""
  return "$rclone_result"
}

# written_bytes PID: how much a process has written so far, or nothing where the
# system does not say.
written_bytes() {
  { awk '$1 == "wchar:" { print $2 }' "/proc/$1/io"; } 2>/dev/null
}

# watch_copy PID: end a copy that has all but stopped. rclone gives up on a
# connection that is silent (RCLONE_TIMEOUT), but not on one that only trickles.
watch_copy() {
  window="${SEEDBOX_STALL_SECONDS:-600}"
  is_positive "$window" || window=600
  pause=5
  [ "$window" -ge "$pause" ] || pause="$window"
  before="$(written_bytes "$1")"
  is_positive "$before" || before=0
  waited=0
  nap=""
  trap '[ -z "$nap" ] || kill "$nap" 2>/dev/null; exit 0' TERM
  while kill -0 "$1" 2>/dev/null; do
    sleep "$pause" &
    nap=$!
    wait "$nap"
    waited=$((waited + pause))
    [ "$waited" -ge "$window" ] || continue
    waited=0
    now_written="$(written_bytes "$1")"
    [ -n "$now_written" ] || continue
    if [ "$((now_written - before))" -lt "$((window * STALL_BYTES_PER_SECOND))" ]; then
      kill "$1" 2>/dev/null
      sleep 5
      kill -9 "$1" 2>/dev/null
      return
    fi
    before="$now_written"
  done
}

# Copy one file with rclone, under the watch of watch_copy.
run_copy() {
  if [ "${SEEDBOX_LOG_NAMES:-on}" = off ]; then
    rclone copyto "$@" 2>/dev/null &
  else
    rclone copyto "$@" &
  fi
  child=$!
  watch_copy "$child" > /dev/null 2>&1 &
  watcher=$!
  wait "$child"
  rclone_result=$?
  child=""
  kill "$watcher" 2>/dev/null
  wait "$watcher" 2>/dev/null
  return "$rclone_result"
}

# Segmented HTTPS copy is on only when all three settings are present, and the
# address is https: the password must never be sent in the clear.
http_enabled() {
  is_https "${SEEDBOX_HTTP_BASE:-}" && [ -n "${SEEDBOX_HTTP_USER:-}" ] && [ -n "${SEEDBOX_HTTP_PASSWORD:-}" ]
}

# http_usable: HTTPS is on, and has not failed in this cycle. Copies run as
# separate processes, so a failure is shared through a file.
http_usable() {
  http_enabled && [ -z "$http_disabled" ] && [ ! -e "$RESULTS_DIR/https-disabled" ]
}

# http_paused NOW: after HTTPS has failed in two cycles in a row it is left alone
# for a while, so that a wrong password does not get the account locked.
http_paused() {
  [ -f "$HTTP_PAUSE" ] || return 1
  IFS="$TAB" read -r pause_failures pause_until < "$HTTP_PAUSE"
  is_positive "$pause_until" && [ "$pause_until" -gt "$1" ]
}

# pause_http NOW: note a cycle in which HTTPS only failed. The wait doubles from
# ten minutes up to six hours. A restart, as after new settings, clears it.
pause_http() {
  pause_failures=0
  if [ -f "$HTTP_PAUSE" ]; then IFS="$TAB" read -r pause_failures pause_until < "$HTTP_PAUSE"; fi
  is_positive "$pause_failures" || pause_failures=0
  pause_failures=$((pause_failures + 1))
  pause_length=0
  if [ "$pause_failures" -gt 1 ]; then
    pause_length=600
    step=2
    while [ "$step" -lt "$pause_failures" ] && [ "$pause_length" -lt 21600 ]; do
      pause_length=$((pause_length * 2))
      step=$((step + 1))
    done
    [ "$pause_length" -le 21600 ] || pause_length=21600
    log "HTTPS copies failed in $pause_failures cycles in a row. Using only SFTP for the next $((pause_length / 60)) minutes."
  fi
  printf '%s\t%s\n' "$pause_failures" "$(($1 + pause_length))" > "$HTTP_PAUSE"
}

# SEEDBOX_HTTP_STREAMS is a ceiling, not a fixed count: the adaptive
# controller below starts at 4 streams and moves between 2 and this ceiling
# (itself capped at 16) based on measured throughput.
http_stream_ceiling() {
  if is_positive "${SEEDBOX_HTTP_STREAMS:-}"; then
    if [ "$SEEDBOX_HTTP_STREAMS" -gt 16 ]; then printf '16'; else printf '%s' "$SEEDBOX_HTTP_STREAMS"; fi
  else
    printf '16'
  fi
}

# Files copied at once. Default 2, cap 4; SFTP-only is capped at 2 because
# seedbox providers limit simultaneous SSH sessions.
parallel_files() {
  n="${SEEDBOX_PULL_PARALLEL:-2}"
  is_positive "$n" || n=2
  [ "$n" -gt 4 ] && n=4
  if { ! http_enabled || [ -n "$http_disabled" ]; } && [ "$n" -gt "$SFTP_SESSIONS" ]; then n="$SFTP_SESSIONS"; fi
  printf '%s' "$n"
}

# adaptive.tsv lines: transport<TAB>streams<TAB>rate_bytes_per_second
adaptive_value() { # TRANSPORT FIELD(2=streams,3=rate)
  [ -f "$ADAPTIVE" ] || return 0
  LC_ALL=C awk -F '\t' -v t="$1" -v f="$2" '$1 == t { print $f; exit }' "$ADAPTIVE"
}

# Current HTTPS stream count: remembered value clamped to [2, ceiling],
# starting at 4 on a fresh install.
adaptive_streams() {
  ceiling="$(http_stream_ceiling)"
  [ "$ceiling" -lt 2 ] && { printf '%s' "$ceiling"; return; }
  streams="$(adaptive_value https 2)"
  is_positive "$streams" || streams=4
  [ "$streams" -lt 2 ] && streams=2
  [ "$streams" -gt "$ceiling" ] && streams="$ceiling"
  printf '%s' "$streams"
}

# adaptive_next CURRENT PREVIOUS_RATE NEW_RATE RESULT CEILING: AIMD step.
# Error: halve. Throughput up >10%: +2 streams (additive increase).
# Down >10%: -2 (multiplicative-ish decrease, gentler). Else hold.
adaptive_next() {
  LC_ALL=C awk -v cur="$1" -v prev="$2" -v new="$3" -v result="$4" -v ceiling="$5" 'BEGIN {
    if (result != "ok") next_streams = int(cur / 2);
    else if (prev > 0 && new > prev * 1.1) next_streams = cur + 2;
    else if (prev > 0 && new < prev * 0.9) next_streams = cur - 2;
    else next_streams = cur;
    if (next_streams < 2) next_streams = 2;
    if (next_streams > ceiling) next_streams = ceiling;
    print next_streams;
  }'
}

# Record one measured HTTPS sample and step the controller. Only large
# files over at least 2 seconds count; small/fast copies are noise.
adaptive_record() { # STREAMS SIZE SECONDS RESULT
  if [ "$4" = ok ]; then
    [ "$2" -ge "$SMALL_FILE" ] && [ "$3" -ge 2 ] || return 0
    rate=$(( $2 / $3 ))
  else
    rate=0
  fi
  previous="$(adaptive_value https 3)"
  is_positive "$previous" || previous=0
  next_streams="$(adaptive_next "$1" "$previous" "$rate" "$4" "$(http_stream_ceiling)")"
  mkdir -p "$STATE_DIR"
  grep -v "^https$TAB" "$ADAPTIVE" 2>/dev/null > "$ADAPTIVE.tmp" || true
  printf 'https\t%s\t%s\n' "$next_streams" "$rate" >> "$ADAPTIVE.tmp"
  mv -f "$ADAPTIVE.tmp" "$ADAPTIVE"
  log "Adaptive HTTPS: $1 streams at $rate B/s ($4); next copy uses $next_streams."
}

# Split a simple bandwidth limit (512k, 10M, 1G, plain bytes) fairly across
# parallel jobs. Timetables and anything unrecognised pass through unchanged.
bw_per_job() { # JOBS
  limit="${SEEDBOX_BW_LIMIT:-}"
  [ -n "$limit" ] || return 0
  LC_ALL=C awk -v limit="$limit" -v jobs="$1" 'BEGIN {
    if (limit !~ /^[0-9]+[kKmMgG]?$/) { print limit; exit }
    n = limit; sub(/[kKmMgG]$/, "", n);
    unit = substr(limit, length(limit), 1);
    mult = (unit ~ /[kK]/) ? 1024 : (unit ~ /[mM]/) ? 1048576 : (unit ~ /[gG]/) ? 1073741824 : 1;
    per = int(n * mult / jobs);
    if (per < 1024) per = 1024;
    print per;
  }'
}

# Queue order: small files first (they finish instantly and unblock imports),
# then large files largest-first (longest-processing-time scheduling, so one
# huge file does not become the straggler at the end), oldest first on ties.
sort_queue() {
  LC_ALL=C awk -F '\t' -v small="$SMALL_FILE" '{
    class = ($2 < small) ? 0 : 1;
    printf "%d\t%021.0f\t%020d\t%s\n", class, (class ? -$2 : $2), $3, $0;
  }' | LC_ALL=C sort -t "$TAB" -k1,1n -k2,2n -k3,3n | cut -f4-
}

# Everything rclone needs is in the environment; there is no config file.
configure_rclone() {
  export RCLONE_CONFIG=/notfound
  export RCLONE_LOG_LEVEL=ERROR
  export RCLONE_RETRIES=2
  export RCLONE_CONTIMEOUT=30s
  # Give up on a silent connection, instead of waiting for it for ever.
  export RCLONE_TIMEOUT=3m
  export RCLONE_LOW_LEVEL_RETRIES=5
  export RCLONE_CONFIG_SEEDBOX_TYPE=sftp
  export RCLONE_CONFIG_SEEDBOX_HOST="${SEEDBOX_HOST:-}"
  export RCLONE_CONFIG_SEEDBOX_PORT="${SEEDBOX_PORT:-22}"
  export RCLONE_CONFIG_SEEDBOX_USER="${SEEDBOX_USER:-}"
  export RCLONE_CONFIG_SEEDBOX_KEY_FILE="$KEY_FILE"
  # With this set, rclone refuses a server whose key is not in the file.
  export RCLONE_CONFIG_SEEDBOX_KNOWN_HOSTS_FILE="$KNOWN_HOSTS"
  # SFTP only: do not try to run commands on the seedbox.
  export RCLONE_CONFIG_SEEDBOX_SHELL_TYPE=none
  export RCLONE_CONFIG_SEEDBOX_DISABLE_HASHCHECK=true
  if http_enabled; then
    http_base="${SEEDBOX_HTTP_BASE%/}"
    export RCLONE_CONFIG_SEEDBOXHTTP_TYPE=http
    export RCLONE_CONFIG_SEEDBOXHTTP_URL="$http_base"
    # The http backend has no user/pass options (they are silently ignored,
    # which gave 401s); credentials go in an Authorization header instead.
    # Base64 has no commas, so the CSV header list needs no quoting.
    basic="$(printf '%s:%s' "$SEEDBOX_HTTP_USER" "$SEEDBOX_HTTP_PASSWORD" | base64 | tr -d '\n')"
    export RCLONE_CONFIG_SEEDBOXHTTP_HEADERS="Authorization,Basic $basic"
  fi
}

# remote_path [FILE]: the rclone address of the completed folder, or a file in it.
remote_path() {
  remote_dir="${SEEDBOX_REMOTE_DIR:-}"
  # SFTP paths without a leading slash already start in the home folder.
  # shellcheck disable=SC2088 # a literal ~ is meant here
  case "$remote_dir" in
    "~/"*) remote_dir="${remote_dir#??}" ;;
  esac
  while :; do
    case "$remote_dir" in
      ?*/) remote_dir="${remote_dir%/}" ;;
      *) break ;;
    esac
  done
  if [ $# -eq 0 ]; then
    printf 'seedbox:%s' "$remote_dir"
  elif [ "$remote_dir" = / ]; then
    printf 'seedbox:/%s' "$1"
  else
    printf 'seedbox:%s/%s' "$remote_dir" "$1"
  fi
}

# ── Copying ───────────────────────────────────────────────────────────

check_settings() {
  for setting in SEEDBOX_HOST SEEDBOX_USER SEEDBOX_REMOTE_DIR; do
    eval "setting_value=\${$setting:-}"
    if [ -z "$setting_value" ]; then
      problem "$setting is empty. Set it in .env, then run: docker compose up -d"
      return 1
    fi
  done
  if in_hr_seed "$SEEDBOX_REMOTE_DIR"; then
    problem "SEEDBOX_REMOTE_DIR is inside a folder named hr-seed, which is never pulled or cleaned up. Nothing was done."
    return 1
  fi
  if [ ! -f "$KEY_FILE" ] || [ ! -r "$KEY_FILE" ]; then
    problem "The SSH key cannot be read. Check SEEDBOX_KEY_FILE, and that the file belongs to the PUID user."
    return 1
  fi
  if ! grep -q '^[^#[:space:]]' "$KNOWN_HOSTS" 2>/dev/null; then
    problem "known_hosts is missing or empty, so the seedbox cannot be identified. Nothing was pulled."
    log "To create it, run this on the host, in the folder with your .env file:"
    log "  ssh-keyscan -p ${SEEDBOX_PORT:-22} $SEEDBOX_HOST > config/seedbox-pull/known_hosts"
    log "  ssh-keygen -lf config/seedbox-pull/known_hosts"
    log "Use your own CONFIG_DIR if you changed it. Compare the fingerprints with the ones from your seedbox provider before you go on."
    return 1
  fi
  if ! http_enabled && { [ -n "${SEEDBOX_HTTP_BASE:-}" ] || [ -n "${SEEDBOX_HTTP_USER:-}" ] || [ -n "${SEEDBOX_HTTP_PASSWORD:-}" ]; }; then
    if [ -n "${SEEDBOX_HTTP_BASE:-}" ] && ! is_https "$SEEDBOX_HTTP_BASE"; then
      log "HTTPS copy is off: SEEDBOX_HTTP_BASE must start with https://, or the password would be sent unprotected. Using SFTP."
    else
      log "HTTPS copy is off: SEEDBOX_HTTP_BASE, SEEDBOX_HTTP_USER and SEEDBOX_HTTP_PASSWORD must all be set. Using SFTP."
    fi
  fi
  if [ ! -d "$DATA_ROOT" ] || [ ! -w "$DATA_ROOT" ]; then
    problem "The local torrents folder is not writable. Check who owns DATA_DIR."
    return 1
  fi
}

# Wait for one of the SFTP sessions. Up to four HTTPS copies can run at once, and
# they must not all turn into SSH sessions when HTTPS fails.
take_sftp_slot() {
  while [ -d "$RESULTS_DIR" ]; do
    slot=1
    while [ "$slot" -le "$SFTP_SESSIONS" ]; do
      if mkdir "$RESULTS_DIR/sftp-slot-$slot" 2>/dev/null; then return 0; fi
      slot=$((slot + 1))
    done
    sleep 1
  done
  return 1
}

# pull_file PATH SIZE MTIME JOB_INDEX HOLD: copy to a temporary name, then rename
# into place, or into the hidden folder if HOLD is 1. Runs in a background
# subshell, so it never touches the ledger or shared counters: it writes one
# result file and the parent merges ledger lines serially. That keeps the
# ledger race-free without locks.
pull_file() {
  label="$(shown "$1")"
  result_file="$RESULTS_DIR/$4.result"
  started="$(date +%s)"
  streams=1
  transport=sftp
  report() {
    printf '%s\n' "$1" > "$result_file.tmp" && mv -f "$result_file.tmp" "$result_file"
  }
  fail() {
    report "error$TAB$transport$TAB$streams$TAB$(($(date +%s) - started))$TAB$1"
    return 1
  }
  if has_symlink "$1"; then
    fail "Could not pull $label: its local folder is a symbolic link"
    return 1
  fi
  if [ -d "$DATA_ROOT/$1" ]; then
    fail "Could not pull $label: a local folder has the same name"
    return 1
  fi
  destination="$DATA_ROOT/$1"
  if [ "$5" = 1 ]; then
    if has_symlink "$(held_path "$1")"; then
      fail "Could not pull $label: its local folder is a symbolic link"
      return 1
    fi
    destination="$DATA_ROOT/$(held_path "$1")"
  fi
  folder="${destination%/*}"
  if ! mkdir -p "$folder"; then
    fail "Could not pull $label: its local folder could not be created.$(windows_note "$1")"
    return 1
  fi

  # Unique per job: parallel copies into one folder must not collide.
  temp_file="$folder/$TEMP_PREFIX$$-$4"
  bw_limit="$(bw_per_job "$(parallel_files)")"
  copied=""
  if http_usable; then
    transport=https
    # Small files gain nothing from range streams; do not waste them.
    if [ "$2" -lt "$SMALL_FILE" ]; then streams=1; else streams="$(adaptive_streams)"; fi
    if run_copy --no-update-modtime --no-update-dir-modtime --local-no-set-modtime --multi-thread-streams "$streams" --multi-thread-cutoff 16M ${bw_limit:+--bwlimit "$bw_limit"} \
      "seedboxhttp:$1" "$temp_file"; then
      copied=https
      : > "$RESULTS_DIR/https-worked"
    else
      # Seen by every other copy before it starts, so HTTPS is not tried again.
      : > "$RESULTS_DIR/https-disabled"
      rm -f "$temp_file" "$temp_file".*
      log "HTTPS copy failed for $label; falling back to SFTP. Check SEEDBOX_HTTP_BASE, SEEDBOX_HTTP_USER and SEEDBOX_HTTP_PASSWORD if this repeats."
    fi
  fi
  if [ -z "$copied" ]; then
    transport=sftp
    streams=1
    if ! take_sftp_slot; then
      fail "Could not pull $label. It will be tried again."
      return 1
    fi
    run_copy --no-update-modtime --no-update-dir-modtime --local-no-set-modtime --multi-thread-streams 1 --sftp-concurrency 1 ${bw_limit:+--bwlimit "$bw_limit"} \
      "$(remote_path "$1")" "$temp_file"
    copy_result=$?
    rmdir "${RESULTS_DIR:?}/sftp-slot-${slot:?}"
    if [ "$copy_result" -ne 0 ]; then
      rm -f "$temp_file" "$temp_file".*
      fail "Could not pull $label. It will be tried again.$(windows_note "$1")"
      return 1
    fi
    copied=sftp
  fi
  # A different size means the file was still being written on the seedbox.
  if ! file_has_size "$temp_file" "$2"; then
    rm -f "$temp_file"
    fail "Could not pull $label: it changed while it was being copied. It will be tried again."
    return 1
  fi
  took=$(($(date +%s) - started))
  hash=""
  if [ "${SEEDBOX_VERIFY_HASH:-off}" = on ]; then hash="$(file_hash "$temp_file")"; fi
  if name_taken "$destination"; then
    rm -f "$temp_file"
    fail "Could not pull $label: this drive ignores capital letters, and a file whose name differs only in those is already there"
    return 1
  fi
  # Taken before the file appears, so that no import can seem older than the copy.
  arrived="$(date +%s)"
  if ! mv -f "$temp_file" "$destination"; then
    rm -f "$temp_file"
    fail "Could not pull $label: it could not be renamed into place.$(windows_note "$1")"
    return 1
  fi
  # Some drives accept a name and then store something else, or nothing.
  if ! file_has_size "$destination" "$2" || name_taken "$destination"; then
    fail "Could not pull $label: the drive did not keep it under its own name.$(windows_note "$1")"
    return 1
  fi
  report "ok$TAB$copied$TAB$streams$TAB$took$TAB$1$TAB$2$TAB$3$TAB$5$TAB$arrived$TAB$hash"
  if [ "$5" = 1 ]; then log "Pulled $label. It is held back until the rest of its folder is here."; else log "Pulled $label"; fi
}

# merge_result INDEX: take over the result of a finished copy. Ledger lines are
# written here, one at a time. Also feeds the adaptive controller.
merge_result() {
  result_file="$RESULTS_DIR/$1.result"
  if [ ! -f "$result_file" ]; then
    problem "A copy job did not report back. It will be tried again."
    cat "$RESULTS_DIR/$1.job" >> "$STATE_DIR/failed"
    return
  fi
  IFS="$TAB" read -r status transport streams seconds field5 field6 field7 hold arrived hash < "$result_file"
  if [ "$status" != ok ]; then
    problem "$field5"
    cat "$RESULTS_DIR/$1.job" >> "$STATE_DIR/failed"
    return
  fi
  if [ "$hold" = 1 ]; then list="$HELD"; else list="$LEDGER"; fi
  if printf '%s\t%s\t%s\t%s%s\n' "$field5" "$field6" "$field7" "$arrived" "${hash:+$TAB$hash}" >> "$list"; then
    files_pulled=$((files_pulled + 1))
    if [ "$hold" = 1 ]; then reveal_ready; fi
  else
    problem "Pulled $(shown "$field5"), but the ledger could not be written, so it will be pulled again"
  fi
  if [ "$transport" = https ]; then adaptive_record "$streams" "$field6" "$seconds" ok; fi
}

# reveal_ready: show every held torrent folder that is complete now.
reveal_ready() {
  [ -s "$HELD" ] || return 0
  ready_groups "$HELD" "$STATE_DIR/new" "$listed" "$(date +%s)" > "$STATE_DIR/ready" || return 1
  while IFS= read -r group; do
    reveal_group "$group"
  done < "$STATE_DIR/ready"
}

# reveal_group NAME: move a complete folder to where Sonarr and Radarr look, in
# one rename if it is not there yet, and only then add its files to the ledger.
reveal_group() {
  group_from="$DATA_ROOT/$(held_path "$1")"
  group_to="$DATA_ROOT/$1"
  held_lines "$1" > "$STATE_DIR/reveal"
  : > "$STATE_DIR/revealed"
  if has_symlink "$1" || has_symlink "$(held_path "$1")"; then
    problem "$(shown "$1") is held back, because its local folder is a symbolic link"
    return 1
  fi
  # A file that is gone from both places is forgotten, so that it is pulled again,
  # and the rest goes on waiting for it.
  : > "$STATE_DIR/lost"
  while IFS="$TAB" read -r path size mtime at hash; do
    if ! file_has_size "$DATA_ROOT/$(held_path "$path")" "$size" && ! file_has_size "$DATA_ROOT/$path" "$size"; then
      printf '%s\n' "$path" >> "$STATE_DIR/lost"
    fi
  done < "$STATE_DIR/reveal"
  if [ -s "$STATE_DIR/lost" ]; then
    LC_ALL=C awk -F '\t' 'source == "lost" { lost[$0] = 1; next } !($1 in lost)' \
      source=lost "$STATE_DIR/lost" source=held "$HELD" > "$HELD.tmp" && mv -f "$HELD.tmp" "$HELD"
    return 1
  fi
  arrived="$(date +%s)"
  if [ -d "$group_from" ] && [ ! -e "$group_to" ]; then mv "$group_from" "$group_to"; fi
  while IFS="$TAB" read -r path size mtime at hash; do
    from="$DATA_ROOT/$(held_path "$path")"
    to="$DATA_ROOT/$path"
    if [ -f "$from" ]; then
      if has_symlink "$path" || [ -d "$to" ] || name_taken "$to" || ! mkdir -p "${to%/*}" || ! mv -f "$from" "$to"; then
        problem "$(shown "$path") is here, but could not be moved into place. It will be tried again."
        return 1
      fi
    fi
    printf '%s\t%s\t%s\t%s%s\n' "$path" "$size" "$mtime" "$arrived" "${hash:+$TAB$hash}" >> "$STATE_DIR/revealed"
  done < "$STATE_DIR/reveal"
  if ! cat "$STATE_DIR/revealed" >> "$LEDGER" ||
    ! held_lines "$1" not > "$HELD.tmp" || ! mv -f "$HELD.tmp" "$HELD"; then
    problem "The ledger could not be written. Check free disk space."
    return 1
  fi
  # Only empty folders go, so a file nobody listed is never lost.
  if [ -d "$group_from" ]; then find "$group_from" -depth -type d -exec rmdir {} \; 2>/dev/null; fi
  rmdir "${group_from%/*}" 2>/dev/null
  log "Complete: $(shown "$1")"
}

# finish_jobs: take over the results of copies that have ended. Sets running.
finish_jobs() {
  still=""
  running=0
  for job in $jobs; do
    if [ ! -f "$RESULTS_DIR/${job#*:}.result" ] && kill -0 "${job%%:*}" 2>/dev/null; then
      still="$still $job"
      running=$((running + 1))
    else
      wait "${job%%:*}" 2>/dev/null
      merge_result "${job#*:}"
      polls=0
    fi
  done
  jobs="$still"
}

# Wait a moment: briefly at first, so that small files do not wait on the clock.
poll() {
  polls=$((polls + 1))
  if [ "$polls" -le 10 ]; then sleep 0.1; else sleep 1; fi
  if [ $((polls % 15)) -eq 0 ]; then beat 300; fi
}

# Copy the queue with up to parallel_files jobs at once. A slot frees as
# soon as its job finishes (polled), so a slow file does not stall a wave.
pull_queue() {
  sort_queue < "$STATE_DIR/due" > "$STATE_DIR/queue"
  total="$(wc -l < "$STATE_DIR/queue" | tr -d ' ')"
  [ "$total" -gt 0 ] || return 0
  rm -rf "${RESULTS_DIR:?}"
  mkdir -p "$RESULTS_DIR"
  limit="$(parallel_files)"
  log "Copying $total file(s), up to $limit at once."
  index=0
  running=0
  polls=0
  jobs=""
  # These names are used nowhere else: finish_jobs reads other lines meanwhile.
  while IFS="$TAB" read -r queue_path queue_size queue_mtime queue_hold; do
    beat 300
    if [ -e "$RESULTS_DIR/https-disabled" ] && [ "$limit" -gt "$SFTP_SESSIONS" ]; then limit="$SFTP_SESSIONS"; fi
    while [ "$running" -ge "$limit" ]; do
      poll
      finish_jobs
    done
    index=$((index + 1))
    printf '%s\t%s\t%s\n' "$queue_path" "$queue_size" "$queue_mtime" > "$RESULTS_DIR/$index.job"
    pull_file "$queue_path" "$queue_size" "$queue_mtime" "$index" "$queue_hold" &
    jobs="$jobs $!:$index"
    running=$((running + 1))
  done < "$STATE_DIR/queue"
  while [ "$running" -gt 0 ]; do
    poll
    finish_jobs
  done

  if [ -e "$RESULTS_DIR/https-disabled" ]; then
    http_disabled=1
    # Once per cycle, however many copies ran into it at the same time.
    adaptive_record "$(adaptive_streams)" 0 0 error
    if [ -e "$RESULTS_DIR/https-worked" ]; then rm -f "$HTTP_PAUSE"; else pause_http "$(date +%s)"; fi
  elif [ -e "$RESULTS_DIR/https-worked" ]; then
    rm -f "$HTTP_PAUSE"
  fi
  rm -rf "${RESULTS_DIR:?}"
}

# Remember which files failed. When nothing at all could be copied, the cause is
# more likely the connection or the disk than the files, so the waits stay short.
update_retries() {
  longest=21600
  if [ "$files_pulled" -eq 0 ]; then longest=1800; fi
  if ! new_files "$LEDGER" "$STATE_DIR/listing" "$HELD" > "$STATE_DIR/new" ||
    ! next_retries "$RETRIES" "$STATE_DIR/failed" "$STATE_DIR/new" "$(date +%s)" "$longest" > "$RETRIES.tmp" ||
    ! mv -f "$RETRIES.tmp" "$RETRIES"; then
    problem "The list of files to try again could not be written. Check free disk space."
  fi
}

# ── Cleanup ───────────────────────────────────────────────────────────

clean_remote() {
  is_positive "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}" || return 0
  cleanup_files "$LEDGER" "$STATE_DIR/deletable" "$SEEDBOX_REMOTE_CLEANUP_DAYS" "$(date +%s)" "$(grace_seconds)" \
    > "$STATE_DIR/cleanup" || return 1
  while IFS="$TAB" read -r path size mtime at hash; do
    beat 3600
    if ! home_copy_ok "$path" "$size" "$mtime" "$at" "$hash"; then
      log "Kept on the seedbox: $(shown "$path"). $home_problem"
    elif run_rclone deletefile "$(remote_path "$path")"; then
      log "Deleted from the seedbox: $(shown "$path")"
    else
      problem "Could not delete from the seedbox: $(shown "$path")"
    fi
  done < "$STATE_DIR/cleanup"
}

# library_twin FILE SIZE: true if the library holds a file with the same content.
library_twin() {
  LC_ALL=C awk -F '\t' -v wanted="$2" '$1 == wanted { print $2 }' "$STATE_DIR/library" > "$STATE_DIR/twins"
  while IFS= read -r twin; do
    beat 7200
    if cmp -s "$1" "$twin"; then return 0; fi
  done < "$STATE_DIR/twins"
  return 1
}

# Free the space of local copies that have been imported. On one drive an import
# is a hardlink, which takes no space, so those are left alone. This is for
# separate drives, where it is a second full copy. Looks every six hours.
clean_staging() {
  is_positive "${SEEDBOX_STAGING_CLEANUP_DAYS:-}" || return 0
  now="$(date +%s)"
  next_look="$(cat "$STATE_DIR/staging-next" 2>/dev/null)"
  if is_positive "$next_look" && [ "$next_look" -gt "$now" ]; then return 0; fi
  if [ ! -d "$LIBRARY_ROOT" ]; then
    problem "Local copies were not cleared away: the library is not mounted at $LIBRARY_ROOT."
    return 1
  fi
  touch "$IMPORTED" || return 1
  beat 3600
  # Only copies older than the setting and the grace period, newest line per path.
  LC_ALL=C awk -F '\t' -v now="$now" -v days="$SEEDBOX_STAGING_CLEANUP_DAYS" -v grace="$(grace_seconds)" '
    source == "imported" { gone[$0] = 1; next }
    { last[$1] = $2 "\t" $3 "\t" $4; at[$1] = $4 }
    END {
      for (path in last)
        if (tolower(path) !~ /(^|\/)hr-seed(\/|$)/ && at[path] ~ /^[0-9]+$/ && now - at[path] >= days * 86400 && now - at[path] >= grace &&
          !((path "\t" last[path]) in gone)) print path "\t" last[path]
    }
  ' source=imported "$IMPORTED" source=ledger "$LEDGER" > "$STATE_DIR/staged" || return 1
  # GNU and BusyBox stat take -c, macOS and BSD stat take -f.
  if stat -c %s / > /dev/null 2>&1; then
    set -- -c "%s$TAB%n"
  else
    set -- -f "%z$TAB%N"
  fi
  find "$LIBRARY_ROOT" -type f -exec stat "$@" {} + > "$STATE_DIR/library" 2>/dev/null
  while IFS="$TAB" read -r path size mtime at; do
    file="$DATA_ROOT/$path"
    if has_symlink "$path" || ! file_has_size "$file" "$size" ||
      [ -n "$(find "$file" -links +1 2>/dev/null)" ] || ! library_twin "$file" "$size"; then continue; fi
    if rm -f "$file"; then
      printf '%s\t%s\t%s\t%s\n' "$path" "$size" "$mtime" "$at" >> "$IMPORTED"
      log "Deleted the local copy of $(shown "$path"): the library has the same file"
      remove_empty_parents "$path"
    else
      problem "Could not delete the local copy of $(shown "$path")"
    fi
  done < "$STATE_DIR/staged"
  printf '%s\n' "$((now + 21600))" > "$STATE_DIR/staging-next"
}

# remove_empty_parents PATH: the torrent folder the file was in, once it is empty,
# but never the category folder or anything above it.
remove_empty_parents() {
  parent="${1%/*}"
  while :; do
    case "$parent" in */*) ;; *) return 0 ;; esac
    rmdir "${DATA_ROOT:?}/${parent:?}" 2>/dev/null || return 0
    parent="${parent%/*}"
  done
}

# ── Seedbox qBittorrent ───────────────────────────────────────────────

# Percent-encode text for a form.
url_encode() {
  FORM_TEXT="$1" LC_ALL=C awk 'BEGIN {
    for (i = 1; i < 256; i++) code[sprintf("%c", i)] = i
    text = ENVIRON["FORM_TEXT"]
    size = length(text)
    for (i = 1; i <= size; i++) {
      c = substr(text, i, 1)
      if (c ~ /[A-Za-z0-9._~-]/) out = out c
      else out = out sprintf("%%%02X", code[c])
    }
    printf "%s", out
  }'
}

# Sign in and keep the session cookie. The reply holds the cookie, so it is
# never logged or written to disk. The form goes through standard input: on the
# command line, the process list would show the password.
qbt_login() {
  qbt_cookie=""
  reply="$(printf 'username=%s&password=%s' "$(url_encode "$SEEDBOX_QBT_USERNAME")" "$(url_encode "$SEEDBOX_QBT_PASSWORD")" |
    wget -S -O - -T 30 --header "Referer: $qbt_base" --post-file /dev/stdin "$qbt_base/api/v2/auth/login" 2>&1)" || return 1
  # A wrong password can still be answered with success and the text "Fails."
  case "$reply" in *Fails.*) return 1 ;; esac
  # The cookie is SID, or QBT_SID_ and a port in newer versions. There is none
  # when qBittorrent lets this address in without a sign-in.
  qbt_cookie="$(printf '%s\n' "$reply" | LC_ALL=C awk '
    tolower($1) == "set-cookie:" && $2 ~ /SID[^=]*=/ { cookie = $2; sub(/[;\r].*/, "", cookie) }
    END { print cookie }
  ')"
}

# qbt_request OUTPUT PATH [FORM]: GET, or POST when a form is given. Runs in the
# background and waits, so that a stop signal is acted on at once.
qbt_request() {
  if [ $# -gt 2 ]; then
    wget -q -O "$1" -T 30 --header "Referer: $qbt_base" ${qbt_cookie:+--header "Cookie: $qbt_cookie"} \
      --post-data "$3" "$qbt_base$2" 2>/dev/null &
  else
    wget -q -O "$1" -T 30 --header "Referer: $qbt_base" ${qbt_cookie:+--header "Cookie: $qbt_cookie"} \
      "$qbt_base$2" 2>/dev/null &
  fi
  child=$!
  wait "$child"
  request_result=$?
  child=""
  return "$request_result"
}

# prepare_cleanup: write the files that may be deleted from the seedbox to
# deletable, and the hashes of torrents marked hr-seed to protected. Fails if that
# cannot be found out, and then nothing may be deleted there. Without a sign-in
# only folders named hr-seed are known, and the listing has none of those.
prepare_cleanup() {
  is_positive "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}" || [ "${SEEDBOX_TORRENT_CLEANUP:-off}" = on ] || return 0
  if ! cp "$STATE_DIR/listing" "$STATE_DIR/deletable" || ! : > "$STATE_DIR/protected" || ! : > "$STATE_DIR/protected.files"; then
    problem "Seedbox cleanup was skipped: its lists could not be written. Check free disk space."
    return 1
  fi
  if [ -z "${SEEDBOX_QBT_URL:-}" ] || [ -z "${SEEDBOX_QBT_USERNAME:-}" ] || [ -z "${SEEDBOX_QBT_PASSWORD:-}" ]; then return 0; fi
  if ! is_https "$SEEDBOX_QBT_URL"; then
    problem "Seedbox cleanup was skipped: SEEDBOX_QBT_URL must start with https://, or the password would be sent unprotected."
    return 1
  fi
  qbt_base="$SEEDBOX_QBT_URL"
  while [ "${qbt_base%/}" != "$qbt_base" ]; do qbt_base="${qbt_base%/}"; done
  beat 3600
  if ! qbt_login; then
    problem "Seedbox cleanup was skipped: the seedbox qBittorrent could not be reached or did not accept the sign-in."
    return 1
  fi
  if ! qbt_request "$STATE_DIR/torrents.json" /api/v2/torrents/info ||
    ! json_rows torrents < "$STATE_DIR/torrents.json" > "$STATE_DIR/torrents" ||
    ! json_rows protected < "$STATE_DIR/torrents.json" > "$STATE_DIR/protected"; then
    problem "Seedbox cleanup was skipped: the seedbox qBittorrent did not give a readable list of torrents."
    return 1
  fi
  while IFS= read -r hash; do
    beat 3600
    if ! qbt_request "$STATE_DIR/files.json" "/api/v2/torrents/files?hash=$hash" ||
      ! json_rows files < "$STATE_DIR/files.json" >> "$STATE_DIR/protected.files"; then
      problem "Seedbox cleanup was skipped: the files of a torrent marked hr-seed could not be read, so they cannot be told apart from the others."
      return 1
    fi
  done < "$STATE_DIR/protected"
  if ! unprotected_files "$STATE_DIR/protected.files" "$STATE_DIR/listing" > "$STATE_DIR/deletable"; then
    problem "Seedbox cleanup was skipped: its lists could not be written. Check free disk space."
    return 1
  fi
}

# Remove torrents that have seeded enough and are completely copied home. Only
# when asked to, and when anything is unclear, the torrent stays. Needs
# prepare_cleanup first.
clean_torrents() {
  [ "${SEEDBOX_TORRENT_CLEANUP:-off}" = on ] || return 0
  if [ -z "${SEEDBOX_QBT_URL:-}" ] || [ -z "${SEEDBOX_QBT_USERNAME:-}" ] || [ -z "${SEEDBOX_QBT_PASSWORD:-}" ]; then
    log "Torrent cleanup cannot run: it needs the seedbox qBittorrent sign-in. Tick remember in Connect my apps, or set SEEDBOX_QBT_URL, SEEDBOX_QBT_USERNAME and SEEDBOX_QBT_PASSWORD, then run: docker compose up -d"
    return 0
  fi
  ratio_limit="$(cleanup_limit "${SEEDBOX_CLEANUP_RATIO:-}" 1.5)"
  days_limit="$(cleanup_limit "${SEEDBOX_CLEANUP_SEED_DAYS:-}" 3.5)"
  grace="$(grace_seconds)"

  while IFS="$TAB" read -r hash state progress ratio seconds save_path name; do
    reason="$(cleanup_reason "$state" "$progress" "$ratio" "$seconds" "$ratio_limit" "$days_limit")"
    [ -n "$reason" ] || continue
    beat 3600
    name="$(shown "$name")"
    if grep -Fxq -- "$hash" "$STATE_DIR/protected"; then
      log "Kept on the seedbox: $name. It is marked hr-seed."
      continue
    fi
    if ! prefix="$(ledger_prefix "$save_path")"; then
      log "Kept on the seedbox: $name. It is not saved inside SEEDBOX_REMOTE_DIR."
      continue
    fi
    if ! qbt_request "$STATE_DIR/files.json" "/api/v2/torrents/files?hash=$hash"; then
      problem "Kept on the seedbox: $name. Its list of files could not be read."
      continue
    fi
    if ! json_rows files < "$STATE_DIR/files.json" > "$STATE_DIR/files"; then
      log "Kept on the seedbox: $name. Its list of files is incomplete or has unsafe names."
      continue
    fi
    torrent_files "$prefix" "$STATE_DIR/files" "$LEDGER" "$STATE_DIR/deletable" "$(date +%s)" "$grace" > "$STATE_DIR/copies"
    case $? in
      0) ;;
      2)
        log "Kept on the seedbox: $name. It was copied home less than $((grace / 3600)) hours ago."
        continue
        ;;
      *)
        log "Kept on the seedbox: $name. Not every file has been copied home as it is there now, or a torrent marked hr-seed has the same file."
        continue
        ;;
    esac
    if ! copies_ok; then
      log "Kept on the seedbox: $name. $home_problem"
      continue
    fi
    if qbt_request /dev/null /api/v2/torrents/delete "hashes=$hash&deleteFiles=true"; then
      log "Deleted torrent and files from the seedbox: $name ($reason)"
    else
      problem "Could not delete the torrent from the seedbox: $name"
    fi
  done < "$STATE_DIR/torrents"
}

# copies_ok: every file listed in copies is still here and intact.
copies_ok() {
  while IFS="$TAB" read -r copy_path copy_size copy_mtime copy_at copy_hash; do
    home_copy_ok "$copy_path" "$copy_size" "$copy_mtime" "$copy_at" "$copy_hash" || return 1
  done < "$STATE_DIR/copies"
}

# ── One cycle ─────────────────────────────────────────────────────────

pull_all() {
  listed=no
  check_settings || return 1
  if ! touch "$LEDGER" "$HELD" "$RETRIES" || ! stamp_ledger "$(date +%s)"; then
    problem "The ledger cannot be written. Check who owns the seedbox-pull config folder."
    return 1
  fi

  beat 3600
  listed=yes
  run_rclone lsf --recursive --files-only --exclude ".htaccess" --format stp --separator "$TAB" --time-format unix \
    "$(remote_path)" > "$STATE_DIR/listing.raw" || listed=no
  if [ "$listed" = no ]; then
    problem "The seedbox folder could not be listed completely. The rclone message in this container's log says why."
  fi

  # After a partial listing, still pull what was found, but delete nothing.
  : > "$STATE_DIR/failed"
  checked="$(date +%s)"
  if ! usable_files < "$STATE_DIR/listing.raw" > "$STATE_DIR/listing" ||
    ! new_files "$LEDGER" "$STATE_DIR/listing" "$HELD" > "$STATE_DIR/new" ||
    ! settled_files "$checked" "$(min_age_seconds)" < "$STATE_DIR/new" > "$STATE_DIR/settled" ||
    ! due_files "$RETRIES" "$STATE_DIR/settled" "$checked" > "$STATE_DIR/due.all" ||
    ! plan_holds "$STATE_DIR/new" "$HELD" "$STATE_DIR/due.all" > "$STATE_DIR/due"; then
    problem "The list of files could not be written. Check free disk space."
    return 1
  fi
  settling="$(($(wc -l < "$STATE_DIR/new") - $(wc -l < "$STATE_DIR/settled")))"
  if [ "$settling" -gt 0 ]; then
    log "$settling file(s) changed on the seedbox less than $(min_age_seconds) seconds ago and are left for a later check."
  fi
  waiting="$(($(wc -l < "$STATE_DIR/settled") - $(wc -l < "$STATE_DIR/due")))"
  if [ "$waiting" -gt 0 ]; then
    problem "$waiting file(s) failed several times and wait for another try. Earlier lines in this log say why."
  fi
  reveal_ready
  pull_queue
  if [ "$listed" = yes ] || [ -s "$STATE_DIR/failed" ]; then update_retries; fi

  if [ "$listed" = yes ]; then
    if prepare_cleanup; then
      clean_remote
      clean_torrents
    fi
    prune_registry "$(date +%s)"
  fi
  clean_staging
}

# Simple key=value lines, replaced in one step so a reader never sees half.
write_status() {
  now_text="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  last_success="$(sed -n 's/^last_success=//p' "$STATUS" 2>/dev/null)"
  if [ -n "$last_error" ]; then result=error; else result=ok; fi
  # One bad file does not mean that copying as a whole is broken.
  if [ "$result" = ok ] || { [ "$listed" = yes ] && [ "$files_pulled" -gt 0 ]; }; then last_success="$now_text"; fi
  total="$(wc -l 2>/dev/null < "$LEDGER" | tr -d ' ')"
  retrying="$(wc -l 2>/dev/null < "$RETRIES" | tr -d ' ')"
  held="$(wc -l 2>/dev/null < "$HELD" | tr -d ' ')"
  {
    printf 'last_run=%s\n' "$now_text"
    printf 'last_success=%s\n' "$last_success"
    printf 'interval=%s\n' "$(pull_interval)"
    printf 'result=%s\n' "$result"
    printf 'files_pulled=%s\n' "$files_pulled"
    printf 'total_pulled=%s\n' "${total:-0}"
    printf 'files_retrying=%s\n' "${retrying:-0}"
    printf 'files_held=%s\n' "${held:-0}"
    printf 'parallel=%s\n' "$(parallel_files)"
    printf 'http_streams=%s\n' "$(adaptive_streams)"
    printf 'http_rate_bps=%s\n' "$(adaptive_value https 3)"
    printf 'last_error=%s\n' "$(printf '%s' "$last_error" | tr '[:cntrl:]' ' ')"
  } > "$STATUS.tmp" && mv -f "$STATUS.tmp" "$STATUS"
}

pull_interval() {
  if is_positive "${SEEDBOX_PULL_INTERVAL:-300}"; then printf '%s' "${SEEDBOX_PULL_INTERVAL:-300}"; else printf '300'; fi
}

run_cycle() {
  last_error=""
  files_pulled=0
  http_disabled=""
  if http_enabled && http_paused "$(date +%s)"; then http_disabled=1; fi
  pull_all
  for scratch in listing.raw listing new settled due.all due queue failed ready reveal revealed lost cleanup copies \
    torrents.json torrents files.json files protected protected.files deletable staged library twins; do
    rm -f "${STATE_DIR:?}/$scratch"
  done
  write_status || log "ERROR: The status file could not be written. Check who owns the seedbox-pull config folder."
  log "Cycle finished. Files pulled: $files_pulled"
}

stop() {
  log "Stopping"
  if [ -n "$child" ]; then
    kill "$child" 2>/dev/null
    wait "$child" 2>/dev/null
  fi
  if [ -n "$temp_file" ]; then rm -f "$temp_file"; fi
  exit 0
}

# take_lock: one copy loop per state folder, because two would copy everything
# twice. The system releases the lock when the process ends, so a killed container
# leaves nothing behind. Fails only if another loop really holds it: some network
# drives have no locks, and copying must go on there.
take_lock() {
  command -v flock > /dev/null 2>&1 || return 0
  # Tried in a subshell first: a failing exec would end the script.
  mkdir -p "$STATE_DIR" 2>/dev/null
  ( : >> "$LOCK" ) 2>/dev/null || return 0
  exec 9>> "$LOCK"
  if lock_error="$(flock -n 9 2>&1)"; then return 0; fi
  [ -n "$lock_error" ] || return 1
  log "This drive has no file locks, so make sure that only one seedbox-pull uses it."
}

main() {
  umask "${UMASK:-002}"
  trap stop TERM INT
  if ! take_lock; then
    log "ERROR: Another seedbox-pull is already using this state folder. Stopping."
    exit 1
  fi
  configure_rclone
  # New settings always come with a restart, so HTTPS gets a fresh chance.
  rm -f "$HTTP_PAUSE"
  if http_enabled; then
    log "Copy transport: segmented HTTPS (adaptive $(adaptive_streams) streams, ceiling $(http_stream_ceiling), up to $(parallel_files) files at once) with SFTP fallback."
  else
    log "Copy transport: SFTP (up to $(parallel_files) files at once)."
  fi

  interval="$(pull_interval)"
  if [ "$interval" != "${SEEDBOX_PULL_INTERVAL:-300}" ]; then
    log "SEEDBOX_PULL_INTERVAL is not a whole number of seconds. Using 300."
  fi
  if [ "${SEEDBOX_TORRENT_CLEANUP:-off}" = on ]; then
    log "Torrent cleanup is on: stopped torrents that have seeded enough are deleted from the seedbox with their files, once copied home."
  else
    log "Torrent cleanup is off. SEEDBOX_TORRENT_CLEANUP=on turns it on."
  fi
  if is_positive "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}"; then
    log "Remote cleanup is on: pulled files older than $SEEDBOX_REMOTE_CLEANUP_DAYS days are deleted from the seedbox."
    if [ -z "${SEEDBOX_QBT_URL:-}" ] || [ -z "${SEEDBOX_QBT_USERNAME:-}" ] || [ -z "${SEEDBOX_QBT_PASSWORD:-}" ]; then
      log "Without the seedbox qBittorrent sign-in, remote cleanup only spares folders named hr-seed, not torrents with that category or tag."
    fi
  elif [ -n "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}" ]; then
    log "Remote cleanup is off: SEEDBOX_REMOTE_CLEANUP_DAYS is not a whole number above 0."
  fi
  if is_positive "${SEEDBOX_STAGING_CLEANUP_DAYS:-}"; then
    log "Local cleanup is on: copies older than $SEEDBOX_STAGING_CLEANUP_DAYS days are deleted from data/torrents once the library has the same file."
  elif [ -n "${SEEDBOX_STAGING_CLEANUP_DAYS:-}" ]; then
    log "Local cleanup is off: SEEDBOX_STAGING_CLEANUP_DAYS is not a whole number above 0."
  fi

  # Left behind if the container was killed during a copy.
  beat 3600
  find "$DATA_ROOT" -type f -name "$TEMP_PREFIX*" -exec rm -f {} + 2>/dev/null

  while :; do
    run_cycle
    beat "$((interval + 300))"
    sleep "$interval" &
    child=$!
    wait "$child"
    child=""
  done
}

if [ -z "${SEEDBOX_PULL_LIB:-}" ]; then
  main
fi

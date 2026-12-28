#!/bin/sh
# Copies finished downloads from a seedbox into data/torrents. Listing and
# cleanup use SFTP; file copies use segmented HTTPS when configured
# (SEEDBOX_HTTP_BASE/USER/PASSWORD), falling back to SFTP on any failure.
# Runs inside the seedbox-pull container (services/seedbox-pull.yaml).
#
# Files are copied, never moved, so the seedbox keeps seeding. Each pulled file
# is written to a ledger and is not pulled again, even if the local copy has
# been deleted since. Remote files are only ever deleted when
# SEEDBOX_REMOTE_CLEANUP_DAYS is set.
#
# Set SEEDBOX_PULL_LIB=1 to source the functions without starting the loop.

TAB="$(printf '\t')"
STATE_DIR="${SEEDBOX_STATE_DIR:-/state}"
DATA_ROOT="${SEEDBOX_DATA_ROOT:-/data/torrents}"
KEY_FILE="${SEEDBOX_KEY_PATH:-/run/secrets/seedbox_key}"
LEDGER="$STATE_DIR/ledger.tsv"
KNOWN_HOSTS="$STATE_DIR/known_hosts"
STATUS="$STATE_DIR/status"
TEMP_PREFIX=".seedbox-pull.partial-"

child=""
temp_file=""
last_error=""
files_pulled=0
http_disabled=""

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

# Log a problem and remember it for the status file.
problem() {
  last_error="$*"
  log "ERROR: $*"
}

# ── Lists ─────────────────────────────────────────────────────────────
# A listing line is  size<TAB>mtime<TAB>path  (from rclone lsf).
# A ledger line is   path<TAB>size<TAB>mtime. mtime is in Unix seconds, so a
# change of timezone does not make old files look new.

# Drop unfinished files, and names that cannot be handled safely.
# stdin: listing. stdout: listing.
usable_files() {
  LC_ALL=C awk -F '\t' '
    NF != 3 || $1 !~ /^[0-9]+$/ || $2 !~ /^-?[0-9]+$/ || $3 == "" { next }
    $3 ~ /^\// || $3 ~ /(^|\/)\.\.(\/|$)/ { next }
    $3 ~ /\.(part|partial|!qB)$/ { next }
    { print }
  '
}

# new_files LEDGER LISTING: files whose path, size and mtime are not all in the
# ledger, as ledger lines.
new_files() {
  LC_ALL=C awk -F '\t' '
    source == "ledger" { seen[$0] = 1; next }
    { line = $3 "\t" $1 "\t" $2 }
    !(line in seen) { print line }
  ' source=ledger "$1" source=listing "$2"
}

# cleanup_files LEDGER LISTING DAYS NOW: remote files that were pulled exactly
# as they are now, and were last changed more than DAYS days ago.
cleanup_files() {
  LC_ALL=C awk -F '\t' '
    source == "ledger" { seen[$0] = 1; next }
    { line = $3 "\t" $1 "\t" $2 }
    days > 0 && (line in seen) && now - $2 > days * 86400 { print line }
  ' days="$3" now="$4" source=ledger "$1" source=listing "$2"
}

# A whole number above zero.
is_positive() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
    *[1-9]*) return 0 ;;
    *) return 1 ;;
  esac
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

# Segmented HTTPS copy is on only when all three settings are present.
http_enabled() {
  [ -n "${SEEDBOX_HTTP_BASE:-}" ] && [ -n "${SEEDBOX_HTTP_USER:-}" ] && [ -n "${SEEDBOX_HTTP_PASSWORD:-}" ]
}

http_streams() {
  if is_positive "${SEEDBOX_HTTP_STREAMS:-}"; then
    if [ "$SEEDBOX_HTTP_STREAMS" -gt 32 ]; then printf '32'; else printf '%s' "$SEEDBOX_HTTP_STREAMS"; fi
  else
    printf '8'
  fi
}

# Everything rclone needs is in the environment; there is no config file.
configure_rclone() {
  export RCLONE_CONFIG=/notfound
  export RCLONE_LOG_LEVEL=ERROR
  export RCLONE_RETRIES=2
  export RCLONE_CONTIMEOUT=30s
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
    export RCLONE_CONFIG_SEEDBOXHTTP_USER="$SEEDBOX_HTTP_USER"
    # rclone config passwords are stored obscured; convert at start-up so
    # .env can hold the plain password the provider issued.
    obscured="$(rclone obscure "$SEEDBOX_HTTP_PASSWORD" 2>/dev/null)" || obscured=""
    export RCLONE_CONFIG_SEEDBOXHTTP_PASS="${obscured:-$SEEDBOX_HTTP_PASSWORD}"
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

# ── One cycle ─────────────────────────────────────────────────────────

check_settings() {
  for setting in SEEDBOX_HOST SEEDBOX_USER SEEDBOX_REMOTE_DIR; do
    eval "setting_value=\${$setting:-}"
    if [ -z "$setting_value" ]; then
      problem "$setting is empty. Set it in .env, then run: docker compose up -d"
      return 1
    fi
  done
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
    log "HTTPS copy is off: SEEDBOX_HTTP_BASE, SEEDBOX_HTTP_USER and SEEDBOX_HTTP_PASSWORD must all be set. Using SFTP."
  fi
  if [ ! -d "$DATA_ROOT" ] || [ ! -w "$DATA_ROOT" ]; then
    problem "The local torrents folder is not writable. Check who owns DATA_DIR."
    return 1
  fi
}

# pull_file PATH SIZE MTIME: copy to a temporary name, then rename into place.
pull_file() {
  destination="$DATA_ROOT/$1"
  folder="${destination%/*}"
  if [ -d "$destination" ]; then
    problem "Could not pull $1: a local folder has the same name"
    return 1
  fi
  if ! mkdir -p "$folder"; then
    problem "Could not pull $1: its local folder could not be created"
    return 1
  fi

  # Short and hidden: a long file name plus a suffix could pass the name limit.
  temp_file="$folder/$TEMP_PREFIX$$"
  copied=""
  if http_enabled && [ -z "$http_disabled" ]; then
    if run_rclone copyto --inplace --no-update-modtime --multi-thread-streams "$(http_streams)" --multi-thread-cutoff 16M ${SEEDBOX_BW_LIMIT:+--bwlimit "$SEEDBOX_BW_LIMIT"} \
      "seedboxhttp:$1" "$temp_file"; then
      copied=https
    else
      # Wrong password, no range support, provider layout differs: do not
      # retry HTTPS for every file this cycle; SFTP below is authoritative.
      rm -f "$temp_file"
      http_disabled=1
      log "HTTPS copy failed for $1; falling back to SFTP for this cycle. Check SEEDBOX_HTTP_BASE, SEEDBOX_HTTP_USER and SEEDBOX_HTTP_PASSWORD if this repeats."
    fi
  fi
  if [ -z "$copied" ]; then
    if ! run_rclone copyto --inplace --no-update-modtime --multi-thread-streams 1 --sftp-concurrency 1 ${SEEDBOX_BW_LIMIT:+--bwlimit "$SEEDBOX_BW_LIMIT"} \
      "$(remote_path "$1")" "$temp_file"; then
      rm -f "$temp_file"
      problem "Could not pull $1. It will be tried again."
      return 1
    fi
  fi
  # A different size means the file was still being written on the seedbox.
  if [ -z "$(find "$temp_file" -size "${2}c" 2>/dev/null)" ]; then
    rm -f "$temp_file"
    problem "Could not pull $1: it changed while it was being copied. It will be tried again."
    return 1
  fi
  if ! mv -f "$temp_file" "$destination"; then
    rm -f "$temp_file"
    problem "Could not pull $1: it could not be renamed into place"
    return 1
  fi
  temp_file=""

  if ! printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$LEDGER"; then
    problem "Pulled $1, but the ledger could not be written, so it will be pulled again"
    return 1
  fi
  files_pulled=$((files_pulled + 1))
  log "Pulled $1"
}

clean_remote() {
  is_positive "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}" || return 0
  cleanup_files "$LEDGER" "$STATE_DIR/listing" "$SEEDBOX_REMOTE_CLEANUP_DAYS" "$(date +%s)" \
    > "$STATE_DIR/cleanup" || return 1
  while IFS="$TAB" read -r path size mtime; do
    if run_rclone deletefile "$(remote_path "$path")"; then
      log "Deleted from the seedbox: $path"
    else
      problem "Could not delete from the seedbox: $path"
    fi
  done < "$STATE_DIR/cleanup"
}

pull_all() {
  check_settings || return 1
  if ! touch "$LEDGER"; then
    problem "The ledger cannot be written. Check who owns the seedbox-pull config folder."
    return 1
  fi

  listed=yes
  run_rclone lsf --recursive --files-only --exclude ".htaccess" --format stp --separator "$TAB" --time-format unix \
    "$(remote_path)" > "$STATE_DIR/listing.raw" || listed=no
  if [ "$listed" = no ]; then
    problem "The seedbox folder could not be listed completely. The rclone message in this container's log says why."
  fi

  # After a partial listing, still pull what was found, but delete nothing.
  if ! usable_files < "$STATE_DIR/listing.raw" > "$STATE_DIR/listing" ||
    ! new_files "$LEDGER" "$STATE_DIR/listing" > "$STATE_DIR/new"; then
    problem "The list of files could not be written. Check free disk space."
    return 1
  fi
  while IFS="$TAB" read -r path size mtime; do
    pull_file "$path" "$size" "$mtime"
  done < "$STATE_DIR/new"

  if [ "$listed" = yes ]; then clean_remote; fi
}

# Simple key=value lines, replaced in one step so a reader never sees half.
write_status() {
  if [ -n "$last_error" ]; then result=error; else result=ok; fi
  total="$(wc -l 2>/dev/null < "$LEDGER" | tr -d ' ')"
  {
    printf 'last_run=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    printf 'result=%s\n' "$result"
    printf 'files_pulled=%s\n' "$files_pulled"
    printf 'total_pulled=%s\n' "${total:-0}"
    printf 'last_error=%s\n' "$(printf '%s' "$last_error" | tr '[:cntrl:]' ' ')"
  } > "$STATUS.tmp" && mv -f "$STATUS.tmp" "$STATUS"
}

run_cycle() {
  last_error=""
  files_pulled=0
  http_disabled=""
http_disabled=""
  pull_all
  rm -f "$STATE_DIR/listing.raw" "$STATE_DIR/listing" "$STATE_DIR/new" "$STATE_DIR/cleanup"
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

main() {
  umask "${UMASK:-002}"
  trap stop TERM INT
  configure_rclone
  if http_enabled; then
    log "Copy transport: segmented HTTPS ($(http_streams) streams) with SFTP fallback."
  else
    log "Copy transport: SFTP."
  fi

  interval="${SEEDBOX_PULL_INTERVAL:-300}"
  if ! is_positive "$interval"; then
    log "SEEDBOX_PULL_INTERVAL is not a whole number of seconds. Using 300."
    interval=300
  fi
  if is_positive "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}"; then
    log "Remote cleanup is on: pulled files older than $SEEDBOX_REMOTE_CLEANUP_DAYS days are deleted from the seedbox."
  elif [ -n "${SEEDBOX_REMOTE_CLEANUP_DAYS:-}" ]; then
    log "Remote cleanup is off: SEEDBOX_REMOTE_CLEANUP_DAYS is not a whole number above 0."
  fi

  # Left behind if the container was killed during a copy.
  find "$DATA_ROOT" -type f -name "$TEMP_PREFIX*" -exec rm -f {} + 2>/dev/null

  while :; do
    run_cycle
    sleep "$interval" &
    child=$!
    wait "$child"
    child=""
  done
}

if [ -z "${SEEDBOX_PULL_LIB:-}" ]; then
  main
fi

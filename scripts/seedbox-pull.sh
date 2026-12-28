#!/bin/sh
# Copies finished downloads from a seedbox into data/torrents. Listing and
# cleanup use SFTP; file copies use segmented HTTPS when configured
# (SEEDBOX_HTTP_BASE/USER/PASSWORD), falling back to SFTP on any failure.
# Runs inside the seedbox-pull container (services/seedbox-pull.yaml).
#
# Files are copied, never moved, so the seedbox keeps seeding. Each pulled file
# is written to a ledger and is not pulled again, even if the local copy has
# been deleted since.
#
# Two kinds of cleanup can delete from the seedbox, and only after a complete
# listing and after the copies of that cycle:
# - Torrents: a stopped torrent is removed together with its files once it has
#   reached SEEDBOX_CLEANUP_RATIO, or has seeded for SEEDBOX_CLEANUP_SEED_DAYS,
#   whichever comes first, and only if every one of its files is in the ledger.
#   This needs the qBittorrent sign-in (SEEDBOX_QBT_URL, _USERNAME, _PASSWORD).
# - Files: when SEEDBOX_REMOTE_CLEANUP_DAYS is set, pulled files older than that
#   are deleted, even if they are still seeding.
#
# Set SEEDBOX_PULL_LIB=1 to source the functions without starting the loop.

TAB="$(printf '\t')"
STATE_DIR="${SEEDBOX_STATE_DIR:-/state}"
DATA_ROOT="${SEEDBOX_DATA_ROOT:-/data/torrents}"
KEY_FILE="${SEEDBOX_KEY_PATH:-/run/secrets/seedbox_key}"
LEDGER="$STATE_DIR/ledger.tsv"
KNOWN_HOSTS="$STATE_DIR/known_hosts"
STATUS="$STATE_DIR/status"
ADAPTIVE="$STATE_DIR/adaptive.tsv"
RESULTS_DIR="$STATE_DIR/results"
SMALL_FILE=16777216
TEMP_PREFIX=".seedbox-pull.partial-"

child=""
temp_file=""
last_error=""
files_pulled=0
http_disabled=""
qbt_base=""
qbt_cookie=""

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

# all_copied PREFIX NAMES LEDGER PENDING: true only if there is at least one
# name, every name is in the ledger, and none is still waiting to be copied
# (for example because it changed on the seedbox after it was pulled).
all_copied() {
  LEDGER_PREFIX="$1" LC_ALL=C awk -F '\t' '
    source == "ledger" { copied[$1] = 1; next }
    source == "pending" { pending[$1] = 1; next }
    {
      count++
      path = ENVIRON["LEDGER_PREFIX"] $0
      if (!(path in copied) || (path in pending)) missing = 1
    }
    END { exit (count > 0 && !missing) ? 0 : 1 }
  ' source=ledger "$3" source=pending "$4" source=names "$2"
}

# json_rows KIND: read a qBittorrent list of objects from stdin.
# KIND torrents prints hash, state, progress, ratio, seeding_time, save_path and
# name, separated by tabs. Torrents with a missing value or an unsafe name
# (tabs, line breaks) are left out.
# KIND files prints one name per line, and fails if any name is unsafe.
# Both fail if the text is not a complete list.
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
    function row(  name, folder) {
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

# Segmented HTTPS copy is on only when all three settings are present.
http_enabled() {
  [ -n "${SEEDBOX_HTTP_BASE:-}" ] && [ -n "${SEEDBOX_HTTP_USER:-}" ] && [ -n "${SEEDBOX_HTTP_PASSWORD:-}" ]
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
  if ! http_enabled && [ "$n" -gt 2 ]; then n=2; fi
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

# pull_file PATH SIZE MTIME JOB_INDEX: copy to a temporary name, then rename
# into place. Runs in a background subshell when copying in parallel, so it
# never touches the ledger or shared counters: it writes one result file
# (status, transport, streams, seconds, message) and the parent merges
# ledger lines serially. That keeps the ledger race-free without locks.
pull_file() {
  destination="$DATA_ROOT/$1"
  folder="${destination%/*}"
  result_file="$RESULTS_DIR/$4.result"
  started="$(date +%s)"
  streams=1
  transport=sftp
  fail() {
    printf 'error\t%s\t%s\t%s\t%s\n' "$transport" "$streams" "$(( $(date +%s) - started ))" "$1" > "$result_file"
    return 1
  }
  if [ -d "$destination" ]; then
    fail "Could not pull $1: a local folder has the same name"
    return 1
  fi
  if ! mkdir -p "$folder"; then
    fail "Could not pull $1: its local folder could not be created"
    return 1
  fi

  # Unique per job: parallel copies into one folder must not collide.
  temp_file="$folder/$TEMP_PREFIX$$-$4"
  bw_limit="$(bw_per_job "$(parallel_files)")"
  copied=""
  if http_enabled && [ -z "$http_disabled" ]; then
    transport=https
    # Small files gain nothing from range streams; do not waste them.
    if [ "$2" -lt "$SMALL_FILE" ]; then streams=1; else streams="$(adaptive_streams)"; fi
    if run_rclone copyto --no-update-modtime --no-update-dir-modtime --local-no-set-modtime --multi-thread-streams "$streams" --multi-thread-cutoff 16M ${bw_limit:+--bwlimit "$bw_limit"} \
      "seedboxhttp:$1" "$temp_file"; then
      copied=https
    else
      rm -f "$temp_file"
      printf 'https-failed\n' > "$RESULTS_DIR/$4.https-failed"
      log "HTTPS copy failed for $1; falling back to SFTP. Check SEEDBOX_HTTP_BASE, SEEDBOX_HTTP_USER and SEEDBOX_HTTP_PASSWORD if this repeats."
      transport=sftp
      streams=1
    fi
  fi
  if [ -z "$copied" ]; then
    transport=sftp
    streams=1
    if ! run_rclone copyto --no-update-modtime --no-update-dir-modtime --local-no-set-modtime --multi-thread-streams 1 --sftp-concurrency 1 ${bw_limit:+--bwlimit "$bw_limit"} \
      "$(remote_path "$1")" "$temp_file"; then
      rm -f "$temp_file"
      fail "Could not pull $1. It will be tried again."
      return 1
    fi
    copied=sftp
  fi
  # A different size means the file was still being written on the seedbox.
  if [ -z "$(find "$temp_file" -size "${2}c" 2>/dev/null)" ]; then
    rm -f "$temp_file"
    fail "Could not pull $1: it changed while it was being copied. It will be tried again."
    return 1
  fi
  if ! mv -f "$temp_file" "$destination"; then
    rm -f "$temp_file"
    fail "Could not pull $1: it could not be renamed into place"
    return 1
  fi
  printf 'ok\t%s\t%s\t%s\t%s\t%s\t%s\n' "$copied" "$streams" "$(( $(date +%s) - started ))" "$1" "$2" "$3" > "$result_file"
  log "Pulled $1"
}

# Merge per-job result files: ledger appends happen here, one at a time, in
# queue order. Also feeds the adaptive controller and aggregates problems.
merge_results() { # COUNT
  index=1
  while [ "$index" -le "$1" ]; do
    result_file="$RESULTS_DIR/$index.result"
    if [ -f "$RESULTS_DIR/$index.https-failed" ]; then http_disabled=1; fi
    if [ ! -f "$result_file" ]; then
      problem "A copy job did not report back. It will be tried again."
    else
      IFS="$TAB" read -r status transport streams seconds field5 field6 field7 < "$result_file"
      if [ "$status" = ok ]; then
        if printf '%s\t%s\t%s\n' "$field5" "$field6" "$field7" >> "$LEDGER"; then
          files_pulled=$((files_pulled + 1))
        else
          problem "Pulled $field5, but the ledger could not be written, so it will be pulled again"
        fi
        if [ "$transport" = https ]; then adaptive_record "$streams" "$field6" "$seconds" ok; fi
      else
        problem "$field5"
        if [ "$transport" = https ]; then adaptive_record "$streams" 0 "$seconds" error; fi
      fi
    fi
    index=$((index + 1))
  done
  rm -rf "$RESULTS_DIR"
}

# Copy the queue with up to parallel_files jobs at once. A slot frees as
# soon as its job finishes (polled), so a slow file does not stall a wave.
pull_queue() {
  sort_queue < "$STATE_DIR/new" > "$STATE_DIR/queue"
  total="$(wc -l < "$STATE_DIR/queue" | tr -d ' ')"
  [ "$total" -gt 0 ] || return 0
  mkdir -p "$RESULTS_DIR"
  limit="$(parallel_files)"
  log "Copying $total file(s), up to $limit at once."
  index=0
  running=0
  pids=""
  while IFS="$TAB" read -r path size mtime; do
    while [ "$running" -ge "$limit" ]; do
      sleep 1
      still=""
      running=0
      for pid in $pids; do
        if kill -0 "$pid" 2>/dev/null; then still="$still $pid"; running=$((running + 1)); fi
      done
      pids="$still"
    done
    index=$((index + 1))
    pull_file "$path" "$size" "$mtime" "$index" &
    pids="$pids $!"
    running=$((running + 1))
  done < "$STATE_DIR/queue"
  for pid in $pids; do wait "$pid" 2>/dev/null; done
  merge_results "$total"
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
# never logged or written to disk.
qbt_login() {
  qbt_cookie=""
  reply="$(wget -S -O - -T 30 --header "Referer: $qbt_base" \
    --post-data "username=$(url_encode "$SEEDBOX_QBT_USERNAME")&password=$(url_encode "$SEEDBOX_QBT_PASSWORD")" \
    "$qbt_base/api/v2/auth/login" 2>&1)" || return 1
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

# Remove torrents that have seeded enough and are completely copied home. When
# anything is unclear, the torrent stays.
clean_torrents() {
  if [ -z "${SEEDBOX_QBT_URL:-}" ] || [ -z "${SEEDBOX_QBT_USERNAME:-}" ] || [ -z "${SEEDBOX_QBT_PASSWORD:-}" ]; then
    log "Torrent cleanup is off: it needs the seedbox qBittorrent sign-in. Tick remember in Connect my apps, or set SEEDBOX_QBT_URL, SEEDBOX_QBT_USERNAME and SEEDBOX_QBT_PASSWORD, then run: docker compose up -d"
    return 0
  fi
  qbt_base="$SEEDBOX_QBT_URL"
  while [ "${qbt_base%/}" != "$qbt_base" ]; do qbt_base="${qbt_base%/}"; done
  ratio_limit="$(cleanup_limit "${SEEDBOX_CLEANUP_RATIO:-}" 1.5)"
  days_limit="$(cleanup_limit "${SEEDBOX_CLEANUP_SEED_DAYS:-}" 3.5)"

  if ! new_files "$LEDGER" "$STATE_DIR/listing" > "$STATE_DIR/pending"; then
    problem "Torrent cleanup was skipped: the list of files could not be written. Check free disk space."
    return 1
  fi
  if ! qbt_login; then
    problem "Torrent cleanup was skipped: the seedbox qBittorrent could not be reached or did not accept the sign-in."
    return 1
  fi
  if ! qbt_request "$STATE_DIR/torrents.json" /api/v2/torrents/info ||
    ! json_rows torrents < "$STATE_DIR/torrents.json" > "$STATE_DIR/torrents"; then
    problem "Torrent cleanup was skipped: the seedbox qBittorrent did not give a readable list of torrents."
    return 1
  fi

  while IFS="$TAB" read -r hash state progress ratio seconds save_path name; do
    reason="$(cleanup_reason "$state" "$progress" "$ratio" "$seconds" "$ratio_limit" "$days_limit")"
    [ -n "$reason" ] || continue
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
    if ! all_copied "$prefix" "$STATE_DIR/files" "$LEDGER" "$STATE_DIR/pending"; then
      log "Kept on the seedbox: $name. Not every file has been copied home."
      continue
    fi
    if qbt_request /dev/null /api/v2/torrents/delete "hashes=$hash&deleteFiles=true"; then
      log "Deleted torrent and files from the seedbox: $name ($reason)"
    else
      problem "Could not delete the torrent from the seedbox: $name"
    fi
  done < "$STATE_DIR/torrents"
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
  pull_queue

  if [ "$listed" = yes ]; then
    clean_remote
    clean_torrents
  fi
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
    printf 'parallel=%s\n' "$(parallel_files)"
    printf 'http_streams=%s\n' "$(adaptive_streams)"
    printf 'http_rate_bps=%s\n' "$(adaptive_value https 3)"
    printf 'last_error=%s\n' "$(printf '%s' "$last_error" | tr '[:cntrl:]' ' ')"
  } > "$STATUS.tmp" && mv -f "$STATUS.tmp" "$STATUS"
}

run_cycle() {
  last_error=""
  files_pulled=0
  http_disabled=""
  pull_all
  rm -f "$STATE_DIR/listing.raw" "$STATE_DIR/listing" "$STATE_DIR/new" "$STATE_DIR/queue" "$STATE_DIR/cleanup" \
    "$STATE_DIR/pending" "$STATE_DIR/torrents.json" "$STATE_DIR/torrents" "$STATE_DIR/files.json" "$STATE_DIR/files"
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
    log "Copy transport: segmented HTTPS (adaptive $(adaptive_streams) streams, ceiling $(http_stream_ceiling), up to $(parallel_files) files at once) with SFTP fallback."
  else
    log "Copy transport: SFTP (up to $(parallel_files) files at once)."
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

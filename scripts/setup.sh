#!/usr/bin/env bash
# One-time setup: creates .env and the folder layout with the right owner.
# Safe to re-run; it never overwrites existing values or files.
set -euo pipefail

cd "$(dirname "$0")/.."

# .env holds passwords and VPN keys, so nobody else may read it, not even for the
# moment it takes to write it. Folders made further down keep the usual umask.
usual_umask="$(umask)"
umask 077
if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "Created .env from .env.example"
fi

# Read a value from .env (last match wins, quotes stripped).
env_get() {
  sed -n "s/^$1=//p" .env | tail -n1 | sed -e 's/^["'\'']//' -e 's/["'\'']$//'
}

# Generate a key in .env if it is empty or shorter than the app accepts.
ensure_key() {
  local name="$1" min_length="$2" value key
  value="$(env_get "$name")"
  ((${#value} < min_length)) || return 0
  key="$(head -c 96 /dev/urandom | base64 | LC_ALL=C tr -dc 'A-Za-z0-9' | cut -c1-32)"
  new_env="$(mktemp .env.XXXXXX)"
  trap 'rm -f "$new_env"' EXIT
  NAME="$name" KEY="$key" awk 'index($0, ENVIRON["NAME"] "=") == 1 { print ENVIRON["NAME"] "=" ENVIRON["KEY"]; done = 1; next } { print }
    END { if (!done) print ENVIRON["NAME"] "=" ENVIRON["KEY"] }' .env > "$new_env"
  mv -f "$new_env" .env
  echo "Generated $name"
}
ensure_key GSP_GTN_API_KEY 1
ensure_key RECYCLARR_API_KEY 32 # Recyclarr 9 does not start with a shorter one

# The port-sync mod had no digest before v1.4.0, so it could change by itself.
# Only that exact line is replaced, by the one in .env.example.
old_mod='PORT_SYNC_MOD=ghcr.io/t-anc/gsp-qbittorent-gluetun-sync-port-mod:main'
new_mod="$(grep '^PORT_SYNC_MOD=' .env.example || true)"
if [[ -n "$new_mod" ]] && grep -qxF "$old_mod" .env; then
  new_env="$(mktemp .env.XXXXXX)"
  trap 'rm -f "$new_env"' EXIT
  OLD="$old_mod" NEW="$new_mod" awk '$0 == ENVIRON["OLD"] { print ENVIRON["NEW"]; next } { print }' .env > "$new_env"
  mv -f "$new_env" .env
  echo "Pinned PORT_SYNC_MOD to a fixed version"
fi
umask "$usual_umask"

# Also for files from before. Under sudo, .env stays readable for the person who
# runs Docker Compose. .env.bak was left behind if an older version was cut short.
for secret_file in .env .env.bak; do
  [[ -f "$secret_file" ]] || continue
  chmod 600 "$secret_file" || echo "Note: could not make $secret_file private. Other people on this computer may be able to read it."
  if [[ $EUID -eq 0 && -n "${SUDO_UID:-}" && "$(stat -c '%u' "$secret_file" 2>/dev/null || stat -f '%u' "$secret_file")" == 0 ]]; then
    chown "$SUDO_UID:${SUDO_GID:-$SUDO_UID}" "$secret_file"
  fi
done

config_dir="$(env_get CONFIG_DIR)"; config_dir="${config_dir:-./config}"
data_dir="$(env_get DATA_DIR)";     data_dir="${data_dir:-./data}"
movies_data_dir="$(env_get MOVIES_DATA_DIR)"; movies_data_dir="${movies_data_dir:-$data_dir}"
tv_data_dir="$(env_get TV_DATA_DIR)"; tv_data_dir="${tv_data_dir:-$data_dir}"
puid="$(env_get PUID)"; puid="${puid:-1000}"
pgid="$(env_get PGID)"; pgid="${pgid:-1000}"

# Layout recommended by the TRaSH guides: torrents and media side by side
# under one root, so the *arr apps can hardlink instead of copying.
dirs=(
  "$config_dir"/{qbittorrent,prowlarr,sonarr,radarr,lidarr,bazarr,jellyfin,plex,seerr,sabnzbd,recyclarr,seedbox-pull,media-gateway}
  "$config_dir/media-gateway/data"
  "$data_dir"/torrents/{incomplete,tv,movies,music}
  "$data_dir"/media/{tv,movies,music}
  "$movies_data_dir/torrents/movies"
  "$tv_data_dir/torrents/tv"
)
download_mode="$(env_get DOWNLOAD_MODE | tr '[:upper:]' '[:lower:]')"; download_mode="${download_mode:-vpn}"
if [[ "$download_mode" == seedbox ]]; then
  dirs+=("$config_dir/seedbox-pull")
fi
mkdir -p "${dirs[@]}"

# Recyclarr starter config: copy the template once, never overwrite edits.
if [[ ! -f "$config_dir/recyclarr/recyclarr.yml" && -f config-templates/recyclarr.yml ]]; then
  cp config-templates/recyclarr.yml "$config_dir/recyclarr/recyclarr.yml"
  echo "Created $config_dir/recyclarr/recyclarr.yml from the template (add your API keys before enabling recyclarr)"
elif grep -Eq '^[[:space:]]*-[[:space:]]*template:' "$config_dir/recyclarr/recyclarr.yml" 2>/dev/null; then
  echo "Note: $config_dir/recyclarr/recyclarr.yml uses include templates, which Recyclarr 9 no longer has, so it cannot sync."
  echo "      Move that file away, run this script again, and copy your API keys into the new file."
fi

# Docker would create missing folders as root; hand them to PUID:PGID.
if [[ "$(stat -c '%u:%g' "$data_dir" 2>/dev/null || stat -f '%u:%g' "$data_dir")" != "$puid:$pgid" ]]; then
  if [[ $EUID -eq 0 ]]; then
    chown -R "$puid:$pgid" "$config_dir" "$data_dir"
  elif [[ "$(id -u)" == "$puid" ]]; then
    : # already ours
  else
    echo "Note: run 'sudo chown -R $puid:$pgid $config_dir $data_dir' so containers can write there."
  fi
fi

# Compose leaves an app running after it is taken out of COMPOSE_PROFILES, also
# with --remove-orphans. Name those; removing them is up to you.
list_switched_off() {
  command -v docker >/dev/null 2>&1 || return 0
  local known wanted running name left=()
  known="$(docker compose --profile '*' config --services 2>/dev/null)" || return 0
  wanted="$(docker compose config --services 2>/dev/null)" || return 0
  running="$(docker compose --profile '*' ps --services 2>/dev/null)" || return 0
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if grep -qxF "$name" <<<"$known" && ! grep -qxF "$name" <<<"$wanted"; then left+=("$name"); fi
  done <<<"$running"
  ((${#left[@]})) || return 0
  echo
  echo "Still running, but not in COMPOSE_PROFILES: ${left[*]}"
  echo "Remove with: docker compose --profile '*' rm --stop --force ${left[*]}"
}
list_switched_off

# Seedbox mode needs none of the VPN settings, so check its own and stop here.
if [[ "$download_mode" == seedbox ]]; then
  problems=()
  for key in SEEDBOX_HOST SEEDBOX_USER SEEDBOX_REMOTE_DIR; do
    [[ -n "$(env_get "$key")" ]] || problems+=("$key is empty")
  done
  [[ "$(env_get COMPOSE_FILE)" == compose.seedbox.yaml ]] ||
    problems+=("COMPOSE_FILE should be compose.seedbox.yaml, or the VPN stack starts instead")

  key_file="$(env_get SEEDBOX_KEY_FILE)"; key_file="${key_file:-./config/seedbox-pull/id_ed25519}"
  # Compose expands a leading ~ too.
  # shellcheck disable=SC2088 # a literal ~ is meant here
  [[ "$key_file" != "~/"* ]] || key_file="$HOME/${key_file:2}"
  [[ -f "$key_file" ]] || problems+=("SEEDBOX_KEY_FILE: there is no SSH private key at $key_file")

  known_hosts="$config_dir/seedbox-pull/known_hosts"
  if ! grep -q '^[^#[:space:]]' "$known_hosts" 2>/dev/null; then
    host="$(env_get SEEDBOX_HOST)"
    port="$(env_get SEEDBOX_PORT)"
    problems+=("$known_hosts is missing or empty. Nothing is pulled without it. Create it with:
      ssh-keyscan -p ${port:-22} ${host:-your-seedbox-host} > $known_hosts
      ssh-keygen -lf $known_hosts
    Compare the fingerprints it prints with the ones from your seedbox provider")
  fi

  echo
  if ((${#problems[@]})); then
    echo "Still to do for seedbox mode:"
    printf '  - %s\n' "${problems[@]}"
    echo "See the comments in .env.example, then run this script again."
  else
    echo "Ready. Start with: docker compose up -d --remove-orphans"
  fi
  exit 0
fi

# List what the chosen VPN provider still needs. These are warnings only, so
# setup can be run before the VPN details are at hand.
provider="$(env_get VPN_PROVIDER | tr '[:upper:]' '[:lower:]')"; provider="${provider:-protonvpn}"
problems=()
required=()
vpn_type=wireguard
port_forwarding=off
case "$provider" in
  protonvpn)
    required=(WIREGUARD_PRIVATE_KEY)
    port_forwarding=on
    ;;
  mullvad | ivpn)
    required=(WIREGUARD_PRIVATE_KEY WIREGUARD_ADDRESSES)
    ;;
  airvpn)
    required=(WIREGUARD_PRIVATE_KEY WIREGUARD_PRESHARED_KEY WIREGUARD_ADDRESSES FORWARDED_PORT)
    ;;
  windscribe)
    required=(WIREGUARD_PRIVATE_KEY WIREGUARD_ADDRESSES)
    ;;
  "private internet access")
    required=(OPENVPN_USER OPENVPN_PASSWORD)
    vpn_type=openvpn
    port_forwarding=on
    ;;
  *)
    vpn_type=""
    problems+=("VPN_PROVIDER is '$provider', which is not one of those listed in .env.example")
    ;;
esac

if [[ -n "$vpn_type" ]]; then
  for key in "${required[@]}"; do
    [[ -n "$(env_get "$key")" ]] || problems+=("$key is empty")
  done

  # Same defaults as services/gluetun.yaml.
  value="$(env_get VPN_TYPE)"
  [[ "${value:-wireguard}" == "$vpn_type" ]] || problems+=("VPN_TYPE should be $vpn_type")
  value="$(env_get VPN_PORT_FORWARDING)"
  [[ "${value:-on}" == "$port_forwarding" ]] || problems+=("VPN_PORT_FORWARDING should be $port_forwarding")
  if [[ "$port_forwarding" == off ]]; then
    value="$(env_get PORT_FORWARD_ONLY)"
    [[ "${value:-on}" == off ]] || problems+=("PORT_FORWARD_ONLY should be off")
    # A missing line means the default mod; an empty one turns it off.
    if ! grep -q '^PORT_SYNC_MOD=' .env || [[ -n "$(env_get PORT_SYNC_MOD)" ]]; then
      problems+=("PORT_SYNC_MOD should be present and empty")
    fi
  fi
fi

forwarded_port="$(env_get FORWARDED_PORT)"
webui_port="$(env_get QBT_WEBUI_PORT)"; webui_port="${webui_port:-8080}"
if [[ -n "$forwarded_port" && "$forwarded_port" == "$webui_port" ]]; then
  problems+=("FORWARDED_PORT must differ from QBT_WEBUI_PORT, or the Web UI is open to the internet")
fi
# qBittorrent shares Gluetun's network: 8000 is its control server, 9999 its health check.
for key in FORWARDED_PORT QBT_WEBUI_PORT; do
  value="$(env_get "$key")"
  case "$value" in
    "") ;;
    8000 | 9999) problems+=("$key cannot be $value, because Gluetun uses that port itself") ;;
    *[!0-9]* | ??????*) problems+=("$key is '$value', which is not a port number") ;;
    *) ((10#$value >= 1024 && 10#$value <= 65535)) || problems+=("$key should be between 1024 and 65535") ;;
  esac
done
gateway_port="$(env_get MEDIA_GATEWAY_PORT)"
for port in 9696 8989 7878 8686 6767 8096 32400 5055 8085 "${gateway_port:-8770}"; do
  [[ "$webui_port" != "$port" ]] || problems+=("QBT_WEBUI_PORT is $port, which another app in services/ uses")
done

if ((${#problems[@]})); then
  echo
  echo "Still to do in .env for the VPN provider '$provider':"
  printf '  - %s\n' "${problems[@]}"
  echo "See the comments in .env.example. Then choose services in COMPOSE_PROFILES"
  echo "and run: docker compose up -d --remove-orphans"
else
  echo
  echo "Ready. Start with: docker compose up -d --remove-orphans"
  echo "Then check for leaks with: ./scripts/leak-test.sh"
fi

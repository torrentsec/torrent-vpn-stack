#!/usr/bin/env bash
# Checks that qBittorrent can only reach the internet through the VPN. For VPN
# mode, with the stack running.
#
#   ./scripts/leak-test.sh              looks only; changes nothing
#   ./scripts/leak-test.sh --stop-vpn   also stops the VPN for a few seconds, to see
#                                       that traffic stops with it
#
# It connects to 1.1.1.1 (Cloudflare) from the container and from this computer.
# Ends with 0 if every check passed, 1 if one failed, 2 if it could not check.
set -euo pipefail

cd "$(dirname "$0")/.."

stop_vpn=no
case "${1:-}" in
  "") ;;
  --stop-vpn) stop_vpn=yes ;;
  *) echo "Usage: $0 [--stop-vpn]" >&2; exit 2 ;;
esac

failed=0
pass() { echo "OK    $1"; }
fail() { echo "FAIL  $1"; failed=1; }

in_container() { docker compose exec -T qbittorrent "$@"; }

if ! report="$(in_container sh /usr/local/bin/leak-probe.sh)"; then
  echo "The check could not run. Is the stack up in VPN mode? See: docker compose ps" >&2
  exit 2
fi
value() { sed -n "s/^$1=//p" <<<"$report" | tr -d '\r' | head -n1; }

if [[ "$(value tunnel)" != ok ]]; then
  echo "qBittorrent has no internet connection now, so nothing can be concluded." >&2
  echo "See: docker compose logs gluetun" >&2
  exit 2
fi

vpn_address="$(value address)"
own_address="$(curl -s --max-time 10 https://1.1.1.1/cdn-cgi/trace | sed -n 's/^ip=//p')" || own_address=""
if [[ -z "$own_address" ]]; then
  echo "SKIP  This computer's own address could not be read, so it was not compared."
elif [[ "$own_address" == "$vpn_address" ]]; then
  fail "qBittorrent has the same address as this computer ($vpn_address). That is only right if this computer uses the same VPN server."
else
  pass "Other people see $vpn_address, not this computer's address."
fi

# expect KEY VALUE "passed" "failed"
expect() { if [[ "$(value "$1")" == "$2" ]]; then pass "$3"; else fail "$4"; fi; }
expect bypass4 blocked "IPv4 around the tunnel is blocked." "IPv4 can get out beside the tunnel."
expect bypass6 blocked "IPv6 around the tunnel is blocked." "IPv6 can get out beside the tunnel."
expect dns local "Names are looked up by Gluetun, inside the tunnel." "A DNS server other than Gluetun's is in use."

if [[ "$stop_vpn" == yes ]]; then
  # The key comes from the container's own settings and is passed on standard
  # input, so it does not show in a process list.
  set_vpn() {
    # shellcheck disable=SC2016 # expanded inside the container
    in_container sh -c 'printf "header = \"X-API-Key: %s\"\n" "$GSP_GTN_API_KEY" |
      curl -sf -o /dev/null --max-time 20 -K - -X PUT -H "Content-Type: application/json" \
        --data "{\"status\":\"$1\"}" http://127.0.0.1:8000/v1/vpn/status' sh "$1"
  }
  restart_vpn() {
    set_vpn running || echo "The VPN could not be started again. Run: docker compose restart gluetun" >&2
  }
  trap restart_vpn EXIT
  if set_vpn stopped; then
    sleep 3
    if in_container curl -s -o /dev/null --max-time 8 https://1.1.1.1/; then
      fail "Traffic still gets out with the VPN stopped."
    else
      pass "With the VPN stopped, nothing gets out."
    fi
  else
    fail "The VPN could not be stopped, so the kill switch was not tested."
  fi
  trap - EXIT
  restart_vpn
fi

exit "$failed"

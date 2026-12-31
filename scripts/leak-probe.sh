#!/bin/sh
# Runs inside the qBittorrent container and reports, as key=value lines, whether
# anything can get out beside the VPN tunnel. Nothing is changed. Used by
# scripts/leak-test.sh and by the desktop app.
#
#   tunnel=ok|fail             the internet can be reached the normal way
#   address=<ip>               the address other people see
#   bypass4=blocked|leak       IPv4 when told to avoid the tunnel
#   bypass6=blocked|leak       the same for IPv6
#   dns=local|other            only Gluetun's own resolver is used, or not
#
# "blocked" only means something with tunnel=ok: without internet, everything is.
set -u

V4=https://1.1.1.1/cdn-cgi/trace
V6='https://[2606:4700:4700::1111]/cdn-cgi/trace'

address="$(curl -s --max-time 10 "$V4" 2>/dev/null | sed -n 's/^ip=//p')"
if [ -n "$address" ]; then
  echo "tunnel=ok"
  echo "address=$address"
else
  echo "tunnel=fail"
fi

# Every network card except loopback and the tunnel.
cards="$(sed -n 's/^ *\([^:|]*\):.*/\1/p' "${LEAK_PROBE_DEV:-/proc/net/dev}" | grep -vE '^(lo|tun[0-9]*|wg[0-9]*)$')"

# 1 if a connection was made through one of the cards, even if it then failed.
connects() {
  for card in $cards; do
    made="$(curl -s -k -o /dev/null --max-time 4 --interface "if!$card" -w '%{num_connects}' "$@" 2>/dev/null)"
    [ "${made:-0}" = 0 ] || return 0
  done
  return 1
}

if connects -4 "$V4"; then echo "bypass4=leak"; else echo "bypass4=blocked"; fi
if connects -6 -g "$V6"; then echo "bypass6=leak"; else echo "bypass6=blocked"; fi

# Gluetun writes this file, which both containers share. Docker's own resolver
# (127.0.0.11) would ask the DNS server of this computer.
servers="$(sed -n 's/^nameserver[[:space:]]*//p' "${LEAK_PROBE_RESOLV:-/etc/resolv.conf}")"
dns=local
[ -n "$servers" ] || dns=other
for server in $servers; do
  [ "$server" = 127.0.0.1 ] || dns=other
done
echo "dns=$dns"

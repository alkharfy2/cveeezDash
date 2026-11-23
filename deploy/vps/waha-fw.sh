#!/bin/bash
# Block public access to WAHA's port 3000 (docs/sanad/DECISIONS.md #49). WAHA keeps running;
# only traffic that ARRIVES ON THE PUBLIC INTERFACE is dropped. The app reaches WAHA over the
# compose network (http://waha:3000) and the host scripts (alert.sh, waha-guard.sh,
# selfheal.sh) over 127.0.0.1:3000 — neither crosses the public interface.
#
#   IPv4: Docker DNATs published ports, so the packet is FORWARDed through DOCKER-USER. It is
#         matched on the ORIGINAL destination port, because after DNAT the port is the
#         container's.
#   IPv6: the default bridge has no IPv6, so docker-proxy answers [::]:3000 on the host itself,
#         which goes through INPUT.
#
# Idempotent. Run at boot by cveeez-waha-fw.service (After=docker.service).
#   waha-fw.sh apply | remove | status
set -u
IF=$(ip -o route get 1.1.1.1 2>/dev/null | grep -oP 'dev \K\S+')
IF=${IF:-eth0}
R4=(-i "$IF" -p tcp -m conntrack --ctorigdstport 3000 --ctdir ORIGINAL -j DROP)
R6=(-i "$IF" -p tcp --dport 3000 -j DROP)

case "${1:-apply}" in
  apply)
    # At boot Docker creates DOCKER-USER a moment after it reports "started".
    for _ in $(seq 1 60); do iptables -nL DOCKER-USER >/dev/null 2>&1 && break; sleep 1; done
    iptables -C DOCKER-USER "${R4[@]}" 2>/dev/null || iptables -I DOCKER-USER 1 "${R4[@]}"
    ip6tables -C INPUT "${R6[@]}" 2>/dev/null || ip6tables -I INPUT 1 "${R6[@]}"
    ;;
  remove)
    while iptables -C DOCKER-USER "${R4[@]}" 2>/dev/null; do iptables -D DOCKER-USER "${R4[@]}"; done
    while ip6tables -C INPUT "${R6[@]}" 2>/dev/null; do ip6tables -D INPUT "${R6[@]}"; done
    ;;
  status)
    if iptables -C DOCKER-USER "${R4[@]}" 2>/dev/null; then echo "ipv4 blocked"; else echo "ipv4 OPEN"; fi
    if ip6tables -C INPUT "${R6[@]}" 2>/dev/null; then echo "ipv6 blocked"; else echo "ipv6 OPEN"; fi
    ;;
  *) echo "usage: $0 apply|remove|status" >&2; exit 2 ;;
esac

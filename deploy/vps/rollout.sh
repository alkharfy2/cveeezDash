#!/bin/bash
# Zero-downtime rollout of a dashboard image — blue/green behind Caddy.
#
#   bash /opt/cveeez-dash/rollout.sh cveeezdash:<sha>     # from the deploy workflow
#   bash /opt/cveeez-dash/rollout.sh cveeezdash:latest    # re-roll the same image
#                                                          # (picks up .env changes)
#   bash /opt/cveeez-dash/rollout.sh cveeezdash:previous  # rollback
#
# Steps (each one leaves the box serving if it fails):
#   1. find the ACTIVE slot (a/b: running, healthy, not draining); the other is idle
#   2. tag the image as the idle slot's tag and `compose up -d` ONLY that service
#   3. wait until its container healthcheck passes (≤120s) — else stop it and exit 1;
#      the old slot never stopped serving
#   4. `caddy reload` (no-op unless the Caddyfile changed)
#   5. drain the old slot: touch /tmp/draining → /api/health = 503 → Caddy stops
#      routing NEW requests to it within two health intervals (≤10s); wait, then wait
#      again for in-flight requests to finish; prove the new instance serves through Caddy, then stop it
#   6. tags: :previous = the last DIFFERENT image, :latest = what serves now
#
# The legacy single container (`cveeez-dash`, service `app`) is handled once:
# after the new slot serves, Caddy is reloaded onto the slots and the legacy
# container is removed.
set -euo pipefail
cd /opt/cveeez-dash
IMAGE_REF=${1:?image ref, e.g. cveeezdash:<sha>}
NAME=cveeezdash
LOG_PREFIX="[rollout $(date -u +%H:%M:%S)]"
say() { echo "$LOG_PREFIX $*"; }

is_active() { # $1 = a|b → 0 when that slot serves
  local c="cveeez-dash-$1"
  [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null || echo false)" = true ] || return 1
  [ "$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)" = healthy ] || return 1
  ! docker exec "$c" test -f /tmp/draining 2>/dev/null
}

active=""; if is_active a; then active=a; elif is_active b; then active=b; fi
idle=a; [ "$active" = a ] && idle=b
legacy=$(docker ps -q --filter name='^cveeez-dash$')
# First rollout on a box still running the legacy single container: it holds
# loopback port 3100 (slot a's), so the first slot has to be b.
[ -n "$legacy" ] && [ -z "$active" ] && idle=b
say "active=${active:-none} idle=$idle legacy=${legacy:+yes} image=$IMAGE_REF"

# 2) start the new image in the idle slot
old_image=$(docker inspect -f '{{.Image}}' "cveeez-dash-${active:-x}" 2>/dev/null || true)
[ -z "$old_image" ] && [ -n "$legacy" ] && old_image=$(docker inspect -f '{{.Image}}' cveeez-dash)
target_image=$(docker image inspect -f '{{.Id}}' "$IMAGE_REF")
# Default floor covers the measured ~435 MB new-slot RSS peak plus OS headroom; no WAHA cap.
min_available_mib=$(grep -E '^ROLLOUT_MIN_AVAILABLE_MIB=' /opt/cveeez-dash/.env 2>/dev/null | head -n1 || true)
if [ -z "$min_available_mib" ]; then
  min_available_mib=800
else
  min_available_mib=$(printf '%s\n' "$min_available_mib" | cut -d= -f2- | tr -d "\"'\r ")
fi
if ! printf '%s\n' "$min_available_mib" | grep -Eq '^[0-9]*[1-9][0-9]*$'; then
  say "warning: invalid ROLLOUT_MIN_AVAILABLE_MIB; using default 800 MiB"
  min_available_mib=800
fi
available_kb=$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)
if ! awk -v available="${available_kb:-0}" -v floor="$min_available_mib" 'BEGIN {exit !(available / 1024 >= floor)}'; then
  say "not enough MemAvailable for rollout: ${available_kb:-0} KiB; need at least $min_available_mib MiB — old slot kept"
  exit 1
fi
say "MemAvailable for rollout: ${available_kb:-0} KiB; floor $min_available_mib MiB — proceeding"
docker tag "$target_image" "$NAME:slot-$idle"
docker compose up -d "app_$idle"

# 3) healthy?
ok=0
for i in $(seq 1 24); do
  s=$(docker inspect -f '{{.State.Health.Status}}' "cveeez-dash-$idle" 2>/dev/null || echo starting)
  if [ "$s" = healthy ]; then say "slot $idle healthy after $((i*5))s"; ok=1; break; fi
  sleep 5
done
if [ "$ok" != 1 ]; then
  say "slot $idle never became healthy — stopping it; ${active:-legacy} keeps serving"
  docker logs --tail 40 "cveeez-dash-$idle" || true
  docker compose stop "app_$idle" || true
  exit 1
fi

# 4) Caddy: bind-mounted file, reload is graceful and a no-op when unchanged
if ! docker exec cveeez-caddy caddy reload --config /etc/caddy/Caddyfile 2>&1 | tail -n 1; then
  [ -z "$active" ] || docker exec "cveeez-dash-$active" rm -f /tmp/draining
  say "Caddy reload failed — old slot kept; aborting retirement"
  exit 1
fi
sleep 6   # one health interval: Caddy must see the new slot as healthy before the old one goes

# 5) drain, then verify the actual instance via Caddy before retiring anything.
# Docker's hostname distinguishes slots even on a same-image reroll.
instance=$(docker inspect -f '{{.Config.Hostname}}' "cveeez-dash-$idle")
domain=$(docker exec cveeez-caddy printenv DASH_DOMAIN)
domain=${domain:-dash.cveeez.net}
restore_old() {
  [ -z "$active" ] || docker exec "cveeez-dash-$active" rm -f /tmp/draining
  [ -z "$legacy" ] || docker exec cveeez-dash rm -f /tmp/draining
}
trap 'restore_old' EXIT
if [ -n "$active" ]; then
  docker exec "cveeez-dash-$active" touch /tmp/draining
fi
if [ -n "$legacy" ]; then
  docker exec cveeez-dash touch /tmp/draining
fi
sleep 12  # ≥ 2 health intervals: allow Caddy to drop the draining upstream
ok=0
for i in $(seq 1 12); do
  if curl -fsS --max-time 15 --resolve "$domain:443:127.0.0.1" "https://$domain/api/health" \
      | jq -e --arg instance "$instance" '.ok == true and .draining == false and .instance == $instance' >/dev/null; then
    ok=1
    break
  fi
  sleep 5
done
if [ "$ok" != 1 ]; then
  say "new slot $idle not verified through Caddy — restoring old slot; aborting retirement"
  exit 1
fi
# From here retirement is safe; no drain marker needs restoring on exit.
trap - EXIT
if [ -n "$active" ]; then
  say "slot $active drained; waiting for in-flight work"
  sleep 10
  # Long cron ticks (sanad-daily runs up to ~230 s) must finish before the old slot stops: Next drops in-flight
  # requests on SIGTERM. Take the same per-route locks cron.sh holds (bounded wait) and keep them through the stop.
  exec 7>/run/lock/cveeez-cron-sanad-daily.lock 6>/run/lock/cveeez-cron-sanad-gateway-tick.lock
  flock -w 300 7 || say "sanad-daily still running after 300 s — stopping slot $active anyway"
  flock -w 300 6 || say "sanad-gateway-tick still running after 300 s — stopping slot $active anyway"
  docker compose stop "app_$active"
  exec 7>&- 6>&-
  say "slot $active stopped"
fi
if [ -n "$legacy" ]; then
  say "removing legacy single container"
  sleep 10
  docker rm -f cveeez-dash >/dev/null || true
fi

# 6) tags
if [ -n "$old_image" ] && [ "$old_image" != "$target_image" ]; then
  docker tag "$old_image" "$NAME:previous"
fi
docker tag "$target_image" "$NAME:latest"
say "done — serving slot $idle ($IMAGE_REF)"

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
#      again for in-flight requests to finish; then stop it
#   6. tags: :previous = what was serving, :latest = what serves now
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
docker tag "$IMAGE_REF" "$NAME:slot-$idle"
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
docker exec cveeez-caddy caddy reload --config /etc/caddy/Caddyfile 2>&1 | tail -n 1 || true
sleep 6   # one health interval: Caddy must see the new slot as healthy before the old one goes

# 5) drain + stop the old slot
if [ -n "$active" ]; then
  docker exec "cveeez-dash-$active" touch /tmp/draining || true
  sleep 12  # ≥ 2 health intervals: Caddy has stopped routing new requests here
  say "slot $active drained; waiting for in-flight work"
  sleep 10
  docker compose stop "app_$active"
  say "slot $active stopped"
fi
if [ -n "$legacy" ]; then
  say "removing legacy single container"
  sleep 10
  docker rm -f cveeez-dash >/dev/null || true
fi

# 6) tags
[ -n "$old_image" ] && docker tag "$old_image" "$NAME:previous"
docker tag "$IMAGE_REF" "$NAME:latest"
say "done — serving slot $idle ($IMAGE_REF)"

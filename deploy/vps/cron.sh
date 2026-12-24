#!/bin/bash
# Fires one dashboard cron route the way Vercel Cron did: GET with
# `Authorization: Bearer $CRON_SECRET` (see src/lib/api-auth.ts).
#
#   usage: cron.sh /api/cron/follow-up
#
# Talks to the app on loopback — slot a on 127.0.0.1:3100, slot b on 3101
# (published by docker-compose); the first one whose /api/health is 200 wins
# rather than through Caddy, so schedules keep running through a DNS/TLS
# change. Host header is set so link-building code sees the public domain.
# Final status and any collection-stage failure go to /var/log/cveeez-cron.log.
#
# Two guards Vercel Cron gave us for free:
#  - no overlap: a */5 job still running when its next tick fires is skipped
#    (flock per route), instead of piling up on a slow Firestore day;
#  - deploy gap: `compose up` restarts the app for ~10–30s. A daily job that
#    happens to fire inside that window must not lose its day, so connection
#    refusals are retried for ~2 minutes before giving up.

set -u
ROUTE="${1:?route path required, e.g. /api/cron/follow-up}"
ENV_FILE=/opt/cveeez-dash/.env
LOG=/var/log/cveeez-cron.log
LOCK="/run/lock/cveeez-cron-$(basename "$ROUTE").lock"

# Read only the keys we need; sourcing the whole .env would let the shell
# expand `$` inside other secrets.
read_env() { grep -E "^$1=" "$ENV_FILE" | head -n1 | cut -d= -f2- | tr -d "\"'\r "; }
CRON_SECRET="$(read_env CRON_SECRET)"
DASH_DOMAIN="$(read_env DASH_DOMAIN)"
DASH_DOMAIN="${DASH_DOMAIN:-dash.cveeez.net}"

if [ -z "$CRON_SECRET" ]; then
  echo "$(date -u +%FT%TZ) $ROUTE SKIP no CRON_SECRET in $ENV_FILE" >> "$LOG"
  exit 1
fi

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "$(date -u +%FT%TZ) $ROUTE SKIP previous run still going" >> "$LOG"
  exit 0
fi

# Inspect only the collection stages whose errors can accompany HTTP 200.
# Keep response bodies private and transient; never put provider errors in logs.
body=/dev/null
if [ "${ROUTE%%\?*}" = /api/cron/sanad-jobs-refresh ]; then
  body=$(mktemp) || exit 1
  trap 'rm -f "$body"' EXIT
fi

# Retry ONLY transport failures that mean "the app is restarting":
#   7  couldn't connect (container stopped, port unpublished)
#   52 empty reply / 56 connection reset (docker-proxy accepted, Next not
#      listening yet — the second or two after the container starts)
# curl's own --retry would also re-run a route that answered 500 after doing
# half its work; Vercel Cron never did that and neither do we.
# Which slot serves right now? (blue/green — rollout.sh). A draining slot answers
# 503 on /api/health and is skipped, exactly like Caddy does.
pick_port() {
  for p in 3100 3101; do
    if [ "$(curl -s -o /dev/null -w '%{http_code}' -m 5 "http://127.0.0.1:$p/api/health" 2>/dev/null)" = "200" ]; then echo "$p"; return 0; fi
  done
  echo 3100
}
for attempt in 1 2 3 4 5 6 7 8; do
  PORT=$(pick_port)
  # Final completion is logged once; retry attempts get WAIT, not failure events.
  result=$(curl -s -m 600 -o "$body" \
    -w '%{http_code} %{time_total}s' \
    -H "Authorization: Bearer ${CRON_SECRET}" \
    -H "Host: ${DASH_DOMAIN}" \
    "http://127.0.0.1:${PORT}${ROUTE}" 2>/dev/null)
  rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "$(date -u +%FT%TZ) $ROUTE $result" >> "$LOG"
    if [ "$body" != /dev/null ] && [ "${result%% *}" = 200 ]; then
      stages=$(jq -r '
        if .skipped then empty else
          [.telegram, .jsearch] | to_entries
          | map(select(.value | type == "object")
              | select(.value.skipped | not)
              | select((.value.error // false) != false or ((.value.errors // []) | length) > 0)
              | if .key == 0 then "telegram" else "jsearch" end)
          | join(",")
        end' "$body" 2>/dev/null)
      if [ -n "$stages" ]; then
        echo "$(date -u +%FT%TZ) $ROUTE STAGEFAIL stages=$stages" >> "$LOG"
      fi
    fi
    exit 0
  fi
  case "$rc" in
    7|52|56) [ "$attempt" -lt 8 ] || break ;;
    *) break ;;
  esac
  echo "$(date -u +%FT%TZ) $ROUTE WAIT app not up yet (attempt $attempt)" >> "$LOG"
  sleep 15
done
echo "$(date -u +%FT%TZ) $ROUTE CURLFAIL rc=$rc" >> "$LOG"
exit "$rc"

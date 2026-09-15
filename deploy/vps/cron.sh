#!/bin/bash
# Fires one dashboard cron route the way Vercel Cron did: GET with
# `Authorization: Bearer $CRON_SECRET` (see src/lib/api-auth.ts).
#
#   usage: cron.sh /api/cron/follow-up
#
# Talks to the app on loopback (127.0.0.1:3100, published by docker-compose)
# rather than through Caddy, so schedules keep running through a DNS/TLS
# change. Host header is set so link-building code sees the public domain.
# One line per run is appended to /var/log/cveeez-cron.log.

set -u
ROUTE="${1:?route path required, e.g. /api/cron/follow-up}"
ENV_FILE=/opt/cveeez-dash/.env
LOG=/var/log/cveeez-cron.log

# Read only the one key we need; sourcing the whole .env would let the shell
# expand `$` inside other secrets.
read_env() { grep -E "^$1=" "$ENV_FILE" | head -n1 | cut -d= -f2- | tr -d "\"'\r "; }
CRON_SECRET="$(read_env CRON_SECRET)"
DASH_DOMAIN="$(read_env DASH_DOMAIN)"
DASH_DOMAIN="${DASH_DOMAIN:-dash.cveeez.net}"

if [ -z "$CRON_SECRET" ]; then
  echo "$(date -u +%FT%TZ) $ROUTE SKIP no CRON_SECRET in $ENV_FILE" >> "$LOG"
  exit 1
fi

curl -sS -m 600 -o /dev/null \
  -w "$(date -u +%FT%TZ) ${ROUTE} %{http_code} %{time_total}s\n" \
  -H "Authorization: Bearer ${CRON_SECRET}" \
  -H "Host: ${DASH_DOMAIN}" \
  "http://127.0.0.1:3100${ROUTE}" >> "$LOG" 2>&1

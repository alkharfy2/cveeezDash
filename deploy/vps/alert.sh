#!/bin/bash
# Alerting for the dashboard box — runs every 5 minutes from cron.
#
# The daily health report (scripts/vps-health-report.mts) is pull: someone has
# to run it. This is push: it checks the few things that mean "customers are
# not being served" and sends ONE WhatsApp message when a condition starts and
# one when it clears. Delivery goes straight through WAHA on this host (the
# attendance/staff line), so it works even when the dashboard container itself
# is the thing that is down.
#
# Conditions (each keyed, alerted once until it recovers):
#   APP_DOWN        no healthy dashboard container, or https://<domain>/api/health != 200
#   WEBHOOK_SILENCE 07:00–24:00 Cairo and zero inbound Meta/WAHA webhooks for 45 min
#   CRON_FAIL       3+ HTTP, final transport or collection-stage failures in 15 min
#   DISK            root filesystem >= 85%
#
# Needs in /opt/cveeez-dash/.env: ATTENDANCE_WAHA_SESSION (already there) and
# ALERT_WHATSAPP (the number to alert, digits with country code, e.g. 2010…).
# Without ALERT_WHATSAPP it only logs to /var/log/cveeez-alerts.log.
set -u
ENV=/opt/cveeez-dash/.env
STATE=/var/lib/cveeez-alerts
LOG=/var/log/cveeez-alerts.log
DOMAIN=$(grep -E '^DASH_DOMAIN=' "$ENV" | cut -d= -f2- | tr -d '"'); DOMAIN=${DOMAIN:-dash.cveeez.net}
SESSION=$(grep -E '^ATTENDANCE_WAHA_SESSION=' "$ENV" | cut -d= -f2- | tr -d '"')
TO=$(grep -E '^ALERT_WHATSAPP=' "$ENV" | cut -d= -f2- | tr -d '"' | tr -dc '0-9')
# The container env holds only the sha512 HASH of the key (→ 401); the plain key lives in selfheal.key.
WAHA_KEY=$(tr -d '\r\n' < /opt/waha/selfheal.key 2>/dev/null)
[ -n "$WAHA_KEY" ] || WAHA_KEY=$(docker inspect waha --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null | grep -E '^WAHA_API_KEY=' | cut -d= -f2-)
mkdir -p "$STATE"
now=$(date -u +%FT%TZ)

send() { # $1 text
  echo "$now $1" >> "$LOG"
  [ -z "$TO" ] || [ -z "$SESSION" ] || [ -z "$WAHA_KEY" ] && return 0
  curl -s -m 20 -o /dev/null -X POST "http://127.0.0.1:3000/api/sendText" \
    -H "X-Api-Key: $WAHA_KEY" -H 'Content-Type: application/json' \
    -d "$(printf '{"session":"%s","chatId":"%s@c.us","text":"%s"}' "$SESSION" "$TO" "$(printf '%s' "$1" | sed 's/"/\\"/g')")"
}
# raise KEY MESSAGE — alert once; clear KEY MESSAGE — recovery once
raise() { if [ ! -f "$STATE/$1" ]; then echo "$now" > "$STATE/$1"; send "🔴 $2"; fi; }
clear() { if [ -f "$STATE/$1" ]; then since=$(cat "$STATE/$1"); rm -f "$STATE/$1"; send "✅ $2 (كانت من $since)"; fi; }

# ── APP_DOWN ──────────────────────────────────────────────────────────────────
healthy=$(docker ps --filter 'name=cveeez-dash' --filter 'health=healthy' --format '{{.Names}}' | head -1)
code=$(curl -s -o /dev/null -w '%{http_code}' -m 20 "https://$DOMAIN/api/health" 2>/dev/null || echo 000)
if [ -z "$healthy" ] || [ "$code" != "200" ]; then
  raise APP_DOWN "الداشبورد واقع: healthy=${healthy:-none} https=$code — https://$DOMAIN"
else
  clear APP_DOWN "الداشبورد رجع شغال"
fi

# ── WEBHOOK_SILENCE (business hours only) ─────────────────────────────────────
hour=$(TZ=Africa/Cairo date +%H)
if [ "$hour" -ge 7 ]; then
  s=$(date -u -d '-45 min' +%s)
  n=$(docker exec cveeez-caddy sh -c 'cat /data/access.log' 2>/dev/null \
      | awk -v s="$s" -F'"ts":' '{split($2,a,","); if (a[1]+0>=s) print $0}' \
      | grep -cE '"uri":"/api/(whatsapp/webhook|waha/webhook)"')
  if [ "${n:-0}" -eq 0 ]; then
    raise WEBHOOK_SILENCE "مفيش ولا رسالة واردة (Meta/WAHA) من 45 دقيقة في وقت الشغل — الويب هوكات واقفة؟"
  else
    clear WEBHOOK_SILENCE "الرسايل الواردة رجعت ($n في آخر 45 دقيقة)"
  fi
fi

# ── CRON_FAIL ─────────────────────────────────────────────────────────────────
since=$(date -u -d '-15 min' +%FT%H:%M)
bad=$(awk -v s="$since" '$1 >= s && (($3 ~ /^[0-9]+$/ && $3 >= 400) || $3 == "CURLFAIL" || $3 == "STAGEFAIL")' /var/log/cveeez-cron.log 2>/dev/null | wc -l)
if [ "${bad:-0}" -ge 3 ]; then
  raise CRON_FAIL "$bad كرون فشلوا (HTTP أو اتصال أو مرحلة تجميع) في آخر 15 دقيقة — شوف /var/log/cveeez-cron.log"
else
  clear CRON_FAIL "الكرونات رجعت تنجح"
fi

# ── DISK ──────────────────────────────────────────────────────────────────────
disk=$(df -P / | awk 'NR==2 {gsub("%","",$5); print $5}')
if [ "${disk:-0}" -ge 85 ]; then raise DISK "القرص وصل ${disk}%"; else clear DISK "القرص رجع تحت 85% (${disk}%)"; fi

#!/bin/bash
# WAHA guard — every 2 minutes from /etc/cron.d/cveeez-dash (shipped by deploy-vps.yml).
#
# Why (18-Oct-2026): the VPS rebooted at 15:50Z and Docker resurrected an OLD rollback container
# (waha_manual_ROLLBACK, WAHA 2026.7.1, restart=always) next to the live `waha`. Both mounted
# /opt/waha/sessions, so two Chromiums fought over the same WhatsApp logins and EVERY number sat in
# STARTING (sends: «مش جاهز للإرسال (STARTING)») for ~45 min until a human stopped the extra
# container. Nothing alerted: STARTING is not a status session-alerts.ts reports, and selfheal.sh
# only reacts to a stale message pulse.
#
# Each tick (a few `docker inspect` + one local WAHA GET):
#  0. Restart policies: `waha` = always; every OTHER container on the sessions volume (the
#     *_ROLLBACK copies an image swap leaves behind) = no, so a reboot can never start it again.
#  1. DUPLICATE — another container running on the sessions volume while `waha` runs: stop it,
#     restart `waha` (clean Chromium state; logins survive), alert.
#  2. STUCK — a session in STARTING for 8+ min: restart that session (keeps its login). When no
#     number is WORKING at all the engine itself is wedged → restart the container instead. Each
#     target at most once an hour; after that it only alerts, because a WhatsApp-Web version break
#     needs the image update (/opt/waha/do_update.sh) and no restart fixes that.
#  3. API DOWN — WAHA's API unanswered 3 ticks in a row: alert once, and once on recovery.
#  4. Human-action statuses lasting 8+ min: alert at most hourly, never restart them.
#
# Alerts go to POST /api/waha/health (admin bell + push, kept in gateway_health_alerts) and
# /var/log/cveeez-alerts.log. Auth = the PLAIN WAHA key in /opt/waha/selfheal.key (the container
# env holds only its sha512 hash). Holds /opt/waha/selfheal.lock so it never acts mid image swap.
set -u
LIVE=waha
VOL=/opt/waha/sessions
WAHA=${WAHA_GUARD_URL:-http://127.0.0.1:3000}
STATE=${WAHA_GUARD_STATE:-/var/lib/cveeez-alerts/waha-guard}
LOG=${WAHA_GUARD_LOG:-/var/log/cveeez-alerts.log}
LOCK=${WAHA_GUARD_LOCK:-/opt/waha/selfheal.lock}
KEYFILE=${WAHA_GUARD_KEYFILE:-/opt/waha/selfheal.key}
STUCK_SECS=480
COOLDOWN_SECS=3600
DOMAIN=$(grep -E '^DASH_DOMAIN=' /opt/cveeez-dash/.env 2>/dev/null | cut -d= -f2- | tr -d '"'); DOMAIN=${DOMAIN:-dash.cveeez.net}
KEY=$(tr -d '\r\n' < "$KEYFILE" 2>/dev/null)

mkdir -p "$STATE"
exec 9>"$LOCK"
flock -n 9 || exit 0 # selfheal is mid image swap — next tick
now=$(date +%s)

log() { echo "$(date -u +%FT%TZ) [waha-guard] $1" >> "$LOG"; }
alert() { # $1 event, $2 message (Arabic, shown to admins)
  log "$1: $2"
  [ -n "$KEY" ] || return 0
  curl -s -m 20 -o /dev/null -X POST "https://$DOMAIN/api/waha/health" \
    -H "X-Api-Key: $KEY" -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg e "$1" --arg m "$2" '{event: $e, message: $m}')" || true
}
# due NAME SECS — true at most once per SECS for NAME (stamps it when true)
due() {
  local f="$STATE/$1"
  if [ -f "$f" ] && [ $((now - $(cat "$f"))) -lt "$2" ]; then return 1; fi
  echo "$now" > "$f"
}
policy() { docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$1" 2>/dev/null; }
running() { [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" = "true" ]; }
on_vol() { docker inspect -f '{{range .Mounts}}{{println .Source}}{{end}}' "$1" 2>/dev/null | grep -qx "$VOL"; }

# ── 0 + 1: one WAHA per sessions volume ─────────────────────────────────────────
if running "$LIVE" && [ "$(policy "$LIVE")" != "always" ]; then
  docker update --restart=always "$LIVE" >/dev/null && log "restart policy of $LIVE set back to always"
fi
dups=()
for c in $(docker ps -a --format '{{.Names}}'); do
  [ "$c" = "$LIVE" ] && continue
  on_vol "$c" || continue
  if [ "$(policy "$c")" != "no" ]; then
    docker update --restart=no "$c" >/dev/null && log "restart policy of $c set to no"
  fi
  running "$c" && dups+=("$c")
done
# Inspect every number before any container-wide recovery. Unknown state is protected.
protected="unknown"
if [ -n "$KEY" ]; then
  safety_json=$(curl -s -m 15 -H "X-Api-Key: $KEY" "$WAHA/api/sessions?all=true")
  if jq -e 'type == "array"' >/dev/null 2>&1 <<<"$safety_json"; then
    protected=$(jq -r '.[] | select(.status == "PASSKEY_REQUIRED" or .reachoutTimelock.isActive == true or .me.reachoutTimelock.isActive == true) | .name' <<<"$safety_json")
  fi
fi
if [ ${#dups[@]} -gt 0 ] && running "$LIVE"; then
  docker stop -t 20 "${dups[@]}" >/dev/null
  if [ -n "$protected" ]; then
    log "container recovery held: enforcement/passkey state needs human review"
    if due duplicate_held "$COOLDOWN_SECS"; then
      alert duplicate_stopped_held "نسخة البوابة الزيادة (${dups[*]}) اتقفلت، وريستارت WAHA متوقف عشان في رقم محتاج تأكيد مفتاح المرور من الموبايل أو عليه قفل مؤقت من واتساب أو حالته مش معروفة — حد يراجع صفحة «أرقام وبراندات البوابة»."
    fi
    exit 0
  fi
  docker restart -t 30 "$LIVE" >/dev/null
  rm -f "$STATE"/starting.*
  alert duplicate_stopped "نسخة بوابة زيادة (${dups[*]}) كانت شغّالة على نفس الأرقام فعلّقتهم على STARTING — اتقفلت تلقائيًا واتعمل ريستارت للبوابة. الأرقام بترجع WORKING خلال دقيقتين."
  exit 0
fi

# ── 2 + 3: session health from WAHA itself ──────────────────────────────────────
if [ -z "$KEY" ]; then due no_key 86400 && log "no $KEYFILE — session checks skipped"; exit 0; fi
json=$safety_json
if ! jq -e 'type == "array"' >/dev/null 2>&1 <<<"$json"; then
  fails=$(( $(cat "$STATE/api_fail" 2>/dev/null || echo 0) + 1 ))
  echo "$fails" > "$STATE/api_fail"
  [ "$fails" -eq 3 ] && alert api_down "البوابة (WAHA) مش بترد بقالها ~6 دقايق — كل أرقام البوابة مش بتبعت ولا بتستقبل."
  exit 0
fi
if [ "$(cat "$STATE/api_fail" 2>/dev/null || echo 0)" -ge 3 ]; then alert recovered "البوابة (WAHA) رجعت ترد."; fi
rm -f "$STATE/api_fail"

label() { jq -r --arg n "$1" '.[] | select(.name == $n) | (.metadata.label // .name)' <<<"$json"; }
names() { local s out=""; for s in "$@"; do out+="${out:+، }$(label "$s")"; done; echo "$out"; }
# Poll these even when no session is STARTING: webhooks may have been missed.
# One duration per session/status; recovery or removal clears it and its throttle.
attention=$(jq -r '.[] | select(.status == "FAILED" or .status == "STOPPED" or .status == "SCAN_QR_CODE" or .status == "PASSKEY_REQUIRED") | "\(.name) \(.status)"' <<<"$json")
for f in "$STATE"/attention.*; do
  [ -e "$f" ] || continue
  s=${f##*/attention.}
  if ! awk -v s="$s" '$1 == s {found=1} END {exit !found}' <<<"$attention"; then
    rm -f "$f" "$STATE/attention_alert.$s"
  fi
done
while read -r s status; do
  [ -n "$s" ] || continue
  f="$STATE/attention.$s"
  read -r previous since 2>/dev/null < "$f" || { previous=""; since=$now; }
  if [ "$previous" != "$status" ]; then
    since=$now
    echo "$status $since" > "$f"
  fi
  if [ $((now - since)) -ge "$STUCK_SECS" ] && due "attention_alert.$s" "$COOLDOWN_SECS"; then
    if [ "$status" = "PASSKEY_REQUIRED" ]; then
      alert session_attention "رقم البوابة $(label "$s") محتاج تأكيد مفتاح المرور من الموبايل — من غير إعادة تشغيل أو إعادة ربط."
    else
      alert session_attention "رقم البوابة $(label "$s") حالته $status بقاله أكتر من 8 دقايق — محتاج حد يبص عليه من صفحة «أرقام وبراندات البوابة»."
    fi
  fi
done <<<"$attention"

starting=$(jq -r '.[] | select(.status == "STARTING" and .reachoutTimelock.isActive != true and .me.reachoutTimelock.isActive != true) | .name' <<<"$json")
working=$(jq '[.[] | select(.status == "WORKING")] | length' <<<"$json")

for f in "$STATE"/starting.*; do
  [ -e "$f" ] || continue
  grep -qxF "${f##*/starting.}" <<<"$starting" || rm -f "$f"
done
stuck=()
for s in $starting; do
  f="$STATE/starting.$s"
  [ -f "$f" ] || echo "$now" > "$f"
  [ $((now - $(cat "$f"))) -ge "$STUCK_SECS" ] && stuck+=("$s")
done

if [ ${#stuck[@]} -eq 0 ]; then
  if [ -z "$starting" ] && [ -z "$attention" ] && [ -f "$STATE/stuck_alerted" ]; then
    rm -f "$STATE/stuck_alerted"
    alert recovered "أرقام البوابة رجعت WORKING."
  fi
  exit 0
fi
touch "$STATE/stuck_alerted"

if [ "$working" -eq 0 ] && [ -z "$protected" ]; then
  # Nothing works at all → the engine is wedged, not one number.
  if due restart_container "$COOLDOWN_SECS"; then
    docker restart -t 30 "$LIVE" >/dev/null
    rm -f "$STATE"/starting.*
    alert stuck_restarted "كل أرقام البوابة ($(names "${stuck[@]}")) فضلت STARTING أكتر من 8 دقايق — اتعمل ريستارت للبوابة تلقائيًا."
  elif due stuck_alert "$COOLDOWN_SECS"; then
    alert stuck_no_fix "أرقام البوابة لسه STARTING حتى بعد ريستارت تلقائي — غالبًا محتاجة تحديث WAHA (/opt/waha/do_update.sh)."
  fi
  exit 0
fi
for s in "${stuck[@]}"; do
  n=$(label "$s")
  if due "restart.$s" "$COOLDOWN_SECS"; then
    curl -s -m 25 -o /dev/null -X POST -H "X-Api-Key: $KEY" -H 'Content-Type: application/json' -d '{}' \
      "$WAHA/api/sessions/$s/restart"
    rm -f "$STATE/starting.$s"
    alert stuck_restarted "رقم البوابة $n فضل STARTING أكتر من 8 دقايق — اتعمل له ريستارت تلقائي (من غير QR)."
  elif due "stuck_alert.$s" "$COOLDOWN_SECS"; then
    alert stuck_no_fix "رقم البوابة $n لسه STARTING بعد ريستارت تلقائي — محتاج حد يبص عليه من صفحة «أرقام وبراندات البوابة»."
  fi
done

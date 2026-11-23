#!/bin/bash
# Close WAHA's public port 3000 WITHOUT restarting WAHA — docs/sanad/DECISIONS.md #49.
# Owner-approved window: 2026-11-24 03:00 Africa/Cairo (one-off systemd timer).
#
#   waha-close-port.sh check   read-only preflight, safe at any time
#   waha-close-port.sh run     the change:
#     1. join the running `waha` container to the compose network under the alias `waha`
#        (`docker network connect` is live: every WhatsApp session stays up)
#     2. set the app's WAHA_BASE_URL to http://waha:3000, then a blue/green rollout of the SAME image
#     3. verify from the new slot: WAHA's session list over the internal URL
#     4. waha-fw.sh drops traffic to 3000 arriving on the public interface (IPv4 + IPv6), and a
#        boot unit keeps the rule after a reboot
#     5. do_update.sh: a future WAHA re-creation publishes 3000 on 127.0.0.1 only and rejoins
#        the network
#   Steps 1–3 roll back on any failure: the old .env is restored and the old slot serves again.
#   Host scripts (alert.sh, waha-guard.sh, selfheal.sh) use 127.0.0.1:3000 and are unaffected.
#
# Undo by hand: waha-fw.sh remove; restore .env.bak-waha-close-*; rollout.sh <image>.
set -uo pipefail
MODE=${1:-check}
D=/opt/cveeez-dash
ENV_FILE=$D/.env
NET=cveeez-dash_default
NEW_URL=http://waha:3000
LOG=/var/log/cveeez-waha-close.log
WATCH_LOG=/var/log/cveeez-waha3000-watch.log
TS=$(date -u +%Y%m%dT%H%M%SZ)
[ "$MODE" = run ] && exec >>"$LOG" 2>&1

say() { echo "[$(date -u +%FT%TZ)] $*"; }
KEY=$(tr -d '\r\n' < /opt/waha/selfheal.key 2>/dev/null)
DOMAIN=$(grep -E '^DASH_DOMAIN=' "$ENV_FILE" 2>/dev/null | cut -d= -f2- | tr -d '"')
DOMAIN=${DOMAIN:-dash.cveeez.net}

bell() { # $1 = Arabic message for the admins' bell (same path as waha-guard.sh)
  [ "$MODE" = run ] || return 0
  [ -n "$KEY" ] || return 0
  curl -s -m 20 -o /dev/null -X POST "https://$DOMAIN/api/waha/health" \
    -H "X-Api-Key: $KEY" -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg m "$1" '{event: "info", message: $m}')" || true
}

active_slot() {
  local s c
  for s in a b; do
    c=cveeez-dash-$s
    [ "$(docker inspect -f '{{.State.Running}}' "$c" 2>/dev/null)" = true ] || continue
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$c" 2>/dev/null)" = healthy ] || continue
    docker exec "$c" test -f /tmp/draining 2>/dev/null && continue
    echo "$s"
    return 0
  done
  return 1
}

# probe CONTAINER URL → prints "http=200 sessions=N working=M"; exit 0 only on HTTP 200.
# The API key is read inside the container and never printed.
probe() {
  docker exec "$1" node -e '
    fetch(process.argv[1] + "/api/sessions", {
      headers: { "X-Api-Key": process.env.WAHA_API_KEY || "" },
      signal: AbortSignal.timeout(15000),
    })
      .then(async (r) => {
        const j = await r.json().catch(() => null);
        const n = Array.isArray(j) ? j.length : -1;
        const w = Array.isArray(j) ? j.filter((s) => s.status === "WORKING").length : -1;
        console.log("http=" + r.status + " sessions=" + n + " working=" + w);
        process.exit(r.ok ? 0 : 1);
      })
      .catch((e) => { console.log("error=" + e.message); process.exit(1); });' "$2"
}

on_net() { docker network inspect "$NET" -f '{{range .Containers}}{{.Name}} {{end}}' 2>/dev/null | grep -qw waha; }

preflight() {
  local ok=1 A out rc mem
  [ "$(id -u)" = 0 ] || { say "must run as root"; ok=0; }
  for f in "$D/rollout.sh" "$D/waha-fw.sh" "$ENV_FILE" /opt/waha/do_update.sh; do
    [ -f "$f" ] || { say "missing $f"; ok=0; }
  done
  [ "$(grep -c '^WAHA_BASE_URL=' "$ENV_FILE")" = 1 ] || { say ".env must have exactly one WAHA_BASE_URL line"; ok=0; }
  say "current WAHA_BASE_URL host: $(grep '^WAHA_BASE_URL=' "$ENV_FILE" | sed -E 's#^[^=]+="?(https?://[^/"]+).*#\1#')"
  docker network inspect "$NET" >/dev/null 2>&1 || { say "network $NET missing"; ok=0; }
  [ "$(docker inspect -f '{{.State.Running}}' waha 2>/dev/null)" = true ] || { say "waha is not running"; ok=0; }
  if on_net; then say "waha is already on $NET"; else say "waha is not on $NET yet"; fi
  if A=$(active_slot); then
    say "active slot: $A ($(docker inspect -f '{{.Config.Image}}' "cveeez-dash-$A"))"
    out=$(probe "cveeez-dash-$A" "$(docker exec "cveeez-dash-$A" printenv WAHA_BASE_URL)"); rc=$?
    say "probe over the current URL: $out"
    [ "$rc" = 0 ] || ok=0
  else
    say "no healthy active app slot"; ok=0
  fi
  iptables -nL DOCKER-USER >/dev/null 2>&1 || { say "no DOCKER-USER chain"; ok=0; }
  command -v ip6tables >/dev/null || { say "ip6tables missing"; ok=0; }
  command -v jq >/dev/null || say "warn: jq missing — no admin bell"
  mem=$(awk '/MemAvailable/ {print int($2 / 1024)}' /proc/meminfo)
  say "MemAvailable ${mem} MB"
  [ "$mem" -ge 700 ] || { say "too little memory for a rollout (< 700 MB)"; ok=0; }
  if pgrep -f '/rollout.sh' >/dev/null; then say "a rollout is running right now"; ok=0; fi
  say "firewall now: $(bash "$D/waha-fw.sh" status | tr '\n' ' ')"
  if grep -q -- '-p 3000:3000' /opt/waha/do_update.sh; then say "do_update.sh publishes 0.0.0.0:3000 (will change)"; fi
  if [ -s "$WATCH_LOG" ]; then
    say "external hits on :3000 since the watch started (top sources / requests):"
    awk '{print $2}' "$WATCH_LOG" | sort | uniq -c | sort -rn | head -5
    awk '$3 != "SYN" {print $2, $3, $4}' "$WATCH_LOG" | sort | uniq -c | sort -rn | head -8
  fi
  if [ "$ok" = 1 ]; then say "PREFLIGHT OK"; else say "PREFLIGHT FAILED"; fi
  [ "$ok" = 1 ]
}

run() {
  local A B N IMG PREV out rc got joined=0
  say "=== start: close WAHA port 3000 ==="
  # Hold the selfheal lock: waha-guard / selfheal skip their tick while we work, so nothing
  # restarts WAHA mid-change.
  exec 8>/opt/waha/selfheal.lock
  if ! flock -w 600 8; then
    say "selfheal lock busy for 10 min — abort, nothing changed"
    bell "❌ قفل بورت WAHA اتأجل: سكريبت الحماية كان شغال. مفيش أي تغيير."
    exit 1
  fi
  for _ in $(seq 1 60); do pgrep -f '/rollout.sh' >/dev/null || break; sleep 10; done
  if ! preflight; then
    say "abort: preflight failed, nothing changed"
    bell "❌ قفل بورت WAHA اتلغى: الفحص المبدئي فشل. مفيش أي تغيير، والبورت لسه مفتوح."
    exit 1
  fi
  A=$(active_slot)
  IMG=$(docker inspect -f '{{.Config.Image}}' "cveeez-dash-$A")
  PREV=$(docker image inspect -f '{{.Id}}' cveeezdash:previous 2>/dev/null || true)

  # 1) live network join — no WAHA restart
  if ! on_net; then
    docker network connect --alias waha "$NET" waha || {
      say "network connect failed — nothing changed"
      bell "❌ قفل بورت WAHA اتلغى: مقدرتش أوصّل WAHA بشبكة الداشبورد. مفيش أي تغيير."
      exit 1
    }
    joined=1
    say "waha joined $NET as 'waha'"
  fi
  out=$(probe "cveeez-dash-$A" "$NEW_URL"); rc=$?
  say "probe over $NEW_URL from slot $A: $out"
  if [ "$rc" != 0 ]; then
    [ "$joined" = 1 ] && docker network disconnect "$NET" waha
    say "internal URL unreachable — undone"
    bell "❌ قفل بورت WAHA اتلغى: الداشبورد موصلش لـ WAHA من جوه. اترجع ومفيش أي تغيير."
    exit 1
  fi

  # 2) .env + blue/green rollout of the same image
  cp -p "$ENV_FILE" "$ENV_FILE.bak-waha-close-$TS"
  sed -i -E "s#^WAHA_BASE_URL=.*#WAHA_BASE_URL=\"$NEW_URL\"#" "$ENV_FILE"
  say "WAHA_BASE_URL -> $NEW_URL (backup: .env.bak-waha-close-$TS)"

  restore_prev() { [ -n "$PREV" ] && docker tag "$PREV" cveeezdash:previous; }
  rollback() {
    say "ROLLBACK: $1"
    cp -p "$ENV_FILE.bak-waha-close-$TS" "$ENV_FILE"
    if [ "$(active_slot)" != "$A" ]; then
      bash "$D/rollout.sh" "$IMG" || say "rollback rollout FAILED — fix by hand"
    fi
    restore_prev
    bell "❌ قفل بورت WAHA اترجع تلقائي ($1). كل حاجة رجعت زي ما كانت، والبورت لسه مفتوح."
    exit 1
  }

  bash "$D/rollout.sh" "$IMG" || rollback "rollout failed"
  restore_prev # rollout.sh retags :previous to the image it replaced (the same image here)
  N=$(active_slot) || rollback "no healthy slot after the rollout"
  [ "$N" != "$A" ] || rollback "the rollout did not switch slots"
  got=$(docker exec "cveeez-dash-$N" printenv WAHA_BASE_URL)
  [ "$got" = "$NEW_URL" ] || rollback "the new slot did not pick up the new URL"
  out=$(probe "cveeez-dash-$N" "$NEW_URL"); rc=$?
  say "probe from new slot $N: $out"
  [ "$rc" = 0 ] || rollback "the new slot cannot reach WAHA"

  # 3) firewall + boot unit (nothing above depends on the public port any more)
  bash "$D/waha-fw.sh" apply
  say "firewall: $(bash "$D/waha-fw.sh" status | tr '\n' ' ')"
  cat > /etc/systemd/system/cveeez-waha-fw.service <<'UNIT'
[Unit]
Description=Block public access to WAHA port 3000 (docs/sanad/DECISIONS.md #49)
After=docker.service
Wants=docker.service

[Service]
Type=oneshot
ExecStart=/bin/bash /opt/cveeez-dash/waha-fw.sh apply
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
UNIT
  systemctl daemon-reload && systemctl enable cveeez-waha-fw.service >/dev/null 2>&1 \
    && say "boot unit cveeez-waha-fw.service enabled"

  # 4) future WAHA re-creations: loopback-only publish + rejoin the network
  cp -p /opt/waha/do_update.sh "/opt/waha/do_update.sh.bak-$TS"
  sed -i 's#-p 3000:3000#-p 127.0.0.1:3000:3000#' /opt/waha/do_update.sh
  grep -q 'network connect' /opt/waha/do_update.sh || sed -i \
    '/new container started OK/i docker network connect --alias waha cveeez-dash_default waha || echo "[update] WARN: waha not on cveeez-dash_default — the app reaches it at http://waha:3000"' \
    /opt/waha/do_update.sh
  say "do_update.sh updated (backup do_update.sh.bak-$TS)"

  systemctl stop cveeez-waha3000-watch 2>/dev/null || true
  say "=== DONE: port 3000 closed to the internet; the app talks to WAHA inside the box ==="
  bell "✅ بورت WAHA (3000) اتقفل على الإنترنت. الداشبورد بيكلّم WAHA من جوه السيرفر، ومفيش رقم فصل."
}

case "$MODE" in
  check) preflight ;;
  run) run ;;
  *) echo "usage: $0 check|run" >&2; exit 2 ;;
esac

#!/usr/bin/env bash
# Sanad K4 (DECISIONS #66): WAHA keeps every downloaded media file forever (WHATSAPP_FILES_LIFETIME=0 is shared
# by all numbers). The dashboard copies inbound media off WAHA within minutes: the inline download, then the
# media-retry cron (5 tries, 10 min apart), and Sanad's private-media worker. So the host copy is only a cache.
#
# For the Sanad number(s) only, delete cached media files older than 24 hours. 24 h, not 1 h: a backlog (a
# history import is queued 25 files per 10 min) can keep a file pending for over an hour, and deleting it would
# lose it for good. WAHA is never restarted, other numbers are never touched, and only regular files directly in
# the session's media folder are deleted (no recursion into anything else).
#
# Installed by the deploy workflow; scheduled in cveeez-dash.cron. Log: /var/log/cveeez-waha-media-prune.log.
set -euo pipefail
MEDIA_ROOT=/opt/waha/media
SESSIONS=(gw_cveeez_9b887060)
MAX_AGE_MIN=1440
log() { echo "$(date -u +%FT%TZ) $*" >> /var/log/cveeez-waha-media-prune.log; }
for s in "${SESSIONS[@]}"; do
  [[ "$s" =~ ^gw_[a-z0-9]+_[a-f0-9]{8}$ ]] || { log "skip invalid session name"; continue; }
  dir="$MEDIA_ROOT/$s"
  [ -d "$dir" ] || continue
  # A file WAHA removes between the listing and the unlink makes find exit 1; that is not an error here.
  n=$( { find "$dir" -maxdepth 1 -type f -mmin +"$MAX_AGE_MIN" -print -delete 2>/dev/null || true; } | wc -l)
  if [ "$n" -gt 0 ]; then log "$s: deleted $n cached media files older than ${MAX_AGE_MIN} min"; fi
done
exit 0

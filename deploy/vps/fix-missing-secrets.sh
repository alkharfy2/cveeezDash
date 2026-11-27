#!/bin/bash
# Fills the env values that `vercel env pull` cannot read back.
#
# Vercel marks some variables "Sensitive": the dashboard shows them, the CLI
# returns "" — so bootstrap-secrets.ps1 shipped them EMPTY to the VPS
# (found 2026-09-16 when the MCP authorize page rejected every token).
# Nothing here can be recovered from Vercel; for four of the five the
# dashboard is the only party, so fresh random values are simply the new
# truth. The fifth (BRIDGE_SHARED_SECRET) is shared with the cveeez.net site
# and must be pasted there too (Vercel project `cveeez`, then redeploy).
#
#   Get-Content deploy\vps\fix-missing-secrets.sh -Raw | ssh -i ~/.ssh/mazboot_waha root@169.58.4.4 'bash -s'
#
# Afterwards the values are in /root/cveeez-dash-generated-secrets.txt
# (root-only) — copy them into your password manager, then delete the file.

set -euo pipefail
cd /opt/cveeez-dash

gen() { openssl rand -hex 32; }
set_var() { sed -i "/^$1=/d" .env; printf '%s="%s"\n' "$1" "$2" >> .env; }

A=$(gen); V=$(gen); C=$(gen); B=$(gen)
set_var MCP_ADMIN_TOKEN "$A"
set_var MCP_VIEWER_TOKEN "$V"
set_var ACADEMY_TOKEN_SECRET "$C"
set_var BRIDGE_SHARED_SECRET "$B"
set_var CVEEEZ_SITE_URL "https://cveeez.net"
chmod 600 .env

docker compose config --quiet && echo "compose parse OK"
bash /opt/cveeez-dash/rollout.sh cveeezdash:latest   # new container = new env, no downtime
echo "empty vars left in .env: $(grep -cE '^[A-Za-z_][A-Za-z0-9_]*=(\"\")?\s*$' .env || true)"

umask 077
touch /root/cveeez-dash-generated-secrets.txt
chmod 600 /root/cveeez-dash-generated-secrets.txt
{
  echo "# generated $(date -u +%F) on the VPS — keep in your password manager"
  echo "MCP_ADMIN_TOKEN=$A"
  echo "MCP_VIEWER_TOKEN=$V"
  echo "ACADEMY_TOKEN_SECRET=$C"
  echo "BRIDGE_SHARED_SECRET=$B   # ALSO set this on the cveeez.net site (Vercel project cveeez) + redeploy"
  echo "CVEEEZ_SITE_URL=https://cveeez.net"
} > /root/cveeez-dash-generated-secrets.txt
echo "saved: /root/cveeez-dash-generated-secrets.txt"
printf 'MCP_ADMIN_TOKEN (%s chars)\n' "${#A}"
printf 'MCP_VIEWER_TOKEN (%s chars)\n' "${#V}"
printf 'ACADEMY_TOKEN_SECRET (%s chars)\n' "${#C}"
printf 'BRIDGE_SHARED_SECRET (%s chars)\n' "${#B}"
echo "Copy securely into your password manager and required destinations, then delete /root/cveeez-dash-generated-secrets.txt."

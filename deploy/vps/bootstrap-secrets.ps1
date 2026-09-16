<#
.SYNOPSIS
  One-time bootstrap of everything secret the VPS deploy needs. Run from the repo root.

  1. GitHub Actions secrets: VPS_SSH_KEY (deploy key) + every NEXT_PUBLIC_* build arg.
  2. /opt/cveeez-dash/.env on the VPS: the production env minus Vercel-only vars,
     plus DASH_DOMAIN. This file is the runtime env of the container.

  Reads values from .env.production.local (a `vercel env pull --environment=production`).
  Nothing is printed except variable names and lengths.

.EXAMPLE
  .\deploy\vps\bootstrap-secrets.ps1 -DeployKey C:\path\to\cveeez_deploy
#>
param(
  [Parameter(Mandatory)] [string] $DeployKey,          # private key authorized on the VPS for GitHub Actions
  [string] $AdminKey = "$env:USERPROFILE\.ssh\mazboot_waha",   # key used to scp the .env up
  [string] $EnvSource = '.env.production.local',
  [string] $Repo = 'alkharfy2/cveeezDash',
  [string] $VpsHost = '169.58.4.4',
  [string] $Domain = 'dash.cveeez.net'
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $EnvSource)) { throw "missing $EnvSource — run: vercel env pull $EnvSource --environment=production" }
if (-not (Test-Path $DeployKey)) { throw "missing deploy key $DeployKey" }

# Values pasted into Vercel with a trailing newline come back from `vercel env pull`
# as `...\r\n"` (escaped). 20 production vars had it (Sep-2026). Left alone, a
# build-time one like NEXT_PUBLIC_R2_PUBLIC_URL is baked with a literal "\r\n"
# (every media URL 404s) and runtime ones reach the container as real CRLF
# (API keys rejected, `=== 'true'` flags silently false). Strip it here — the
# private key is the one value whose "\n"s are real content, and its trailing
# one is harmless either way.
function Clean-Trailing([string] $name, [string] $v) {
  if ($name -eq 'FIREBASE_PRIVATE_KEY') { return $v }
  return ($v -replace '((\\r|\\n)+|\s+)+$', '')
}
# Vercel "Sensitive" variables come back EMPTY from `vercel env pull`. Shipping
# "" to the VPS silently breaks whatever reads them (2026-09-16: MCP authorize,
# academy sessions, the cveeez.net bridge). Name them loudly; set them by hand
# (deploy/vps/fix-missing-secrets.sh generates fresh ones where that is safe).
$empty = Get-Content $EnvSource | Where-Object { $_ -match '^([A-Za-z_][A-Za-z0-9_]*)=("")?\s*$' -and $_ -notmatch '^VERCEL' } | ForEach-Object { ($_ -split '=')[0] }
if ($empty) { Write-Warning ("EMPTY in the Vercel pull (Sensitive?) — will land EMPTY on the VPS: " + ($empty -join ', ')) }

$lines = Get-Content $EnvSource | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' } | ForEach-Object {
  $n = ($_ -split '=', 2)[0]; $v = ($_ -split '=', 2)[1]
  $quoted = $v.Length -ge 2 -and $v.StartsWith('"') -and $v.EndsWith('"')
  if ($quoted) { $v = $v.Substring(1, $v.Length - 2) }
  $v = Clean-Trailing $n $v
  if ($quoted) { "$n=`"$v`"" } else { "$n=$v" }
}
function Get-Val([string] $name) {
  $l = $lines | Where-Object { $_ -like "$name=*" } | Select-Object -First 1
  if (-not $l) { return $null }
  $v = $l.Substring($name.Length + 1)
  if ($v.Length -ge 2 -and $v.StartsWith('"') -and $v.EndsWith('"')) { $v = $v.Substring(1, $v.Length - 2) }
  return $v
}

# ---- 1. GitHub secrets -------------------------------------------------------
Write-Host "== GitHub secrets on $Repo"
gh secret set VPS_HOST    --repo $Repo --body $VpsHost
# --body, never a pipe: PowerShell appends "\n" to piped text and gh keeps it.
gh secret set VPS_SSH_KEY --repo $Repo --body (Get-Content -Raw $DeployKey)
Write-Host "  VPS_HOST, VPS_SSH_KEY"

$public = $lines | ForEach-Object { ($_ -split '=', 2)[0] } | Where-Object { $_ -like 'NEXT_PUBLIC_*' } | Sort-Object -Unique
foreach ($n in $public) {
  $v = Get-Val $n
  if ([string]::IsNullOrEmpty($v)) { Write-Host "  skip $n (empty)"; continue }
  gh secret set $n --repo $Repo --body $v
  Write-Host ("  {0} ({1} chars)" -f $n, $v.Length)
}
# Build-time public URL of the new host (a repo *variable*, not a secret).
gh variable set NEXT_PUBLIC_APP_URL --repo $Repo --body "https://$Domain"

# ---- 2. Runtime .env on the VPS ---------------------------------------------
Write-Host "== /opt/cveeez-dash/.env on $VpsHost"
$runtime = $lines | Where-Object {
  $name = ($_ -split '=', 2)[0]
  # VERCEL=1 would make launch-browser.ts take the Lambda-Chromium branch; the
  # TURBO_/NX_ ones are Vercel build-cache knobs with no meaning here.
  # NEXT_PUBLIC_* are inlined at build time (they went to GitHub above) and the
  # JSON-valued NEXT_PUBLIC_FIREBASE_CONFIG breaks compose's env_file parser.
  $name -notmatch '^(VERCEL|TURBO_|NX_|NEXT_PUBLIC_)'
}
$runtime += "DASH_DOMAIN=$Domain"
# Each host points WAHA at ITSELF. Which dashboard you press «تحديث الويب هوك» in
# decides where the gateway delivers — so re-running this script after cutover
# can never silently point WAHA back at Vercel.
$runtime = $runtime | Where-Object { $_ -notmatch '^WAHA_HOOK_URL=' }
$runtime += "WAHA_HOOK_URL=https://$Domain/api/waha/webhook"

$tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("cveeez-env-" + [guid]::NewGuid().ToString('N'))
try {
  [System.IO.File]::WriteAllText($tmp, (($runtime -join "`n") + "`n"))   # LF, no BOM
  scp -q -i $AdminKey $tmp "root@${VpsHost}:/opt/cveeez-dash/.env"
  ssh -i $AdminKey "root@$VpsHost" "chmod 600 /opt/cveeez-dash/.env && wc -l /opt/cveeez-dash/.env"
} finally {
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}

Write-Host "== done. Trigger the first deploy with:  gh workflow run deploy-vps.yml --repo $Repo"

<#
  Replaces the placeholder YOUR-GITHUB-USER with your GitHub user (or organisation) name in every tracked text file
  (README, site, manifests, the updater endpoint in tauri.conf.json, the links in the app, FUNDING.yml, …).
      pwsh scripts/set-owner.ps1 -Owner your-github-name [-From previous-name]
  Run it once, before the first commit you publish. It lists what it changed.
#>
param([Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$')][string]$Owner, [string]$From = "YOUR-GITHUB-USER")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
$token = $From   # the placeholder, or the previous owner when the account was renamed (-From old-name)
$changed = 0
foreach ($f in git ls-files) {
  if ($f -like "scripts/set-owner.ps1" -or $f -match '\.(png|ico|icns|gif|woff2?|exe|zip|svg)$' -or $f -like "package-lock.json" -or $f -like "src-tauri/Cargo.lock") { continue }
  if (-not (Test-Path $f -PathType Leaf)) { continue }
  $bytes = [System.IO.File]::ReadAllBytes((Resolve-Path $f))
  $text = [System.Text.Encoding]::UTF8.GetString($bytes)
  if (-not $text.Contains($token)) { continue }
  $bom = $bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF
  $new = $text.Replace($token, $Owner)
  [System.IO.File]::WriteAllText((Resolve-Path $f), $new, (New-Object System.Text.UTF8Encoding($bom)))
  "  $f"
  $changed++
}
"$changed file(s) updated. Check with: git diff --stat"
$left = git grep -l $token -- . ":!scripts/set-owner.ps1"
if ($left) { "Still mentions ${token}:"; $left }

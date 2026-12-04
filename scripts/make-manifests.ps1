<#
  Fills in the winget manifests and the Scoop manifest for one release from its SHA256SUMS.txt.
    pwsh scripts/make-manifests.ps1 -Version 1.4.0 -Owner your-github-name
  It downloads https://github.com/<owner>/muxbird/releases/download/v<version>/SHA256SUMS.txt, or use
  -ChecksumFile release-out/SHA256SUMS.txt for a local one. Output:
    packaging/winget/manifests/m/Muxbird/Muxbird/<version>/   (the 3 winget files, ready to copy into a fork of
                                                               microsoft/winget-pkgs; validated if winget is installed)
    bucket/muxbird.json                                        (the Scoop manifest: commit it to your repo)
#>
param(
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][string]$Owner,
  [string]$ChecksumFile
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
function Write-Utf8 { param($Path, $Text) [System.IO.File]::WriteAllText((Join-Path (Get-Location) $Path), $Text, (New-Object System.Text.UTF8Encoding($false))) }

if ($ChecksumFile) { $sums = Get-Content $ChecksumFile }
else { $sums = (Invoke-WebRequest "https://github.com/$Owner/muxbird/releases/download/v$Version/SHA256SUMS.txt" -UseBasicParsing).Content -split "\r?\n" }
function Sha($name) {
  $line = $sums | Where-Object { $_ -match "\s$([regex]::Escape($name))\s*$" } | Select-Object -First 1
  if (-not $line) { throw "No checksum for $name in SHA256SUMS.txt" }
  ($line -split "\s+")[0].ToUpper()
}
$setupSha = Sha "Muxbird_${Version}_x64-setup.exe"
$zipSha = Sha "Muxbird_${Version}_x64-portable.zip"
function Fill($text, $sha) { $text.Replace("{{VERSION}}", $Version).Replace("{{OWNER}}", $Owner).Replace("{{SHA256}}", $sha).Replace("{{DATE}}", (Get-Date -Format "yyyy-MM-dd")) }

$out = "packaging/winget/manifests/m/Muxbird/Muxbird/$Version"
New-Item -ItemType Directory -Force $out | Out-Null
foreach ($f in "Muxbird.Muxbird.yaml", "Muxbird.Muxbird.installer.yaml", "Muxbird.Muxbird.locale.en-US.yaml") {
  Write-Utf8 (Join-Path $out $f) (Fill (Get-Content "packaging/winget/$f" -Raw) $setupSha)
}
New-Item -ItemType Directory -Force bucket | Out-Null
Write-Utf8 "bucket/muxbird.json" (Fill (Get-Content packaging/scoop-template.json -Raw) $zipSha)
"winget manifests: $out"
"scoop manifest:   bucket/muxbird.json"
if (Get-Command winget -ErrorAction SilentlyContinue) { winget validate --manifest $out }
else { "(winget isn't installed here: validation skipped)" }

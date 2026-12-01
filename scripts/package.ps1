<#
  Builds the release files for the version in src-tauri/tauri.conf.json. CI (release.yml) runs exactly this, and so
  can you:   pwsh scripts/package.ps1            (needs Node, Rust, and the update signing key in the environment)

  Environment:
    TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)  the update signing key (the key text, or a path to it). Required: the updater
                                          signature in latest.json is made with it.
    GITHUB_REPOSITORY                     "owner/muxbird" (CI sets it). Else -Repo. Used in the download links.
    GITHUB_REF_NAME                       a tag like v1.4.0: must match the version (CI sets it).
    -SkipBuild                            package what is already in src-tauri/target/release (for re-runs).

  Output (folder `release-out/`, git-ignored):
    Muxbird_<v>_x64-setup.exe  + .sig      the NSIS installer and its update signature
    Muxbird_<v>_x64-portable.zip           muxbird.exe, mb.exe, portable.txt, README-portable.txt, LICENSE
    Muxbird-setup.exe / Muxbird-portable.zip   the same two files under fixed names (stable "latest" download links)
    SHA256SUMS.txt                         checksums of all of the above
    latest.json                            what the in-app updater reads
    RELEASE_NOTES.md                       the CHANGELOG section of this version
  If you sign the installer with Authenticode (SignPath, see docs/signing.md) do it BEFORE this script's signing step:
  run with -SkipBuild after replacing the installer in src-tauri/target/release/bundle/nsis/.
#>
param([string]$Repo = $env:GITHUB_REPOSITORY, [switch]$SkipBuild, [string]$Out = "release-out")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)
if (-not $Repo) { $Repo = "007shreehari/muxbird" }
# UTF-8 without a BOM (Windows PowerShell 5.1's -Encoding utf8 adds one, which JSON parsers can reject)
function Write-Utf8 { param($Path, $Text) [System.IO.File]::WriteAllText((Join-Path (Get-Location) $Path), $Text, (New-Object System.Text.UTF8Encoding($false))) }

$conf = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
$v = $conf.version
if ($env:GITHUB_REF_NAME -and $env:GITHUB_REF_NAME -match '^v' -and $env:GITHUB_REF_NAME -ne "v$v") {
  throw "The tag $($env:GITHUB_REF_NAME) doesn't match the version in tauri.conf.json ($v). Bump the version (package.json, tauri.conf.json, Cargo.toml) before tagging."
}
foreach ($f in "package.json", "src-tauri/Cargo.toml") {
  if (-not (Select-String -Path $f -Pattern "version\W+$([regex]::Escape($v))\b" -Quiet)) { throw "$f doesn't say version $v" }
}

# the CHANGELOG section for this version = the release notes
$log = Get-Content CHANGELOG.md -Raw
$m = [regex]::Match($log, "(?ms)^## \[$([regex]::Escape($v))\][^\r\n]*\r?\n(.*?)(?=^## \[|\z)")
if (-not $m.Success) { throw "CHANGELOG.md has no section '## [$v]'" }
$notes = $m.Groups[1].Value.Trim()

if (-not $SkipBuild) {
  if (-not $env:TAURI_SIGNING_PRIVATE_KEY) { throw "TAURI_SIGNING_PRIVATE_KEY isn't set (the update signing key)" }
  npm run tauri build
  if ($LASTEXITCODE) { throw "tauri build failed" }
}
$bundle = "src-tauri/target/release/bundle/nsis"
$setup = Get-ChildItem $bundle -Filter "Muxbird_${v}_x64-setup.exe" | Select-Object -First 1
if (-not $setup) { throw "No Muxbird_${v}_x64-setup.exe in $bundle" }
foreach ($e in "muxbird.exe", "mb.exe") { if (-not (Test-Path "src-tauri/target/release/$e")) { throw "src-tauri/target/release/$e is missing" } }

if (Test-Path $Out) { Remove-Item $Out -Recurse -Force }
New-Item -ItemType Directory $Out | Out-Null
$setupOut = Join-Path $Out $setup.Name
Copy-Item $setup.FullName $setupOut

# the updater signature: always made here, on the final installer bytes (also after an Authenticode signature)
if (-not $env:TAURI_SIGNING_PRIVATE_KEY) { throw "TAURI_SIGNING_PRIVATE_KEY isn't set" }
Remove-Item "$setupOut.sig" -ErrorAction SilentlyContinue
# (CI gives the key's text; a local run may give a path to the key file: then `-f` is needed)
if (Test-Path -LiteralPath $env:TAURI_SIGNING_PRIVATE_KEY -PathType Leaf) {
  $keyFile = $env:TAURI_SIGNING_PRIVATE_KEY
  Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY # -f and the variable can't be used together
  try { npx tauri signer sign -f $keyFile $setupOut } finally { $env:TAURI_SIGNING_PRIVATE_KEY = $keyFile }
}
else { npx tauri signer sign $setupOut }
if ($LASTEXITCODE -or -not (Test-Path "$setupOut.sig")) { throw "signing the installer for the updater failed" }

# portable ZIP: the marker file makes the app keep its data in .\data
$stage = Join-Path $Out "portable-stage"
New-Item -ItemType Directory $stage | Out-Null
Copy-Item src-tauri/target/release/muxbird.exe, src-tauri/target/release/mb.exe $stage
Copy-Item LICENSE $stage
Set-Content (Join-Path $stage "portable.txt") "This file makes Muxbird portable: settings, session, browser profile and logs are kept in the data folder next to muxbird.exe, and nothing is written to AppData. Delete this file to use the normal locations again."
Set-Content (Join-Path $stage "README-portable.txt") @"
Muxbird $v (portable)

Run muxbird.exe. Everything Muxbird saves (settings, session, browser profile, logs) goes to the "data" folder
next to it; nothing is written to AppData, so the whole folder can live on a USB stick.

mb.exe (the command-line tool) works from this folder too: run it from a Muxbird terminal (they have it on PATH),
or call it by its full path. The "Check for updates" command only tells you when a new ZIP exists.
To go back to the normal install locations, delete portable.txt.
Muxbird is free and open source (MIT). https://github.com/$Repo
"@
$zip = Join-Path $Out "Muxbird_${v}_x64-portable.zip"
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zip
Remove-Item $stage -Recurse -Force

# fixed names for the "latest release" download buttons
Copy-Item $setupOut (Join-Path $Out "Muxbird-setup.exe")
Copy-Item $zip (Join-Path $Out "Muxbird-portable.zip")

# latest.json for the in-app updater
$sig = (Get-Content "$setupOut.sig" -Raw).Trim()
$json = [ordered]@{
  version   = $v
  notes     = $notes
  pub_date  = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  platforms = [ordered]@{ "windows-x86_64" = [ordered]@{ signature = $sig; url = "https://github.com/$Repo/releases/download/v$v/$($setup.Name)" } }
}
Write-Utf8 (Join-Path $Out "latest.json") ($json | ConvertTo-Json -Depth 5)
Write-Utf8 (Join-Path $Out "RELEASE_NOTES.md") $notes

# checksums of everything users download
$sums = Get-ChildItem $Out -File | Where-Object { $_.Name -notin "latest.json", "RELEASE_NOTES.md", "SHA256SUMS.txt" -and $_.Extension -ne ".sig" } |
  ForEach-Object { "{0}  {1}" -f (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLower(), $_.Name }
Set-Content (Join-Path $Out "SHA256SUMS.txt") $sums -Encoding ascii
"Built $v into $Out/:"
Get-ChildItem $Out | ForEach-Object { "  {0,-42} {1,10:N0} bytes" -f $_.Name, $_.Length }

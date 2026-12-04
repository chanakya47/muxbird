<#
  The last check before anything is pushed: looks for YOUR personal data in what would become public.
      pwsh scripts/privacy-check.ps1 [-Branch main] [-Owner <github-name>] [-Exe file1,file2]
  Search terms are built on this PC (nothing personal is stored in this file):
    - your git email (the full address, the part before the @, and that part without digits),
    - your git name (each word of 4+ letters) and your Windows user name,
    - your home folder and the folder your projects live in (e.g. C:\Users\you, D:\Projects).
  -Owner is the GitHub name that is MEANT to be public: it is allowed inside repository links
  (github.com/<owner>/, <owner>.github.io, sponsors/<owner>, a "<owner>/repo" string, a shields.io badge, the
  FUNDING.yml "github:" line) and nowhere else.
  It checks, for the given branch (default HEAD):
    1. every tracked file at the tip,
    2. the whole history: every added or removed line of every commit, and every commit message,
    3. every commit's author and committer email: only GitHub no-reply addresses are accepted,
    4. that CLAUDE.md, BUILD_LOG.md, PICS/ and local tooling are NOT tracked (private notes stay private),
    5. with -Exe: built programs must not contain a user-profile path other than a CI one (C:\Users\runner) or a
       generic one, nor any search term. (Public binaries must be built by GitHub Actions, never on your PC.)
  Exit code 0 = clean, 1 = something found (listed). Read-only.
#>
param([string]$Branch = "HEAD", [string]$Owner = "", [string[]]$Exe = @())
$ErrorActionPreference = "Stop"
$Exe = @($Exe | ForEach-Object { $_ -split ',' } | Where-Object { $_ })   # `powershell -File` passes "a,b" as one string
Set-Location (Split-Path $PSScriptRoot -Parent)

$terms = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
function AddTerm($t) { if ($t -and $t.Length -ge 4) { [void]$terms.Add($t) } }
$email = git config user.email
if ($email) { AddTerm $email; if ($email -match '^(.+)@') { AddTerm $Matches[1]; AddTerm ($Matches[1] -replace '\d', '') } }
foreach ($w in ((git config user.name) -split '[^A-Za-z0-9]+')) { AddTerm $w }
$ci = [bool]$env:GITHUB_ACTIONS   # on a build server the machine's user is not a person
if (-not $ci) { AddTerm ($env:USERNAME -replace '\d', ''); AddTerm $env:USERNAME }
if ($env:USERPROFILE -and -not $ci) { AddTerm $env:USERPROFILE; AddTerm ($env:USERPROFILE -replace '\\', '/') }
# the folder the projects live in, e.g. D:/Work (this repo's grandparent, or the one above .claude\worktrees)
$top = (git rev-parse --show-toplevel) -replace '/', '\'
$projects = if ($top -match '^(.*?)\\[^\\]+\\\.claude\\worktrees\\') { $Matches[1] } else { Split-Path (Split-Path $top -Parent) -Parent }
if ($projects -and $projects.Length -gt 3 -and -not $ci) { AddTerm $projects; AddTerm ($projects -replace '\\', '/') }
"Searching $Branch for $($terms.Count) personal term(s) (not shown here)"

$bad = 0
function Report($what, $where) { $script:bad++; "  FOUND  $what  ->  $where" }

# the owner is allowed only as part of a repository link
$allow = if ($Owner) {
  $pat = '(github\.com/|sponsors/|raw\.githubusercontent\.com/|api\.github\.com/repos/|ghcr\.io/|img\.shields\.io/github/[\w/-]+?/)OWNER(/|\b)|OWNER\.github\.io|[\w+.-]*@users\.noreply\.github\.com|^\W*github:\s*OWNER\s*$|"OWNER/[\w.-]+"'
  $pat.Replace('OWNER', [regex]::Escape($Owner))
} else { $null }
function Strip($line) { if ($allow) { [regex]::Replace($line, $allow, '', 'IgnoreCase') } else { $line } }
function HasTerm($line) { $s = Strip $line; foreach ($t in $terms) { if ($s.IndexOf($t, [StringComparison]::OrdinalIgnoreCase) -ge 0) { return $true } }; $false }
$ownerLeft = { param($line) $Owner -and (Strip $line).IndexOf($Owner, [StringComparison]::OrdinalIgnoreCase) -ge 0 }

# 4. private files must not be tracked
$tracked = @(git ls-tree -r --name-only $Branch)
foreach ($p in "CLAUDE.md", "BUILD_LOG.md", "PICS/", "dev/", ".claude/", "graphify-out/", "release-out/", "node_modules/", "src-tauri/target/") {
  if ($tracked | Where-Object { $_ -eq $p.TrimEnd('/') -or $_.StartsWith($p) }) { Report "a private path is tracked" $p }
}

# 3. authors and committers
foreach ($line in (git log $Branch --format="%ae|%ce" | Sort-Object -Unique)) {
  foreach ($e in $line -split '\|') {
    if ($e -notmatch '@users\.noreply\.github\.com$') { Report "an author/committer email that is not a GitHub no-reply address" $e }
  }
}

# 1. contents at the tip (text files; the owner only inside repository links)
$seen = @{}
foreach ($t in $terms) {
  foreach ($h in (git grep -I -n -i -F -e $t $Branch -- . 2>$null)) {
    $file = ($h -split ':', 4); $name = $file[1]; $text = if ($file.Count -gt 3) { $file[3] } else { $h }
    if ((HasTerm $text) -and -not $seen["$name"]) { $seen["$name"] = 1; Report "file content at the tip" $name }
  }
}
if ($Owner) {
  foreach ($h in (git grep -I -n -i -F -e $Owner $Branch -- . 2>$null)) {
    $f = ($h -split ':', 4)
    if ((& $ownerLeft $f[3]) -and -not $seen["o$($f[1])"]) { $seen["o$($f[1])"] = 1; Report "the owner name outside a repository link" "$($f[1]):$($f[2])" }
  }
}
# 2. history: every added/removed line and every message
$commit = ""; $histBad = @{}
foreach ($line in (git log $Branch -p --format="@@@%h %an %ae %s%n%b" 2>$null)) {
  if ($line.StartsWith("@@@")) { $commit = $line.Substring(3, 7) }
  if (($line -match '^[+-][^+-]' -or $line.StartsWith("@@@") -or $line -notmatch '^(diff|index|---|\+\+\+|@@ )') -and (HasTerm $line) -and -not $histBad[$commit]) { $histBad[$commit] = 1 }
}
foreach ($c in $histBad.Keys) { Report "a personal term in a commit's changes or message" $c }

# 5. built programs
$userNames = @('runner', 'runneradmin', 'Public', 'Default', 'User', 'Alex', 'you', 'name', 'username', '<user>', 'USERNAME')
foreach ($f in $Exe) {
  if (-not (Test-Path $f)) { Report "file to scan is missing" $f; continue }
  $bytes = [IO.File]::ReadAllBytes((Resolve-Path $f))
  $views = @{ ascii = [Text.Encoding]::GetEncoding(28591).GetString($bytes); utf16 = [Text.Encoding]::Unicode.GetString($bytes) }
  foreach ($k in $views.Keys) {
    $s = $views[$k]
    foreach ($t in $terms) {
      $p = 0; $hit = $false
      while (-not $hit -and ($p = $s.IndexOf($t, $p, [StringComparison]::OrdinalIgnoreCase)) -ge 0) {
        $from = [Math]::Max(0, $p - 80)   # the owner is fine inside a repository link: judge each hit with its surroundings
        $window = $s.Substring($from, [Math]::Min(160 + $t.Length, $s.Length - $from))
        if ($window.IndexOf($t, [StringComparison]::OrdinalIgnoreCase) -ge 0 -and (Strip $window).IndexOf($t, [StringComparison]::OrdinalIgnoreCase) -ge 0) { $hit = $true }
        $p += $t.Length
      }
      if ($hit) { Report "a personal term inside the program ($k)" (Split-Path $f -Leaf) }
    }
    foreach ($m in [regex]::Matches($s, '[A-Za-z]:\\Users\\([^\\\x00-\x1f"''<>|*?]{1,40})\\')) {
      if ($userNames -notcontains $m.Groups[1].Value) { Report "a user-profile path inside the program ($k): user '$($m.Groups[1].Value)'" (Split-Path $f -Leaf) }
    }
  }
}
if ($bad) { "`n$bad problem(s). Do NOT push this branch as it is."; exit 1 }
"Clean: no personal data found in $Branch (files, history, authors, messages$(if ($Exe.Count) { ', programs' }))."

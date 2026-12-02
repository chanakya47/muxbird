if ($global:__muxbirdLoaded) { return }; $global:__muxbirdLoaded = $true
$global:__muxbirdOrigPrompt = $function:prompt
function global:prompt {
  $loc = $executionContext.SessionState.Path.CurrentLocation
  if ($loc.Provider.Name -eq 'FileSystem') {
    $uri = ([System.Uri]$loc.ProviderPath).AbsoluteUri
    [Console]::Write("$([char]27)]7;$uri$([char]27)\")
  }
  & $global:__muxbirdOrigPrompt
}

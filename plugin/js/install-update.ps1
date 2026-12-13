param([Parameter(Mandatory=$true)][string]$Archive, [Parameter(Mandatory=$true)][string]$ExpectedHash, [string]$ExpectedVersion)
$ErrorActionPreference = 'Stop'
$extensions = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
$destination = Join-Path $extensions 'openTracker'
$storage = Join-Path $env:APPDATA 'Adobe\CEP\openTracker-updates'
$staging = Join-Path $storage ('stage-' + [guid]::NewGuid().ToString('N'))
$backup = Join-Path $storage ('backup-' + [guid]::NewGuid().ToString('N'))
try {
  if ($ExpectedHash -notmatch '^[a-fA-F0-9]{64}$') { throw 'Invalid hash' }
  if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $ExpectedHash) { throw 'Hash mismatch' }
  if (-not (Test-Path -LiteralPath $destination)) { throw 'Installation not found' }
  if ((Get-Item -LiteralPath $destination -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Linked installation is not supported' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
  try {
    foreach ($entry in $zip.Entries) {
      $target = [IO.Path]::GetFullPath((Join-Path $staging $entry.FullName))
      if (-not $target.StartsWith($staging + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe archive path' }
    }
  } finally { $zip.Dispose() }
  [IO.Compression.ZipFile]::ExtractToDirectory($Archive, $staging)
  if (-not (Test-Path -LiteralPath (Join-Path $staging 'CSXS\manifest.xml'))) { throw 'Invalid package' }
  if ($ExpectedVersion) {
    $manifest = [xml](Get-Content -Raw -LiteralPath (Join-Path $staging 'CSXS\manifest.xml'))
    if ($manifest.ExtensionManifest.ExtensionBundleId -ne 'com.opentracker.ppro' -or
        $manifest.ExtensionManifest.ExtensionBundleVersion -ne $ExpectedVersion) { throw 'Wrong extension or release version' }
    foreach ($file in 'index.html','js\panel.js','bin\win\node.exe','bin\win\ffmpeg.exe') {
      if (!(Test-Path -LiteralPath (Join-Path $staging $file) -PathType Leaf)) { throw "Missing $file" }
    }
    $installed = [xml](Get-Content -Raw -LiteralPath (Join-Path $destination 'CSXS\manifest.xml'))
    if ([version]$installed.ExtensionManifest.ExtensionBundleVersion -ge [version]$ExpectedVersion) { throw 'Already installed or newer' }
  }
  # Swap on the same volume before acknowledging success to the panel.
  [IO.Directory]::Move($destination, $backup)
  try { [IO.Directory]::Move($staging, $destination) }
  catch { [IO.Directory]::Move($backup, $destination); throw }
  Write-Output "Backup saved in $backup"
} catch {
  $log = Join-Path $env:TEMP 'openTracker-update-error.log'
  $_.Exception.Message | Out-File -LiteralPath $log -Encoding utf8
  throw
}

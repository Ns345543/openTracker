param([Parameter(Mandatory=$true)][string]$Archive, [Parameter(Mandatory=$true)][string]$ExpectedHash)
$ErrorActionPreference = 'Stop'
$extensions = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
$destination = Join-Path $extensions 'openTracker'
$staging = Join-Path $extensions ('openTracker-update-' + [guid]::NewGuid().ToString('N'))
$backup = Join-Path $extensions ('openTracker-backup-' + [guid]::NewGuid().ToString('N'))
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
  while (Get-Process -Name 'Adobe Premiere Pro' -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 3 }
  Move-Item -LiteralPath $destination -Destination $backup
  try { Move-Item -LiteralPath $staging -Destination $destination }
  catch { Move-Item -LiteralPath $backup -Destination $destination; throw }
} catch {
  $log = Join-Path $env:TEMP 'openTracker-update-error.log'
  $_.Exception.Message | Out-File -LiteralPath $log -Encoding utf8
}

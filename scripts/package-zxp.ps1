param(
  [switch]$BundleBinaries,
  [string]$OutFile = (Join-Path $PSScriptRoot '..\dist\openTracker-win.zxp')
)

$ErrorActionPreference = 'Stop'
$pluginRoot = Resolve-Path (Join-Path $PSScriptRoot '..\plugin')
$outDir = Split-Path -Parent $OutFile
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

if ($BundleBinaries) {
  $binWin = Join-Path $pluginRoot 'bin\win'
  New-Item -ItemType Directory -Force -Path $binWin | Out-Null

  $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
  $ffmpegCmd = Get-Command ffmpeg -ErrorAction SilentlyContinue
  if ($nodeCmd) { Copy-Item $nodeCmd.Source (Join-Path $binWin 'node.exe') -Force }
  if ($ffmpegCmd) {
    $ffSrc = (Get-Item $ffmpegCmd.Source).Target
    if (-not $ffSrc) { $ffSrc = $ffmpegCmd.Source }
    Copy-Item $ffSrc (Join-Path $binWin 'ffmpeg.exe') -Force
  }
  Write-Host "Bundled Windows runtimes into $binWin"
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$root = $pluginRoot.Path.TrimEnd('\')
$output = [IO.Path]::GetFullPath($OutFile)
if (Test-Path -LiteralPath $output) { throw "Output already exists: $output. Choose a new filename." }
$archive = [IO.Compression.ZipFile]::Open($output, [IO.Compression.ZipArchiveMode]::Create)
try {
  $mime = Join-Path $root 'mimetype'
  if (Test-Path -LiteralPath $mime) {
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $mime, 'mimetype', [IO.Compression.CompressionLevel]::NoCompression) | Out-Null
  }
  Get-ChildItem -LiteralPath $root -Recurse -File | Sort-Object FullName | ForEach-Object {
    $relative = $_.FullName.Substring($root.Length + 1).Replace('\', '/')
    if ($relative -eq 'mimetype') { return }
    if ($relative -match '^engine/node_modules/' -and (
      $relative -match '/(src|types)/' -or
      $relative -match '\.(ts|map|md)$' -or
      $_.Name -eq 'package-lock.json'
    )) { return }
    [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $relative, [IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $archive.Dispose() }
Write-Host "Built UCF/ZXP archive: $output"

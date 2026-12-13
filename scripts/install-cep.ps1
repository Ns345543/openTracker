param(
  [switch]$EnableDebugMode = $true,
  [switch]$CopyInsteadOfLink
)

$ErrorActionPreference = 'Stop'
$pluginSrc = Resolve-Path (Join-Path $PSScriptRoot '..\plugin')
$cepDir = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
$dest = Join-Path $cepDir 'openTracker'

New-Item -ItemType Directory -Force -Path $cepDir | Out-Null

if (Test-Path $dest) {
  Write-Host "Removing existing installation at $dest"
  Remove-Item -Path $dest -Recurse -Force
}

if ($CopyInsteadOfLink) {
  Write-Host "Copying plugin to $dest ..."
  Copy-Item -Path $pluginSrc -Destination $dest -Recurse -Force
} else {
  Write-Host "Creating directory junction $dest -> $pluginSrc"
  New-Item -ItemType Junction -Path $dest -Target $pluginSrc | Out-Null
}

if ($EnableDebugMode) {
  foreach ($ver in '9','10','11','12') {
    $regPath = "HKCU:\Software\Adobe\CSXS.$ver"
    New-Item -Path $regPath -Force | Out-Null
    Set-ItemProperty -Path $regPath -Name 'PlayerDebugMode' -Value '1' -Type String
  }
  Write-Host "Enabled PlayerDebugMode=1 for CSXS.9 - CSXS.12"
}

Write-Host "openTracker installed! Restart Adobe Premiere Pro -> Window -> Extensions -> openTracker 3D."

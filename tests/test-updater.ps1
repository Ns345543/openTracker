$ErrorActionPreference = 'Stop'
$fixture = Join-Path ([IO.Path]::GetTempPath()) ('openTracker-test-' + [guid]::NewGuid().ToString('N'))
$env:APPDATA = $fixture
$extensions = Join-Path $fixture 'Adobe\CEP\extensions'
$old = Join-Path $extensions 'openTracker'
$new = Join-Path $fixture 'new'
New-Item -ItemType Directory -Force -Path $old, (Join-Path $new 'CSXS') | Out-Null
Set-Content -LiteralPath (Join-Path $old 'old.txt') -Value 'old'
Set-Content -LiteralPath (Join-Path $new 'CSXS\manifest.xml') -Value '<manifest/>'
Set-Content -LiteralPath (Join-Path $new 'new.txt') -Value 'new'
$archive = Join-Path $fixture 'update.zip'
Compress-Archive -Path (Join-Path $new '*') -DestinationPath $archive
$hash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
function Get-Process { param($Name) return $null }
& (Join-Path $PSScriptRoot '..\plugin\js\install-update.ps1') -Archive $archive -ExpectedHash $hash
if (-not (Test-Path -LiteralPath (Join-Path $old 'new.txt'))) { throw 'New version was not installed' }
if (-not (Get-ChildItem -LiteralPath (Join-Path $fixture 'Adobe\CEP\openTracker-updates') -Directory -Filter 'backup-*' | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'old.txt') })) { throw 'Backup missing' }
Write-Output 'Updater staging and backup test passed.'

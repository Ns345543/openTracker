param([switch]$AI)
$ErrorActionPreference = 'Stop'
$root = Join-Path $env:APPDATA 'openTracker/engines-v1'
$python = Join-Path $root 'Scripts/python.exe'
if (!(Test-Path $python)) {
    & py -3.12 -m venv $root
    if ($LASTEXITCODE) { throw 'Install 64-bit Python 3.12 with the Python launcher.' }
}
& $python -m pip install --disable-pip-version-check opencv-python-headless==5.1.0.95 pycolmap==4.2.1 numpy==2.5.5
if ($LASTEXITCODE) { throw 'Engine installation failed.' }
if (!$AI) { return }

# Download the upstream wrapper and its imports at one fixed revision.
$rev = 'ceedd60bb9f6c9f7c74796e4445aff6c6ddf7c9b'
foreach ($name in 'tapnet/tapnext/tapnext_torch.py','tapnet/tapnext/pscan.py','tapnet/tapnext/tapnext_lru_modules.py','tapnet/tapnextpp/votsp2026/model.py','tapnet/tapnextpp/votsp2026/utils.py','LICENSE') {
    $file = Join-Path $root "models/$name"
    New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
    curl.exe --retry 3 -fsSL "https://raw.githubusercontent.com/google-deepmind/tapnet/$rev/$name" -o $file
    if ($LASTEXITCODE) { throw "Failed to download $name" }
}
& $python -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE) { throw 'CPU PyTorch installation failed.' }
& $python -m pip install einops
if ($LASTEXITCODE) { throw 'einops installation failed.' }
$file = Join-Path $root 'tapnextpp.pt'
$expected = 'a6388e0b911f2e3644fafa8a9a118dfb'
if (!(Test-Path $file) -or (Get-FileHash -Algorithm MD5 $file).Hash -ne $expected) {
    curl.exe -fL --retry 3 -C - https://storage.googleapis.com/dm-tapnet/tapnextpp/tapnextpp_ckpt.pt -o "$file.part"
    if ($LASTEXITCODE -or (Get-FileHash -Algorithm MD5 "$file.part").Hash -ne $expected) { throw 'Model download incomplete or corrupt.' }
    Move-Item -LiteralPath "$file.part" -Destination $file -Force
}
& $python -c "import sys; sys.path.insert(0,sys.prefix+'/models');from tapnet.tapnextpp.votsp2026.model import TAPNextPP;print('AI engine ready')"
if ($LASTEXITCODE) { throw 'AI engine import failed.' }

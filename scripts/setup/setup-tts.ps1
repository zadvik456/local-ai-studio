# Local AI Studio - Chatterbox TTS setup for Windows

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$rootDir = Split-Path -Parent (Split-Path -Parent $scriptDir)
$appDir = Join-Path $rootDir "app"
$runtimeDir = Join-Path $appDir "tts-runtime"
$modelsDir = Join-Path $appDir "models"
$outputsDir = Join-Path $appDir "tts-outputs"
$cacheDir = Join-Path $appDir "tts-cache"
$venvDir = Join-Path $runtimeDir "venv"

function Print-Info { Write-Host "   >>   $args" }
function Print-Ok   { Write-Host "   OK   $args" }
function Print-Fail { Write-Host "   XX   $args" }

Write-Host ""
Write-Host "  ============================================================"
Write-Host "   Setting up Chatterbox TTS (instant voice cloning)"
Write-Host "  ============================================================"
Write-Host ""

New-Item -ItemType Directory -Force -Path $runtimeDir, $modelsDir, $outputsDir, $cacheDir | Out-Null

# Create Python virtual environment
if (-not (Test-Path "$venvDir\Scripts\python.exe")) {
  Print-Info "Creating Python virtual environment..."
  python -m venv $venvDir
  if (-not $?) {
    Print-Fail "Could not create venv. Install Python 3.10+ first."
    exit 1
  }
}

Print-Info "Installing chatterbox-tts into virtual environment..."
& "$venvDir\Scripts\pip.exe" install --quiet --upgrade chatterbox-tts torch torchaudio --extra-index-url https://download.pytorch.org/whl/cu121
if (-not $?) {
  Print-Fail "pip install chatterbox-tts failed."
  exit 1
}

# chatterbox's audio watermarker (perth) requires pkg_resources (setuptools<81)
# and breaks on setuptools>=81 / Python 3.13. Pin setuptools below 81 to keep it working.
& "$venvDir\Scripts\pip.exe" install --quiet "setuptools<81" 2>$null | Out-Null

Print-Ok "Chatterbox TTS runtime is ready."
Write-Host ""
Write-Host "  Model weights will be downloaded on first use via huggingface_hub."
Write-Host "  To use: start TTS from the web UI."
Write-Host ""

Print-Info "Installing optional TTS engines (Kokoro / F5-TTS / Zonos)..."
# Kokoro/misaki: install with --no-deps so their strict pins (e.g. numpy==1.26.4,
# a specific blas/thinc) cannot clobber the shared venv; then pull in what they
# need. spacy-curated-transformers is skipped on purpose — its curated-tokenizers
# dep has no wheels for newer Python; misaki works with trf=False.
if (-not (& "$venvDir\Scripts\python.exe" -c "import kokoro" 2>$null)) {
  $null = & "$venvDir\Scripts\pip.exe" install --quiet --no-deps kokoro 2>$null
}
if (-not (& "$venvDir\Scripts\python.exe" -c "import misaki" 2>$null)) {
  $null = & "$venvDir\Scripts\pip.exe" install --quiet --no-deps misaki 2>$null
}
$null = & "$venvDir\Scripts\pip.exe" install --quiet num2words phonemizer 2>$null
if (-not (& "$venvDir\Scripts\python.exe" -c "import spacy" 2>$null)) {
  $null = & "$venvDir\Scripts\pip.exe" install --quiet --only-binary=:all: spacy 2>$null
}
if (-not (& "$venvDir\Scripts\python.exe" -c "import f5_tts" 2>$null)) {
  $null = & "$venvDir\Scripts\pip.exe" install --quiet f5-tts 2>$null
}
# Zonos is NOT published on PyPI (the 'zonos' package name is an unrelated placeholder);
# it must come from the official GitHub repo.
if (-not (& "$venvDir\Scripts\python.exe" -c "import zonos" 2>$null)) {
  $null = & "$venvDir\Scripts\pip.exe" install --quiet "git+https://github.com/Zyphra/Zonos@main" 2>$null
}
# Upstream wheel omits the zonos/backbone/ subpackage (packages include=['zonos']
# excludes it), so copy it in from a shallow clone of the same source.
if ((& "$venvDir\Scripts\python.exe" -c "import zonos" 2>$null) -and -not (& "$venvDir\Scripts\python.exe" -c "import zonos.backbone" 2>$null)) {
  $zonosTmp = Join-Path $appDir "tts-temp\zonos-backbone-fix"
  if (Test-Path $zonosTmp) { Remove-Item -Recurse -Force $zonosTmp }
  git clone --depth 1 "https://github.com/Zyphra/Zonos" $zonosTmp 2>$null | Out-Null
  if (Test-Path (Join-Path $zonosTmp "zonos\backbone")) {
    $siteDir = & "$venvDir\Scripts\python.exe" -c "import sysconfig; print(sysconfig.get_paths()['purelib'])"
    Copy-Item -Recurse -Force (Join-Path $zonosTmp "zonos\backbone") (Join-Path $siteDir "zonos\")
  }
  if (Test-Path $zonosTmp) { Remove-Item -Recurse -Force $zonosTmp }
}
# XTTS-v2 ships inside the coqui-tts package (from TTS.api import TTS). The CPML
# terms-of-service prompt is answered automatically via COQUI_TOS_AGREED=1, so
# Windows setup never blocks on an interactive license prompt.
if (-not (& "$venvDir\Scripts\python.exe" -c "from TTS.api import TTS" 2>$null)) {
  $null = & "$venvDir\Scripts\pip.exe" install --quiet coqui-tts 2>$null
}
Print-Ok "Optional engines: kokoro, f5-tts, zonos, xtts-v2"
Write-Host ""

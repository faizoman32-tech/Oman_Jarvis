$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "../..")).Path
$tools = Join-Path $root ".jarvis/voice-tools"
$bootstrap = Join-Path $tools "bootstrap"
$environment = Join-Path $tools "venv"
$pythonHome = Join-Path $tools "python"
New-Item -ItemType Directory -Force $tools | Out-Null
if (!(Test-Path (Join-Path $bootstrap "Scripts/python.exe"))) {
  python -m venv $bootstrap
  if ($LASTEXITCODE -ne 0) { throw "Could not create bootstrap environment." }
}
$bootstrapPython = Join-Path $bootstrap "Scripts/python.exe"
& $bootstrapPython -m pip install uv
if ($LASTEXITCODE -ne 0) { throw "Could not install uv." }
$uv = Join-Path $bootstrap "Scripts/uv.exe"
$env:UV_PYTHON_INSTALL_DIR = $pythonHome
& $uv python install 3.11
if ($LASTEXITCODE -ne 0) { throw "Could not install Python 3.11." }
if (!(Test-Path (Join-Path $environment "Scripts/python.exe"))) {
  & $uv venv --python 3.11 $environment
  if ($LASTEXITCODE -ne 0) { throw "Could not create voice environment." }
}
& $uv pip install --python (Join-Path $environment "Scripts/python.exe") faster-whisper
if ($LASTEXITCODE -ne 0) { throw "Could not install faster-whisper." }
Write-Host "Local voice dependencies are ready. The Whisper model downloads on first use."

<#
  Eavesdrop installer (Windows).
  - lets Premiere load unsigned CEP panels (PlayerDebugMode)
  - links this repo's extension folder into Adobe's CEP extensions folder
  - builds the Python engine in backend\.venv with CUDA (RTX) support
  Re-run it any time; it is safe to run twice.
#>
param(
  [switch]$CpuOnly,
  [switch]$SkipPython
)
$ErrorActionPreference = 'Stop'
$Repo = Split-Path -Parent $PSScriptRoot
$Ext = Join-Path $Repo 'extension'
$Backend = Join-Path $Repo 'backend'
$Venv = Join-Path $Backend '.venv'
$DataDir = Join-Path $env:APPDATA 'Eavesdrop'

function Say($msg, $color = 'Gray') { Write-Host "  $msg" -ForegroundColor $color }
function Head($msg) { Write-Host ""; Write-Host "== $msg" -ForegroundColor Red }

Write-Host ""
Write-Host "  EAVESDROP  //  an ELLIE experimental project" -ForegroundColor White
Write-Host "  repo: $Repo" -ForegroundColor DarkGray

# ------------------------------------------------------------------ CEP
Head "Premiere panel"
foreach ($v in 9..12) {
  $key = "HKCU:\Software\Adobe\CSXS.$v"
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  Set-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' -Type String
}
Say "Unsigned panels allowed (CSXS 9-12)."

$CepDir = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
New-Item -ItemType Directory -Force -Path $CepDir | Out-Null
$Link = Join-Path $CepDir 'com.ellie.eavesdrop'
if (Test-Path $Link) {
  $item = Get-Item $Link -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { cmd /c rmdir "$Link" | Out-Null }
  else { Remove-Item -Recurse -Force $Link }
}
New-Item -ItemType Junction -Path $Link -Target $Ext | Out-Null
Say "Linked $Link -> $Ext" 'Green'

# --------------------------------------------------------------- python
if (-not $SkipPython) {
  Head "Python engine"
  $py = $null
  foreach ($ver in '3.12', '3.13', '3.11', '3.10') {
    try {
      $out = & py "-$ver" -c "import sys; print(sys.executable)" 2>$null
      if ($LASTEXITCODE -eq 0 -and $out) { $py = @('py', "-$ver"); break }
    } catch {}
  }
  if (-not $py) {
    try {
      $ver = & python -c "import sys; print('%d.%d' % sys.version_info[:2])" 2>$null
      if ($ver -in @('3.10', '3.11', '3.12', '3.13')) { $py = @('python') }
    } catch {}
  }
  if (-not $py) {
    if (Get-Command winget -ErrorAction SilentlyContinue) {
      Say "Python 3.10-3.13 not found. Installing Python 3.12 with winget..." 'Yellow'
      winget install -e --id Python.Python.3.12 --scope user --accept-package-agreements --accept-source-agreements
      $py = @('py', '-3.12')
    } else {
      throw "Install Python 3.12 from python.org (tick 'Add to PATH'), then run this again."
    }
  }
  Say "Using: $($py -join ' ')"

  if (-not (Test-Path (Join-Path $Venv 'Scripts\python.exe'))) {
    $pyExe = $py[0]
    $pyArgs = @()
    if ($py.Count -gt 1) { $pyArgs = $py[1..($py.Count - 1)] }
    & $pyExe @pyArgs -m venv "$Venv"
    if ($LASTEXITCODE -ne 0) { throw "Could not create the Python environment. If Python was just installed, close this window and run the installer again." }
  }
  $VPy = Join-Path $Venv 'Scripts\python.exe'
  & $VPy -m pip install --upgrade pip wheel | Out-Host
  & $VPy -m pip install -r (Join-Path $Backend 'requirements.txt') | Out-Host
  if (-not $CpuOnly) {
    # faster-whisper pulls the CPU onnxruntime; swap it for the CUDA build (both own the same module)
    & $VPy -m pip uninstall -y onnxruntime | Out-Host
    & $VPy -m pip install --force-reinstall --no-deps onnxruntime-gpu | Out-Host
  } else {
    & $VPy -m pip uninstall -y onnxruntime-gpu | Out-Host
    & $VPy -m pip install --force-reinstall --no-deps onnxruntime | Out-Host
  }

  Head "Self test"
  Push-Location $Backend
  & $VPy -c "from eavesdrop.gpu import setup_cuda_dlls, gpu_info; setup_cuda_dlls(); import faster_whisper, onnx_asr, onnxruntime as o; print('  onnxruntime providers:', o.get_available_providers()); print('  gpu:', gpu_info())"
  Pop-Location

  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  $info = [ordered]@{
    repo      = $Repo
    backend   = $Backend
    python    = (Join-Path $Venv 'Scripts\pythonw.exe')
    installed = (Get-Date).ToString('s')
  }
  # Write UTF-8 without a BOM: the panel reads this with JSON.parse.
  [IO.File]::WriteAllText((Join-Path $DataDir 'install.json'), ($info | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  Say "Engine ready. Settings and models live in $DataDir" 'Green'
}

Head "Done"
Say "Restart Premiere Pro, then open Window > Extensions > Eavesdrop." 'White'
Say "First time: open the MODELS tab and download Parakeet v2 (English) and Whisper Large v3 (Arabic)."

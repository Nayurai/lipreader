# Richtet LipReader auf diesem PC ein – einmalig, kann gefahrlos wiederholt werden:
# Modell-Code, Modellgewichte, Python-Umgebung (mit CUDA, falls eine NVIDIA-Grafikkarte da ist)
# und das gebaute Frontend.
#
#   .\scripts\setup-local.ps1          # (oder per Doppelklick über online-starten.cmd)
#   .\scripts\setup-local.ps1 -Cpu     # PyTorch ohne Grafikkarte
param([switch]$Cpu)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$root = Split-Path $PSScriptRoot -Parent

function Write-Step([string]$Text) { Write-Host ""; Write-Host "==> $Text" -ForegroundColor Cyan }
function Invoke-Native([string]$Exe, [string[]]$Arguments) {
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Fehlgeschlagen: $Exe $($Arguments -join ' ')" }
}

# ------------------------------------------------------------------ Modell-Code
Write-Step "Modell-Code (fest gepinnte Versionen)"
$repos = @(
  @{ Name = "auto_avsr"; Url = "https://github.com/mpc001/auto_avsr.git"; Commit = "182b62837773ab01052d4ac21ef1d2203ea7d267"; Check = "espnet" },
  @{ Name = "multivsr"; Url = "https://github.com/Sindhu-Hegde/multivsr.git"; Commit = "af28d8c4b687ee7e41942732eb240e0cdfff3ccd"; Check = "models.py" }
)
foreach ($r in $repos) {
  $dir = Join-Path $root "vendor\$($r.Name)"
  if (Test-Path (Join-Path $dir $r.Check)) { Write-Host "vorhanden: vendor\$($r.Name)"; continue }
  if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }  # halb fertiger Versuch
  Invoke-Native git @("init", "-q", $dir)
  Invoke-Native git @("-C", $dir, "remote", "add", "origin", $r.Url)
  Invoke-Native git @("-C", $dir, "fetch", "-q", "--depth", "1", "origin", $r.Commit)
  Invoke-Native git @("-C", $dir, "checkout", "-q", "FETCH_HEAD")
  Remove-Item -Recurse -Force (Join-Path $dir ".git")
  Write-Host "geladen: vendor\$($r.Name)"
}

# -------------------------------------------------------------- Modellgewichte
Write-Step "Modellgewichte"
$models = Join-Path $root "models"
if (Test-Path "$models\vsr_trlrs2lrs3vox2avsp_base.pth") { Write-Host "vorhanden: Englisch (Auto-AVSR)" }
else { & "$PSScriptRoot\download-weights.ps1" -What en }
if ((Test-Path "$models\multivsr\multivsr_slim.pth") -or (Test-Path "$models\multivsr\model.pth")) { Write-Host "vorhanden: Deutsch (MultiVSR)" }
else { & "$PSScriptRoot\download-weights.ps1" -What de }
$face = "$models\face_landmarker.task"
if (Test-Path $face) { Write-Host "vorhanden: Gesichtsmodell" }
else {
  Invoke-WebRequest -UseBasicParsing -OutFile $face `
    -Uri "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
  Write-Host "geladen: Gesichtsmodell"
}

# ------------------------------------------------------------ Python-Umgebung
Write-Step "Python-Umgebung (backend\.venv)"
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
  throw "uv fehlt. Installieren mit: winget install --id astral-sh.uv  (danach neues Fenster öffnen)"
}
$venv = Join-Path $root "backend\.venv"
$py = Join-Path $venv "Scripts\python.exe"
if (-not (Test-Path $py)) { Invoke-Native uv @("venv", $venv, "--python", "3.10") }

$gpu = (-not $Cpu) -and [bool](Get-Command nvidia-smi -ErrorAction SilentlyContinue)
$variant = if ($gpu) { "cu124" } else { "cpu" }
$have = try { & $py -c "import torch, sys; sys.stdout.write(torch.__version__)" 2>$null } catch { "" }
if ($have -ne "2.4.1+$variant") {
  if ($gpu) { Write-Host "PyTorch für die NVIDIA-Grafikkarte (CUDA 12.4, ca. 2,5 GB Download) …" }
  else { Write-Host "PyTorch für die CPU …" }
  Invoke-Native uv @("pip", "install", "--python", $py,
    "torch==2.4.1+$variant", "torchvision==0.19.1+$variant", "torchaudio==2.4.1+$variant",
    "--index-url", "https://download.pytorch.org/whl/$variant")
} else { Write-Host "vorhanden: PyTorch $have" }
Invoke-Native uv @("pip", "install", "--python", $py, "-r", "$root\backend\requirements.txt", "-c", "$root\backend\constraints.txt")

# MultiVSR-Originale (4,5 GB) auf 0,6 GB verschlanken, falls nur die vorhanden sind
if ((Test-Path "$models\multivsr\model.pth") -and -not (Test-Path "$models\multivsr\multivsr_slim.pth")) {
  Write-Host "Verschlanke MultiVSR-Gewichte …"
  Invoke-Native $py @("$root\backend\app\slim_multivsr.py", "--model", "$models\multivsr\model.pth",
    "--features", "$models\multivsr\feature_extractor.pth", "--out", "$models\multivsr\multivsr_slim.pth")
  Write-Host "Die Originale models\multivsr\model.pth und feature_extractor.pth kannst du jetzt löschen."
}

# ------------------------------------------------------------------- Frontend
Write-Step "Frontend bauen"
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw "Node.js fehlt. Installieren mit: winget install --id OpenJS.NodeJS.LTS" }
Push-Location (Join-Path $root "frontend")
try {
  if (-not (Test-Path "node_modules")) { Invoke-Native npm @("ci") }
  Invoke-Native npm @("run", "build")
} finally { Pop-Location }

Write-Host ""
Write-Host "Einrichtung fertig. Online stellen mit online-starten.cmd (Doppelklick) oder .\scripts\start-online.ps1" -ForegroundColor Green

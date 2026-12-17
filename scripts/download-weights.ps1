# Lädt die Modellgewichte nach .\models
#   Englisch: Auto-AVSR-Checkpoint (LRS3), https://github.com/mpc001/auto_avsr
#   Deutsch:  MultiVSR (VGG Oxford),      https://github.com/Sindhu-Hegde/multivsr
#
#   .\scripts\download-weights.ps1           # beide (~5,5 GB Download)
#   .\scripts\download-weights.ps1 -What en  # nur Englisch (~1 GB)
#   .\scripts\download-weights.ps1 -What de  # nur Deutsch (~4,5 GB)
param([ValidateSet("all", "en", "de")][string]$What = "all")
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"  # Invoke-WebRequest ist mit Fortschrittsbalken sehr langsam

$dir = Join-Path (Split-Path $PSScriptRoot -Parent) "models"
New-Item -ItemType Directory -Force (Join-Path $dir "multivsr") | Out-Null

function Get-Weights([string]$Out, [string]$Sha256, [string]$Url, [scriptblock]$Fallback) {
  if ((Test-Path $Out) -and (Get-FileHash -Algorithm SHA256 $Out).Hash -eq $Sha256) {
    Write-Host "Schon vorhanden: $Out"; return
  }
  Write-Host "Lade $(Split-Path $Out -Leaf) ..."
  try { Invoke-WebRequest -Uri $Url -OutFile $Out -UseBasicParsing }
  catch { if ($Fallback) { & $Fallback } else { throw } }
  $got = (Get-FileHash -Algorithm SHA256 $Out).Hash
  if ($got -ne $Sha256) { throw "SHA256 passt nicht fuer $Out ($got). Datei loeschen und erneut versuchen." }
  Write-Host "OK: $Out"
}

if ($What -in "all", "en") {
  # Google Drive (Original) sperrt oft - daher zuerst ein fest gepinnter Hugging-Face-Spiegel
  $avsr = Join-Path $dir "vsr_trlrs2lrs3vox2avsp_base.pth"
  Get-Weights $avsr "FBF7CD70FF1C0E694B3030FB779DBB4570F04E4B841D62F9296C229E94878DDB" `
    "https://huggingface.co/PLB/vsr_trlrs2lrs3vox2avsp_base/resolve/0f7944cb1040470642a3401b58aac4e4f68e0bda/vsr_trlrs2lrs3vox2avsp_base.pth" `
    { python -m pip install --user --quiet gdown; python -m gdown "https://drive.google.com/uc?id=1r1kx7l9sWnDOCnaFHIGvOtzuhFyFA88_" -O $avsr }
}

if ($What -in "all", "de") {
  Get-Weights (Join-Path $dir "multivsr\model.pth") "CD89F095CB3C653BACEA5D18155B2235D78F9C36BD001DB7AEF60CCA2A0CBF2C" `
    "https://www.robots.ox.ac.uk/~vgg/research/multivsr/model.pth" $null
  Get-Weights (Join-Path $dir "multivsr\feature_extractor.pth") "3C822D0EC5A6D3F9ABD9F2AAC86EB73EC6AF0EB8795BC7438EC205013A97125C" `
    "https://www.robots.ox.ac.uk/~vgg/research/vtp-for-lip-reading/checkpoints/extended_train_data/feature_extractor.pth" $null
  Write-Host "Tipp: auf ~0,6 GB verschlanken (spart RAM und Platz), siehe README -> Modellgewichte."
}
